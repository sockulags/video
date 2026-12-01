import { stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Frame } from "../browser/recorder.js";
import { ffmpeg, ffmpegPath } from "../util/ffmpeg.js";
import { run } from "../util/proc.js";
import { concatList } from "./subtitles.js";

export async function writeFrameList(frames: Frame[], duration: number, dir: string): Promise<string> {
  if (!frames.length) throw new Error("Inspelningen innehåller inga bildrutor.");
  const entries = frames.map((f, i) => {
    const next = i + 1 < frames.length ? frames[i + 1].t : duration;
    // Den första bilden täcker även tiden från 0.
    const start = i === 0 ? 0 : f.t;
    return { file: f.file, duration: Math.max(0.001, next - start) };
  });
  const list = path.join(dir, "frames.txt");
  await writeFile(list, concatList(entries));
  return list;
}

export interface ComposeOptions {
  frameList: string;
  captionList?: string;
  audio: string;
  srt?: string;
  out: string;
  width: number;
  height: number;
  fps: number;
  duration: number;
  title?: string;
  language: string;
  /** Kamerafilter (perspective) från camera.ts, eller null. */
  camera?: string | null;
}

/** ISO 639-2 för mp4-metadata (sv → swe). */
function iso6392(lang: string): string {
  const map: Record<string, string> = { sv: "swe", en: "eng", no: "nor", nb: "nob", da: "dan", fi: "fin", de: "deu", fr: "fra", es: "spa" };
  return map[lang.slice(0, 2).toLowerCase()] ?? "und";
}

/**
 * Mäter ljudspåret (första passet av loudnorm) och returnerar ett filter som
 * normaliserar till -16 LUFS med LINJÄR förstärkning – dynamisk normalisering
 * skulle höja tysta partier och få bakgrundsmusiken att "pumpa".
 */
export async function loudnessFilter(audio: string): Promise<string> {
  const target = "I=-16:TP=-1.5:LRA=11";
  const res = await run(ffmpegPath(), ["-hide_banner", "-nostats", "-i", audio, "-af", `loudnorm=${target}:print_format=json`, "-f", "null", "-"]);
  const m = res.stderr.match(/\{[\s\S]*?"input_i"[\s\S]*?\}/);
  if (!m) return `loudnorm=${target}`;
  const j = JSON.parse(m[0]) as Record<string, string>;
  if (!isFinite(Number(j.input_i)) || Number(j.input_i) < -70) return "anull"; // tyst spår
  return (
    `loudnorm=${target}:linear=true:measured_I=${j.input_i}:measured_TP=${j.input_tp}:` +
    `measured_LRA=${j.input_lra}:measured_thresh=${j.input_thresh}:offset=${j.target_offset}`
  );
}

export async function composeVideo(o: ComposeOptions, workDir: string): Promise<void> {
  const inputs: string[] = ["-f", "concat", "-safe", "0", "-i", o.frameList];
  let capIdx = -1;
  if (o.captionList) {
    capIdx = 1;
    inputs.push("-f", "concat", "-safe", "0", "-i", o.captionList);
  }
  const audioIdx = capIdx === -1 ? 1 : 2;
  inputs.push("-i", o.audio);
  const subIdx = o.srt ? audioIdx + 1 : -1;
  if (o.srt) inputs.push("-i", o.srt);

  const base = `[0:v]fps=${o.fps},scale=${o.width}:${o.height}:flags=lanczos,setsar=1${o.camera ? `,${o.camera}` : ""}`;
  const graph =
    capIdx === -1
      ? `${base},format=yuv420p[v]`
      : `${base}[base];[${capIdx}:v]fps=${o.fps},scale=${o.width}:${o.height},format=rgba[cap];` +
        `[base][cap]overlay=0:0:eof_action=pass:format=auto,format=yuv420p[v]`;
  // Filtergrafen skrivs till fil – undviker Windows gräns för kommandoradens längd.
  const graphFile = path.join(workDir, "filter.txt");
  await writeFile(graphFile, graph);

  const lang = iso6392(o.language);
  const args = [
    ...inputs,
    "-filter_complex_script",
    graphFile,
    "-map",
    "[v]",
    "-map",
    `${audioIdx}:a`,
    ...(subIdx > 0 ? ["-map", `${subIdx}:s`, "-c:s", "mov_text", "-metadata:s:s:0", `language=${lang}`, "-disposition:s:0", "0"] : []),
    "-c:v",
    "libx264",
    "-preset",
    "medium",
    "-crf",
    "18",
    "-pix_fmt",
    "yuv420p",
    "-r",
    String(o.fps),
    // Lugn talröst: normalisera ljudstyrkan till webbstandard (-16 LUFS).
    "-af",
    `${await loudnessFilter(o.audio)},aresample=48000`,
    "-c:a",
    "aac",
    "-b:a",
    "160k",
    "-metadata:s:a:0",
    `language=${lang}`,
    ...(o.title ? ["-metadata", `title=${o.title}`] : []),
    "-t",
    o.duration.toFixed(3),
    "-movflags",
    "+faststart",
    o.out,
  ];
  await ffmpeg(args, { cwd: workDir });
}

export async function extractPoster(video: string, at: number, out: string): Promise<void> {
  await ffmpeg(["-ss", at.toFixed(2), "-i", video, "-frames:v", "1", "-q:v", "3", out]);
}

export interface GifOptions {
  width: number;
  fps: number;
  maxMB: number;
}

/**
 * GIF-förhandsvisning med egen palett per video (palettegen/paletteuse) –
 * skarp text och små filer. Krymps stegvis om filen blir för stor.
 */
export async function makeGif(video: string, out: string, o: GifOptions): Promise<{ width: number; fps: number; bytes: number }> {
  let { width, fps } = o;
  let colors = 192;
  for (let attempt = 0; attempt < 5; attempt++) {
    const graph =
      `fps=${fps},scale=${width}:-2:flags=lanczos,split[a][b];` +
      `[a]palettegen=max_colors=${colors}:stats_mode=diff[p];` +
      `[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`;
    await ffmpeg(["-i", video, "-filter_complex", graph, "-loop", "0", out]);
    const bytes = (await stat(out)).size;
    if (bytes <= o.maxMB * 1024 * 1024) return { width, fps, bytes };
    width = Math.max(320, Math.round((width * 0.8) / 2) * 2);
    fps = Math.max(6, fps - 2);
    colors = Math.max(64, colors - 32);
  }
  return { width, fps, bytes: (await stat(out)).size };
}
