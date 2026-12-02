import { test } from "node:test";
import assert from "node:assert/strict";
import { splitIntoCues, wrapCue, MAX_CUE_CHARS, toSpokenText } from "../dist/tts/chunk.js";
import { finalizeCues, toSrt, toVtt, concatList } from "../dist/render/subtitles.js";
import { mix, SAMPLE_RATE } from "../dist/render/audio.js";
import { parseScript, ScriptError } from "../dist/script/load.js";
import { buildSsml } from "../dist/tts/azure.js";
import { Narrator, quietestSplit, resolveVoiceOptions } from "../dist/tts/index.js";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

test("delar upp repliker i meningar och respekterar förkortningar", () => {
  assert.deepEqual(splitIntoCues("Hej! Klicka t.ex. på Spara. Klart?"), ["Hej!", "Klicka t.ex. på Spara.", "Klart?"]);
  assert.deepEqual(splitIntoCues("   "), []);
});

test("långa meningar delas vid naturliga ställen och blir inte för långa", () => {
  const s =
    "När du har fyllt i alla obligatoriska fält i formuläret, och kontrollerat att uppgifterna stämmer, klickar du på knappen Skicka längst ner på sidan så sparas allt.";
  const parts = splitIntoCues(s);
  assert.ok(parts.length >= 2);
  assert.equal(parts.join(" "), s);
  for (const p of parts) assert.ok(p.length <= MAX_CUE_CHARS + 15, p);
});

test("rösten läser en hel mening i ett svep, och bara textningen delas", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "av-narr-"));
  try {
    const long =
      "För att formuläret ska gå att publicera måste organisationen också ha mejl påslaget och medsökande aktiverat.";
    const narrator = new Narrator(resolveVoiceOptions({ provider: "none" }), dir, () => {});
    const { cues, duration } = await narrator.narrate(`Kort mening. ${long}`);
    assert.ok(splitIntoCues(long).length >= 2, "meningen ska vara lång nog att delas i textningen");
    assert.deepEqual(cues.map((c) => c.text), ["Kort mening.", ...splitIntoCues(long)]);
    // Två meningar ger två ljudklipp, hur många undertexter den långa än får.
    assert.equal(cues.filter((c) => c.pcm).length, 2);
    const [, first, ...rest] = cues;
    assert.ok(first.pcm, "den långa meningens första undertext bär ljudet");
    const spoken = [first, ...rest].reduce((n, c) => n + c.duration, 0);
    assert.ok(Math.abs(spoken - first.pcm.duration) < 0.001, "undertexterna täcker hela meningens ljud");
    for (let i = 2; i < cues.length; i++) assert.ok(Math.abs(cues[i].offset - (cues[i - 1].offset + cues[i - 1].duration)) < 0.001);
    assert.ok(Math.abs(duration - (cues.at(-1).offset + cues.at(-1).duration)) < 0.001);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("textningen byter i en paus i ljudet", () => {
  // En sekund ton, 0,2 s tystnad från 1,1 s, sedan ton igen. Den beräknade punkten är 1,0 s.
  const samples = new Int16Array(2 * SAMPLE_RATE).fill(8000);
  samples.fill(0, Math.round(1.1 * SAMPLE_RATE), Math.round(1.3 * SAMPLE_RATE));
  const at = quietestSplit({ samples, duration: 2 }, 1.0);
  assert.ok(at >= 1.1 && at <= 1.3, `delningen hamnade på ${at}`);
});

test("radbrytning ger högst två balanserade rader", () => {
  const lines = wrapCue("Uppgiften hamnar direkt överst i listan, och räknaren längst ner uppdateras.");
  assert.equal(lines.length, 2);
  assert.ok(lines[0].endsWith(","));
  assert.deepEqual(wrapCue("Kort text."), ["Kort text."]);
});

test("undertexter: minsta visningstid, inga överlapp, korta luckor fylls", () => {
  const cues = finalizeCues([
    { start: 1, end: 1.3, text: "a" },
    { start: 1.9, end: 3, text: "b" },
    { start: 3.2, end: 4, text: "c" },
  ]);
  assert.equal(cues[0].end, 1.9); // förlängd till min 1.2 s men stoppas av nästa
  assert.equal(cues[1].end, 3.2); // lucka < 0.45 s fylls
  for (let i = 1; i < cues.length; i++) assert.ok(cues[i - 1].end <= cues[i].start);
});

test("SRT och VTT har korrekt tidsformat", () => {
  const cues = [{ start: 61.5, end: 3725.042, text: "Hej" }];
  assert.match(toSrt(cues), /^1\n00:01:01,500 --> 01:02:05,042\nHej\n/);
  assert.match(toVtt(cues), /^WEBVTT\n\n00:01:01\.500 --> 01:02:05\.042\nHej\n/);
});

test("concat-lista hanterar Windows-sökvägar och apostrofer", () => {
  const txt = concatList([{ file: "C:\\Users\\Ann's\\f1.jpg", duration: 0.5 }]);
  assert.ok(txt.includes("file 'C:/Users/Ann'\\''s/f1.jpg'"));
  assert.ok(txt.trim().endsWith("file 'C:/Users/Ann'\\''s/f1.jpg'"));
});

test("ljudmix placerar klipp på rätt sampel och klipper inte över", () => {
  const pcm = { samples: new Int16Array(SAMPLE_RATE / 10).fill(30000), duration: 0.1 };
  const out = mix([{ pcm, at: 0.5 }, { pcm, at: 0.5 }], 1);
  assert.equal(out.length, SAMPLE_RATE);
  assert.equal(out[Math.round(0.4 * SAMPLE_RATE)], 0);
  assert.equal(out[Math.round(0.55 * SAMPLE_RATE)], 32767);
});

test("manus: giltigt YAML accepteras", () => {
  const s = parseScript(`
url: http://localhost:3000
steps:
  - say: "Hej"
    do:
      - click: "#a"
      - type: "text"
        into: "#b"
      - select: "#c"
        option: "X"
`);
  assert.equal(s.steps.length, 1);
  assert.equal(s.steps[0].do.length, 3);
});

test("manus: tydliga fel med sökväg till felet", () => {
  assert.throws(
    () => parseScript(`steps:\n  - say: hej\n    do:\n      - klicka: "#a"\n`),
    (err) => err instanceof ScriptError && /steps\[0\]\.do\[0\]/.test(err.message) && /Giltiga handlingar/.test(err.message),
  );
  assert.throws(() => parseScript(`steps:\n  - pause: 1\n`), /minst `say`, `caption` eller `do`/);
  assert.throws(() => parseScript(`steps: []\n`), ScriptError);
  assert.throws(() => parseScript(`url: [\n`), /YAML/);
});

test("Azure SSML escapas och får hastighet", () => {
  const ssml = buildSsml("A & <B>", { voice: "sv-SE-SofieNeural", language: "sv-SE", speed: 0.9, volume: 1 });
  assert.ok(ssml.includes("A &amp; &lt;B&gt;"));
  assert.ok(ssml.includes('rate="-10%"'));
  assert.ok(ssml.includes('name="sv-SE-SofieNeural"'));
});

test("förkortningar skrivs ut i talet (men inte i undertexten)", () => {
  assert.equal(toSpokenText("Välj t.ex. Excel, bl.a. för att spara 20 % tid."), "Välj till exempel Excel, bland annat för att spara 20 procent tid.");
  assert.equal(toSpokenText("Det kostar 99 kr. Ett krav."), "Det kostar 99 kronor. Ett krav.");
  assert.equal(toSpokenText("t.ex.", "en-US"), "t.ex.");
});

test("bakgrundsmusik sänks under tal och går upp igen efteråt", async () => {
  const { addMusic, SAMPLE_RATE: SR } = await import("../dist/render/audio.js");
  const voice = new Int16Array(SR * 6);
  const music = { samples: new Int16Array(SR).fill(10000), duration: 1 };
  const out = addMusic(voice, music, [{ start: 2, end: 3 }], { volume: 0.5, duckTo: 0.2 });
  const at = (t) => out[Math.round(t * SR)];
  assert.equal(at(1.5), 5000); // full musikvolym
  assert.equal(at(2.5), 1000); // sänkt under tal (0.5 * 0.2)
  assert.equal(at(3.5), 5000); // tillbaka 0.35 s efter talet
  assert.ok(at(0.1) < 1000); // intoning
});

test("kameran: närliggande steg blir en scen, inga små justeringar", async () => {
  const { planCamera } = await import("../dist/render/camera.js");
  const vp = { width: 1280, height: 720 };
  const box = (x, y) => ({ x, y, width: 120, height: 40 });
  const steps = [0, 4, 8, 12].map((s) => ({ start: s, end: s + 4, mode: "auto", hasCard: false }));
  const focus = [
    { t: 0.5, box: box(300, 200) },
    { t: 4.5, box: box(420, 260) },
    { t: 8.5, box: box(350, 320) },
    { t: 12.5, box: box(330, 240) },
  ];
  const moves = planCamera(steps, focus, vp);
  assert.equal(moves.length, 1, JSON.stringify(moves));
  assert.ok(vp.width / moves[0].to.w <= 1.5 + 1e-9);
});

test("kameran: titelkort ger helbild, stort område ger ingen zoom, för korta scener hoppas över", async () => {
  const { planCamera } = await import("../dist/render/camera.js");
  const vp = { width: 1280, height: 720 };
  // Hela bredden -> ingen zoom alls.
  assert.equal(planCamera([{ start: 0, end: 5, mode: "auto", hasCard: false }], [{ t: 1, box: { x: 0, y: 0, width: 1200, height: 600 } }], vp).length, 0);
  // Kort scen (1 s) -> ingen rörelse.
  assert.equal(planCamera([{ start: 0, end: 1, mode: "auto", hasCard: false }], [{ t: 0.2, box: { x: 100, y: 100, width: 50, height: 20 } }], vp).length, 0);
  // Zoom in, sedan titelkort -> ut till helbild.
  const moves = planCamera(
    [
      { start: 0, end: 6, mode: "auto", hasCard: false },
      { start: 6, end: 10, mode: "auto", hasCard: true },
    ],
    [{ t: 1, box: { x: 100, y: 100, width: 50, height: 20 } }],
    vp,
  );
  assert.equal(moves.length, 2);
  assert.deepEqual(moves[1].to, { x: 0, y: 0, w: 1280, h: 720 });
});
