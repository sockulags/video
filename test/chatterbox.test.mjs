// Chatterbox (röstkloning). Den riktiga modellen kräver PyTorch och helst ett grafikkort, så här
// körs arbetsskriptet mot låtsasversioner av `chatterbox` och `torch` (test/fixtures/chatterbox-stub).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ChatterboxEngine, chatterboxLanguage } from "../dist/tts/chatterbox.js";
import { Narrator, resolveVoiceOptions } from "../dist/tts/index.js";
import { TtsSetupError } from "../dist/tts/types.js";
import { parseScript, ScriptError } from "../dist/script/load.js";
import { ffmpeg } from "../dist/util/ffmpeg.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const stub = path.join(here, "fixtures", "chatterbox-stub");

function findPython() {
  for (const cmd of process.platform === "win32" ? ["python", "py"] : ["python3", "python"]) {
    try {
      execFileSync(cmd, ["-c", "import numpy"], { stdio: "ignore" });
      return cmd;
    } catch {
      /* nästa */
    }
  }
  return undefined;
}
const python = findPython();

async function withHome(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "av-cb-"));
  const saved = { home: process.env.AGENT_VIDEO_HOME, py: process.env.AGENT_VIDEO_CHATTERBOX_PYTHON, pp: process.env.PYTHONPATH, log: process.env.CHATTERBOX_STUB_LOG };
  process.env.AGENT_VIDEO_HOME = path.join(dir, "home");
  try {
    return await fn(dir);
  } finally {
    for (const [k, v] of [["AGENT_VIDEO_HOME", saved.home], ["AGENT_VIDEO_CHATTERBOX_PYTHON", saved.py], ["PYTHONPATH", saved.pp], ["CHATTERBOX_STUB_LOG", saved.log]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(dir, { recursive: true, force: true });
  }
}

/** Ett referensklipp: tystnad, en ton i `seconds` sekunder, tystnad. */
async function makeReference(file, seconds = 6, freq = 330) {
  await ffmpeg([
    "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo:d=0.5",
    "-f", "lavfi", "-i", `sine=frequency=${freq}:sample_rate=44100:duration=${seconds}`,
    "-filter_complex", "[1:a]aformat=channel_layouts=stereo[s];[0:a][s]concat=n=2:v=0:a=1",
    file,
  ]);
}

test("manuset tar emot chatterbox med inställningar, och okända inställningar ger fel", () => {
  const s = parseScript(
    "steps:\n  - say: Hej\nvoice:\n  provider: chatterbox\n  voice: röster/jag.wav\n  chatterbox: { exaggeration: 0.7, cfgWeight: 0.3, seed: 4 }\n",
  );
  assert.equal(s.voice.provider, "chatterbox");
  assert.deepEqual(s.voice.chatterbox, { exaggeration: 0.7, cfgWeight: 0.3, seed: 4 });
  assert.throws(
    () => parseScript("steps:\n  - say: Hej\nvoice:\n  provider: chatterbox\n  chatterbox: { pitch: 2 }\n"),
    ScriptError,
  );
});

test("referensklippet anges relativt manuset", () => {
  const base = path.resolve("/projekt/demo");
  const v = resolveVoiceOptions({ provider: "chatterbox", voice: "röster/jag.wav" }, base);
  assert.equal(v.voice, path.join(base, "röster", "jag.wav"));
  assert.equal(v.language, "sv-SE");
  assert.equal(resolveVoiceOptions({ provider: "chatterbox" }, base).voice, "", "utan klipp används den inbyggda rösten");
  // Piper-röster är namn, inte sökvägar.
  assert.equal(resolveVoiceOptions({ provider: "piper", voice: "sv_SE-nst-medium" }, base).voice, "sv_SE-nst-medium");
});

test("språkkoder blir Chatterbox-koder", () => {
  assert.equal(chatterboxLanguage("sv-SE"), "sv");
  assert.equal(chatterboxLanguage("en_US"), "en");
  assert.equal(chatterboxLanguage("nb-NO"), "no");
});

test("cachenyckeln följer referensklippets innehåll och inställningarna", async () => {
  await withHome(async (dir) => {
    const ref = path.join(dir, "röst.wav");
    await writeFile(ref, "ett");
    const key = (opts = {}) => new ChatterboxEngine(resolveVoiceOptions({ provider: "chatterbox", voice: ref, ...opts })).cacheKey();
    const first = key();
    assert.equal(key(), first, "samma klipp och inställningar ger samma nyckel");
    assert.notEqual(key({ chatterbox: { seed: 1 } }), first);
    assert.notEqual(key({ speed: 0.9 }), first);
    await writeFile(ref, "två");
    assert.notEqual(key(), first, "ett utbytt klipp med samma namn ger ny nyckel");
    assert.throws(() => key({ voice: path.join(dir, "saknas.wav") }), TtsSetupError);
  });
});

test("utan installation säger Chatterbox hur den installeras", async () => {
  await withHome(async () => {
    delete process.env.AGENT_VIDEO_CHATTERBOX_PYTHON;
    const engine = new ChatterboxEngine(resolveVoiceOptions({ provider: "chatterbox" }));
    await assert.rejects(engine.synthesize("Hej.", path.join(os.tmpdir(), "x.wav")), (err) => {
      assert.ok(err instanceof TtsSetupError);
      assert.match(err.message, /setup --provider chatterbox/);
      return true;
    });
  });
});

test("ett språk som Chatterbox inte kan ger ett tydligt fel", async () => {
  const engine = new ChatterboxEngine(resolveVoiceOptions({ provider: "chatterbox", language: "is-IS" }));
  await assert.rejects(engine.synthesize("Halló.", path.join(os.tmpdir(), "x.wav")), /kan inte tala "is-IS"/);
});

test("klonar rösten via arbetsskriptet: referensen förbereds en gång, svenska och fröet skickas med", { skip: !python && "Python med numpy saknas" }, async () => {
  await withHome(async (dir) => {
    process.env.AGENT_VIDEO_CHATTERBOX_PYTHON = python;
    process.env.PYTHONPATH = stub;
    const stubLog = path.join(dir, "anrop.jsonl");
    process.env.CHATTERBOX_STUB_LOG = stubLog;
    const ref = path.join(dir, "min röst.mp3");
    await makeReference(ref);
    const logs = [];
    const narrator = new Narrator(
      resolveVoiceOptions({ provider: "chatterbox", voice: ref, chatterbox: { seed: 7, exaggeration: 0.6 } }),
      dir,
      (m) => logs.push(m),
    );
    try {
      const n = await narrator.narrate("Hej och välkommen. Här är en mening till.");
      assert.equal(n.cues.filter((c) => c.pcm).length, 2);
      assert.ok(n.duration > 2, `talet ska ha längd, fick ${n.duration}`);
    } finally {
      await narrator.close();
    }
    const calls = (await readFile(stubLog, "utf8")).trim().split("\n").map((l) => JSON.parse(l));
    const prepared = calls.filter((c) => c.call === "prepare_conditionals");
    assert.equal(prepared.length, 1, "referensen förbereds bara en gång");
    assert.match(prepared[0].ref, /chatterbox-voices[\\/][0-9a-f]{16}\.wav$/, "mp3-klippet görs om till wav i datakatalogen");
    assert.ok(existsSync(prepared[0].ref));
    const generated = calls.filter((c) => c.call === "generate");
    assert.equal(generated.length, 2);
    for (const g of generated) {
      assert.equal(g.language, "sv");
      assert.equal(g.seed, 7);
      assert.equal(g.exaggeration, 0.6);
      assert.equal(g.conds, `ref:${prepared[0].ref}`);
    }
    assert.ok(logs.some((m) => /kör på processorn/.test(m)), "loggen säger var modellen körs");
  });
});

test("hastighet ändras i efterhand, och fel från modellen kommer fram", { skip: !python && "Python med numpy saknas" }, async () => {
  await withHome(async (dir) => {
    process.env.AGENT_VIDEO_CHATTERBOX_PYTHON = python;
    process.env.PYTHONPATH = stub;
    const text = "En mening som är lagom lång för att mäta tempot.";
    const length = async (speed) => {
      const narrator = new Narrator(resolveVoiceOptions({ provider: "chatterbox", speed }), dir, () => {});
      try {
        return (await narrator.narrate(text)).duration;
      } finally {
        await narrator.close();
      }
    };
    const normal = await length(1);
    const fast = await length(1.25);
    assert.ok(Math.abs(fast - normal / 1.25) < 0.15, `normal ${normal.toFixed(2)} s, snabb ${fast.toFixed(2)} s`);

    const engine = new ChatterboxEngine(resolveVoiceOptions({ provider: "chatterbox" }));
    try {
      await assert.rejects(engine.synthesize("KRASCH", path.join(dir, "fel.wav")), /Chatterbox-fel: .*låtsasfel/);
    } finally {
      await engine.close();
    }
  });
});

test("för kort referensklipp avvisas", { skip: !python && "Python med numpy saknas" }, async () => {
  await withHome(async (dir) => {
    process.env.AGENT_VIDEO_CHATTERBOX_PYTHON = python;
    process.env.PYTHONPATH = stub;
    const ref = path.join(dir, "kort.wav");
    await makeReference(ref, 1.5);
    const engine = new ChatterboxEngine(resolveVoiceOptions({ provider: "chatterbox", voice: ref }));
    try {
      await assert.rejects(engine.synthesize("Hej.", path.join(dir, "x.wav")), (err) => err instanceof TtsSetupError && /5–15 sekunder/.test(err.message));
    } finally {
      await engine.close();
    }
  });
});
