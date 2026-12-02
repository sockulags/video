import path from "node:path";
import type { BrowserContext, Locator, Page } from "playwright";
import type { Action } from "../script/schema.js";
import { collectInteractive } from "../explore.js";

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Ett område där något händer – underlag för kameran. */
export interface FocusEvent {
  t: number;
  box: Box;
}

export interface CheckResult {
  step: number;
  description: string;
  passed: boolean;
  t: number;
  detail?: string;
}

export interface DirectorOptions {
  page: Page;
  pace: Pace;
  baseUrl: string | undefined;
  viewport: { width: number; height: number };
  /** Inspelningens klocka (sekunder). */
  now: () => number;
  baseDir: string;
  /** Anropas när en ny flik tar över (inspelningen ska byta sida). */
  onPageSwitch?: (page: Page) => Promise<void>;
}

export interface Pace {
  /** Multiplikator för musrörelsernas längd. */
  move: number;
  /** Basfördröjning per tecken vid skrivning, sekunder. */
  typeDelay: number;
  /** Paus efter varje steg, sekunder. */
  stepPause: number;
  /** Hur länge pekaren vilar över ett mål innan klick, sekunder. */
  dwell: number;
}

export const PACES: Record<"slow" | "normal" | "fast", Pace> = {
  slow: { move: 1.35, typeDelay: 0.085, stepPause: 1.0, dwell: 0.35 },
  normal: { move: 1.0, typeDelay: 0.06, stepPause: 0.85, dwell: 0.25 },
  fast: { move: 0.75, typeDelay: 0.04, stepPause: 0.45, dwell: 0.15 },
};

export const sleep = (s: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, s * 1000)));

/** Deterministisk slump (samma manus ⇒ samma rörelser). */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

const KEY_LABELS: Record<string, string> = {
  Enter: "⏎ Enter",
  Tab: "⇥ Tab",
  Escape: "Esc",
  Backspace: "⌫",
  Delete: "Del",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Control: "Ctrl",
  Meta: "⊞",
  Shift: "⇧ Shift",
  Alt: "Alt",
  " ": "Mellanslag",
  Space: "Mellanslag",
};

export class ActionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ActionError";
  }
}

/** En kontroll (`expect…`) som inte uppfylldes. */
export class VerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VerificationError";
  }
}

/** Avgränsare för element i iframes: "iframe#betalning >>> role=button[name=Betala]". */
export const FRAME_SEPARATOR = " >>> ";

export class Director {
  private cursor: { x: number; y: number };
  private rand = mulberry32(1234567);
  page: Page;
  private readonly pace: Pace;
  private readonly baseUrl: string | undefined;
  private readonly viewport: { width: number; height: number };
  private readonly now: () => number;
  private readonly baseDir: string;
  private readonly onPageSwitch?: (page: Page) => Promise<void>;
  private readonly tabStack: Page[] = [];
  private readonly newPages: Page[] = [];
  /** Aktuellt steg (1-baserat) – för rapporten. */
  step = 0;
  readonly focus: FocusEvent[] = [];
  readonly checks: CheckResult[] = [];
  readonly evals: { step: number; code: string }[] = [];
  /** Värden från typeSecret – maskeras i allt som skrivs ut. */
  readonly secrets = new Set<string>();
  /** Verifieringsbrickor som ritas ovanpå videon i efterhand. */
  readonly badges: { t: number; label: string }[] = [];

  constructor(o: DirectorOptions) {
    this.page = o.page;
    this.pace = o.pace;
    this.baseUrl = o.baseUrl;
    this.viewport = o.viewport;
    this.now = o.now;
    this.baseDir = o.baseDir;
    this.onPageSwitch = o.onPageSwitch;
    this.cursor = { x: Math.round(o.viewport.width * 0.62), y: Math.round(o.viewport.height * 0.58) };
    this.watchContext(o.page.context());
  }

  /** Fångar nya flikar/popup-fönster som öppnas av en handling. */
  private watchContext(ctx: BrowserContext) {
    ctx.on("page", (p) => this.newPages.push(p));
  }

  private markFocus(box: Box | null) {
    if (box) this.focus.push({ t: this.now(), box: { ...box } });
  }

  /** Om en handling öppnade en ny flik: följ med dit. */
  private async followNewTab(): Promise<void> {
    const p = this.newPages.pop();
    this.newPages.length = 0;
    if (!p || p.isClosed()) return;
    await p.waitForLoadState("load").catch(() => {});
    this.tabStack.push(this.page);
    await this.switchTo(p);
  }

  private async switchTo(p: Page): Promise<void> {
    this.page = p;
    await p.bringToFront().catch(() => {});
    await this.settle();
    await this.onPageSwitch?.(p);
    await this.page.mouse.move(this.cursor.x, this.cursor.y).catch(() => {});
    await this.overlay("setCursor", this.cursor.x, this.cursor.y);
  }

  async closeTab(): Promise<void> {
    const prev = this.tabStack.pop();
    if (!prev) throw new ActionError("closeTab: det finns ingen tidigare flik att gå tillbaka till.");
    const cur = this.page;
    await this.switchTo(prev);
    await cur.close().catch(() => {});
  }

  /** Visar pekaren på startpositionen och synkar den riktiga musen dit. */
  async init(): Promise<void> {
    await this.page.mouse.move(this.cursor.x, this.cursor.y);
    await this.overlay("setCursor", this.cursor.x, this.cursor.y);
  }

  resolveUrl(u: string): string {
    if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return u;
    if (!this.baseUrl) throw new ActionError(`Relativ URL "${u}" kräver att manuset har \`url\`.`);
    return new URL(u, this.baseUrl).toString();
  }

  private async overlay<T = void>(fn: string, ...args: unknown[]): Promise<T | undefined> {
    try {
      return (await this.page.evaluate(
        ([f, a]) => {
          const api = (window as unknown as { __agentVideo?: Record<string, (...x: unknown[]) => unknown> }).__agentVideo;
          return api?.[f as string]?.(...(a as unknown[]));
        },
        [fn, args] as const,
      )) as T;
    } catch {
      // Sidan kan vara mitt i en navigering – överlägget återställs av init-skriptet.
      return undefined;
    }
  }

  async goto(url: string): Promise<void> {
    await this.page.goto(this.resolveUrl(url), { waitUntil: "load" });
    await this.settle();
    await this.overlay("setCursor", this.cursor.x, this.cursor.y);
  }

  /** Väntar kort på att nätverk och animationer lugnat sig. */
  async settle(): Promise<void> {
    await this.page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {});
    await this.page
      .evaluate(() => (document as Document & { fonts?: FontFaceSet }).fonts?.ready.then(() => undefined))
      .catch(() => {});
  }

  /** Flyttar pekaren längs en lätt böjd bana med mjuk acceleration, som en människa. */
  async moveCursor(x: number, y: number): Promise<void> {
    const from = { ...this.cursor };
    const dx = x - from.x;
    const dy = y - from.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1) return;
    const duration = Math.min(1.25, 0.32 + Math.sqrt(dist) * 0.022) * this.pace.move;
    // Kontrollpunkt vinkelrätt mot rörelsen ger en naturlig båge.
    const bend = (this.rand() - 0.5) * Math.min(120, dist * 0.22);
    const cx = from.x + dx / 2 + (-dy / dist) * bend;
    const cy = from.y + dy / 2 + (dx / dist) * bend;
    const start = performance.now();
    for (;;) {
      const elapsed = (performance.now() - start) / 1000;
      const t = Math.min(1, elapsed / duration);
      const e = easeInOut(t);
      const px = (1 - e) * (1 - e) * from.x + 2 * (1 - e) * e * cx + e * e * x;
      const py = (1 - e) * (1 - e) * from.y + 2 * (1 - e) * e * cy + e * e * y;
      // Uppdatera även överlägget direkt – mushändelser över iframes når inte huvudsidan.
      await Promise.all([this.page.mouse.move(px, py), this.overlay("setCursor", px, py)]);
      this.cursor = { x: px, y: py };
      if (t >= 1) break;
      await sleep(1 / 60);
    }
    this.cursor = { x, y };
    await this.overlay("setCursor", x, y);
  }

  private locator(selector: string): Locator {
    const parts = selector.split(FRAME_SEPARATOR);
    if (parts.length === 1) return this.page.locator(selector);
    let frame = this.page.locator(parts[0]).contentFrame();
    for (const p of parts.slice(1, -1)) frame = frame.locator(p).contentFrame();
    return frame.locator(parts[parts.length - 1]);
  }

  private async visible(selector: string, timeout = 15): Promise<Locator> {
    const loc = this.locator(selector);
    try {
      await loc.waitFor({ state: "visible", timeout: timeout * 1000 });
    } catch (err) {
      const count = await loc.count().catch(() => 0);
      const msg = (err as Error).message.split("\n")[0];
      if (count > 1) throw new ActionError(`Selektorn "${selector}" matchar ${count} element – gör den mer specifik. (${msg})`);
      if (count === 0) {
        const hints = await this.interactiveHints();
        throw new ActionError(
          `Hittade inget element för "${selector}" inom ${timeout} s.` +
            (hints.length ? `\nSynliga klickbara element på sidan (${this.page.url()}):\n${hints.map((h) => `  ${h}`).join("\n")}` : ""),
        );
      }
      throw new ActionError(`Elementet "${selector}" blev aldrig synligt inom ${timeout} s.`);
    }
    return loc;
  }

  /** Förslag på selektorer för synliga, interaktiva element – hjälper agenten att rätta sitt manus. */
  private async interactiveHints(): Promise<string[]> {
    const items = await collectInteractive(this.page, 25).catch(() => []);
    return items.map((i) => [i.selector, ...i.alternatives].join("  eller  "));
  }

  /**
   * Mjukscrollar elementet till mitten om det inte redan syns helt i bild. "I bild" betyder mer än
   * att det ligger inom fönstret: en scrollbar behållare får inte klippa det, och inget annat, till
   * exempel en fast sidfot, får ligga över dess mitt. Annars siktar pekaren på en punkt där
   * elementet inte syns, och webbläsaren scrollar först i samma ögonblick som klicket sker.
   */
  async scrollIntoView(loc: Locator): Promise<void> {
    // Koden körs i sidan och måste vara fristående.
    const needs = await loc.evaluate((el) => {
      const r = el.getBoundingClientRect();
      let top = Math.max(r.top, 0);
      let left = Math.max(r.left, 0);
      let bottom = Math.min(r.bottom, window.innerHeight);
      let right = Math.min(r.right, window.innerWidth);
      let roomY = window.innerHeight;
      let roomX = window.innerWidth;
      for (let p = el.parentElement; p; p = p.parentElement) {
        const s = getComputedStyle(p);
        if (!/auto|scroll|hidden|clip/.test(`${s.overflowX} ${s.overflowY}`)) continue;
        const c = p.getBoundingClientRect();
        top = Math.max(top, c.top);
        left = Math.max(left, c.left);
        bottom = Math.min(bottom, c.bottom);
        right = Math.min(right, c.right);
        roomY = Math.min(roomY, c.height);
        roomX = Math.min(roomX, c.width);
      }
      // Ett element som är större än sin yta kan aldrig synas helt. Då räcker det att ytan är fylld.
      if (bottom - top < Math.min(r.height, roomY) - 1 || right - left < Math.min(r.width, roomX) - 1) return true;
      const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
      if (!hit) return true;
      // En förälder i träffpunkten räknas som synligt: så ser en dold inmatning med ritad etikett ut.
      return !(el.contains(hit) || hit.contains(el));
    });
    if (!needs) return;
    await loc.evaluate((el) => el.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" }));
    await this.waitScrollEnd();
  }

  private async waitScrollEnd(): Promise<void> {
    let last = "";
    let stable = 0;
    for (let i = 0; i < 60 && stable < 3; i++) {
      await sleep(0.05);
      const now = await this.page
        .evaluate(() => {
          // Ta även med scrollbara behållare (inte bara fönstret).
          let s = `${scrollX},${scrollY}`;
          document.querySelectorAll("*").forEach((el) => {
            if (el.scrollTop || el.scrollLeft) s += `|${el.scrollTop},${el.scrollLeft}`;
          });
          return s;
        })
        .catch(() => last);
      stable = now === last ? stable + 1 : 0;
      last = now;
    }
    await sleep(0.15);
  }

  /** Punkt att sikta på: elementets mitt, men inom fönstret. */
  private async target(loc: Locator, selector: string): Promise<{ x: number; y: number; box: { x: number; y: number; width: number; height: number } }> {
    const box = await loc.boundingBox();
    if (!box) throw new ActionError(`Elementet "${selector}" har ingen position (dolt eller borttaget).`);
    const x = Math.min(this.viewport.width - 4, Math.max(4, box.x + box.width / 2));
    const y = Math.min(this.viewport.height - 4, Math.max(4, box.y + box.height / 2));
    return { x, y, box };
  }

  async click(selector: string, opts: { button?: "left" | "right" | "middle"; double?: boolean } = {}): Promise<void> {
    const loc = await this.visible(selector);
    await this.scrollIntoView(loc);
    const { x, y, box } = await this.target(loc, selector);
    this.markFocus(box);
    await this.moveCursor(x, y);
    await sleep(this.pace.dwell);
    await this.overlay("ripple", x, y);
    try {
      await loc.click({
        position: { x: x - box.x, y: y - box.y },
        button: opts.button,
        clickCount: opts.double ? 2 : 1,
        timeout: 10_000,
      });
    } catch (err) {
      throw new ActionError(`Kunde inte klicka på "${selector}": ${(err as Error).message.split("\n")[0]}`);
    }
    await sleep(0.2);
    await this.waitForAnimations(1.5);
  }

  /** Väntar tills sidans (ändliga) animationer och övergångar är klara. */
  async waitForAnimations(maxSeconds = 5): Promise<void> {
    const deadline = performance.now() + maxSeconds * 1000;
    while (performance.now() < deadline) {
      const running = await this.page
        .evaluate(() =>
          document.getAnimations().filter((a) => {
            if (a.playState !== "running") return false;
            const timing = a.effect?.getComputedTiming();
            if (!timing || timing.endTime === Infinity || timing.iterations === Infinity) return false; // t.ex. laddsnurror
            const target = (a.effect as KeyframeEffect | null)?.target as Element | null;
            const root = target?.getRootNode() as ShadowRoot | Document | undefined;
            return !(root && "host" in root && root.host?.tagName === "AGENT-VIDEO-OVERLAY");
          }).length,
        )
        .catch(() => 0);
      if (!running) return;
      await sleep(0.08);
    }
  }

  async hover(selector: string): Promise<void> {
    const loc = await this.visible(selector);
    await this.scrollIntoView(loc);
    const { x, y, box } = await this.target(loc, selector);
    this.markFocus(box);
    await this.moveCursor(x, y);
    await loc.hover({ position: { x: x - box.x, y: y - box.y }, timeout: 10_000 });
    await sleep(this.pace.dwell);
  }

  async moveTo(target: string | { x: number; y: number }): Promise<void> {
    if (typeof target === "string") {
      const loc = await this.visible(target);
      await this.scrollIntoView(loc);
      const { x, y, box } = await this.target(loc, target);
      this.markFocus(box);
      await this.moveCursor(x, y);
    } else {
      await this.moveCursor(target.x, target.y);
    }
    await sleep(this.pace.dwell);
  }

  async type(text: string, into?: string, clear?: boolean): Promise<void> {
    if (into) {
      await this.click(into);
      if (clear ?? true) {
        const loc = this.locator(into);
        const hasValue = await loc.inputValue().then((v) => v.length > 0).catch(() => false);
        if (hasValue) {
          await loc.fill("");
          await sleep(0.15);
        }
      }
    }
    const base = this.pace.typeDelay;
    for (const ch of text) {
      if (ch === "\n") await this.page.keyboard.press("Enter");
      // keyboard.type ger äkta keydown/input/keyup (tecken utanför US-layout, t.ex. å/ä/ö, skickas som input).
      else await this.page.keyboard.type(ch);
      // Människor skriver ojämnt: lite längre efter mellanslag och skiljetecken.
      let d = base * (0.55 + this.rand() * 0.9);
      if (ch === " ") d += base * 0.6;
      if (/[.,!?]/.test(ch)) d += base * 2.5;
      await sleep(d);
    }
    await sleep(0.25);
  }

  async press(combo: string): Promise<void> {
    const labels = combo.split("+").map((k) => KEY_LABELS[k] ?? (k.length === 1 ? k.toUpperCase() : k));
    await this.overlay("keys", labels, 1400);
    await sleep(0.25);
    await this.page.keyboard.press(combo);
    await sleep(0.35);
  }

  async select(selector: string, option: string): Promise<void> {
    const loc = await this.visible(selector);
    await this.scrollIntoView(loc);
    const { x, y, box: selBox } = await this.target(loc, selector);
    // Fokusera även på ytan där den ritade menyn hamnar.
    this.markFocus({ ...selBox, height: selBox.height + 32 * Math.min(10, 4) + 12 });
    await this.moveCursor(x, y);
    await sleep(this.pace.dwell);
    // Alternativet kan anges med värde eller synlig text.
    const info = await loc.evaluate(
      (el, opt) => {
        const s = el as HTMLSelectElement;
        if (!(s instanceof HTMLSelectElement)) return null;
        const opts = Array.from(s.options);
        const idx = opts.findIndex((o) => o.value === opt || o.label.trim() === opt || o.text.trim() === opt);
        return { idx, value: idx >= 0 ? opts[idx].value : "", labels: opts.map((o) => o.label || o.text), selected: s.selectedIndex, multiple: s.multiple };
      },
      option,
    );
    if (!info) throw new ActionError(`"${selector}" är inte ett <select>-element.`);
    if (info.idx < 0) throw new ActionError(`"${selector}" saknar alternativet "${option}". Finns: ${info.labels.join(", ")}`);
    await this.overlay("ripple", x, y);
    await sleep(0.15);
    // Visa en ritad meny – webbläsarens egen meny syns inte i inspelningen.
    const box = (await loc.boundingBox())!;
    let labels = info.labels;
    let target = info.idx;
    let selected = info.selected;
    if (labels.length > 10) {
      const from = Math.max(0, Math.min(labels.length - 10, info.idx - 4));
      labels = labels.slice(from, from + 10);
      target -= from;
      selected -= from;
    }
    const points = await this.overlay<{ x: number; y: number }[]>("dropdown", box, labels, selected);
    if (points?.[target]) {
      await sleep(0.35);
      await this.moveCursor(points[target].x, points[target].y);
      await sleep(this.pace.dwell);
      await this.overlay("ripple", points[target].x, points[target].y);
      await sleep(0.12);
    }
    await loc.selectOption(info.value);
    await this.overlay("closeDropdown");
    await sleep(0.4);
  }

  async setChecked(selector: string, checked: boolean): Promise<void> {
    const loc = await this.visible(selector);
    const current = await loc.isChecked().catch(() => {
      throw new ActionError(`"${selector}" är inte en kryssruta eller radioknapp.`);
    });
    if (current === checked) return;
    await this.click(selector);
  }

  async scroll(target: string | { y: number }): Promise<void> {
    if (typeof target === "string") {
      const loc = await this.visible(target);
      await loc.evaluate((el) => el.scrollIntoView({ behavior: "smooth", block: "center" }));
    } else {
      // Scrolla det element som ligger under pekaren (eller fönstret).
      await this.page.evaluate(
        ([dy, cx, cy]) => {
          let el = document.elementFromPoint(cx, cy) as HTMLElement | null;
          while (el && el !== document.body) {
            const st = getComputedStyle(el);
            if (/(auto|scroll)/.test(st.overflowY) && el.scrollHeight > el.clientHeight) {
              el.scrollBy({ top: dy, behavior: "smooth" });
              return;
            }
            el = el.parentElement;
          }
          window.scrollBy({ top: dy, behavior: "smooth" });
        },
        [target.y, this.cursor.x, this.cursor.y] as const,
      );
    }
    await this.waitScrollEnd();
  }

  async highlight(selector: string, seconds: number, label?: string): Promise<void> {
    const loc = await this.visible(selector);
    await this.scrollIntoView(loc);
    const box = await loc.boundingBox();
    if (!box) throw new ActionError(`Elementet "${selector}" har ingen position.`);
    this.markFocus(box);
    await this.overlay("highlight", box, label, seconds * 1000);
    await sleep(seconds);
  }

  /** Skriver värdet av en miljövariabel (t.ex. lösenord) – värdet loggas aldrig. */
  async typeSecret(envName: string, into: string): Promise<void> {
    const value = process.env[envName];
    if (value === undefined || value === "") throw new ActionError(`Miljövariabeln ${envName} är inte satt.`);
    this.secrets.add(value);
    await this.click(into);
    const loc = this.locator(into);
    const isPassword = await loc.evaluate((el) => (el as HTMLInputElement).type === "password").catch(() => false);
    await loc.fill("");
    if (isPassword) {
      // Synligt skrivande (prickar) i lugn takt.
      for (const ch of value) {
        await this.page.keyboard.type(ch);
        await sleep(this.pace.typeDelay * (0.6 + this.rand() * 0.6));
      }
    } else {
      // Ett hemligt värde i ett vanligt textfält skulle synas i videon – fyll i direkt.
      await loc.fill(value);
    }
    await sleep(0.25);
  }

  async upload(selector: string, files: string[], target?: string): Promise<void> {
    const abs = files.map((f) => path.resolve(this.baseDir, f));
    const input = this.locator(selector);
    if ((await input.count()) === 0) throw new ActionError(`Hittade inget filfält för "${selector}".`);
    const pointAt = target ?? ((await input.isVisible().catch(() => false)) ? selector : undefined);
    if (pointAt) {
      const loc = await this.visible(pointAt);
      await this.scrollIntoView(loc);
      const { x, y, box } = await this.target(loc, pointAt);
      this.markFocus(box);
      await this.moveCursor(x, y);
      await sleep(this.pace.dwell);
      await this.overlay("ripple", x, y);
    }
    try {
      await input.setInputFiles(abs);
    } catch (err) {
      throw new ActionError(`Kunde inte ladda upp ${files.join(", ")}: ${(err as Error).message.split("\n")[0]}`);
    }
    await sleep(0.4);
    await this.waitForAnimations(2);
  }

  private async showCheck(box: Box | null, label: string, show: boolean) {
    if (!show) return;
    this.markFocus(box);
    this.badges.push({ t: this.now(), label: this.redact(label) });
    await this.overlay("verified", box, label, 1600);
    await sleep(0.9);
  }

  /** Ersätter hemliga värden med ••• i text som lämnar inspelningen. */
  redact(text: string): string {
    let out = text;
    for (const s of this.secrets) if (s.length >= 3) out = out.split(s).join("•••");
    return out;
  }

  private record(description: string, detail?: string) {
    this.checks.push({ step: this.step, description: this.redact(description), passed: true, t: Number(this.now().toFixed(3)), detail });
  }

  private fail(description: string, detail: string): never {
    const d = this.redact(description);
    const det = this.redact(detail);
    this.checks.push({ step: this.step, description: d, passed: false, t: Number(this.now().toFixed(3)), detail: det });
    throw new VerificationError(`Verifiering misslyckades: ${d}. ${det}`);
  }

  /** Väntar tills `check` ger null (uppfyllt) eller tiden tar slut; returnerar senaste avvikelsen. */
  private async poll(timeout: number, check: () => Promise<string | null>): Promise<string | null> {
    const deadline = performance.now() + timeout * 1000;
    let last: string | null = "okänt";
    while (performance.now() < deadline) {
      last = await check().catch((e: Error) => e.message.split("\n")[0]);
      if (last === null) return null;
      await sleep(0.15);
    }
    return last;
  }

  async expect(a: Extract<Action, { expect: string }>): Promise<void> {
    const loc = this.locator(a.expect);
    const filtered = a.text !== undefined ? loc.filter({ hasText: a.text }) : loc;
    const visibleItems = async () => {
      const n = await filtered.count();
      const out: Locator[] = [];
      for (let i = 0; i < n; i++) if (await filtered.nth(i).isVisible()) out.push(filtered.nth(i));
      return out;
    };
    const parts: string[] = [];
    if (a.text !== undefined) parts.push(`innehåller "${a.text}"`);
    if (a.count !== undefined) parts.push(`antal ${a.count}`);
    if (a.value !== undefined) parts.push(`värde "${a.value}"`);
    if (a.checked !== undefined) parts.push(a.checked ? "ikryssad" : "inte ikryssad");
    const description = `${a.expect}${parts.length ? ` (${parts.join(", ")})` : " syns"}`;
    const problem = await this.poll(a.timeout ?? 10, async () => {
      const items = await visibleItems();
      if (a.count !== undefined) {
        if (items.length !== a.count) return `Fann ${items.length} synliga element, förväntade ${a.count}.`;
        if (a.count === 0) return null;
      } else if (!items.length) {
        if (a.text !== undefined) {
          const texts = (await loc.allInnerTexts().catch(() => [] as string[])).map((t) => t.trim().slice(0, 60)).slice(0, 5);
          return texts.length ? `Inget synligt element innehöll texten. Matchande element har texten: ${texts.map((t) => `"${t}"`).join(", ")}` : "Inget element matchade selektorn.";
        }
        return "Inget synligt element matchade selektorn.";
      }
      const first = items[0];
      if (a.value !== undefined) {
        const v = await first.inputValue();
        if (v !== a.value) return `Värdet var "${v}".`;
      }
      if (a.checked !== undefined) {
        const c = await first.isChecked();
        if (c !== a.checked) return `Elementet var ${c ? "ikryssat" : "inte ikryssat"}.`;
      }
      return null;
    });
    if (problem !== null) this.fail(description, problem);
    this.record(description);
    const items = await visibleItems().catch(() => []);
    let box: Box | null = null;
    if (items[0]) {
      await this.scrollIntoView(items[0]).catch(() => {});
      // Med `count` ramas alla träffar in (om de ryms), annars bara den första.
      const boxes = (await Promise.all((a.count !== undefined ? items.slice(0, 12) : items.slice(0, 1)).map((l) => l.boundingBox().catch(() => null)))).filter(
        (b): b is Box => !!b,
      );
      if (boxes.length) {
        const x1 = Math.min(...boxes.map((b) => b.x));
        const y1 = Math.min(...boxes.map((b) => b.y));
        const x2 = Math.max(...boxes.map((b) => b.x + b.width));
        const y2 = Math.max(...boxes.map((b) => b.y + b.height));
        box = { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
      }
    }
    const auto =
      a.text !== undefined ? `Syns: ${a.text}` : a.value !== undefined ? `Värde: ${a.value}` : a.count !== undefined ? `${a.count} st` : a.checked !== undefined ? (a.checked ? "Ikryssad" : "Inte ikryssad") : "Syns";
    await this.showCheck(box, a.label ?? auto, a.show ?? true);
  }

  async expectNot(a: Extract<Action, { expectNot: string }>): Promise<void> {
    const loc = this.locator(a.expectNot);
    const description = `${a.expectNot} syns inte`;
    const problem = await this.poll(a.timeout ?? 10, async () => {
      const n = await loc.count();
      for (let i = 0; i < n; i++) if (await loc.nth(i).isVisible()) return `Elementet syns fortfarande (${n} träffar).`;
      return null;
    });
    if (problem !== null) this.fail(description, problem);
    this.record(description);
    await this.showCheck(null, a.label ?? "Borttaget", a.show ?? true);
  }

  async expectUrl(a: Extract<Action, { expectUrl: string }>): Promise<void> {
    const description = `URL:en innehåller "${a.expectUrl}"`;
    const problem = await this.poll(a.timeout ?? 10, async () =>
      this.page.url().includes(a.expectUrl) ? null : `URL:en var ${this.page.url()}.`,
    );
    if (problem !== null) this.fail(description, problem);
    this.record(description);
    await this.showCheck(null, a.label ?? `Öppnade ${a.expectUrl}`, a.show ?? true);
  }

  /** Visar ett titelkort direkt (används innan inspelningen startar). */
  async showCard(title: string, subtitle: string | undefined): Promise<void> {
    await this.overlay("card", title, subtitle, true);
    await sleep(0.7);
  }

  async card(title: string, subtitle: string | undefined, seconds: number): Promise<void> {
    await this.overlay("card", title, subtitle, true);
    await sleep(seconds);
    await this.overlay("card", title, subtitle, false);
    await sleep(0.55);
  }

  async perform(action: Action): Promise<void> {
    await this.performInner(action);
    if (this.newPages.length && !("closeTab" in action)) await this.followNewTab();
  }

  private async performInner(action: Action): Promise<void> {
    if ("goto" in action) return this.goto(action.goto);
    if ("click" in action) return this.click(action.click, { button: action.button, double: action.double });
    if ("hover" in action) return this.hover(action.hover);
    if ("moveTo" in action) return this.moveTo(action.moveTo);
    if ("type" in action) return this.type(action.type, action.into, action.clear);
    if ("typeSecret" in action) return this.typeSecret(action.typeSecret, action.into);
    if ("upload" in action) return this.upload(action.upload, action.files, action.target);
    if ("closeTab" in action) return this.closeTab();
    if ("waitForAnimations" in action) return this.waitForAnimations(5);
    if ("expect" in action) return this.expect(action);
    if ("expectNot" in action) return this.expectNot(action);
    if ("expectUrl" in action) return this.expectUrl(action);
    if ("press" in action) return this.press(action.press);
    if ("select" in action) return this.select(action.select, action.option);
    if ("check" in action) return this.setChecked(action.check, true);
    if ("uncheck" in action) return this.setChecked(action.uncheck, false);
    if ("scroll" in action) return this.scroll(action.scroll);
    if ("highlight" in action) return this.highlight(action.highlight, action.duration ?? 2, action.label);
    if ("wait" in action) return sleep(action.wait);
    if ("waitFor" in action) {
      await this.visible(action.waitFor, action.timeout ?? 15);
      return;
    }
    if ("waitForUrl" in action) {
      const part = action.waitForUrl;
      await this.page.waitForURL((u) => u.href.includes(part), { timeout: (action.timeout ?? 15) * 1000 }).catch(() => {
        throw new ActionError(`URL:en innehöll aldrig "${part}" (nu: ${this.page.url()}).`);
      });
      return;
    }
    if ("card" in action) return this.card(action.card, action.subtitle, action.duration ?? 2.5);
    if ("eval" in action) {
      // Antecknas i rapporten: eval kan ändra sidan utan att det syns i videon.
      this.evals.push({ step: this.step, code: action.eval });
      await this.page.evaluate(action.eval);
      return;
    }
    throw new ActionError(`Okänd handling: ${JSON.stringify(action)}`);
  }
}

export function describeAction(a: Action): string {
  const [k, v] = Object.entries(a)[0];
  if (k === "typeSecret") return `typeSecret: $${String(v)}`;
  return `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`;
}
