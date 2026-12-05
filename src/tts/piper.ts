import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { piperVenvDir, venvPython, voicesDir } from "../util/paths.js";
import { run } from "../util/proc.js";
import type { Logger } from "../util/log.js";
import { findSystemPython, pythonInRange, pythonVersion, type SystemPython } from "./python.js";
import { TtsSetupError, type TtsEngine, type VoiceInfo, type VoiceOptions } from "./types.js";
import { LineWorker } from "./worker.js";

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

/**
 * Pythonversioner som Pipers beroenden (onnxruntime) har färdiga paket för.
 * Den senaste Pythonversionen saknar ofta paket i flera månader, så vi väljer
 * hellre en beprövad version än den nyaste.
 */
export const PIPER_PYTHON_MIN: [number, number] = [3, 9];
export const PIPER_PYTHON_MAX: [number, number] = [3, 14];
const PREFERRED_MINORS = [12, 13, 11, 14, 10, 9];

function supported(version: string): boolean {
  return pythonInRange(version, PIPER_PYTHON_MIN[1], PIPER_PYTHON_MAX[1]);
}

/** Hittar en systempython i det intervall som Piper stöder (helst 3.12). */
function findPiperPython(): Promise<SystemPython> {
  return findSystemPython(PIPER_PYTHON_MIN[1], PIPER_PYTHON_MAX[1], PREFERRED_MINORS, (found) => {
    const range = `${PIPER_PYTHON_MIN.join(".")}–${PIPER_PYTHON_MAX.join(".")}`;
    return new TtsSetupError(
      found.length
        ? `Piper behöver Python ${range}, men hittade bara ${found.join(", ")}. Installera Python 3.12 (t.ex. \`winget install Python.Python.3.12\`) – den kan ligga bredvid din nuvarande – och kör \`agent-video setup\` igen. Eller använd voice.provider "windows" eller "azure".`
        : `Hittade ingen Python ${range} för att installera Piper. Installera Python 3.12 (t.ex. \`winget install Python.Python.3.12\`) och kör \`agent-video setup\` igen, eller använd voice.provider "windows" eller "azure".`,
    );
  });
}

/** Skapar en isolerad Python-miljö med piper-tts och laddar ner rösten från Hugging Face. */
export async function setupPiper(voice: string, log: Logger): Promise<void> {
  let python = resolvePython();
  const venv = piperVenvDir();
  // En miljö från ett tidigare försök med en Python som inte stöds byggs om.
  if (python && !process.env.AGENT_VIDEO_PIPER_PYTHON) {
    const v = await pythonVersion(python, []);
    const ready = v && (await run(python, ["-c", "import piper"], { check: false })).code === 0;
    if (!ready && (!v || !supported(v))) {
      log(`Python-miljön för Piper använder Python ${v ?? "?"} som inte stöds – bygger om den.`);
      await rm(venv, { recursive: true, force: true });
      python = undefined;
    }
  }
  if (!python) {
    const sys = await findPiperPython();
    log(`Skapar Python-miljö (Python ${sys.version}) för Piper i ${venv}`);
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

export class PiperEngine implements TtsEngine {
  readonly name = "piper";
  private worker?: LineWorker;

  constructor(private readonly opts: VoiceOptions) {}

  cacheKey(): string {
    return `piper|${this.opts.voice}|${this.opts.speed}|${this.opts.volume}`;
  }

  private start(): Promise<unknown> {
    if (this.worker) return this.worker.start();
    const status = piperStatus(this.opts.voice);
    if (!status.python || !status.modelReady) {
      return Promise.reject(
        new TtsSetupError(
          `Piper är inte installerat${status.modelReady ? "" : ` (rösten ${this.opts.voice} saknas)`}. Kör \`agent-video setup --voice ${this.opts.voice}\` en gång.`,
        ),
      );
    }
    this.worker = new LineWorker("Piper", status.python, ["-u", workerScript(), status.model]);
    return this.worker.start();
  }

  async synthesize(text: string, outFile: string): Promise<void> {
    await this.start();
    await this.worker!.request({ text, out: path.resolve(outFile), length_scale: 1 / this.opts.speed, volume: this.opts.volume });
  }

  async close(): Promise<void> {
    await this.worker?.close();
    this.worker = undefined;
  }
}
