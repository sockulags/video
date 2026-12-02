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
import { portTaken } from "../dist/util/server.js";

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
  assert.deepEqual(res.hidden, ["#finns-inte, #dev-badge"]);
  assert.deepEqual(res.server, { url: "http://127.0.0.1:4792/login", started: true, cwd: path.resolve(fixtures) });
  assert.equal(res.steps.length, 1, "förberedelsen är inget steg i videon");
  assert.equal(res.checks.length, 4);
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

test("reuseExisting: false vägrar när porten är upptagen, även av en app som svarar långsamt", { timeout: 120_000 }, async () => {
  // Appen väntar 4 s före varje svar, längre än en vanlig hälsokoll. Den håller ändå porten.
  const other = spawn(process.execPath, [path.join(fixtures, "login-server.mjs"), "4795", "4000"], { stdio: "ignore" });
  try {
    await new Promise((resolve, reject) => {
      const until = Date.now() + 10_000;
      const poll = async () => {
        if (await portTaken("http://127.0.0.1:4795/")) resolve();
        else if (Date.now() > until) reject(new Error("testappen startade inte"));
        else setTimeout(poll, 100);
      };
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
    await assert.rejects(render(script, { out: path.join(dir, "reuse.mp4"), baseDir: fixtures, log: () => {} }), /lyssnar redan på/);
  } finally {
    other.kill();
  }
});

test("en ogiltig selektor i hide avbryter i stället för att se ut som att något doldes", { timeout: 120_000 }, async () => {
  const script = parseScript(
    JSON.stringify({
      url: "../../examples/demo-app/index.html",
      voice: { provider: "none" },
      preview: { gif: false },
      hide: ["#ok", ".trasig["],
      steps: [{ say: "Hit kommer vi aldrig." }],
    }),
  );
  const dir = await mkdtemp(path.join(os.tmpdir(), "av-hide-"));
  tempDirs.push(dir);
  await assert.rejects(render(script, { out: path.join(dir, "hide.mp4"), baseDir: fixtures, log: () => {} }), /Ogiltig selektor i `hide`: \.trasig\[/);
});

test("en förberedelsemodul kan anmäla hemliga värden, och fel som inte är Error-objekt ger ett läsbart meddelande", { timeout: 120_000 }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "av-secret-"));
  tempDirs.push(dir);
  const run = (mode) =>
    render(
      parseScript(
        JSON.stringify({
          url: "../../examples/demo-app/index.html",
          voice: { provider: "none" },
          preview: { gif: false },
          setup: { module: "failing-setup.mjs", with: { mode } },
          steps: [{ say: "Hit kommer vi aldrig." }],
        }),
      ),
      { out: path.join(dir, `${mode}.mp4`), baseDir: fixtures, log: () => {} },
    );
  await assert.rejects(run("secret"), (err) => {
    assert.match(err.message, /Inloggning med ••• nekades/);
    assert.ok(!err.message.includes("hemligt-789"));
    return true;
  });
  await assert.rejects(run("string"), /Förberedelsemodulen failing-setup\.mjs misslyckades: bara en sträng/);
});

test("setup utan module och do är ett fel i manuset", () => {
  assert.throws(() => parseScript(JSON.stringify({ setup: {}, steps: [{ say: "x" }] })), /setup/);
});
