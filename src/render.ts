import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { Director, PACES, VerificationError, describeAction, sleep, type CheckResult } from "./browser/director.js";
import { overlayInit } from "./browser/overlay.js";
import { SetupError, hiddenSelectors, hideInit, invalidSelectors, runSetup, type SetupReport } from "./browser/setup.js";
import { ScreencastRecorder } from "./browser/recorder.js";
import { addMusic, decodeToPcm, mix, writeWav, type PlacedClip } from "./render/audio.js";
import { cameraFilter, planCamera, type CameraMove } from "./render/camera.js";
import { composeVideo, extractPoster, makeGif, writeFrameList } from "./render/compose.js";
import { purgeStale } from "./util/cleanup.js";
import { finalizeCues, renderCaptionTrack, toSrt, toVtt, type Cue } from "./render/subtitles.js";
import type { Script, Step } from "./script/schema.js";
import { Narrator, resolveVoiceOptions, type Narration } from "./tts/index.js";
import { splitIntoCues } from "./tts/chunk.js";
import { log as defaultLog, type Logger } from "./util/log.js";
import { startServer, type RunningServer } from "./util/server.js";

export interface RenderOptions {
  /** Utdatafil (.mp4). */
  out: string;
  /** Behåll arbetskatalogen med bildrutor och ljudklipp (felsökning). */
  keepTemp?: boolean;
  /** Visa webbläsarfönstret under inspelningen. */
  headed?: boolean;
  log?: Logger;
  /** Katalog som relativa sökvägar i manuset (t.ex. storageState) utgår från. */
  baseDir?: string;
}

export interface StepTiming {
  index: number;
  start: number;
  end: number;
  narrationStart?: number;
  narrationDuration?: number;
  say?: string;
  /** Vad stegets handlingar var (för granskning). */
  actions?: string[];
}

export interface RenderResult {
  video: string;
  srt: string;
  vtt: string;
  poster: string;
  /** GIF-förhandsvisning (om aktiverad). */
  gif?: string;
  report: string;
  duration: number;
  width: number;
  height: number;
  fps: number;
  frames: number;
  steps: StepTiming[];
  cues: Cue[];
  voice: { provider: string; voice: string };
  /** Alla kontroller (`expect…`) – alla passerade, annars hade renderingen avbrutits. */
  checks: CheckResult[];
  /** `eval` kan ändra sidan osynligt – listas så att en granskare ser dem. */
  evals: { step: number; code: string }[];
  camera: CameraMove[];
  /** Det som gjordes utanför bild innan inspelningen (`setup`). */
  setup?: SetupReport;
  /** Element som doldes i videon (`hide`). */
  hidden?: string[];
  /** Appen som spelades in: startad av den här körningen, eller en som redan svarade. */
  server?: { url: string; started: boolean; cwd?: string };
}

export class RenderError extends Error {
  constructor(
    message: string,
    public readonly step?: number,
    public readonly screenshot?: string,
    /** true när en kontroll (`expect…`) misslyckades – appen beter sig inte som manuset påstår. */
    public readonly verification = false,
  ) {
    super(message);
    this.name = "RenderError";
  }
}

const even = (n: number) => Math.round(n / 2) * 2;

async function launch(script: Script, headed: boolean, log: Logger): Promise<Browser> {
  const channel = script.browser?.channel ?? process.env.AGENT_VIDEO_BROWSER_CHANNEL;
  const headless = !headed && (script.browser?.headless ?? true);
  const tryLaunch = (ch?: string) => chromium.launch({ headless, channel: ch && ch !== "chromium" ? ch : undefined });
  try {
    return await tryLaunch(channel);
  } catch (err) {
    // På Windows finns Edge alltid – använd den om Playwrights Chromium inte är installerad.
    if (!channel && process.platform === "win32") {
      log("Playwrights Chromium saknas – använder Microsoft Edge istället.");
      return tryLaunch("msedge");
    }
    throw new RenderError(
      `Kunde inte starta webbläsaren: ${(err as Error).message.split("\n")[0]}\nKör \`agent-video setup\` (installerar Chromium) eller sätt browser.channel till "msedge"/"chrome".`,
    );
  }
}

/** Fördelar en fri undertext över ett tidsintervall, proportionellt mot textlängd. */
function spreadCaption(text: string, start: number, duration: number): Cue[] {
  const parts = splitIntoCues(text);
  const total = parts.reduce((n, p) => n + p.length, 0) || 1;
  let t = start;
  return parts.map((p) => {
    const d = (duration * p.length) / total;
    const cue = { start: t, end: t + d, text: p };
    t += d;
    return cue;
  });
}

export async function render(script: Script, opts: RenderOptions): Promise<RenderResult> {
  const log = opts.log ?? defaultLog;
  const viewport = script.viewport ?? { width: 1280, height: 720 };
  const scale = script.scale ?? 1.5;
  const fps = script.fps ?? 30;
  const pace = PACES[script.pace ?? "normal"];
  const width = even(viewport.width * scale);
  const height = even(viewport.height * scale);
  const voice = resolveVoiceOptions(script.voice, opts.baseDir);
  const subs = {
    burnIn: script.subtitles?.burnIn ?? true,
    embed: script.subtitles?.embed ?? true,
    fontSize: script.subtitles?.fontSize ?? 26,
    position: script.subtitles?.position ?? "bottom",
  } as const;

  // Städa kvarglömda arbetskataloger från avbrutna körningar.
  await purgeStale().catch(() => {});
  const out = path.resolve(opts.out);
  const stem = out.replace(/\.mp4$/i, "");
  await mkdir(path.dirname(out), { recursive: true });
  const work = await mkdtemp(path.join(os.tmpdir(), "agent-video-"));
  const framesDir = path.join(work, "frames");
  const audioDir = path.join(work, "audio");
  await mkdir(framesDir);
  await mkdir(audioDir);

  let browser: Browser | undefined;
  let server: RunningServer | undefined;
  let context: BrowserContext | undefined;
  let page: Page | undefined;
  const narrator = new Narrator(voice, audioDir, log, 0.28);
  try {
    // 1. Syntetisera allt tal i förväg – då vet vi exakt hur länge varje steg ska vara.
    log(`Syntetiserar tal (${voice.provider}${voice.voice ? `, ${voice.voice}` : ""})…`);
    const narrations: (Narration | undefined)[] = [];
    for (const step of script.steps) {
      narrations.push(step.say?.trim() ? await narrator.narrate(step.say) : undefined);
    }
    await narrator.close();
    const speech = narrations.reduce((n, x) => n + (x?.duration ?? 0), 0);
    log(`Tal klart: ${speech.toFixed(1)} s fördelat på ${narrations.filter(Boolean).length} repliker.`);

    // 2. Starta appen (valfritt) och webbläsaren.
    if (script.server) {
      server = await startServer(script.server, opts.baseDir ?? ".", log, script.url).catch((err) => {
        throw new RenderError((err as Error).message);
      });
    }
    browser = await launch(script, !!opts.headed, log);
    context = await browser.newContext({
      viewport,
      deviceScaleFactor: scale,
      colorScheme: script.browser?.colorScheme ?? "light",
      locale: script.browser?.locale ?? voice.language,
      storageState: script.browser?.storageState ? path.resolve(opts.baseDir ?? ".", script.browser.storageState) : undefined,
      ignoreHTTPSErrors: script.browser?.ignoreHTTPSErrors,
      reducedMotion: "no-preference",
    });
    const hidden = hiddenSelectors(script);
    if (hidden.length) await context.addInitScript(hideInit, hidden);
    await context.addInitScript(overlayInit, {
      cursorScale: script.cursor?.size ?? 1.2,
      clickColor: script.cursor?.clickColor ?? "#ff8a00",
      fontSize: subs.fontSize,
    });
    page = await context.newPage();
    const badHide = await invalidSelectors(page, hidden);
    if (badHide.length) throw new RenderError(`Ogiltig selektor i \`hide\`: ${badHide.join(", ")}. Inget hade dolts. Rätta manuset.`);
    // En `url` utan protokoll tolkas som en lokal fil relativt manuset.
    const baseUrl =
      script.url && !/^[a-z][a-z0-9+.-]*:/i.test(script.url)
        ? pathToFileURL(path.resolve(opts.baseDir ?? ".", script.url)).toString()
        : script.url;
    if (baseUrl) script = { ...script, url: baseUrl };

    // Förberedelse utanför bild (t.ex. inloggning) – före `url` öppnas och före inspelningen.
    const prepared = await runSetup({ script, page, context, baseDir: opts.baseDir ?? ".", baseUrl: script.url, viewport, log }).catch(
      async (err) => {
        if (!(err instanceof SetupError)) throw err;
        const shot = `${stem}.fel-steg0.png`;
        await page?.screenshot({ path: shot }).catch(() => {});
        throw new RenderError(err.message, 0, shot);
      },
    );
    let recorder: ScreencastRecorder | undefined;
    const director = new Director({
      page,
      pace,
      baseUrl: script.url,
      viewport,
      now: () => recorder?.now() ?? 0,
      baseDir: opts.baseDir ?? ".",
      onPageSwitch: async (p) => {
        page = p;
        log("Följer med till ny flik.");
        await recorder?.switchPage(p);
      },
    });
    for (const s of prepared?.secrets ?? []) director.secrets.add(s);
    if (script.url) {
      log(`Öppnar ${script.url}`);
      await director.goto(script.url).catch((err) => {
        throw new RenderError(`Kunde inte öppna ${script.url}: ${(err as Error).message.split("\n")[0]}`);
      });
    }

    // Börjar videon med ett titelkort ska första bildrutan vara kortet, inte appen bakom.
    const firstAction = script.steps[0].do?.[0];
    if (firstAction && "card" in firstAction) await director.showCard(firstAction.card, firstAction.subtitle);

    // 3. Spela in.
    recorder = new ScreencastRecorder(page, framesDir, { width, height });
    await recorder.start();
    await director.init();
    await sleep(0.8);

    const timings: StepTiming[] = [];
    const cues: Cue[] = [];
    const clips: PlacedClip[] = [];

    for (let i = 0; i < script.steps.length; i++) {
      const step: Step = script.steps[i];
      const narr = narrations[i];
      const timing = step.timing ?? "with";
      const start = recorder.now();
      director.step = i + 1;
      log(`Steg ${i + 1}/${script.steps.length}${step.say ? `: ${step.say.slice(0, 70)}${step.say.length > 70 ? "…" : ""}` : ""}`);

      let narrStart: number | undefined;
      const speak = () => {
        narrStart = recorder.now() + 0.1;
        return narrStart + (narr?.duration ?? 0);
      };
      const runActions = async () => {
        for (const action of step.do ?? []) {
          try {
            await director.perform(action);
          } catch (err) {
            const shot = `${stem}.fel-steg${i + 1}.png`;
            await director.page.screenshot({ path: shot }).catch(() => {});
            throw new RenderError(
              director.redact(`Steg ${i + 1}, handling "${describeAction(action)}": ${(err as Error).message}`),
              i + 1,
              shot,
              err instanceof VerificationError,
            );
          }
        }
      };
      const waitUntil = async (t: number) => {
        const left = t - recorder.now();
        if (left > 0) await sleep(left);
      };

      if (timing === "before") {
        await runActions();
        if (narr) {
          await sleep(0.3);
          await waitUntil(speak());
        }
      } else if (timing === "after") {
        if (narr) await waitUntil(speak() + 0.25);
        await runActions();
      } else {
        const narrEnd = narr ? speak() : 0;
        // Låt rösten börja innan pekaren rör sig – lättare att hänga med.
        if (narr && step.do?.length) await sleep(0.45);
        await runActions();
        await waitUntil(narrEnd);
      }
      await sleep(step.pause ?? pace.stepPause);
      const end = recorder.now();

      if (narr && narrStart !== undefined) {
        for (const c of narr.cues) if (c.pcm) clips.push({ pcm: c.pcm, at: narrStart + c.offset });
        if (step.caption) cues.push(...spreadCaption(step.caption, narrStart, narr.duration));
        else for (const c of narr.cues) cues.push({ start: narrStart + c.offset, end: narrStart + c.offset + c.duration, text: c.text });
      } else if (step.caption) {
        cues.push(...spreadCaption(step.caption, start + 0.1, Math.max(2.5, end - start - 0.3)));
      }
      timings.push({
        index: i + 1,
        start,
        end,
        narrationStart: narrStart,
        narrationDuration: narr?.duration,
        say: step.say,
        actions: step.do?.map(describeAction),
      });
    }
    await sleep(0.8);
    const { frames, duration } = await recorder.stop();
    log(`Inspelning klar: ${duration.toFixed(1)} s, ${frames.length} bildrutor.`);

    // 4. Ljud, undertexter och video.
    const finalCues = finalizeCues(cues).map((c) => ({ ...c, end: Math.min(c.end, duration) }));
    const audioFile = path.join(work, "narration.wav");
    let track = mix(clips.map((c) => ({ ...c, volume: 1 })), duration);
    if (script.music) {
      const musicFile = path.resolve(opts.baseDir ?? ".", script.music.file);
      log(`Lägger till musik: ${path.basename(musicFile)}`);
      const music = await decodeToPcm(musicFile, audioDir, false).catch((err) => {
        throw new RenderError(`Kunde inte läsa musikfilen ${musicFile}: ${(err as Error).message.split("\n")[0]}`);
      });
      const speech = clips.map((c) => ({ start: c.at, end: c.at + c.pcm.duration }));
      track = addMusic(track, music, speech, { volume: script.music.volume ?? 0.18, duckTo: script.music.duckTo ?? 0.35 });
    }
    await writeWav(audioFile, track);

    // Lugn kamera (se camera.ts för reglerna).
    const cameraMoves =
      script.camera?.zoom === "off"
        ? []
        : planCamera(
            timings.map((t) => {
              const st = script.steps[t.index - 1];
              return { start: t.start, end: t.end, mode: st.camera ?? "auto", hasCard: !!st.do?.some((a) => "card" in a) };
            }),
            director.focus,
            viewport,
            { maxZoom: script.camera?.maxZoom ?? 1.5 },
          );
    if (cameraMoves.length) log(`Kamera: ${cameraMoves.length} mjuka rörelser.`);

    const srt = `${stem}.srt`;
    const vtt = `${stem}.vtt`;
    await writeFile(srt, toSrt(finalCues), "utf8");
    await writeFile(vtt, toVtt(finalCues), "utf8");

    const frameList = await writeFrameList(frames, duration, work);
    let captionList: string | undefined;
    if ((subs.burnIn && finalCues.length) || director.badges.length) {
      log("Renderar undertexter och verifieringsbrickor…");
      captionList = await renderCaptionTrack(
        browser,
        finalCues,
        duration,
        viewport,
        scale,
        { fontSize: subs.fontSize, position: subs.position },
        work,
        director.badges,
        subs.burnIn,
      );
    }
    await context.close();
    context = undefined;
    await browser.close();
    browser = undefined;

    log("Kodar video (H.264/AAC)…");
    await composeVideo(
      {
        frameList,
        captionList,
        audio: audioFile,
        srt: subs.embed && finalCues.length ? srt : undefined,
        out,
        width,
        height,
        fps,
        duration,
        title: script.title,
        language: voice.language,
        camera: cameraFilter(cameraMoves, viewport, width, height, fps),
      },
      work,
    );
    const poster = `${stem}.jpg`;
    const posterStep = timings.find((t) => script.steps[t.index - 1].do?.some((a) => !("card" in a))) ?? timings[0];
    await extractPoster(out, Math.min(duration - 0.1, (posterStep?.start ?? 0) + 1.5), poster);

    let gif: string | undefined;
    if (script.preview?.gif ?? true) {
      gif = `${stem}.gif`;
      log("Skapar GIF-förhandsvisning…");
      const g = await makeGif(out, gif, {
        width: script.preview?.width ?? 800,
        fps: script.preview?.fps ?? 12,
        maxMB: script.preview?.maxMB ?? 10,
      });
      log(`GIF: ${g.width} px, ${g.fps} fps, ${(g.bytes / 1024 / 1024).toFixed(1)} MB.`);
    }

    const result: RenderResult = {
      video: out,
      srt,
      vtt,
      poster,
      gif,
      report: `${stem}.json`,
      duration: Number(duration.toFixed(3)),
      width,
      height,
      fps,
      frames: frames.length,
      steps: timings.map((t) => ({
        ...t,
        start: +t.start.toFixed(3),
        end: +t.end.toFixed(3),
        narrationStart: t.narrationStart === undefined ? undefined : +t.narrationStart.toFixed(3),
        narrationDuration: t.narrationDuration === undefined ? undefined : +t.narrationDuration.toFixed(3),
      })),
      cues: finalCues.map((c) => ({ start: +c.start.toFixed(3), end: +c.end.toFixed(3), text: c.text })),
      voice: { provider: voice.provider, voice: voice.voice },
      checks: director.checks,
      evals: director.evals,
      camera: cameraMoves.map((m) => ({
        start: +m.start.toFixed(3),
        end: +m.end.toFixed(3),
        to: { x: Math.round(m.to.x), y: Math.round(m.to.y), w: Math.round(m.to.w), h: Math.round(m.to.h) },
      })),
      setup: prepared?.report,
      hidden: hidden.length ? hidden : undefined,
      server: script.server && server ? { url: script.server.url, started: server.started, cwd: server.cwd } : undefined,
    };
    // Maskera hemliga värden (typeSecret) överallt i rapporten.
    const safe = JSON.parse(director.redact(JSON.stringify(result))) as RenderResult;
    Object.assign(result, safe);
    await writeFile(result.report, JSON.stringify(result, null, 2), "utf8");
    log(`Klart: ${out}`);
    return result;
  } finally {
    await narrator.close().catch(() => {});
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
    await server?.stop().catch(() => {});
    if (opts.keepTemp) log(`Arbetskatalog sparad: ${work}`);
    else await rm(work, { recursive: true, force: true }).catch(() => {});
  }
}
