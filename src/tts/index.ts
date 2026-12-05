import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, rename, utimes } from "node:fs/promises";
import path from "node:path";
import { decodeToPcm, SAMPLE_RATE, type Pcm } from "../render/audio.js";
import { ttsCacheDir } from "../util/paths.js";
import type { Logger } from "../util/log.js";
import { AzureEngine, DEFAULT_AZURE_VOICE } from "./azure.js";
import { ChatterboxEngine } from "./chatterbox.js";
import { splitIntoCues, splitSentences, toSpokenText } from "./chunk.js";
import { DEFAULT_PIPER_VOICE, PiperEngine } from "./piper.js";
import type { TtsEngine, VoiceOptions } from "./types.js";
import { WindowsEngine } from "./windows.js";

export type { VoiceOptions } from "./types.js";

/**
 * Fyller i standardvärden. `baseDir` är katalogen som relativa sökvägar utgår från
 * (Chatterbox referensklipp anges relativt manuset).
 */
export function resolveVoiceOptions(v: Partial<VoiceOptions> | undefined, baseDir?: string): VoiceOptions {
  const provider = v?.provider ?? (process.env.AGENT_VIDEO_TTS as VoiceOptions["provider"] | undefined) ?? "piper";
  const defaultVoice = provider === "azure" ? DEFAULT_AZURE_VOICE : provider === "piper" ? DEFAULT_PIPER_VOICE : "";
  let voice = v?.voice ?? defaultVoice;
  if (provider === "chatterbox" && voice) voice = path.resolve(baseDir ?? process.cwd(), voice);
  return {
    provider,
    voice,
    language: v?.language ?? "sv-SE",
    speed: v?.speed ?? 1,
    volume: v?.volume ?? 1,
    ...(v?.chatterbox ? { chatterbox: v.chatterbox } : {}),
  };
}

export function createEngine(opts: VoiceOptions, log?: Logger): TtsEngine | null {
  switch (opts.provider) {
    case "chatterbox":
      return new ChatterboxEngine(opts, log);
    case "piper":
      return new PiperEngine(opts);
    case "azure":
      return new AzureEngine(opts);
    case "windows":
      return new WindowsEngine(opts);
    case "none":
      return null;
  }
}

export interface SpokenCue {
  text: string;
  /** Ljudet för hela meningen. Bara meningens första undertext bär det. */
  pcm?: Pcm;
  /** Förskjutning från replikens start, sekunder. */
  offset: number;
  /** Hur länge undertexten hör till talet, sekunder. */
  duration: number;
}

/**
 * Var en mening delas mellan två undertexter: nära `at` (sekunder), men på det tystaste stället
 * inom `reach` sekunder, så att textningen byter i en paus och inte mitt i ett ord.
 */
export function quietestSplit(pcm: Pcm, at: number, reach = 0.35): number {
  const rate = pcm.duration > 0 ? pcm.samples.length / pcm.duration : 0;
  if (!rate) return at;
  const win = Math.max(1, Math.round(rate * 0.03));
  const from = Math.max(0, Math.round((at - reach) * rate));
  const to = Math.min(pcm.samples.length - win, Math.round((at + reach) * rate));
  let best = Math.round(at * rate);
  let bestEnergy = Infinity;
  for (let i = from; i <= to; i += Math.max(1, Math.round(win / 3))) {
    let energy = 0;
    for (let j = i; j < i + win; j++) energy += Math.abs(pcm.samples[j]);
    // Vid lika tystnad vinner stället närmast den beräknade punkten.
    const score = energy + Math.abs(i - at * rate) * 0.02;
    if (score < bestEnergy) {
      bestEnergy = score;
      best = i + Math.round(win / 2);
    }
  }
  return best / rate;
}

export interface Narration {
  cues: SpokenCue[];
  duration: number;
}

/** Uppskattad taltid när ingen röst används (≈ 14 tecken/s, svenskt lugnt tempo). */
export function estimateSpeechSeconds(text: string, speed = 1): number {
  return Math.max(0.8, text.length / 14 / speed);
}

export class Narrator {
  private engine: TtsEngine | null;
  constructor(
    readonly opts: VoiceOptions,
    private readonly tmpDir: string,
    private readonly log: Logger,
    /** Paus mellan meningar inom samma replik, sekunder. */
    private readonly sentenceGap = 0.28,
  ) {
    this.engine = createEngine(opts, log);
  }

  /** Syntetiserar en replik. `caption` (om angiven) styr undertexten men inte talet. */
  async narrate(say: string): Promise<Narration> {
    const cues: SpokenCue[] = [];
    let t = 0;
    for (const sentence of splitSentences(say.replace(/\s+/g, " ").trim())) {
      // Hela meningen läses i ett svep. En lång mening delas bara i textningen.
      const pcm = await this.speak(sentence);
      const parts = splitIntoCues(sentence);
      const total = parts.reduce((n, p) => n + p.length, 0) || 1;
      let from = 0;
      let chars = 0;
      parts.forEach((text, i) => {
        chars += text.length;
        const last = i === parts.length - 1;
        const until = last ? pcm.duration : Math.max(from, quietestSplit(pcm, (pcm.duration * chars) / total));
        cues.push({ text, pcm: i === 0 ? pcm : undefined, offset: t + from, duration: until - from });
        from = until;
      });
      t += pcm.duration + this.sentenceGap;
    }
    return { cues, duration: Math.max(0, t - this.sentenceGap) };
  }

  private async speak(caption: string): Promise<Pcm> {
    const text = toSpokenText(caption, this.opts.language);
    if (!this.engine) {
      const duration = estimateSpeechSeconds(text, this.opts.speed);
      return { samples: new Int16Array(Math.round(duration * SAMPLE_RATE)), duration };
    }
    const key = createHash("sha256").update(this.engine.cacheKey()).update("\u0000").update(text).digest("hex").slice(0, 32);
    const cacheDir = ttsCacheDir();
    await mkdir(cacheDir, { recursive: true });
    const cached = path.join(cacheDir, `${key}.audio`);
    if (!existsSync(cached)) {
      const tmp = path.join(this.tmpDir, `${key}.wav`);
      this.log(`  röst: "${text.length > 60 ? text.slice(0, 57) + "…" : text}"`);
      await this.engine.synthesize(text, tmp);
      // Atomiskt in i cachen (flera samtidiga renderingar ska inte se halvskrivna filer).
      const staging = `${cached}.${process.pid}.tmp`;
      await copyFile(tmp, staging);
      await rename(staging, cached);
    } else {
      // Markera som använd – cachen rensar klipp som inte använts på länge.
      const now = new Date();
      await utimes(cached, now, now).catch(() => {});
    }
    return decodeToPcm(cached, this.tmpDir);
  }

  async close(): Promise<void> {
    await this.engine?.close();
  }
}
