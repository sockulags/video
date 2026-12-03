#!/usr/bin/env node
// Startar agent-video från en plugininstallation.
//
// En plugin installeras som en kopia av repot utan node_modules och dist. Första gången
// installeras beroendena och programmet byggs (npm ci). Därefter startas CLI:t direkt.
// Allt som installationen skriver går till stderr, så att `--json` ger ren JSON på stdout.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const stampFile = path.join(root, "node_modules", ".agent-video-ready");
const lockDir = path.join(root, ".install-lock");
const LOCK_STALE_MS = 15 * 60 * 1000;
const LOCK_WAIT_MS = 10 * 60 * 1000;

const log = (msg) => process.stderr.write(`[agent-video] ${msg}\n`);

function wantedStamp() {
  const hash = createHash("sha256");
  for (const file of ["package.json", "package-lock.json"]) hash.update(fs.readFileSync(path.join(root, file)));
  return hash.digest("hex");
}

function isReady(stamp) {
  try {
    return fs.readFileSync(stampFile, "utf8").trim() === stamp && fs.existsSync(path.join(root, "dist", "cli.js"));
  } catch {
    return false;
  }
}

function runNpm(args) {
  return new Promise((resolve, reject) => {
    const win = process.platform === "win32";
    // stdout från npm skickas till stderr: stdout tillhör agent-video.
    const child = spawn(win ? `npm ${args.join(" ")}` : "npm", win ? [] : args, {
      cwd: root,
      stdio: ["ignore", 2, 2],
      shell: win,
      env: { ...process.env, NODE_ENV: "development" },
    });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`npm ${args.join(" ")} avslutades med kod ${code}`))));
  });
}

function runNode(args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, stdio: ["ignore", 2, 2] });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`node ${args.join(" ")} avslutades med kod ${code}`))));
  });
}

function tryLock() {
  try {
    fs.mkdirSync(lockDir);
    return true;
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
    const age = Date.now() - fs.statSync(lockDir).mtimeMs;
    if (age > LOCK_STALE_MS) {
      fs.rmSync(lockDir, { recursive: true, force: true });
      return tryLock();
    }
    return false;
  }
}

async function ensureInstalled() {
  const stamp = wantedStamp();
  if (isReady(stamp)) return;

  const started = Date.now();
  while (!tryLock()) {
    if (isReady(stamp)) return;
    if (Date.now() - started > LOCK_WAIT_MS) throw new Error(`En annan installation håller låset ${lockDir}.`);
    await new Promise((r) => setTimeout(r, 2000));
  }
  try {
    if (isReady(stamp)) return;
    log("Första körningen: installerar beroenden och bygger programmet (en eller två minuter)…");
    await runNpm(["ci", "--include=dev", "--no-audit", "--no-fund"]);
    // `prepare` bygger normalt programmet, men inte om npm kör med ignore-scripts.
    if (!fs.existsSync(path.join(root, "dist", "cli.js"))) await runNpm(["run", "build"]);
    if (!fs.existsSync(path.join(root, "dist", "cli.js"))) throw new Error("Bygget gav ingen dist/cli.js.");
    // Nyare npm kan hoppa över paketens installationsskript; ffmpeg-static hämtar sin binär i ett sådant.
    const ffmpegDir = path.join(root, "node_modules", "ffmpeg-static");
    const ffmpegBin = path.join(ffmpegDir, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
    if (!fs.existsSync(ffmpegBin)) {
      log("Hämtar ffmpeg…");
      await runNode([path.join(ffmpegDir, "install.js")], ffmpegDir);
    }
    fs.writeFileSync(stampFile, stamp);
    log("Installationen är klar. Kör `doctor` och vid behov `setup` för röst och webbläsare.");
  } finally {
    fs.rmSync(lockDir, { recursive: true, force: true });
  }
}

try {
  await ensureInstalled();
} catch (err) {
  process.stderr.write(`\nFel: agent-video kunde inte installeras: ${err?.message ?? err}\n`);
  process.exit(3);
}

await import(pathToFileURL(path.join(root, "bin", "agent-video.js")).href);
