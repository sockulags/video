import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Frame, type Page } from "playwright";
import { hiddenSelectors, hideInit, invalidSelectors, runSetup } from "./browser/setup.js";
import { loadScriptFile } from "./script/load.js";
import type { Script } from "./script/schema.js";
import { inspectDirFor, purgeStale } from "./util/cleanup.js";
import type { Logger } from "./util/log.js";
import { startServer, type RunningServer } from "./util/server.js";

export interface Interactive {
  role: string;
  name: string;
  /** Föreslagen selektor (stabilast först). */
  selector: string;
  alternatives: string[];
  frame?: string;
}

/** Synliga, interaktiva element med färdiga selektorer – i huvudsidan och i iframes. */
export async function collectInteractive(page: Page, limit = 80): Promise<Interactive[]> {
  const out: Interactive[] = [];
  const frames = page.frames();
  for (const frame of frames) {
    const items = await collectInFrame(frame).catch(() => []);
    let framePrefix: string | undefined;
    if (frame !== page.mainFrame()) {
      const el = await frame.frameElement().catch(() => null);
      const sel = await el
        ?.evaluate((n) => { const e = n as Element; return e.id ? `iframe#${e.id}` : e.getAttribute("name") ? `iframe[name="${e.getAttribute("name")}"]` : e.getAttribute("title") ? `iframe[title="${e.getAttribute("title")}"]` : "iframe"; })
        .catch(() => "iframe");
      framePrefix = sel ?? "iframe";
    }
    for (const it of items) {
      const pre = framePrefix ? `${framePrefix} >>> ` : "";
      out.push({ ...it, selector: pre + it.selector, alternatives: it.alternatives.map((a) => pre + a), frame: framePrefix });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

async function collectInFrame(frame: Frame): Promise<Omit<Interactive, "frame">[]> {
  return frame.evaluate(() => {
    const res: { role: string; name: string; selector: string; alternatives: string[] }[] = [];
    const els = document.querySelectorAll<HTMLElement>(
      "button, a[href], input, select, textarea, summary, [role=button], [role=link], [role=tab], [role=checkbox], [role=radio], [role=menuitem], [role=switch], [role=option], [contenteditable=true]",
    );
    const nameCounts = new Map<string, number>();
    const entries: { el: HTMLElement; role: string; name: string }[] = [];
    for (const el of Array.from(els)) {
      const r = el.getBoundingClientRect();
      const st = getComputedStyle(el);
      if (!r.width || !r.height || st.visibility === "hidden" || st.display === "none") continue;
      if (el.closest("agent-video-overlay")) continue;
      const tag = el.tagName.toLowerCase();
      const type = (el as HTMLInputElement).type;
      const role =
        el.getAttribute("role") ??
        (tag === "a" ? "link" : tag === "select" ? "combobox" : tag === "textarea" ? "textbox" : tag === "summary" ? "button" : tag === "input"
          ? type === "checkbox" ? "checkbox" : type === "radio" ? "radio" : type === "submit" || type === "button" ? "button" : "textbox"
          : el.isContentEditable ? "textbox" : "button");
      const labelled = el.getAttribute("aria-labelledby");
      const labelEl = (el as HTMLInputElement).labels?.[0];
      const name = (
        el.getAttribute("aria-label") ??
        (labelled ? document.getElementById(labelled)?.textContent : null) ??
        labelEl?.textContent ??
        (tag === "input" ? (el as HTMLInputElement).value && type !== "text" ? (el as HTMLInputElement).value : "" : el.textContent) ??
        ""
      )
        .trim()
        .replace(/\s+/g, " ")
        .slice(0, 50);
      const key = `${role}|${name}`;
      nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
      entries.push({ el, role, name });
    }
    for (const { el, role, name } of entries) {
      const alts: string[] = [];
      const unique = nameCounts.get(`${role}|${name}`) === 1;
      if (name && unique) alts.push(`role=${role}[name="${name.replace(/"/g, '\\"')}"]`);
      const tid = el.getAttribute("data-testid") ?? el.getAttribute("data-test-id") ?? el.getAttribute("data-test");
      if (tid) alts.push(`[data-testid="${tid}"]`);
      if (el.id && /^[A-Za-z][\w-]*$/.test(el.id)) alts.push(`#${el.id}`);
      const ph = (el as HTMLInputElement).placeholder;
      if (ph) alts.push(`[placeholder="${ph}"]`);
      if (!alts.length && name) alts.push(`role=${role}[name="${name.replace(/"/g, '\\"')}"] (OBS: ${nameCounts.get(`${role}|${name}`)} träffar)`);
      if (!alts.length) continue;
      res.push({ role, name, selector: alts[0], alternatives: alts.slice(1) });
    }
    return res;
  });
}

export interface ExploreResult {
  url: string;
  title: string;
  screenshot: string;
  elements: Interactive[];
  headings: string[];
  cleanup: string;
}

/**
 * Öppnar en sida (eller manusets `url`, med dess server och inloggning) och
 * listar vad som går att interagera med – så att agenten kan skriva rätt
 * selektorer innan första inspelningen. Skärmbilden städas med `agent-video clean --all`.
 */
export async function explore(target: string, log: Logger): Promise<ExploreResult> {
  await purgeStale().catch(() => {});
  let script: Script | undefined;
  let baseDir = process.cwd();
  let url = target;
  if (/\.(ya?ml|json)$/i.test(target) && existsSync(target)) {
    script = await loadScriptFile(target);
    baseDir = path.dirname(path.resolve(target));
    if (!script.url) throw new Error("Manuset saknar `url`.");
    url = script.url;
  }
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = pathToFileURL(path.resolve(baseDir, url)).toString();

  let server: RunningServer | undefined;
  const browser = await chromium
    .launch({ channel: script?.browser?.channel && script.browser.channel !== "chromium" ? script.browser.channel : undefined })
    .catch(() => (process.platform === "win32" ? chromium.launch({ channel: "msedge" }) : Promise.reject(new Error("Kunde inte starta webbläsaren. Kör `agent-video setup`."))));
  try {
    if (script?.server) server = await startServer(script.server, baseDir, log, url);
    const ctx = await browser.newContext({
      viewport: script?.viewport ?? { width: 1280, height: 720 },
      locale: script?.browser?.locale ?? "sv-SE",
      colorScheme: script?.browser?.colorScheme ?? "light",
      storageState: script?.browser?.storageState ? path.resolve(baseDir, script.browser.storageState) : undefined,
      ignoreHTTPSErrors: script?.browser?.ignoreHTTPSErrors,
    });
    const hidden = script ? hiddenSelectors(script) : [];
    if (hidden.length) await ctx.addInitScript(hideInit, hidden);
    const page = await ctx.newPage();
    const badHide = await invalidSelectors(page, hidden);
    if (badHide.length) throw new Error(`Ogiltig selektor i \`hide\`: ${badHide.join(", ")}. Inget hade dolts. Rätta manuset.`);
    // Samma förberedelse som vid inspelning, annars listas inloggningssidans element.
    if (script) {
      await runSetup({
        script: { ...script, url },
        page,
        context: ctx,
        baseDir,
        baseUrl: url,
        viewport: script.viewport ?? { width: 1280, height: 720 },
        log,
      });
    }
    await page.goto(url, { waitUntil: "load" });
    await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
    const dir = inspectDirFor(`explore:${url}`);
    await mkdir(dir, { recursive: true });
    const screenshot = path.join(dir, "sida.png");
    await page.screenshot({ path: screenshot });
    const headings = await page
      .$$eval("h1, h2, h3", (hs) => hs.map((h) => `${h.tagName.toLowerCase()}: ${(h.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 80)}`).slice(0, 20))
      .catch(() => []);
    return {
      url: page.url(),
      title: await page.title(),
      screenshot,
      elements: await collectInteractive(page),
      headings,
      cleanup: "agent-video clean --all",
    };
  } finally {
    await browser.close().catch(() => {});
    await server?.stop().catch(() => {});
  }
}
