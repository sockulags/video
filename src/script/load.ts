import { readFile } from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import { z } from "zod";
import { ScriptSchema, type Script } from "./schema.js";

export class ScriptError extends Error {
  constructor(
    message: string,
    public readonly issues: string[] = [],
  ) {
    super(issues.length ? `${message}\n${issues.map((i) => `  - ${i}`).join("\n")}` : message);
    this.name = "ScriptError";
  }
}

export function formatIssuePath(p: ReadonlyArray<PropertyKey>): string {
  let out = "";
  for (const seg of p) {
    if (typeof seg === "number") out += `[${seg}]`;
    else out += out ? `.${String(seg)}` : String(seg);
  }
  return out || "(rot)";
}

/** Tolkar ett manus från text (YAML är en övermängd av JSON, så båda fungerar). */
export function parseScript(source: string, origin = "manus"): Script {
  let data: unknown;
  try {
    data = YAML.parse(source);
  } catch (err) {
    throw new ScriptError(`Kunde inte tolka ${origin} som YAML/JSON: ${(err as Error).message}`);
  }
  return validateScript(data, origin);
}

export function validateScript(data: unknown, origin = "manus"): Script {
  const res = ScriptSchema.safeParse(data);
  if (!res.success) {
    throw new ScriptError(`Ogiltigt ${origin}:`, res.error.issues.map(describeIssue));
  }
  return res.data;
}

function describeIssue(issue: z.core.$ZodIssue): string {
  const where = formatIssuePath(issue.path);
  if (issue.code === "invalid_union" && where.includes(".do[")) {
    return `${where}: okänd eller felaktig handling. Giltiga handlingar: goto, click, hover, moveTo, type, typeSecret, press, select, check, uncheck, upload, scroll, highlight, expect, expectNot, expectUrl, wait, waitFor, waitForUrl, waitForAnimations, closeTab, card, eval. Se docs/MANUS.md.`;
  }
  return `${where}: ${issue.message}`;
}

export async function loadScriptFile(file: string): Promise<Script> {
  const abs = path.resolve(file);
  let text: string;
  try {
    text = await readFile(abs, "utf8");
  } catch (err) {
    throw new ScriptError(`Kunde inte läsa manus ${abs}: ${(err as Error).message}`);
  }
  // Ta bort eventuell BOM (vanligt när filer skrivs med PowerShell/Notepad på Windows).
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return parseScript(text, path.basename(abs));
}
