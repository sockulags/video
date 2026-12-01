import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { RenderResult } from "./render.js";
import { concatList } from "./render/subtitles.js";
import { inspectDirFor, purgeStale } from "./util/cleanup.js";
import { ffmpeg } from "./util/ffmpeg.js";

export interface InspectStep {
  index: number;
  say?: string;
  actions?: string[];
  checks: string[];
  /** Bild(er) ur den färdiga videon för steget. */
  images: { at: number; file: string; label: string }[];
}

export interface InspectResult {
  video: string;
  dir: string;
  overview: string;
  gif?: string;
  steps: InspectStep[];
  evals: { step: number; code: string }[];
  cleanup: string;
}

/**
 * Tar ut bilder ur den FÄRDIGA videon (med kamera och undertexter, precis som
 * tittaren ser den) så att en agent kan granska att varje steg visar det
 * repliken påstår. Bilderna läggs i en temp-katalog som städas med
 * `agent-video clean` (och automatiskt efter 24 h).
 */
export async function inspect(videoOrReport: string, opts: { detail?: boolean; width?: number } = {}): Promise<InspectResult> {
  await purgeStale().catch(() => {});
  const abs = path.resolve(videoOrReport);
  const stem = abs.replace(/\.(mp4|json|gif)$/i, "");
  const reportFile = `${stem}.json`;
  if (!existsSync(reportFile)) throw new Error(`Hittade ingen rapport ${reportFile}. Ange videon som skapades av agent-video render.`);
  const report = JSON.parse(await readFile(reportFile, "utf8")) as RenderResult;
  if (!existsSync(report.video)) throw new Error(`Videon ${report.video} finns inte.`);

  const dir = inspectDirFor(stem);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const width = opts.width ?? 960;

  const grab = async (at: number, file: string) => {
    const t = Math.max(0, Math.min(report.duration - 0.05, at));
    await ffmpeg(["-ss", t.toFixed(3), "-i", report.video, "-frames:v", "1", "-vf", `scale=${width}:-2:flags=lanczos`, "-q:v", "4", file]);
  };

  const steps: InspectStep[] = [];
  for (const s of report.steps) {
    const images: InspectStep["images"] = [];
    const endAt = Math.max(s.start + 0.1, s.end - 0.12);
    if (opts.detail && s.actions?.length) {
      const span = endAt - s.start;
      for (const [frac, label] of [
        [0.25, "början"],
        [0.6, "mitten"],
      ] as const) {
        const at = s.start + span * frac;
        const file = path.join(dir, `steg${String(s.index).padStart(2, "0")}-${label}.jpg`);
        await grab(at, file);
        images.push({ at: +at.toFixed(2), file, label });
      }
    }
    const file = path.join(dir, `steg${String(s.index).padStart(2, "0")}-slut.jpg`);
    await grab(endAt, file);
    images.push({ at: +endAt.toFixed(2), file, label: "slut" });
    // Visa varje kontroll när verifieringsbrickan syns.
    for (const [ci, c] of report.checks.filter((c) => c.step === s.index).entries()) {
      const cf = path.join(dir, `steg${String(s.index).padStart(2, "0")}-kontroll${ci + 1}.jpg`);
      await grab(c.t + 0.6, cf);
      images.push({ at: +(c.t + 0.6).toFixed(2), file: cf, label: `kontroll: ${c.description}` });
    }
    steps.push({
      index: s.index,
      say: s.say,
      actions: s.actions,
      checks: report.checks.filter((c) => c.step === s.index).map((c) => `✓ ${c.description}`),
      images,
    });
  }

  // Översiktsbild: slutbilden från varje steg i ett rutnät.
  const overview = path.join(dir, "oversikt.jpg");
  const ends = steps.map((s) => s.images.find((i) => i.label === "slut")!.file);
  const list = path.join(dir, "oversikt.txt");
  await writeFile(list, concatList(ends.map((f) => ({ file: f, duration: 1 }))));
  const cols = Math.min(4, ends.length);
  const rows = Math.ceil(ends.length / cols);
  await ffmpeg(["-f", "concat", "-safe", "0", "-i", list, "-vf", `scale=480:-2,tile=${cols}x${rows}:padding=6:color=white`, "-frames:v", "1", "-q:v", "4", overview]);
  await rm(list, { force: true });

  return {
    video: report.video,
    dir,
    overview,
    gif: report.gif,
    steps,
    evals: report.evals ?? [],
    cleanup: `agent-video clean "${report.video}"`,
  };
}
