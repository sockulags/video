import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ttsCacheDir } from "./paths.js";

/**
 * Allt tillfälligt hamnar i systemets temp-katalog under kända namn, så att
 * det kan städas – både uttryckligen (`agent-video clean`) och automatiskt.
 */
export const inspectRoot = () => path.join(os.tmpdir(), "agent-video-inspect");

/** Granskningsbilder för en viss video (samma video ⇒ samma katalog, som skrivs över). */
export function inspectDirFor(key: string): string {
  const id = createHash("sha256").update(path.resolve(key)).digest("hex").slice(0, 12);
  return path.join(inspectRoot(), id);
}

const HOUR = 3600_000;

async function removeOlderThan(dir: string, ms: number, filter: (name: string) => boolean): Promise<number> {
  if (!existsSync(dir)) return 0;
  let removed = 0;
  for (const name of await readdir(dir)) {
    if (!filter(name)) continue;
    const p = path.join(dir, name);
    try {
      const s = await stat(p);
      if (Date.now() - s.mtimeMs > ms) {
        await rm(p, { recursive: true, force: true });
        removed++;
      }
    } catch {
      /* redan borta */
    }
  }
  return removed;
}

export interface PurgeOptions {
  /** Arbetskataloger från avbrutna renderingar (standard 6 h). */
  workMaxAgeHours?: number;
  /** Granskningsbilder som glömts kvar (standard 24 h). */
  inspectMaxAgeHours?: number;
  /** TTS-cachens maxstorlek i MB (standard 500) och maxålder i dagar (standard 30). */
  ttsCacheMaxMB?: number;
  ttsCacheMaxAgeDays?: number;
}

/** Automatisk städning – körs i början av varje render/inspect. Rör bara våra egna filer. */
export async function purgeStale(o: PurgeOptions = {}): Promise<{ work: number; inspect: number; tts: number }> {
  const tmp = os.tmpdir();
  const work = await removeOlderThan(tmp, (o.workMaxAgeHours ?? 6) * HOUR, (n) => /^agent-video-(?!inspect$)[A-Za-z0-9]{6}$/.test(n));
  const inspect = await removeOlderThan(inspectRoot(), (o.inspectMaxAgeHours ?? 24) * HOUR, () => true);
  const tts = await pruneTtsCache(o.ttsCacheMaxMB ?? 500, o.ttsCacheMaxAgeDays ?? 30);
  return { work, inspect, tts };
}

/** Tar bort cachade röstklipp som inte använts på länge, och de äldsta om cachen blivit för stor. */
export async function pruneTtsCache(maxMB: number, maxAgeDays: number): Promise<number> {
  const dir = ttsCacheDir();
  if (!existsSync(dir)) return 0;
  const files: { p: string; size: number; mtime: number }[] = [];
  for (const name of await readdir(dir)) {
    const p = path.join(dir, name);
    try {
      const s = await stat(p);
      if (s.isFile()) files.push({ p, size: s.size, mtime: s.mtimeMs });
    } catch {
      /* ignorera */
    }
  }
  files.sort((a, b) => a.mtime - b.mtime);
  let total = files.reduce((n, f) => n + f.size, 0);
  let removed = 0;
  for (const f of files) {
    const tooOld = Date.now() - f.mtime > maxAgeDays * 24 * HOUR;
    if (!tooOld && total <= maxMB * 1024 * 1024) continue;
    await rm(f.p, { force: true });
    total -= f.size;
    removed++;
  }
  return removed;
}

/** Filer som hör till en renderad video (sökvägar utan .mp4). */
export function outputsFor(stem: string): string[] {
  return [".mp4", ".gif", ".srt", ".vtt", ".jpg", ".json"].map((e) => stem + e);
}

export interface CleanResult {
  removed: string[];
}

/**
 * Städar efter en video: granskningsbilder och felskärmbilder. Med `outputs`
 * tas även själva videofilerna bort (t.ex. efter en --preview-körning).
 */
export async function cleanVideo(videoOrReport: string, opts: { outputs?: boolean } = {}): Promise<CleanResult> {
  const abs = path.resolve(videoOrReport);
  const stem = abs.replace(/\.(mp4|json|gif)$/i, "");
  const removed: string[] = [];
  const del = async (p: string) => {
    if (existsSync(p)) {
      await rm(p, { recursive: true, force: true });
      removed.push(p);
    }
  };
  await del(inspectDirFor(stem));
  const dir = path.dirname(stem);
  const base = path.basename(stem);
  if (existsSync(dir)) {
    for (const name of await readdir(dir)) {
      if (name.startsWith(`${base}.fel-steg`) && name.endsWith(".png")) await del(path.join(dir, name));
    }
  }
  if (opts.outputs) for (const p of outputsFor(stem)) await del(p);
  return { removed };
}

/** Tar bort alla tillfälliga filer: granskningsbilder, kvarglömda arbetskataloger och (valfritt) röstcachen. */
export async function cleanAll(opts: { ttsCache?: boolean } = {}): Promise<CleanResult> {
  const removed: string[] = [];
  if (existsSync(inspectRoot())) {
    await rm(inspectRoot(), { recursive: true, force: true });
    removed.push(inspectRoot());
  }
  const tmp = os.tmpdir();
  for (const name of await readdir(tmp)) {
    if (/^agent-video-(?!inspect$)[A-Za-z0-9]{6}$/.test(name)) {
      await rm(path.join(tmp, name), { recursive: true, force: true });
      removed.push(path.join(tmp, name));
    }
  }
  if (opts.ttsCache && existsSync(ttsCacheDir())) {
    await rm(ttsCacheDir(), { recursive: true, force: true });
    removed.push(ttsCacheDir());
  }
  return { removed };
}
