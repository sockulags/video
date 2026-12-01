import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { Browser } from "playwright";
import { wrapCue } from "../tts/chunk.js";

export interface Cue {
  start: number;
  end: number;
  text: string;
}

function stamp(t: number, sep: "," | "."): string {
  const ms = Math.max(0, Math.round(t * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const r = ms % 1000;
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(h)}:${p(m)}:${p(s)}${sep}${p(r, 3)}`;
}

export function toSrt(cues: Cue[]): string {
  return cues
    .map((c, i) => `${i + 1}\n${stamp(c.start, ",")} --> ${stamp(c.end, ",")}\n${wrapCue(c.text).join("\n")}\n`)
    .join("\n");
}

export function toVtt(cues: Cue[]): string {
  return "WEBVTT\n\n" + cues.map((c) => `${stamp(c.start, ".")} --> ${stamp(c.end, ".")}\n${wrapCue(c.text).join("\n")}\n`).join("\n");
}

/**
 * Justerar visningstider: varje undertext visas minst `minDuration` sekunder
 * (om nästa inte börjar innan), luckor under `bridge` sekunder fylls så att
 * texten inte blinkar, och inga undertexter överlappar.
 */
export function finalizeCues(cues: Cue[], opts = { minDuration: 1.2, bridge: 0.45, tail: 0.35 }): Cue[] {
  const sorted = [...cues].sort((a, b) => a.start - b.start);
  return sorted.map((c, i) => {
    const next = sorted[i + 1];
    let end = Math.max(c.end + opts.tail, c.start + opts.minDuration);
    if (next) {
      if (next.start - end < opts.bridge) end = next.start;
      end = Math.min(end, next.start);
    }
    return { ...c, end: Math.max(end, c.start + 0.1) };
  });
}

export interface CaptionStyle {
  fontSize: number;
  position: "bottom" | "top";
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

function captionHtml(lines: string[], vw: number, vh: number, style: CaptionStyle): string {
  const body = lines.map(escapeHtml).join("<br>");
  const pos = style.position === "top" ? "top: 4.5%;" : "bottom: 5.5%;";
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    html, body { margin: 0; background: transparent; width: ${vw}px; height: ${vh}px; overflow: hidden; }
    .wrap { position: absolute; left: 0; right: 0; ${pos} display: flex; justify-content: center; }
    .cap { max-width: 82%; text-align: center; color: #fff; font-size: ${style.fontSize}px; line-height: 1.38;
      font-weight: 600; letter-spacing: .005em;
      font-family: "Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, "Noto Sans", "DejaVu Sans", sans-serif;
      background: rgba(12, 14, 20, .80); padding: ${Math.round(style.fontSize * 0.36)}px ${Math.round(style.fontSize * 0.8)}px;
      border-radius: ${Math.round(style.fontSize * 0.4)}px; box-shadow: 0 4px 18px rgba(0,0,0,.25);
      text-shadow: 0 1px 2px rgba(0,0,0,.35); }
  </style></head><body>${lines.length ? `<div class="wrap"><div class="cap">${body}</div></div>` : ""}</body></html>`;
}

/**
 * Renderar varje undertext som en genomskinlig PNG i videons upplösning och
 * skriver en ffmpeg concat-lista som visar rätt bild vid rätt tid.
 */
export async function renderCaptionTrack(
  browser: Browser,
  cues: Cue[],
  duration: number,
  viewport: { width: number; height: number },
  scale: number,
  style: CaptionStyle,
  dir: string,
): Promise<string> {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: scale });
  const page = await ctx.newPage();
  const render = async (lines: string[], file: string) => {
    await page.setContent(captionHtml(lines, viewport.width, viewport.height, style));
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.screenshot({ path: file, omitBackground: true, type: "png" });
  };
  const blank = path.join(dir, "cap_blank.png");
  await render([], blank);

  const entries: { file: string; duration: number }[] = [];
  let t = 0;
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    if (c.start > t + 0.001) {
      entries.push({ file: blank, duration: c.start - t });
      t = c.start;
    }
    const file = path.join(dir, `cap_${String(i).padStart(4, "0")}.png`);
    await render(wrapCue(c.text), file);
    const end = Math.min(c.end, duration);
    entries.push({ file, duration: Math.max(0.04, end - t) });
    t = end;
  }
  if (duration > t) entries.push({ file: blank, duration: duration - t });
  await ctx.close();

  const list = path.join(dir, "captions.txt");
  await writeFile(list, concatList(entries));
  return list;
}

/** ffmpeg concat-demuxerns format. Sista filen upprepas så att dess längd respekteras. */
export function concatList(entries: { file: string; duration: number }[]): string {
  const q = (f: string) => `file '${f.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`;
  const lines = ["ffconcat version 1.0"];
  for (const e of entries) {
    lines.push(q(e.file), `duration ${e.duration.toFixed(6)}`);
  }
  if (entries.length) lines.push(q(entries[entries.length - 1].file));
  return lines.join("\n") + "\n";
}
