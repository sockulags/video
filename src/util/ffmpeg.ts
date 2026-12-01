import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { run, type RunResult } from "./proc.js";

const require = createRequire(import.meta.url);

let cached: string | undefined;

/** Hittar ffmpeg: FFMPEG_PATH › ffmpeg-static (följer med paketet) › PATH. */
export function ffmpegPath(): string {
  if (cached) return cached;
  const fromEnv = process.env.FFMPEG_PATH;
  if (fromEnv && existsSync(fromEnv)) return (cached = fromEnv);
  try {
    const p = require("ffmpeg-static") as string | null;
    if (p && existsSync(p)) return (cached = p);
  } catch {
    /* inte installerat */
  }
  return (cached = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
}

export function ffmpeg(args: string[], opts: { cwd?: string } = {}): Promise<RunResult> {
  return run(ffmpegPath(), ["-hide_banner", "-loglevel", "error", "-y", ...args], { cwd: opts.cwd });
}
