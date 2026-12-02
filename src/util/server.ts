import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import type { Logger } from "./log.js";
import { run } from "./proc.js";

export interface ServerConfig {
  command: string;
  url: string;
  cwd?: string;
  timeout?: number;
  reuseExisting?: boolean;
  env?: Record<string, string>;
}

async function isUp(url: string): Promise<boolean> {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 2000);
    const res = await fetch(url, { signal: ctrl.signal, redirect: "manual" });
    clearTimeout(t);
    return res.status < 500;
  } catch {
    return false;
  }
}

export interface RunningServer {
  stop(): Promise<void>;
  /** true när den här körningen startade appen, false när en app som redan svarade återanvändes. */
  started: boolean;
}

/**
 * Startar appens utvecklingsserver (t.ex. "npm run dev") och väntar tills URL:en
 * svarar. Körs via skalet så att npm/pnpm (.cmd på Windows) fungerar.
 */
export async function startServer(cfg: ServerConfig, baseDir: string, log: Logger): Promise<RunningServer> {
  if ((cfg.reuseExisting ?? true) && (await isUp(cfg.url))) {
    log(`Servern på ${cfg.url} körs redan – återanvänder den.`);
    return { started: false, stop: async () => {} };
  }
  if (cfg.reuseExisting === false && (await isUp(cfg.url))) {
    throw new Error(
      `Något svarar redan på ${cfg.url}, och \`server.reuseExisting\` är false. Stäng den appen, eller välj en annan port i \`server.command\` och \`url\`. En app som den här körningen inte har startat kan vara en annan utcheckning.`,
    );
  }
  const cwd = path.resolve(baseDir, cfg.cwd ?? ".");
  log(`Startar server: ${cfg.command} (i ${cwd})`);
  const child: ChildProcess = spawn(cfg.command, {
    cwd,
    shell: true,
    windowsHide: true,
    // Egen processgrupp på Unix så att hela trädet kan stängas.
    detached: process.platform !== "win32",
    env: { ...process.env, BROWSER: "none", ...cfg.env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const collect = (d: Buffer) => {
    output = (output + d.toString("utf8")).slice(-3000);
  };
  child.stdout?.on("data", collect);
  child.stderr?.on("data", collect);
  let exited: number | null = null;
  child.on("exit", (code) => {
    exited = code ?? -1;
  });

  const stop = async () => {
    if (exited !== null || child.pid === undefined) return;
    if (process.platform === "win32") {
      await run("taskkill", ["/pid", String(child.pid), "/T", "/F"], { check: false }).catch(() => {});
    } else {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        /* redan avslutad */
      }
      await new Promise((r) => setTimeout(r, 300));
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        /* redan avslutad */
      }
    }
  };

  const deadline = Date.now() + (cfg.timeout ?? 120) * 1000;
  while (Date.now() < deadline) {
    if (exited !== null) {
      throw new Error(`Servern avslutades (kod ${exited}) innan ${cfg.url} svarade.\n${output.trim().split("\n").slice(-15).join("\n")}`);
    }
    if (await isUp(cfg.url)) {
      log(`Servern svarar på ${cfg.url}.`);
      return { started: true, stop };
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  await stop();
  throw new Error(`Servern svarade inte på ${cfg.url} inom ${cfg.timeout ?? 120} s.\n${output.trim().split("\n").slice(-15).join("\n")}`);
}
