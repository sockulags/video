import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { CDPSession, Page } from "playwright";

export interface Frame {
  file: string;
  /** Sekunder sedan inspelningens start. */
  t: number;
}

/**
 * Spelar in sidan via Chromiums screencast (CDP). Varje bildruta sparas som
 * JPEG med sin tidsstämpel; ffmpeg gör sedan om sekvensen till jämn bildfrekvens.
 * Chromium skickar bara bildrutor när något ändras på skärmen – stillastående
 * perioder fylls ut genom att föregående bild hålls kvar.
 */
export class ScreencastRecorder {
  private cdp?: CDPSession;
  private frames: Frame[] = [];
  private writes: Promise<void>[] = [];
  private t0 = 0;
  private running = false;
  private stoppedAt = 0;

  constructor(
    private readonly page: Page,
    private readonly dir: string,
    private readonly size: { width: number; height: number },
    private readonly quality = 92,
  ) {}

  /** Tidslinjens klocka: sekunder sedan start(). */
  now(): number {
    return performance.now() / 1000 - this.t0;
  }

  async start(): Promise<void> {
    this.cdp = await this.page.context().newCDPSession(this.page);
    this.cdp.on("Page.screencastFrame", (ev: { data: string; sessionId: number; metadata: { timestamp?: number } }) => {
      // Kvittera direkt så att Chromium fortsätter skicka bilder i full takt.
      this.cdp?.send("Page.screencastFrameAck", { sessionId: ev.sessionId }).catch(() => {});
      if (!this.running) return;
      const local = this.now();
      let t = local;
      // Chromiums tidsstämpel anger när bilden faktiskt ritades (mer exakt än
      // när den nådde oss). Kalibrera dess epok mot vår klocka.
      const ts = ev.metadata.timestamp;
      if (typeof ts === "number") {
        const candidate = ts - (Date.now() / 1000 - local);
        // Använd endast om den är rimlig (inom 0,5 s före mottagandet).
        if (candidate <= local + 0.01 && local - candidate < 0.5) t = candidate;
      }
      t = Math.max(0, t);
      const file = path.join(this.dir, `f${String(this.frames.length).padStart(6, "0")}.jpg`);
      this.frames.push({ file, t });
      this.writes.push(writeFile(file, Buffer.from(ev.data, "base64")));
    });
    this.t0 = performance.now() / 1000;
    this.running = true;
    await this.cdp.send("Page.startScreencast", {
      format: "jpeg",
      quality: this.quality,
      maxWidth: this.size.width,
      maxHeight: this.size.height,
      everyNthFrame: 1,
    });
  }

  async stop(): Promise<{ frames: Frame[]; duration: number }> {
    this.stoppedAt = this.now();
    this.running = false;
    await this.cdp?.send("Page.stopScreencast").catch(() => {});
    await Promise.all(this.writes);
    await this.cdp?.detach().catch(() => {});
    // Tidsstämplar kan i sällsynta fall komma i fel ordning – sortera.
    const frames = [...this.frames].sort((a, b) => a.t - b.t);
    return { frames, duration: this.stoppedAt };
  }

  get frameCount(): number {
    return this.frames.length;
  }
}
