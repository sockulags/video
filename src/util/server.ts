import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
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
  /** Katalogen som kommandot kördes i, när körningen startade appen. */
  cwd?: string;
}

/**
 * true när något lyssnar på adressens port, vad det än svarar. En app som är långsam
 * eller svarar med fel håller ändå porten, och en ny app skulle då hamna på en annan port.
 */
export async function portTaken(url: string): Promise<boolean> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  const port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
  const host = u.hostname.replace(/^\[|\]$/g, "");
  for (const h of host === "localhost" ? ["127.0.0.1", "::1"] : [host]) {
    const open = await new Promise<boolean>((resolve) => {
      const socket = net.connect({ port, host: h });
      const done = (v: boolean) => {
        socket.destroy();
        resolve(v);
      };
      socket.setTimeout(1500, () => done(false));
      socket.once("connect", () => done(true));
      socket.once("error", () => done(false));
    });
    if (open) return true;
  }
  return false;
}

/**
 * Startar appens utvecklingsserver (t.ex. "npm run dev") och väntar tills URL:en
 * svarar. Körs via skalet så att npm/pnpm (.cmd på Windows) fungerar.
 */
export async function startServer(cfg: ServerConfig, baseDir: string, log: Logger, appUrl?: string): Promise<RunningServer> {
  if ((cfg.reuseExisting ?? true) && (await isUp(cfg.url))) {
    log(`Servern på ${cfg.url} körs redan – återanvänder den.`);
    return { started: false, stop: async () => {} };
  }
  if (cfg.reuseExisting === false) {
    // Porten avgör, inte svaret: en app som kompilerar eller svarar med fel håller den ändå.
    for (const url of new Set([cfg.url, appUrl].filter((x): x is string => !!x))) {
      if (await portTaken(url)) {
        throw new Error(
          `Något lyssnar redan på ${url}, och \`server.reuseExisting\` är false. Välj en annan port i \`server.command\`, \`server.url\` och \`url\`. Stäng inte en app som du inte själv har startat – den kan höra till en annan utcheckning eller en annan körning.`,
        );
      }
    }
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
      // Kommandot kan ha fallit just nu medan något annat svarar på adressen.
      await new Promise((r) => setTimeout(r, 300));
      if (exited !== null) {
        throw new Error(
          `Servern avslutades (kod ${exited}), men något annat svarar på ${cfg.url}. Det är inte appen som den här körningen startade.\n${output.trim().split("\n").slice(-15).join("\n")}`,
        );
      }
      log(`Servern svarar på ${cfg.url}.`);
      return { started: true, stop, cwd };
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  await stop();
  throw new Error(`Servern svarade inte på ${cfg.url} inom ${cfg.timeout ?? 120} s.\n${output.trim().split("\n").slice(-15).join("\n")}`);
}
