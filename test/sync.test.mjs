// Integrationstest: verifierar att bildens tidslinje stämmer med inspelningsklockan
// (samma klocka som placerar rösten och undertexterna). Kräver Chromium + ffmpeg.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { loadScriptFile, render } from "../dist/index.js";
import { ffmpegPath } from "../dist/util/ffmpeg.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const tempDirs = [];
after(() => Promise.all(tempDirs.map((d) => rm(d, { recursive: true, force: true }))));

test("färgbyten syns i videon inom en bildruta från sin tidpunkt", { timeout: 120_000 }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "av-sync-"));
  tempDirs.push(dir);
  const scriptFile = path.join(here, "fixtures", "sync.yaml");
  const script = await loadScriptFile(scriptFile);
  const res = await render(script, { out: path.join(dir, "sync.mp4"), baseDir: path.dirname(scriptFile), log: () => {} });

  const raw = spawnSync(ffmpegPath(), ["-v", "error", "-i", res.video, "-vf", "scale=16:16", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], {
    maxBuffer: 1 << 28,
  }).stdout;
  const n = raw.length / 768;
  const first = {};
  for (let i = 0; i < n; i++) {
    const o = i * 768 + (8 * 16 + 8) * 3;
    const [r, g, b] = [raw[o], raw[o + 1], raw[o + 2]];
    const name = r > 200 && g < 60 ? "red" : g > 200 && r < 60 ? "green" : b > 200 && r < 60 ? "blue" : null;
    if (name && !(name in first)) first[name] = i / res.fps;
  }
  const expected = { red: res.steps[0].start + 1.0, green: res.steps[1].start, blue: res.steps[2].start };
  for (const [color, t] of Object.entries(expected)) {
    assert.ok(color in first, `${color} syns aldrig`);
    const diff = first[color] - t;
    assert.ok(diff > -1 / res.fps && diff < 2.5 / res.fps, `${color}: förväntad ${t.toFixed(3)} s, syns ${first[color].toFixed(3)} s (diff ${(diff * 1000).toFixed(0)} ms)`);
  }
});
