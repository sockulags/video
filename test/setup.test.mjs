// Integrationstest: förberedelse utanför bild (`setup`), dolda element (`hide`)
// och skyddet mot att spela in en app som körningen inte har startat.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { explore, loadScriptFile, parseScript, render } from "../dist/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, "fixtures");
const tempDirs = [];
after(() => Promise.all(tempDirs.map((d) => rm(d, { recursive: true, force: true }))));
process.env.AGENT_VIDEO_TEST_PASSWORD = "hemligt-456";

async function renderFixture(name) {
  const dir = await mkdtemp(path.join(os.tmpdir(), `av-${name}-`));
  tempDirs.push(dir);
  const script = { ...(await loadScriptFile(path.join(fixtures, `${name}.yaml`))), scale: 1 };
  const out = path.join(dir, `${name}.mp4`);
  return { out, run: () => render(script, { out, baseDir: fixtures, log: () => {} }) };
}

test("en förberedelsemodul loggar in utanför bild, och hide döljer märket", { timeout: 120_000 }, async () => {
  const { run } = await renderFixture("setup-module");
  const res = await run();
  assert.equal(res.setup.module, "login.mjs");
  assert.deepEqual(res.hidden, ["#dev-badge"]);
  assert.deepEqual(res.server, { url: "http://127.0.0.1:4792/login", started: true });
  assert.equal(res.steps.length, 1, "förberedelsen är inget steg i videon");
  assert.equal(res.checks.length, 3);
  assert.ok(res.checks.every((c) => c.passed));
});

test("förberedelse med handlingar listas i rapporten, och lösenordet läcker inte", { timeout: 120_000 }, async () => {
  const { run } = await renderFixture("setup-actions");
  const res = await run();
  assert.deepEqual(res.setup.actions, [
    "goto: /login",
    "type: bertil",
    "typeSecret: $AGENT_VIDEO_TEST_PASSWORD",
    "click: role=button[name='Logga in']",
    "waitFor: #who",
  ]);
  assert.deepEqual(res.hidden, ["#dev-badge", "#finns-inte"]);
  assert.equal(res.checks.length, 2, "kontroller i förberedelsen räknas inte som bevis");
  assert.ok(!JSON.stringify(res).includes("hemligt-456"), "lösenordet läckte till rapporten");
});

test("en förberedelse som misslyckas avbryter utan video och är inget verifieringsfel", { timeout: 120_000 }, async () => {
  const { out, run } = await renderFixture("setup-fail");
  await assert.rejects(run(), (err) => {
    assert.equal(err.name, "RenderError");
    assert.equal(err.verification, false);
    assert.equal(err.step, 0);
    assert.match(err.message, /Förberedelse, handling "waitFor: #who"/);
    assert.ok(existsSync(err.screenshot), "skärmbild av läget när förberedelsen föll");
    return true;
  });
  assert.ok(!existsSync(out), "ingen video får skapas");
});

test("explore kör förberedelsen och listar den inloggade sidans element", { timeout: 120_000 }, async () => {
  const res = await explore(path.join(fixtures, "setup-module.yaml"), () => {});
  assert.ok(
    res.elements.some((e) => e.name === "Säg hej"),
    "knappen på startsidan saknas – explore stannade på inloggningssidan",
  );
  await rm(path.dirname(res.screenshot), { recursive: true, force: true });
});

test("reuseExisting: false vägrar spela in en app som redan svarar", { timeout: 120_000 }, async () => {
  const other = spawn(process.execPath, [path.join(fixtures, "login-server.mjs"), "4795"], { stdio: "ignore" });
  try {
    await new Promise((resolve, reject) => {
      const until = Date.now() + 10_000;
      const poll = () =>
        fetch("http://127.0.0.1:4795/login")
          .then(resolve)
          .catch(() => (Date.now() > until ? reject(new Error("testappen startade inte")) : setTimeout(poll, 100)));
      poll();
    });
    const script = parseScript(
      JSON.stringify({
        url: "http://127.0.0.1:4795/login",
        server: { command: "node login-server.mjs 4795", url: "http://127.0.0.1:4795/login", reuseExisting: false },
        voice: { provider: "none" },
        preview: { gif: false },
        steps: [{ say: "Hit kommer vi aldrig." }],
      }),
    );
    const dir = await mkdtemp(path.join(os.tmpdir(), "av-reuse-"));
    tempDirs.push(dir);
    await assert.rejects(render(script, { out: path.join(dir, "reuse.mp4"), baseDir: fixtures, log: () => {} }), /svarar redan på/);
  } finally {
    other.kill();
  }
});

test("setup utan module och do är ett fel i manuset", () => {
  assert.throws(() => parseScript(JSON.stringify({ setup: {}, steps: [{ say: "x" }] })), /setup/);
});
