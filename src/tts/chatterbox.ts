import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ffmpeg } from "../util/ffmpeg.js";
import { isQuiet, type Logger } from "../util/log.js";
import { chatterboxVenvDir, dataDir, huggingFaceDir, venvPython } from "../util/paths.js";
import { run } from "../util/proc.js";
import { findSystemPython, pythonInRange, pythonVersion } from "./python.js";
import { TtsSetupError, type TtsEngine, type VoiceOptions } from "./types.js";
import { LineWorker } from "./worker.js";

/**
 * Chatterbox Multilingual (Resemble AI, MIT-licens): klonar en röst från ett kort referensklipp.
 * Versionen är låst – arbetsskriptet använder paketets API direkt.
 */
export const CHATTERBOX_PACKAGE = "chatterbox-tts==0.1.7";
const TORCH_PACKAGES = ["torch==2.6.0", "torchaudio==2.6.0"];
/** PyTorch-paket med CUDA 12.4 (fungerar med alla nyare NVIDIA-drivrutiner). */
const TORCH_CUDA_INDEX = "https://download.pytorch.org/whl/cu124";

/** chatterbox-tts kräver Python 3.10+, och torch 2.6 finns för 3.10–3.13. 3.11 är mest beprövad. */
export const CHATTERBOX_PYTHON_MIN = 10;
export const CHATTERBOX_PYTHON_MAX = 13;
const PREFERRED_MINORS = [11, 12, 10, 13];

/** Språk som Chatterbox Multilingual kan tala. */
export const CHATTERBOX_LANGUAGES = [
  "ar", "da", "de", "el", "en", "es", "fi", "fr", "he", "hi", "it", "ja",
  "ko", "ms", "nl", "no", "pl", "pt", "ru", "sv", "sw", "tr", "zh",
];

export const CHATTERBOX_DEFAULTS = { exaggeration: 0.5, cfgWeight: 0.5, temperature: 0.8, seed: 0 };

const workerScript = () => path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "chatterbox_worker.py");
const referenceDir = () => path.join(dataDir(), "chatterbox-voices");

/** "sv-SE" → "sv". */
export function chatterboxLanguage(language: string): string {
  const code = language.split(/[-_]/)[0].toLowerCase();
  // Norska skrivs ibland nb/nn.
  return code === "nb" || code === "nn" ? "no" : code;
}

function resolvePython(): string | undefined {
  const fromEnv = process.env.AGENT_VIDEO_CHATTERBOX_PYTHON;
  if (fromEnv) return fromEnv;
  const py = venvPython(chatterboxVenvDir());
  return existsSync(py) ? py : undefined;
}

export function chatterboxStatus() {
  const python = resolvePython();
  return { python: python ?? null, pythonReady: !!python };
}

/** Kollar i den installerade miljön om PyTorch ser grafikkortet. Tar några sekunder (importerar torch). */
export async function chatterboxGpuStatus(): Promise<{ installed: boolean; cuda: boolean; gpu: string | null }> {
  const python = resolvePython();
  if (!python) return { installed: false, cuda: false, gpu: null };
  const probe =
    "import json, torch, importlib.util as u\n" +
    "c = torch.cuda.is_available()\n" +
    "print(json.dumps({'installed': u.find_spec('chatterbox') is not None, 'cuda': c, 'gpu': torch.cuda.get_device_name(0) if c else None}))";
  const r = await run(python, ["-c", probe], { check: false }).catch(() => undefined);
  try {
    return JSON.parse(r?.stdout.trim().split("\n").pop() ?? "");
  } catch {
    return { installed: false, cuda: false, gpu: null };
  }
}

async function hasNvidiaGpu(): Promise<boolean> {
  if (process.platform === "darwin") return false;
  const r = await run("nvidia-smi", ["-L"], { check: false }).catch(() => undefined);
  return !!r && r.code === 0 && /GPU/i.test(r.stdout);
}

/** Kör pip och visar dess förlopp på stderr – nedladdningarna är stora och tar tid. */
function pip(python: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(python, ["-m", "pip", ...args, "--disable-pip-version-check"], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let tail = "";
    const onData = (d: Buffer) => {
      tail = (tail + d.toString("utf8")).slice(-3000);
      if (!isQuiet()) process.stderr.write(d);
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("error", (e) => reject(new Error(`Kunde inte starta pip: ${e.message}`)));
    child.on("close", (code) =>
      code === 0 ? resolve() : reject(new TtsSetupError(`pip misslyckades (kod ${code}):\n${tail.trim().split("\n").slice(-12).join("\n")}`)),
    );
  });
}

/**
 * Skapar en isolerad Python-miljö med PyTorch (CUDA om ett NVIDIA-kort finns) och chatterbox-tts,
 * och laddar ner modellen från Hugging Face (några GB, en gång).
 */
export async function setupChatterbox(log: Logger): Promise<void> {
  let python = resolvePython();
  const venv = chatterboxVenvDir();
  const installed = async (py: string) => (await run(py, ["-c", "import chatterbox.mtl_tts"], { check: false }).catch(() => undefined))?.code === 0;

  if (python && !process.env.AGENT_VIDEO_CHATTERBOX_PYTHON) {
    const v = await pythonVersion(python, []);
    if (!(await installed(python)) && (!v || !pythonInRange(v, CHATTERBOX_PYTHON_MIN, CHATTERBOX_PYTHON_MAX))) {
      log(`Python-miljön för Chatterbox använder Python ${v ?? "?"} som inte stöds – bygger om den.`);
      await rm(venv, { recursive: true, force: true });
      python = undefined;
    }
  }
  if (!python) {
    const sys = await findSystemPython(CHATTERBOX_PYTHON_MIN, CHATTERBOX_PYTHON_MAX, PREFERRED_MINORS, (found) => {
      const range = `3.${CHATTERBOX_PYTHON_MIN}–3.${CHATTERBOX_PYTHON_MAX}`;
      return new TtsSetupError(
        `Chatterbox behöver Python ${range}${found.length ? `, men hittade bara ${found.join(", ")}` : ""}. ` +
          "Installera Python 3.11 (t.ex. `winget install Python.Python.3.11`) – den kan ligga bredvid din nuvarande – och kör `agent-video setup --provider chatterbox` igen.",
      );
    });
    log(`Skapar Python-miljö (Python ${sys.version}) för Chatterbox i ${venv}`);
    await mkdir(path.dirname(venv), { recursive: true });
    await run(sys.cmd, [...sys.args, "-m", "venv", venv]);
    python = venvPython(venv);
  }

  const nvidia = await hasNvidiaGpu();
  if (!(await installed(python))) {
    await pip(python, ["install", "--upgrade", "pip"]);
    if (nvidia) {
      log("Hittade ett NVIDIA-grafikkort – installerar PyTorch med CUDA (≈ 2,5 GB, tar en stund)…");
      await pip(python, ["install", ...TORCH_PACKAGES, "--index-url", TORCH_CUDA_INDEX]);
    } else {
      log("Hittade inget NVIDIA-grafikkort – installerar PyTorch för processorn. Chatterbox blir då mycket långsam.");
    }
    log(`Installerar ${CHATTERBOX_PACKAGE} (pip)…`);
    await pip(python, ["install", CHATTERBOX_PACKAGE]);
  }

  const gpu = await chatterboxGpuStatus();
  if (!gpu.installed) throw new TtsSetupError("chatterbox-tts gick inte att importera efter installationen. Se pip-utskriften ovan.");
  if (gpu.cuda) log(`PyTorch ser grafikkortet: ${gpu.gpu}`);
  else if (nvidia)
    log(
      `Varning: PyTorch ser inte NVIDIA-kortet. Uppdatera drivrutinen, ta sedan bort ${venv} och kör \`agent-video setup --provider chatterbox\` igen.`,
    );

  log("Laddar ner Chatterbox-modellen från Hugging Face första gången (några GB)…");
  await new Promise<void>((resolve, reject) => {
    const child = spawn(python!, ["-u", workerScript(), "--download"], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: workerEnv(),
    });
    let tail = "";
    child.stdout.on("data", (d: Buffer) => (tail = (tail + d.toString("utf8")).slice(-3000)));
    child.stderr.on("data", (d: Buffer) => {
      tail = (tail + d.toString("utf8")).slice(-3000);
      if (!isQuiet()) process.stderr.write(d);
    });
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve() : reject(new TtsSetupError(`Modellen kunde inte laddas ner (kod ${code}):\n${tail.trim().split("\n").slice(-8).join("\n")}`)),
    );
  });
}

function workerEnv(): Record<string, string> {
  return { ...(process.env as Record<string, string>), HF_HOME: process.env.HF_HOME ?? huggingFaceDir(), PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" };
}

export class ChatterboxEngine implements TtsEngine {
  readonly name = "chatterbox";
  private worker?: LineWorker;
  private refHash?: string;
  private prepared?: Promise<string>;
  private readonly settings: Required<NonNullable<VoiceOptions["chatterbox"]>>;
  private readonly language: string;

  constructor(
    private readonly opts: VoiceOptions,
    private readonly log: Logger = () => {},
  ) {
    this.settings = { ...CHATTERBOX_DEFAULTS, ...stripUndefined(opts.chatterbox ?? {}) };
    this.language = chatterboxLanguage(opts.language);
  }

  /** Referensklippet som ska klonas, eller "" för modellens inbyggda röst. */
  get reference(): string {
    return this.opts.voice ? path.resolve(this.opts.voice) : "";
  }

  /** Innehållet i referensklippet (inte bara namnet) ingår, så att ett utbytt klipp ger nytt tal. */
  private referenceHash(): string {
    if (!this.reference) return "inbyggd";
    if (this.refHash) return this.refHash;
    if (!existsSync(this.reference) || !statSync(this.reference).isFile())
      throw new TtsSetupError(`Referensklippet för Chatterbox finns inte: ${this.reference}`);
    this.refHash = createHash("sha256").update(readFileSync(this.reference)).digest("hex").slice(0, 16);
    return this.refHash;
  }

  cacheKey(): string {
    const s = this.settings;
    return [
      "chatterbox",
      CHATTERBOX_PACKAGE,
      this.referenceHash(),
      this.language,
      s.exaggeration,
      s.cfgWeight,
      s.temperature,
      s.seed,
      this.opts.speed,
      this.opts.volume,
    ].join("|");
  }

  private async start(): Promise<void> {
    if (!CHATTERBOX_LANGUAGES.includes(this.language))
      throw new TtsSetupError(`Chatterbox kan inte tala "${this.opts.language}". Språk som stöds: ${CHATTERBOX_LANGUAGES.join(", ")}.`);
    if (this.worker) {
      await this.worker.start();
      return;
    }
    const status = chatterboxStatus();
    if (!status.python)
      throw new TtsSetupError("Chatterbox är inte installerat. Kör `agent-video setup --provider chatterbox` en gång.");
    const device = process.env.AGENT_VIDEO_CHATTERBOX_DEVICE ?? "";
    this.worker = new LineWorker("Chatterbox", status.python, ["-u", workerScript(), device], workerEnv());
    if (!this.reference) this.log("  Chatterbox: inget referensklipp (voice) angivet – använder modellens inbyggda röst.");
    this.log("  Chatterbox: laddar modellen…");
    const ready = await this.worker.start();
    if (ready.device === "cuda") this.log(`  Chatterbox: kör på grafikkortet (${ready.gpu ?? "CUDA"}).`);
    else this.log(`  Chatterbox: kör på ${ready.device === "mps" ? "Apple-grafiken (MPS)" : "processorn"} – det kan ta lång tid.`);
  }

  /** Gör om referensklippet till mono-wav utan tystnad i ändarna (vilket format som helst in). */
  private prepareReference(): Promise<string> {
    if (!this.reference) return Promise.resolve("");
    this.prepared ??= (async () => {
      const out = path.join(referenceDir(), `${this.referenceHash()}.wav`);
      if (existsSync(out)) return out;
      await mkdir(referenceDir(), { recursive: true });
      const staging = `${out}.${process.pid}.tmp.wav`;
      const trim = "silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.05";
      await ffmpeg(["-i", this.reference, "-af", `${trim},areverse,${trim},areverse`, "-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le", staging]).catch(
        (err) => {
          throw new TtsSetupError(`Referensklippet ${this.reference} gick inte att läsa: ${(err as Error).message.split("\n").pop()}`);
        },
      );
      const seconds = (statSync(staging).size - 44) / (24000 * 2);
      if (seconds < 3) {
        await rm(staging, { force: true });
        throw new TtsSetupError(`Referensklippet är bara ${seconds.toFixed(1)} s tal. Chatterbox behöver 5–15 sekunder tydligt tal.`);
      }
      if (seconds < 5) this.log(`  Chatterbox: referensklippet är bara ${seconds.toFixed(1)} s – 5–15 s ger en bättre kopia.`);
      await rename(staging, out);
      return out;
    })();
    return this.prepared;
  }

  async synthesize(text: string, outFile: string): Promise<void> {
    await this.start();
    const ref = await this.prepareReference();
    const out = path.resolve(outFile);
    const post = this.opts.speed !== 1 || this.opts.volume !== 1;
    const raw = post ? out.replace(/\.wav$/i, "") + ".raw.wav" : out;
    const s = this.settings;
    await this.worker!.request({
      text,
      out: raw,
      ref,
      language: this.language,
      exaggeration: s.exaggeration,
      cfg_weight: s.cfgWeight,
      temperature: s.temperature,
      seed: s.seed,
    });
    if (post) {
      // Chatterbox saknar inställning för hastighet – tempot ändras utan att ändra tonhöjden.
      const filters = [...(this.opts.speed !== 1 ? [`atempo=${this.opts.speed}`] : []), ...(this.opts.volume !== 1 ? [`volume=${this.opts.volume}`] : [])];
      await ffmpeg(["-i", raw, "-af", filters.join(","), out]);
      await rm(raw, { force: true });
    }
  }

  async close(): Promise<void> {
    await this.worker?.close();
    this.worker = undefined;
  }
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}
