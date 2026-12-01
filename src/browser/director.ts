import type { Locator, Page } from "playwright";
import type { Action } from "../script/schema.js";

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

export class Director {
  private cursor: { x: number; y: number };
  private rand = mulberry32(1234567);

  constructor(
    private readonly page: Page,
    private readonly pace: Pace,
    private readonly baseUrl: string | undefined,
    private readonly viewport: { width: number; height: number },
  ) {
    this.cursor = { x: Math.round(viewport.width * 0.62), y: Math.round(viewport.height * 0.58) };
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
      await this.page.mouse.move(px, py);
      this.cursor = { x: px, y: py };
      if (t >= 1) break;
      await sleep(1 / 60);
    }
    this.cursor = { x, y };
    await this.overlay("setCursor", x, y);
  }

  private locator(selector: string): Locator {
    return this.page.locator(selector);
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
    return this.page
      .evaluate(() => {
        const out: string[] = [];
        const els = document.querySelectorAll<HTMLElement>(
          "button, a[href], input, select, textarea, [role=button], [role=link], [role=tab], [role=checkbox], [role=menuitem]",
        );
        for (const el of Array.from(els)) {
          const r = el.getBoundingClientRect();
          if (!r.width || !r.height || getComputedStyle(el).visibility === "hidden") continue;
          const tag = el.tagName.toLowerCase();
          const role =
            el.getAttribute("role") ??
            (tag === "a" ? "link" : tag === "select" ? "combobox" : tag === "textarea" ? "textbox" : tag === "input"
              ? ((el as HTMLInputElement).type === "checkbox" ? "checkbox" : (el as HTMLInputElement).type === "radio" ? "radio" : "textbox")
              : "button");
          const name = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
          const id = el.id ? `#${el.id}` : "";
          const ph = (el as HTMLInputElement).placeholder;
          const parts = [name ? `role=${role}[name="${name}"]` : `role=${role}`];
          if (id) parts.push(id);
          if (ph) parts.push(`[placeholder="${ph}"]`);
          out.push(parts.join("  eller  "));
          if (out.length >= 20) break;
        }
        return out;
      })
      .catch(() => []);
  }

  /** Mjukscrollar elementet till mitten av fönstret om det inte redan syns helt. */
  async scrollIntoView(loc: Locator): Promise<void> {
    const needs = await loc.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return r.top < 0 || r.left < 0 || r.bottom > window.innerHeight || r.right > window.innerWidth;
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
  }

  async hover(selector: string): Promise<void> {
    const loc = await this.visible(selector);
    await this.scrollIntoView(loc);
    const { x, y, box } = await this.target(loc, selector);
    await this.moveCursor(x, y);
    await loc.hover({ position: { x: x - box.x, y: y - box.y }, timeout: 10_000 });
    await sleep(this.pace.dwell);
  }

  async moveTo(target: string | { x: number; y: number }): Promise<void> {
    if (typeof target === "string") {
      const loc = await this.visible(target);
      await this.scrollIntoView(loc);
      const { x, y } = await this.target(loc, target);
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
    const { x, y } = await this.target(loc, selector);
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
    await this.overlay("highlight", box, label, seconds * 1000);
    await sleep(seconds);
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
    if ("goto" in action) return this.goto(action.goto);
    if ("click" in action) return this.click(action.click, { button: action.button, double: action.double });
    if ("hover" in action) return this.hover(action.hover);
    if ("moveTo" in action) return this.moveTo(action.moveTo);
    if ("type" in action) return this.type(action.type, action.into, action.clear);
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
      await this.page.evaluate(action.eval);
      return;
    }
    throw new ActionError(`Okänd handling: ${JSON.stringify(action)}`);
  }
}

export function describeAction(a: Action): string {
  const [k, v] = Object.entries(a)[0];
  return `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`;
}
