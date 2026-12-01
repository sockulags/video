import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { piperVenvDir, venvPython, voicesDir } from "../util/paths.js";
import { run } from "../util/proc.js";
import type { Logger } from "../util/log.js";
import { TtsSetupError, type TtsEngine, type VoiceInfo, type VoiceOptions } from "./types.js";

export const DEFAULT_PIPER_VOICE = "sv_SE-alma-medium";

/** Svenska Piper-röster (rhasspy/piper-voices på Hugging Face). */
export const PIPER_SWEDISH_VOICES: VoiceInfo[] = [
  { id: "sv_SE-alma-medium", language: "sv-SE", description: "Kvinnlig röst (standard) – licens CC BY 4.0" },
  { id: "sv_SE-nst-medium", language: "sv-SE", description: "Manlig röst – licens CC0" },
  { id: "sv_SE-lisa-medium", language: "sv-SE", description: "Kvinnlig röst – licens ej angiven i modellkortet" },
];

const workerScript = () => path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "piper_worker.py");

export function piperModelPath(voice: string): string {
  return path.join(voicesDir(), `${voice}.onnx`);
}

function resolvePython(): string | undefined {
  const fromEnv = process.env.AGENT_VIDEO_PIPER_PYTHON;
  if (fromEnv) return fromEnv;
  const py = venvPython(piperVenvDir());
  return existsSync(py) ? py : undefined;
}

export function piperStatus(voice = DEFAULT_PIPER_VOICE) {
  const python = resolvePython();
  const model = piperModelPath(voice);
  return { python: python ?? null, pythonReady: !!python, model, modelReady: existsSync(model) && existsSync(`${model}.json`) };
}

/** Hittar en systempython (≥3.9) att bygga Piper-miljön med. */
async function findSystemPython(): Promise<{ cmd: string; args: string[] }> {
  const candidates: { cmd: string; args: string[] }[] =
    process.platform === "win32"
      ? [
          { cmd: "py", args: ["-3"] },
          { cmd: "python", args: [] },
          { cmd: "python3", args: [] },
        ]
      : [
          { cmd: "python3", args: [] },
          { cmd: "python", args: [] },
        ];
  for (const c of candidates) {
    try {
      const r = await run(c.cmd, [...c.args, "-c", "import sys; print(sys.version_info >= (3, 9))"], { check: false });
      if (r.code === 0 && r.stdout.trim() === "True") return c;
    } catch {
      /* prova nästa */
    }
  }
  throw new TtsSetupError(
    "Hittade ingen Python 3.9+ för att installera Piper. Installera Python (t.ex. `winget install Python.Python.3.12`) och kör `agent-video setup` igen, eller använd voice.provider \"windows\" eller \"azure\".",
  );
}

/** Skapar en isolerad Python-miljö med piper-tts och laddar ner rösten från Hugging Face. */
export async function setupPiper(voice: string, log: Logger): Promise<void> {
  let python = resolvePython();
  if (!python) {
    const sys = await findSystemPython();
    const venv = piperVenvDir();
    log(`Skapar Python-miljö för Piper i ${venv}`);
    await mkdir(path.dirname(venv), { recursive: true });
    await run(sys.cmd, [...sys.args, "-m", "venv", venv]);
    python = venvPython(venv);
  }
  const check = await run(python, ["-c", "import piper"], { check: false });
  if (check.code !== 0) {
    log("Installerar piper-tts (pip)…");
    await run(python, ["-m", "pip", "install", "--disable-pip-version-check", "--upgrade", "piper-tts"]);
  }
  const model = piperModelPath(voice);
  if (!existsSync(model) || !existsSync(`${model}.json`)) {
    log(`Laddar ner rösten ${voice} från Hugging Face…`);
    await mkdir(voicesDir(), { recursive: true });
    await run(python, ["-m", "piper.download_voices", "--download-dir", voicesDir(), voice]);
  }
  if (!existsSync(model)) throw new TtsSetupError(`Rösten ${voice} kunde inte laddas ner till ${model}.`);
}

interface Pending {
  resolve: () => void;
  reject: (e: Error) => void;
}

export class PiperEngine implements TtsEngine {
  readonly name = "piper";
  private proc?: ChildProcessWithoutNullStreams;
  private ready?: Promise<void>;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private stderr = "";

  constructor(private readonly opts: VoiceOptions) {}

  cacheKey(): string {
    return `piper|${this.opts.voice}|${this.opts.speed}|${this.opts.volume}`;
  }

  private start(): Promise<void> {
    if (this.ready) return this.ready;
    const status = piperStatus(this.opts.voice);
    if (!status.python || !status.modelReady) {
      return Promise.reject(
        new TtsSetupError(
          `Piper är inte installerat${status.modelReady ? "" : ` (rösten ${this.opts.voice} saknas)`}. Kör \`agent-video setup --voice ${this.opts.voice}\` en gång.`,
        ),
      );
    }
    const proc = spawn(status.python, ["-u", workerScript(), status.model], {
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" },
    });
    this.proc = proc;
    proc.stderr.on("data", (d: Buffer) => {
      this.stderr = (this.stderr + d.toString("utf8")).slice(-4000);
    });
    this.ready = new Promise<void>((resolve, reject) => {
      const rl = createInterface({ input: proc.stdout });
      let started = false;
      rl.on("line", (line) => {
        let msg: { id: number; ok: boolean; ready?: boolean; error?: string };
        try {
          msg = JSON.parse(line);
        } catch {
          return;
        }
        if (!started) {
          started = true;
          if (msg.ok && msg.ready) resolve();
          else reject(new TtsSetupError(`Piper kunde inte starta: ${msg.error ?? line}`));
          return;
        }
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.ok) p.resolve();
        else p.reject(new Error(`Piper-fel: ${msg.error}`));
      });
      proc.on("error", (e) => reject(new TtsSetupError(`Kunde inte starta Piper: ${e.message}`)));
      proc.on("exit", (code) => {
        const err = new Error(`Piper avslutades oväntat (kod ${code}). ${this.stderr.trim().split("\n").slice(-5).join("\n")}`);
        if (!started) reject(err);
        for (const p of this.pending.values()) p.reject(err);
        this.pending.clear();
      });
    });
    return this.ready;
  }

  async synthesize(text: string, outFile: string): Promise<void> {
    await this.start();
    const id = this.nextId++;
    const job = { id, text, out: path.resolve(outFile), length_scale: 1 / this.opts.speed, volume: this.opts.volume };
    await new Promise<void>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc!.stdin.write(JSON.stringify(job) + "\n");
    });
  }

  async close(): Promise<void> {
    if (!this.proc) return;
    const proc = this.proc;
    this.proc = undefined;
    proc.stdin.end();
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        proc.kill();
        resolve();
      }, 3000);
      proc.on("exit", () => {
        clearTimeout(t);
        resolve();
      });
    });
  }
}
