import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { TtsSetupError } from "./types.js";

/** Första raden från arbetsprocessen: `{"id": 0, "ok": true, "ready": true, ...}`. */
export interface ReadyMessage {
  ok: boolean;
  ready?: boolean;
  error?: string;
  [key: string]: unknown;
}

interface Pending {
  resolve: () => void;
  reject: (e: Error) => void;
}

/**
 * En långlivad Python-process som tar emot ett uppdrag per JSON-rad på stdin och svarar med en
 * JSON-rad per uppdrag på stdout (`{"id": 1, "ok": true}`). Används av Piper och Chatterbox.
 */
export class LineWorker {
  private proc?: ChildProcessWithoutNullStreams;
  private ready?: Promise<ReadyMessage>;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private stderr = "";

  constructor(
    /** Motorns namn i felmeddelanden, t.ex. "Piper". */
    private readonly label: string,
    private readonly command: string,
    private readonly args: string[],
    private readonly env: Record<string, string> = {},
  ) {}

  /** Startar processen (en gång) och väntar tills den har laddat modellen. */
  start(): Promise<ReadyMessage> {
    if (this.ready) return this.ready;
    const proc = spawn(this.command, this.args, {
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1", ...this.env },
    });
    this.proc = proc;
    proc.stderr.on("data", (d: Buffer) => {
      this.stderr = (this.stderr + d.toString("utf8")).slice(-4000);
    });
    this.ready = new Promise<ReadyMessage>((resolve, reject) => {
      const rl = createInterface({ input: proc.stdout });
      let started = false;
      rl.on("line", (line) => {
        let msg: ReadyMessage & { id: number };
        try {
          msg = JSON.parse(line);
        } catch {
          return;
        }
        if (!started) {
          started = true;
          if (msg.ok && msg.ready) resolve(msg);
          else reject(new TtsSetupError(`${this.label} kunde inte starta: ${msg.error ?? line}`));
          return;
        }
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.ok) p.resolve();
        else p.reject(new Error(`${this.label}-fel: ${msg.error}`));
      });
      proc.on("error", (e) => reject(new TtsSetupError(`Kunde inte starta ${this.label}: ${e.message}`)));
      proc.on("exit", (code) => {
        const err = new Error(`${this.label} avslutades oväntat (kod ${code}). ${this.stderrTail()}`);
        if (!started) reject(err);
        for (const p of this.pending.values()) p.reject(err);
        this.pending.clear();
      });
    });
    return this.ready;
  }

  /** De sista raderna som processen skrev på stderr – för felmeddelanden. */
  stderrTail(lines = 5): string {
    return this.stderr.trim().split("\n").slice(-lines).join("\n");
  }

  async request(job: Record<string, unknown>): Promise<void> {
    await this.start();
    const id = this.nextId++;
    await new Promise<void>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc!.stdin.write(JSON.stringify({ ...job, id }) + "\n");
    });
  }

  async close(): Promise<void> {
    if (!this.proc) return;
    const proc = this.proc;
    this.proc = undefined;
    proc.stdin.end();
    await new Promise<void>((resolve) => {
      if (proc.exitCode !== null) return resolve();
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
