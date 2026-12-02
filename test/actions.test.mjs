// Integrationstest: alla handlingstyper mot en testsida. Manuset innehåller egna
// `eval`-kontroller som kastar fel om en handling inte fick avsedd effekt.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadScriptFile, render } from "../dist/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const tempDirs = [];
after(() => Promise.all(tempDirs.map((d) => rm(d, { recursive: true, force: true }))));
process.env.AGENT_VIDEO_TEST_SECRET = "hemligt-123";

for (const name of ["actions", "server", "scroll"]) {
  test(`manus ${name}.yaml renderas utan fel`, { timeout: 120_000 }, async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), `av-${name}-`));
  tempDirs.push(dir);
    const file = path.join(here, "fixtures", `${name}.yaml`);
    const script = { ...(await loadScriptFile(file)), scale: 1 };
    const res = await render(script, { out: path.join(dir, `${name}.mp4`), baseDir: path.dirname(file), log: () => {} });
    assert.ok(res.duration > 2);
    assert.ok(res.frames > 10);
    assert.ok(res.checks.length > 0 || name === "server");
    assert.ok(!JSON.stringify(res).includes("hemligt-123"), "hemligt värde läckte till rapporten");
  });
}

test("en kontroll som inte stämmer avbryter inspelningen (verification)", { timeout: 120_000 }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "av-fail-"));
  tempDirs.push(dir);
  const file = path.join(here, "fixtures", "fail.yaml");
  const script = await loadScriptFile(file);
  await assert.rejects(
    render(script, { out: path.join(dir, "fail.mp4"), baseDir: path.dirname(file), log: () => {} }),
    (err) => err.verification === true && /Fann 3 synliga element, förväntade 5/.test(err.message),
  );
});
