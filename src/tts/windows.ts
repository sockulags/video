import { writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "../util/proc.js";
import { TtsSetupError, type TtsEngine, type VoiceInfo, type VoiceOptions } from "./types.js";

const psScript = () => path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "windows_tts.ps1");

function powershellArgs(extra: string[]): string[] {
  return ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", psScript(), ...extra];
}

/** Windows inbyggda röster (OneCore/SAPI) via Windows PowerShell. Fungerar bara på Windows. */
export class WindowsEngine implements TtsEngine {
  readonly name = "windows";
  constructor(private readonly opts: VoiceOptions) {}

  cacheKey(): string {
    return `windows|${this.opts.voice}|${this.opts.language}|${this.opts.speed}`;
  }

  async synthesize(text: string, outFile: string): Promise<void> {
    if (process.platform !== "win32") throw new TtsSetupError('voice.provider "windows" fungerar bara på Windows.');
    const textFile = `${outFile}.txt`;
    await writeFile(textFile, text, "utf8");
    try {
      const res = await run(
        "powershell.exe",
        powershellArgs([
          "-Mode", "speak",
          "-TextFile", textFile,
          "-OutFile", path.resolve(outFile),
          "-Language", this.opts.language,
          "-Voice", this.opts.voice,
          "-Rate", String(this.opts.speed),
        ]),
        { check: false },
      );
      if (res.code === 3)
        throw new TtsSetupError(
          `Ingen installerad Windows-röst för ${this.opts.language}${this.opts.voice ? ` som matchar "${this.opts.voice}"` : ""}. ` +
            "Installera svenska under Inställningar › Tid och språk › Språk och region (med Text till tal), eller använd voice.provider \"piper\".",
        );
      if (res.code !== 0) throw new Error(`Windows-TTS misslyckades: ${(res.stderr || res.stdout).trim().slice(-500)}`);
    } finally {
      await rm(textFile, { force: true });
    }
  }

  async close(): Promise<void> {}
}

export async function listWindowsVoices(): Promise<VoiceInfo[]> {
  if (process.platform !== "win32") return [];
  const res = await run("powershell.exe", powershellArgs(["-Mode", "list"]), { check: false });
  if (res.code !== 0) return [];
  try {
    const arr = JSON.parse(res.stdout.trim()) as { id: string; language: string; engine: string; gender: string }[];
    return arr.map((v) => ({ id: v.id, language: v.language, description: `${v.engine}, ${v.gender}`, installed: true }));
  } catch {
    return [];
  }
}
