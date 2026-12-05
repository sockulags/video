import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { render, RenderError } from "./render.js";
import { inspect } from "./inspect.js";
import { explore } from "./explore.js";
import { cleanAll, cleanVideo } from "./util/cleanup.js";
import { loadScriptFile, ScriptError } from "./script/load.js";
import { scriptJsonSchema } from "./script/schema.js";
import { AZURE_SWEDISH_VOICES, azureEndpoint } from "./tts/azure.js";
import { Narrator, resolveVoiceOptions } from "./tts/index.js";
import { chatterboxGpuStatus, chatterboxStatus, setupChatterbox } from "./tts/chatterbox.js";
import { DEFAULT_PIPER_VOICE, PIPER_SWEDISH_VOICES, piperStatus, setupPiper } from "./tts/piper.js";
import { listWindowsVoices } from "./tts/windows.js";
import { TtsSetupError, type VoiceOptions } from "./tts/types.js";
import { mix, writeWav } from "./render/audio.js";
import { ffmpeg, ffmpegPath } from "./util/ffmpeg.js";
import { log, setQuiet } from "./util/log.js";
import { dataDir } from "./util/paths.js";
import { run } from "./util/proc.js";

const require = createRequire(import.meta.url);
const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const HELP = `agent-video – narrerade demovideor av webbappar, gjorda för AI-agenter.

Användning:
  agent-video render <manus.yaml> [-o video.mp4] [--json] [--preview] [--headed] [--keep-temp] [--quiet]
  agent-video validate <manus.yaml> [--json]
  agent-video explore <url|manus.yaml> [--json]  Lista klickbara element + selektorer (innan du skriver manus)
  agent-video inspect <video.mp4> [--detail] [--json]  Bilder per steg ur videon – granska dem!
  agent-video clean <video.mp4> [--outputs]       Ta bort granskningsbilder/felbilder (+ videofilerna)
  agent-video clean --all [--tts-cache]           Ta bort alla tillfälliga filer
  agent-video login <url> [-o auth.json]          Logga in manuellt och spara sessionen (browser.storageState)
  agent-video init [manus.yaml]           Skriv ett exempelmanus att utgå från
  agent-video setup [--voice <id>]        Installera röst (Piper) och webbläsare – en gång
  agent-video setup --provider chatterbox [--voice klipp.wav]
                                          Installera röstkloning (Chatterbox, NVIDIA-grafikkort rekommenderas)
  agent-video doctor [--json]             Kontrollera att allt är installerat
  agent-video voices [--provider <p>]     Lista röster
  agent-video say "<text>" [-o fil.wav]   Provlyssna rösten
  agent-video schema                      Skriv manusets JSON Schema

Flaggor:
  -o, --out        Utdatafil (standard: manusets namn med .mp4)
      --json       Skriv resultatet som JSON på stdout (loggar går till stderr)
      --preview    Snabb provkörning: ingen röst, 720p – för att testa selektorer och flöde
      --headed     Visa webbläsarfönstret under inspelningen
      --keep-temp  Spara arbetskatalogen (bildrutor, ljud) för felsökning
      --quiet      Inga loggar
      --voice      Röst-id (setup/say), t.ex. ${DEFAULT_PIPER_VOICE} – för chatterbox en ljudfil att klona
      --provider   piper | azure | windows | chatterbox | none

Utdata från render: video.mp4 + .srt + .vtt + .jpg (omslagsbild) + .json (tidslinje).
Dokumentation av manusformatet: docs/MANUS.md
Avslutningskoder: 0 ok · 1 fel i manus/användning · 2 fel under inspelning · 3 installation saknas
                  4 en kontroll (expect…) misslyckades – appen gör inte det manuset påstår`;

const EXAMPLE = `# Exempelmanus för agent-video. Se docs/MANUS.md för alla handlingar.
title: "Ny funktion: Filtrera uppgifter"
url: http://localhost:5173
pace: normal            # slow | normal | fast
voice:
  provider: piper       # piper (lokal, gratis) | azure | windows | chatterbox (klonad röst) | none
  voice: ${DEFAULT_PIPER_VOICE}
steps:
  - do:
      - card: "Filtrera uppgifter"
        subtitle: "Ny funktion i version 2.3"
    say: "I den här videon visar vi hur du filtrerar dina uppgifter."

  - say: "Vi börjar med att lägga till en ny uppgift."
    do:
      - type: "Köpa mjölk"
        into: "#new-todo"
      - press: Enter

  - say: "Klicka sedan på Klara för att bara se färdiga uppgifter."
    do:
      - click: "text=Klara"

  - say: "Räknaren visar hur många uppgifter som är kvar."
    do:
      - highlight: ".todo-count"
        label: "Kvar att göra"
`;

function fail(code: number, message: string, json: boolean, extra: Record<string, unknown> = {}): never {
  if (json) process.stdout.write(JSON.stringify({ ok: false, error: message, ...extra }) + "\n");
  else process.stderr.write(`\nFel: ${message}\n`);
  process.exit(code);
}

async function cmdRender(file: string | undefined, values: Record<string, unknown>) {
  const json = !!values.json;
  if (!file) fail(1, "Ange en manusfil: agent-video render manus.yaml", json);
  let script;
  try {
    script = await loadScriptFile(file);
  } catch (err) {
    fail(1, (err as Error).message, json);
  }
  if (values.preview) {
    // Snabb provkörning: ingen röst (uppskattade tider), lägre upplösning.
    script = { ...script, voice: { ...script.voice, provider: "none" as const }, scale: 1 };
  } else if (values.provider) {
    script = { ...script, voice: { ...script.voice, provider: values.provider as "piper" } };
  }
  const out = (values.out as string | undefined) ?? path.join(path.dirname(file), path.basename(file).replace(/\.(ya?ml|json)$/i, "") + ".mp4");
  try {
    const result = await render(script, {
      out,
      headed: !!values.headed,
      keepTemp: !!values["keep-temp"],
      baseDir: path.dirname(path.resolve(file)),
    });
    if (json) process.stdout.write(JSON.stringify({ ok: true, ...result }) + "\n");
    else {
      process.stdout.write(
        `\nVideo:        ${result.video}\n` +
          (result.gif ? `GIF:          ${result.gif}\n` : "") +
          `Undertexter:  ${result.srt}\nOmslagsbild:  ${result.poster}\nTidslinje:    ${result.report}\n` +
          `Längd:        ${result.duration.toFixed(1)} s, ${result.width}x${result.height} @ ${result.fps} fps\n` +
          `Kontroller:   ${result.checks.length} st, alla godkända\n` +
          (result.evals.length ? `OBS:          ${result.evals.length} eval-handling(ar) ändrade sidan osynligt (se rapporten)\n` : "") +
          `\nGranska:      agent-video inspect "${result.video}"\n`,
      );
    }
  } catch (err) {
    if (err instanceof TtsSetupError) fail(3, err.message, json);
    if (err instanceof RenderError)
      fail(err.verification ? 4 : 2, err.message, json, { step: err.step, screenshot: err.screenshot, verification: err.verification });
    fail(2, (err as Error).stack ?? String(err), json);
  }
}

async function cmdInspect(file: string | undefined, values: Record<string, unknown>) {
  const json = !!values.json;
  if (!file) fail(1, "Ange videon: agent-video inspect video.mp4", json);
  let r;
  try {
    r = await inspect(file, { detail: !!values.detail });
  } catch (err) {
    fail(1, (err as Error).message, json);
  }
  if (json) {
    process.stdout.write(JSON.stringify({ ok: true, ...r }) + "\n");
    return;
  }
  const lines = [
    `Granskningsbilder i ${r.dir}`,
    `Översikt: ${r.overview}`,
    "",
    "Titta på varje bild och kontrollera att den visar det repliken påstår:",
  ];
  for (const s of r.steps) {
    lines.push("", `Steg ${s.index}${s.say ? `: "${s.say}"` : ""}`);
    if (s.actions?.length) lines.push(`  Handlingar: ${s.actions.join(" · ")}`);
    for (const c of s.checks) lines.push(`  ${c}`);
    for (const i of s.images) lines.push(`  Bild (${i.label}, ${i.at} s): ${i.file}`);
  }
  if (r.evals.length) lines.push("", `OBS: eval användes i steg ${r.evals.map((e) => e.step).join(", ")} – ändrar sidan osynligt.`);
  lines.push("", `När du är klar: ${r.cleanup}`);
  process.stdout.write(lines.join("\n") + "\n");
}

async function cmdExplore(target: string | undefined, json: boolean) {
  if (!target) fail(1, "Ange en URL eller ett manus: agent-video explore http://localhost:5173", json);
  let r;
  try {
    r = await explore(target, log);
  } catch (err) {
    fail(2, (err as Error).message, json);
  }
  if (json) {
    process.stdout.write(JSON.stringify({ ok: true, ...r }) + "\n");
    return;
  }
  const lines = [`${r.title} – ${r.url}`, `Skärmbild: ${r.screenshot}`, ""];
  if (r.headings.length) lines.push("Rubriker:", ...r.headings.map((h) => `  ${h}`), "");
  lines.push(`Interaktiva element (${r.elements.length}):`);
  for (const e of r.elements) lines.push(`  ${e.selector}${e.alternatives.length ? `   (även: ${e.alternatives.join(", ")})` : ""}`);
  lines.push("", `Städa skärmbilden: ${r.cleanup}`);
  process.stdout.write(lines.join("\n") + "\n");
}

async function cmdClean(target: string | undefined, values: Record<string, unknown>) {
  const json = !!values.json;
  let removed: string[];
  if (values.all) removed = (await cleanAll({ ttsCache: !!values["tts-cache"] })).removed;
  else if (target) removed = (await cleanVideo(target, { outputs: !!values.outputs })).removed;
  else fail(1, "Ange en video (agent-video clean video.mp4) eller --all.", json);
  if (json) process.stdout.write(JSON.stringify({ ok: true, removed }) + "\n");
  else process.stdout.write(removed.length ? `Tog bort:\n${removed.map((r) => `  ${r}`).join("\n")}\n` : "Inget att ta bort.\n");
}

async function cmdLogin(url: string | undefined, values: Record<string, unknown>) {
  if (!url) fail(1, "Ange inloggningssidans URL: agent-video login http://localhost:5173/login -o auth.json", false);
  const out = path.resolve((values.out as string) ?? "auth.json");
  const browser = await chromium.launch({ headless: false }).catch(() => chromium.launch({ headless: false, channel: "msedge" }));
  const ctx = await browser.newContext({ viewport: null });
  const page = await ctx.newPage();
  await page.goto(url);
  process.stderr.write("Logga in i webbläsarfönstret och STÄNG sedan fönstret för att spara sessionen.\n");
  await new Promise<void>((resolve) => {
    page.on("close", () => resolve());
    browser.on("disconnected", () => resolve());
  });
  try {
    await ctx.storageState({ path: out });
  } catch {
    fail(2, "Webbläsaren stängdes innan sessionen kunde sparas – stäng fliken, inte hela programmet.", false);
  }
  await browser.close().catch(() => {});
  process.stdout.write(`Sparade sessionen i ${out}\nAnvänd i manuset:  browser: { storageState: ${path.basename(out)} }\nOBS: filen innehåller inloggningsuppgifter – checka inte in den.\n`);
}

async function cmdValidate(file: string | undefined, json: boolean) {
  if (!file) fail(1, "Ange en manusfil.", json);
  try {
    const s = await loadScriptFile(file);
    const words = s.steps.reduce((n, st) => n + (st.say?.split(/\s+/).filter(Boolean).length ?? 0), 0);
    const est = s.steps.reduce((t, st) => t + (st.say ? Math.max(1, st.say.length / 14) : 1.5) + 0.8, 1.6);
    const msg = { ok: true, steps: s.steps.length, words, estimatedSeconds: Math.round(est) };
    if (json) process.stdout.write(JSON.stringify(msg) + "\n");
    else process.stdout.write(`Manuset är giltigt: ${msg.steps} steg, ${words} ord, ca ${msg.estimatedSeconds} s.\n`);
  } catch (err) {
    if (err instanceof ScriptError) fail(1, err.message, json, { issues: err.issues });
    throw err;
  }
}

async function browserStatus(): Promise<{ chromium: boolean; path: string | null }> {
  try {
    const p = chromium.executablePath();
    return { chromium: existsSync(p), path: p };
  } catch {
    return { chromium: false, path: null };
  }
}

async function cmdDoctor(json: boolean, voice: string) {
  let ffmpegVersion: string | null = null;
  try {
    const r = await run(ffmpegPath(), ["-version"]);
    ffmpegVersion = r.stdout.split("\n")[0];
  } catch {
    ffmpegVersion = null;
  }
  const browser = await browserStatus();
  const piper = piperStatus(voice);
  const chatterbox = chatterboxStatus().pythonReady ? await chatterboxGpuStatus() : { installed: false, cuda: false, gpu: null };
  const report = {
    ok: !!ffmpegVersion && (browser.chromium || process.platform === "win32") && piper.pythonReady && piper.modelReady,
    platform: `${process.platform} ${process.arch}`,
    node: process.version,
    dataDir: dataDir(),
    ffmpeg: { ok: !!ffmpegVersion, path: ffmpegPath(), version: ffmpegVersion },
    browser: {
      ok: browser.chromium,
      chromium: browser.path,
      note: browser.chromium ? undefined : process.platform === "win32" ? "Faller tillbaka på Microsoft Edge." : "Kör `agent-video setup`.",
    },
    tts: {
      piper: { ok: piper.pythonReady && piper.modelReady, python: piper.python, voice, model: piper.model, modelReady: piper.modelReady },
      azure: { ok: !!process.env.AZURE_SPEECH_KEY && !!azureEndpoint(), configured: !!process.env.AZURE_SPEECH_KEY },
      windows: { ok: process.platform === "win32" },
      chatterbox: { ok: chatterbox.installed, cuda: chatterbox.cuda, gpu: chatterbox.gpu },
    },
  };
  if (json) process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  else {
    const mark = (b: boolean) => (b ? "[OK]    " : "[SAKNAS]");
    process.stdout.write(
      [
        `Plattform:   ${report.platform}, Node ${report.node}`,
        `Datakatalog: ${report.dataDir}`,
        `${mark(report.ffmpeg.ok)} ffmpeg   ${report.ffmpeg.version ?? ""}`,
        `${mark(report.browser.ok)} Chromium ${report.browser.note ?? ""}`,
        `${mark(report.tts.piper.ok)} Piper    röst ${voice}${report.tts.piper.ok ? "" : " – kör `agent-video setup`"}`,
        `${mark(report.tts.azure.ok)} Azure    (valfritt, kräver AZURE_SPEECH_KEY + AZURE_SPEECH_REGION)`,
        `${mark(report.tts.windows.ok)} Windows-röster (valfritt, endast Windows)`,
        `${mark(report.tts.chatterbox.ok)} Chatterbox (valfritt, röstkloning)${
          !chatterbox.installed
            ? " – kör `agent-video setup --provider chatterbox`"
            : chatterbox.cuda
              ? ` – grafikkort: ${chatterbox.gpu}`
              : " – inget grafikkort hittades, körs på processorn (långsamt)"
        }`,
      ].join("\n") + "\n",
    );
  }
}

async function cmdSetup(provider: string, voice: string | undefined, skipBrowser: boolean) {
  const browser = await browserStatus();
  if (!skipBrowser && !browser.chromium) {
    log("Installerar Chromium för Playwright…");
    const cli = path.join(path.dirname(require.resolve("playwright/package.json")), "cli.js");
    await run(process.execPath, [cli, "install", "chromium"]).catch((err) => {
      if (process.platform === "win32") log(`Kunde inte installera Chromium (${(err as Error).message.split("\n")[0]}). Microsoft Edge används istället.`);
      else throw err;
    });
  }
  if (provider === "chatterbox") await setupChatterbox(log);
  else if (provider === "piper") await setupPiper(voice ?? DEFAULT_PIPER_VOICE, log);
  else throw new TtsSetupError(`setup kan installera "piper" eller "chatterbox", inte "${provider}".`);
  log("Testar rösten…");
  const narrator = new Narrator(
    resolveVoiceOptions({ provider, voice: voice ?? (provider === "piper" ? DEFAULT_PIPER_VOICE : undefined) }),
    await tmp(),
    log,
  );
  const n = await narrator.narrate("Hej! Rösten fungerar.");
  await narrator.close();
  log(`Klart. Testrepliken blev ${n.duration.toFixed(1)} s lång. Kör \`agent-video doctor\` för status.`);
}

async function tmp(): Promise<string> {
  const d = path.join(dataDir(), "tmp");
  await mkdir(d, { recursive: true });
  return d;
}

async function cmdVoices(provider: string | undefined, json: boolean) {
  const all: Record<string, unknown> = {};
  if (!provider || provider === "piper")
    all.piper = PIPER_SWEDISH_VOICES.map((v) => ({ ...v, installed: piperStatus(v.id).modelReady }));
  if (!provider || provider === "azure") all.azure = AZURE_SWEDISH_VOICES;
  if (!provider || provider === "windows") all.windows = await listWindowsVoices();
  if (!provider || provider === "chatterbox")
    all.chatterbox = [
      {
        id: "<ljudfil>",
        language: "sv-SE",
        description: "Klonar rösten i ett eget klipp på 5–15 s (voice: min-röst.wav)",
        installed: chatterboxStatus().pythonReady,
      },
    ];
  if (json) process.stdout.write(JSON.stringify(all, null, 2) + "\n");
  else
    for (const [p, list] of Object.entries(all)) {
      process.stdout.write(`${p}:\n`);
      for (const v of list as { id: string; language: string; description?: string; installed?: boolean }[])
        process.stdout.write(`  ${v.id.padEnd(26)} ${v.language.padEnd(7)} ${v.description ?? ""}${v.installed ? " (installerad)" : ""}\n`);
      if (!(list as unknown[]).length) process.stdout.write("  (inga)\n");
    }
}

async function cmdSay(text: string | undefined, values: Record<string, unknown>) {
  if (!text) fail(1, 'Ange text: agent-video say "Hej världen" -o hej.wav', false);
  const opts = resolveVoiceOptions({
    provider: values.provider as never,
    voice: values.voice as string | undefined,
    speed: values.speed ? Number(values.speed) : undefined,
  });
  const narrator = new Narrator(opts, await tmp(), log);
  try {
    const n = await narrator.narrate(text);
    const out = path.resolve((values.out as string) ?? "say.wav");
    const samples = mix(
      n.cues.flatMap((c) => (c.pcm ? [{ pcm: c.pcm, at: c.offset }] : [])),
      n.duration + 0.2,
    );
    if (/\.wav$/i.test(out)) await writeWav(out, samples);
    else {
      const tmpWav = path.join(await tmp(), "say.wav");
      await writeWav(tmpWav, samples);
      await ffmpeg(["-i", tmpWav, out]);
    }
    process.stdout.write(`${out} (${n.duration.toFixed(1)} s)\n`);
  } catch (err) {
    if (err instanceof TtsSetupError) fail(3, err.message, false);
    throw err;
  } finally {
    await narrator.close();
  }
}

export async function main(argv = process.argv.slice(2)) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      out: { type: "string", short: "o" },
      json: { type: "boolean" },
      headed: { type: "boolean" },
      preview: { type: "boolean" },
      detail: { type: "boolean" },
      all: { type: "boolean" },
      outputs: { type: "boolean" },
      "tts-cache": { type: "boolean" },
      "keep-temp": { type: "boolean" },
      quiet: { type: "boolean", short: "q" },
      voice: { type: "string" },
      provider: { type: "string" },
      speed: { type: "string" },
      "skip-browser": { type: "boolean" },
      force: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  const [cmd, arg] = positionals;
  if (values.quiet) setQuiet(true);
  if (values.version) {
    process.stdout.write(require(path.join(pkgRoot, "package.json")).version + "\n");
    return;
  }
  if (values.help || !cmd) {
    process.stdout.write(HELP + "\n");
    return;
  }
  switch (cmd) {
    case "render":
      return cmdRender(arg, values);
    case "validate":
      return cmdValidate(arg, !!values.json);
    case "inspect":
      return cmdInspect(arg, values);
    case "explore":
      return cmdExplore(arg, !!values.json);
    case "clean":
      return cmdClean(arg, values);
    case "login":
      return cmdLogin(arg, values);
    case "init": {
      const file = path.resolve(arg ?? "manus.yaml");
      if (existsSync(file) && !values.force) fail(1, `${file} finns redan (använd --force för att skriva över).`, false);
      await writeFile(file, EXAMPLE, "utf8");
      process.stdout.write(`Skrev ${file}\n`);
      return;
    }
    case "setup":
      try {
        return await cmdSetup((values.provider as VoiceOptions["provider"]) ?? "piper", values.voice, !!values["skip-browser"]);
      } catch (err) {
        fail(3, (err as Error).message, false);
      }
    case "doctor":
      return cmdDoctor(!!values.json, values.voice ?? DEFAULT_PIPER_VOICE);
    case "voices":
      return cmdVoices(values.provider, !!values.json);
    case "say":
      return cmdSay(arg, values);
    case "schema":
      process.stdout.write(JSON.stringify(scriptJsonSchema(), null, 2) + "\n");
      return;
    default:
      fail(1, `Okänt kommando "${cmd}". Kör agent-video --help.`, false);
  }
}
