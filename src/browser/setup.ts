import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { BrowserContext, Page } from "playwright";
import type { Script } from "../script/schema.js";
import type { Logger } from "../util/log.js";
import { Director, PACES, describeAction } from "./director.js";

/** Det som gjordes utanför bild – skrivs i rapporten så att en granskare ser det. */
export interface SetupReport {
  module?: string;
  actions: string[];
}

export class SetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SetupError";
  }
}

export interface SetupOptions {
  script: Script;
  page: Page;
  context: BrowserContext;
  baseDir: string;
  /** Manusets `url`, upplöst. */
  baseUrl: string | undefined;
  viewport: { width: number; height: number };
  log: Logger;
}

export interface SetupResult {
  report: SetupReport;
  /** Värden från typeSecret i förberedelsen – ska maskeras i rapporten. */
  secrets: string[];
}

/** Argumentet som en förberedelsemodul får. */
export interface SetupModuleInput {
  page: Page;
  context: BrowserContext;
  script: Script;
  /** Manusets `url`, upplöst. */
  url: string | undefined;
  /** Manusets `setup.with`. */
  with: Record<string, unknown>;
  baseDir: string;
  /** Avbryter förberedelsen med ett meddelande. */
  fail: (message: string) => never;
}

/**
 * Kör manusets `setup` innan inspelningen börjar: först modulen, sedan handlingarna.
 * Ingenting av det syns i videon. Används av både `render` och `explore`.
 */
export async function runSetup(o: SetupOptions): Promise<SetupResult | undefined> {
  const setup = o.script.setup;
  if (!setup) return undefined;
  const report: SetupReport = { actions: [] };
  const secrets: string[] = [];
  const fail = (message: string): never => {
    throw new SetupError(message);
  };

  if (setup.module) {
    const file = path.resolve(o.baseDir, setup.module);
    if (!existsSync(file)) fail(`Förberedelsemodulen ${file} finns inte.`);
    report.module = setup.module;
    o.log(`Förberedelse: kör ${setup.module} (utanför bild).`);
    let mod: { default?: unknown };
    try {
      mod = (await import(pathToFileURL(file).href)) as { default?: unknown };
    } catch (err) {
      return fail(`Förberedelsemodulen ${file} kunde inte läsas in: ${(err as Error).message.split("\n")[0]}`);
    }
    if (typeof mod.default !== "function") fail(`${file} måste ha en default-export som är en funktion.`);
    const input: SetupModuleInput = {
      page: o.page,
      context: o.context,
      script: o.script,
      url: o.baseUrl,
      with: setup.with ?? {},
      baseDir: o.baseDir,
      fail,
    };
    try {
      await (mod.default as (i: SetupModuleInput) => unknown)(input);
    } catch (err) {
      if (err instanceof SetupError) throw err;
      fail(`Förberedelsemodulen ${setup.module} misslyckades: ${(err as Error).message.split("\n")[0]}`);
    }
  }

  if (setup.do?.length) {
    o.log(`Förberedelse: ${setup.do.length} handlingar (utanför bild).`);
    const director = new Director({
      page: o.page,
      pace: PACES.fast,
      baseUrl: o.baseUrl,
      viewport: o.viewport,
      now: () => 0,
      baseDir: o.baseDir,
    });
    try {
      for (const action of setup.do) {
        try {
          await director.perform(action);
        } catch (err) {
          fail(director.redact(`Förberedelse, handling "${describeAction(action)}": ${(err as Error).message}`));
        }
        report.actions.push(director.redact(describeAction(action)));
      }
    } finally {
      secrets.push(...director.secrets);
    }
  }
  return { report, secrets };
}

/** `hide` i manuset som en lista. */
export function hiddenSelectors(script: Script): string[] {
  if (!script.hide) return [];
  return Array.isArray(script.hide) ? script.hide : [script.hide];
}

/**
 * Körs i sidan före sidans egna skript, på varje sida och efter varje navigering.
 * Regeln läggs i dokumentets egna stilmallar, så den finns redan innan sidan har ett rotelement.
 * Allt här serialiseras – inga referenser utanför funktionen.
 */
export function hideInit(selectors: string[]): void {
  const apply = () => {
    try {
      const sheet = new CSSStyleSheet();
      for (const s of selectors) {
        try {
          sheet.insertRule(`${s} { visibility: hidden !important; }`, sheet.cssRules.length);
        } catch {
          /* ogiltig selektor – hoppas över */
        }
      }
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      return true;
    } catch {
      return false;
    }
  };
  if (apply()) return;
  const viaElement = () => {
    const style = document.createElement("style");
    style.textContent = selectors.map((s) => `${s} { visibility: hidden !important; }`).join("\n");
    (document.head ?? document.documentElement).appendChild(style);
  };
  if (document.documentElement) viaElement();
  else document.addEventListener("DOMContentLoaded", viaElement, { once: true });
}
