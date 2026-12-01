// Integrationstest: alla handlingstyper mot en testsida. Manuset innehåller egna
// `eval`-kontroller som kastar fel om en handling inte fick avsedd effekt.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadScriptFile, render } from "../dist/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));

for (const name of ["actions", "server"]) {
  test(`manus ${name}.yaml renderas utan fel`, { timeout: 120_000 }, async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), `av-${name}-`));
    const file = path.join(here, "fixtures", `${name}.yaml`);
    const script = { ...(await loadScriptFile(file)), scale: 1 };
    const res = await render(script, { out: path.join(dir, `${name}.mp4`), baseDir: path.dirname(file), log: () => {} });
    assert.ok(res.duration > 2);
    assert.ok(res.frames > 10);
  });
}
