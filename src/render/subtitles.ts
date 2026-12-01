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

export interface Badge {
  t: number;
  label: string;
}

/** Hur länge en verifieringsbricka syns, sekunder. */
export const BADGE_SECONDS = 2.2;

function captionHtml(lines: string[], vw: number, vh: number, style: CaptionStyle, badges: string[] = []): string {
  const body = lines.map(escapeHtml).join("<br>");
  const fs = style.fontSize;
  const badgeHtml = badges.length
    ? `<div class="checks">${badges.map((b) => `<div class="check"><span class="tick">✓</span><span>${escapeHtml(b)}</span></div>`).join("")}</div>`
    : "";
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
    .checks { position: absolute; right: 22px; top: 22px; display: flex; flex-direction: column; align-items: flex-end; gap: 8px;
      font-family: "Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, "Noto Sans", "DejaVu Sans", sans-serif; }
    .check { display: flex; align-items: center; gap: 10px; background: #fff; color: #14532d; font-size: ${Math.round(fs * 0.66)}px;
      font-weight: 600; padding: 8px 16px 8px 9px; border-radius: 999px; max-width: 560px;
      box-shadow: 0 6px 20px rgba(0,0,0,.18), 0 0 0 2px #22c55e; }
    .tick { width: ${Math.round(fs * 0.95)}px; height: ${Math.round(fs * 0.95)}px; border-radius: 50%; background: #22c55e; color: #fff;
      display: grid; place-items: center; font-size: ${Math.round(fs * 0.62)}px; flex: none; }
  </style></head><body>${badgeHtml}${lines.length ? `<div class="wrap"><div class="cap">${body}</div></div>` : ""}</body></html>`;
}

/**
 * Renderar lagret som ligger ovanpå videon (undertexter + verifieringsbrickor)
 * som genomskinliga PNG:er i videons upplösning, och en ffmpeg concat-lista som
 * visar rätt bild vid rätt tid. Lagret läggs på EFTER kameran, så det zoomas
 * aldrig bort.
 */
export async function renderCaptionTrack(
  browser: Browser,
  cues: Cue[],
  duration: number,
  viewport: { width: number; height: number },
  scale: number,
  style: CaptionStyle,
  dir: string,
  badges: Badge[] = [],
  burnCaptions = true,
): Promise<string | undefined> {
  const shownCues = burnCaptions ? cues : [];
  // Alla tidpunkter där något tänds eller släcks.
  const bounds = new Set<number>([0, duration]);
  for (const c of shownCues) bounds.add(c.start).add(Math.min(c.end, duration));
  for (const b of badges) bounds.add(b.t).add(Math.min(b.t + BADGE_SECONDS, duration));
  const times = [...bounds].filter((t) => t >= 0 && t <= duration).sort((a, b) => a - b);
  if (!shownCues.length && !badges.length) return undefined;

  const ctx = await browser.newContext({ viewport, deviceScaleFactor: scale });
  const page = await ctx.newPage();
  const rendered = new Map<string, string>();
  const imageFor = async (lines: string[], active: string[]) => {
    const key = JSON.stringify([lines, active]);
    let file = rendered.get(key);
    if (!file) {
      file = path.join(dir, `ui_${String(rendered.size).padStart(4, "0")}.png`);
      await page.setContent(captionHtml(lines, viewport.width, viewport.height, style, active));
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await page.screenshot({ path: file, omitBackground: true, type: "png" });
      rendered.set(key, file);
    }
    return file;
  };

  const entries: { file: string; duration: number }[] = [];
  for (let i = 0; i < times.length - 1; i++) {
    const a = times[i];
    const b = times[i + 1];
    if (b - a < 0.001) continue;
    const mid = (a + b) / 2;
    const cue = shownCues.find((c) => c.start <= mid && mid < c.end);
    const active = badges.filter((x) => x.t <= mid && mid < x.t + BADGE_SECONDS).map((x) => x.label);
    const file = await imageFor(cue ? wrapCue(cue.text) : [], active);
    // Slå ihop med föregående om bilden är densamma.
    const prev = entries[entries.length - 1];
    if (prev && prev.file === file) prev.duration += b - a;
    else entries.push({ file, duration: b - a });
  }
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
