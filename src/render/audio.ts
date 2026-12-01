import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { ffmpeg } from "../util/ffmpeg.js";

export const SAMPLE_RATE = 48000;

/** Mono 16-bitars PCM i SAMPLE_RATE. */
export interface Pcm {
  samples: Int16Array;
  duration: number;
}

/** Läser valfri ljudfil (wav/mp3/…) till mono PCM via ffmpeg och trimmar tystnad i början/slutet. */
export async function decodeToPcm(file: string, tmpDir: string, trimSilence = true): Promise<Pcm> {
  const raw = path.join(tmpDir, `${path.basename(file)}.${SAMPLE_RATE}.pcm`);
  const filters = trimSilence
    ? // Tar bort tystnad i båda ändar (reverse-tricket), så att pauserna styrs av tidslinjen och inte av TTS-motorn.
      ["silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.02", "areverse", "silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.05", "areverse"]
    : [];
  await ffmpeg([
    "-i",
    file,
    ...(filters.length ? ["-af", filters.join(",")] : []),
    "-ac",
    "1",
    "-ar",
    String(SAMPLE_RATE),
    "-f",
    "s16le",
    raw,
  ]);
  const buf = await readFile(raw);
  const samples = new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 2));
  return { samples: new Int16Array(samples), duration: samples.length / SAMPLE_RATE };
}

export interface PlacedClip {
  pcm: Pcm;
  /** Starttid i sekunder på videons tidslinje. */
  at: number;
  volume?: number;
}

/** Mixar klipp på sina tidpunkter till ett spår av längden `duration` sekunder. */
export function mix(clips: PlacedClip[], duration: number): Int16Array {
  const total = Math.ceil(duration * SAMPLE_RATE);
  const acc = new Float32Array(total);
  const fade = Math.floor(0.008 * SAMPLE_RATE); // 8 ms in/ut mot knäpp
  for (const clip of clips) {
    const start = Math.round(clip.at * SAMPLE_RATE);
    const src = clip.pcm.samples;
    const vol = clip.volume ?? 1;
    for (let i = 0; i < src.length; i++) {
      const j = start + i;
      if (j < 0) continue;
      if (j >= total) break;
      let g = vol;
      if (i < fade) g *= i / fade;
      else if (i > src.length - fade) g *= (src.length - i) / fade;
      acc[j] += src[i] * g;
    }
  }
  const out = new Int16Array(total);
  for (let i = 0; i < total; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(acc[i])));
  return out;
}

export async function writeWav(file: string, samples: Int16Array, sampleRate = SAMPLE_RATE): Promise<void> {
  const dataBytes = samples.length * 2;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataBytes, 40);
  const body = Buffer.from(samples.buffer, samples.byteOffset, dataBytes);
  await writeFile(file, Buffer.concat([header, body]));
}

/**
 * Lägger bakgrundsmusik under rösten: loopas, tonas in/ut och sänks mjukt
 * ("ducking") under de tidsintervall då någon pratar.
 */
export function addMusic(
  voice: Int16Array,
  music: Pcm,
  speech: { start: number; end: number }[],
  opts: { volume: number; duckTo: number },
): Int16Array {
  const n = voice.length;
  if (!music.samples.length) return voice;
  const env = new Float32Array(n).fill(1);
  const ramp = Math.round(0.35 * SAMPLE_RATE);
  for (const s of speech) {
    const a = Math.round(s.start * SAMPLE_RATE);
    const b = Math.round(s.end * SAMPLE_RATE);
    for (let i = Math.max(0, a - ramp); i < Math.min(n, b + ramp); i++) {
      let g = opts.duckTo;
      if (i < a) g = 1 - (1 - opts.duckTo) * ((i - (a - ramp)) / ramp);
      else if (i > b) g = opts.duckTo + (1 - opts.duckTo) * ((i - b) / ramp);
      env[i] = Math.min(env[i], g);
    }
  }
  const fadeIn = Math.round(1.0 * SAMPLE_RATE);
  const fadeOut = Math.round(2.0 * SAMPLE_RATE);
  const out = new Int16Array(n);
  const m = music.samples;
  for (let i = 0; i < n; i++) {
    let g = opts.volume * env[i];
    if (i < fadeIn) g *= i / fadeIn;
    if (i > n - fadeOut) g *= (n - i) / fadeOut;
    const v = voice[i] + m[i % m.length] * g;
    out[i] = Math.max(-32768, Math.min(32767, Math.round(v)));
  }
  return out;
}
