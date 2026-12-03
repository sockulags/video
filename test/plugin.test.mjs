import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const json = (file) => JSON.parse(readFileSync(path.join(root, file), "utf8"));

test("pluginversionerna följer package.json", () => {
  const { version } = json("package.json");
  assert.equal(json(".claude-plugin/plugin.json").version, version);
  assert.equal(json(".codex-plugin/plugin.json").version, version);
});

test("marketplace pekar på pluginet i repots rot", () => {
  const plugin = json(".claude-plugin/marketplace.json").plugins.find((p) => p.name === "agent-video");
  assert.equal(plugin?.source, "./");
});

test("skillen startar programmet via pluginets startskript", () => {
  const skill = readFileSync(path.join(root, "skills", "agent-video", "SKILL.md"), "utf8");
  assert.match(skill, /^---\r?\nname: agent-video\r?\n/);
  const launcher = skill.match(/\$\{CLAUDE_PLUGIN_ROOT\}\/(scripts\/[\w.-]+\.mjs)/)?.[1];
  assert.ok(launcher, "skillen nämner inget startskript");
  assert.ok(existsSync(path.join(root, launcher)), `${launcher} finns inte`);
  for (const doc of skill.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([\w./-]+\.md)/g))
    assert.ok(existsSync(path.join(root, doc[1])), `${doc[1]} finns inte`);
});

test("paketet tar med skillen", () => {
  assert.ok(json("package.json").files.includes("skills"));
});
