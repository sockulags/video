/**
 * Körs i webbsidan (via page.addInitScript) innan sidans egna skript.
 * Ritar en muspekare som följer de riktiga mushändelserna, samt klickeffekt,
 * markeringar, tangentbrickor och titelkort. Allt ligger i en Shadow DOM med
 * pointer-events: none, så appens egen layout och klick påverkas inte.
 *
 * OBS: funktionen serialiseras och körs i webbläsaren – den får inte referera
 * till något utanför sig själv.
 */
export interface OverlayConfig {
  cursorScale: number;
  clickColor: string;
  fontSize: number;
}

export function overlayInit(cfg: OverlayConfig): void {
  if (window.top !== window) return;
  const w = window as unknown as { __agentVideo?: unknown };
  if (w.__agentVideo) return;

  const STORE = "__agentVideoCursor";
  let host: HTMLElement | null = null;
  let root: ShadowRoot | null = null;
  let cursor: HTMLElement | null = null;
  let pos = { x: -100, y: -100, visible: false };
  try {
    const saved = sessionStorage.getItem(STORE);
    if (saved) pos = { ...JSON.parse(saved), visible: true };
  } catch {
    /* sessionStorage kan vara avstängt */
  }

  const css = `
    :host { all: initial; }
    .layer { position: fixed; inset: 0; pointer-events: none; z-index: 2147483647; overflow: hidden;
      font-family: "Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, "Noto Sans", sans-serif; }
    .cursor { position: absolute; left: 0; top: 0; width: ${24 * cfg.cursorScale}px; height: ${24 * cfg.cursorScale}px;
      transform-origin: 2px 2px; will-change: transform; transition: opacity .2s; opacity: 0;
      filter: drop-shadow(0 1.5px 2px rgba(0,0,0,.45)); }
    .cursor.visible { opacity: 1; }
    .cursor svg { width: 100%; height: 100%; display: block; transition: transform .09s ease-out; transform-origin: 3px 2px; }
    .cursor.down svg { transform: scale(.84); }
    .ripple { position: absolute; width: 18px; height: 18px; margin: -9px 0 0 -9px; border-radius: 50%;
      border: 3px solid ${cfg.clickColor}; background: color-mix(in srgb, ${cfg.clickColor} 30%, transparent);
      animation: ripple .55s cubic-bezier(.2,.7,.3,1) forwards; }
    .ripple.second { animation-delay: .08s; opacity: 0; background: transparent; }
    @keyframes ripple { 0% { transform: scale(.4); opacity: 1; } 100% { transform: scale(3.4); opacity: 0; } }
    .hl { position: absolute; border-radius: 10px; box-shadow: 0 0 0 3px ${cfg.clickColor}, 0 0 0 9999px rgba(10,14,25,.28),
      0 0 22px 4px color-mix(in srgb, ${cfg.clickColor} 60%, transparent); opacity: 0; transition: opacity .35s ease; }
    .hl.on { opacity: 1; }
    .hl-label { position: absolute; left: 0; top: -38px; white-space: nowrap; background: ${cfg.clickColor}; color: #fff;
      font-size: ${Math.round(cfg.fontSize * 0.62)}px; font-weight: 600; padding: 5px 12px; border-radius: 999px; }
    .hl-label.below { top: auto; bottom: -38px; }
    .keys { position: absolute; left: 50%; top: 24px; transform: translateX(-50%) translateY(-8px); display: flex; gap: 6px;
      opacity: 0; transition: opacity .2s, transform .2s; }
    .keys.on { opacity: 1; transform: translateX(-50%) translateY(0); }
    .key { background: rgba(20,22,28,.88); color: #fff; font-size: ${Math.round(cfg.fontSize * 0.7)}px; font-weight: 600;
      padding: 7px 14px; border-radius: 9px; border-bottom: 3px solid rgba(255,255,255,.22); }
    .card { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center;
      text-align: center; padding: 0 10%; background: radial-gradient(circle at 30% 20%, #2a3a68 0%, #141b33 55%, #0b0f1e 100%);
      color: #fff; opacity: 0; transition: opacity .5s ease; }
    .card.on { opacity: 1; }
    .layer.card-on .cursor { opacity: 0; }
    .vbox { position: absolute; border-radius: 8px; box-shadow: 0 0 0 3px #22c55e, 0 0 18px 3px rgba(34,197,94,.45);
      opacity: 0; transition: opacity .3s ease; }
    .vbox.on { opacity: 1; }
    .dd { position: absolute; background: #fff; color: #1d2433; border-radius: 8px; padding: 4px;
      box-shadow: 0 10px 30px rgba(0,0,0,.22), 0 0 0 1px rgba(0,0,0,.08); font-size: 15px; opacity: 0;
      transform: translateY(-4px); transition: opacity .15s, transform .15s; overflow: hidden; }
    .dd.on { opacity: 1; transform: none; }
    .dd .opt { height: 32px; line-height: 32px; padding: 0 12px; border-radius: 5px; white-space: nowrap;
      overflow: hidden; text-overflow: ellipsis; }
    .dd .opt.sel { font-weight: 600; }
    .dd .opt.sel::before { content: "✓"; position: absolute; left: 8px; }
    .dd .opt { position: relative; padding-left: 26px; }
    .dd .opt.hover { background: #3b5bdb; color: #fff; }
    .card h1 { margin: 0; font-size: ${Math.round(cfg.fontSize * 1.9)}px; font-weight: 700; letter-spacing: -.01em; line-height: 1.15; }
    .card p { margin: 18px 0 0; font-size: ${Math.round(cfg.fontSize * 0.95)}px; opacity: .78; line-height: 1.4; }
    .card .bar { width: 72px; height: 5px; border-radius: 3px; background: ${cfg.clickColor}; margin-bottom: 26px; }
  `;

  // Klassisk pilpekare, vit med mörk kontur – syns på både ljusa och mörka ytor.
  const arrow = `<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="M3 2.2 L3 19.6 L7.6 15.4 L10.6 22 L13.7 20.6 L10.8 14.2 L17 14 Z"
    fill="#fff" stroke="#111" stroke-width="1.4" stroke-linejoin="round"/></svg>`;

  let layer: HTMLElement | null = null;
  function mount() {
    if (host && host.isConnected) return;
    const parent = document.documentElement;
    if (!parent) return;
    host = document.createElement("agent-video-overlay");
    host.setAttribute("aria-hidden", "true");
    host.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647;display:block;";
    root = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = css;
    layer = document.createElement("div");
    layer.className = "layer";
    cursor = document.createElement("div");
    cursor.className = "cursor";
    cursor.innerHTML = arrow;
    layer.appendChild(cursor);
    root.append(style, layer);
    parent.appendChild(host);
    render();
  }

  function render() {
    if (!cursor) return;
    cursor.style.transform = `translate(${pos.x - 3 * cfg.cursorScale}px, ${pos.y - 2 * cfg.cursorScale}px)`;
    cursor.classList.toggle("visible", pos.visible);
    if (dd) {
      for (const opt of Array.from(dd.children) as HTMLElement[]) {
        const r = opt.getBoundingClientRect();
        opt.classList.toggle("hover", pos.x >= r.left && pos.x <= r.right && pos.y >= r.top && pos.y <= r.bottom);
      }
    }
  }

  function setCursor(x: number, y: number) {
    pos = { x, y, visible: true };
    try {
      sessionStorage.setItem(STORE, JSON.stringify({ x, y }));
    } catch {
      /* ignorera */
    }
    mount();
    render();
  }

  function ripple(x: number, y: number) {
    mount();
    if (!layer) return;
    for (const extra of ["", " second"]) {
      const r = document.createElement("div");
      r.className = "ripple" + extra;
      r.style.left = `${x}px`;
      r.style.top = `${y}px`;
      layer.appendChild(r);
      setTimeout(() => r.remove(), 900);
    }
  }

  function press(down: boolean) {
    cursor?.classList.toggle("down", down);
  }

  function highlight(rect: { x: number; y: number; width: number; height: number }, label: string | undefined, ms: number) {
    mount();
    if (!layer) return;
    const pad = 6;
    const el = document.createElement("div");
    el.className = "hl";
    el.style.left = `${rect.x - pad}px`;
    el.style.top = `${rect.y - pad}px`;
    el.style.width = `${rect.width + pad * 2}px`;
    el.style.height = `${rect.height + pad * 2}px`;
    if (label) {
      const l = document.createElement("div");
      l.className = "hl-label" + (rect.y < 60 ? " below" : "");
      l.textContent = label;
      el.appendChild(l);
    }
    layer.insertBefore(el, cursor);
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add("on")));
    setTimeout(() => {
      el.classList.remove("on");
      setTimeout(() => el.remove(), 400);
    }, Math.max(400, ms - 350));
  }

  let keysTimer: ReturnType<typeof setTimeout> | undefined;
  function keys(labels: string[], ms: number) {
    mount();
    if (!layer) return;
    let box = root!.querySelector(".keys") as HTMLElement | null;
    if (!box) {
      box = document.createElement("div");
      box.className = "keys";
      layer.appendChild(box);
    }
    box.replaceChildren(
      ...labels.map((k) => {
        const e = document.createElement("span");
        e.className = "key";
        e.textContent = k;
        return e;
      }),
    );
    const b = box;
    requestAnimationFrame(() => b.classList.add("on"));
    if (keysTimer) clearTimeout(keysTimer);
    keysTimer = setTimeout(() => b.classList.remove("on"), ms);
  }

  /** Visar att en kontroll gick igenom: grön ram runt elementet och en bricka uppe till höger. */
  function verified(rect: { x: number; y: number; width: number; height: number } | null, label: string, ms: number) {
    mount();
    if (!layer) return;
    // En ram runt hela sidan (t.ex. body) säger ingenting – visa då bara brickan.
    const W = window.innerWidth;
    const H = window.innerHeight;
    const tooBig =
      rect && (rect.width > W * 0.85 || rect.height > H * 0.85 || rect.width * rect.height > W * H * 0.35 || rect.height < 6 || rect.width < 6);
    if (rect && !tooBig) {
      const pad = 5;
      const v = document.createElement("div");
      v.className = "vbox";
      v.style.left = `${rect.x - pad}px`;
      v.style.top = `${rect.y - pad}px`;
      v.style.width = `${rect.width + pad * 2}px`;
      v.style.height = `${rect.height + pad * 2}px`;
      layer.insertBefore(v, cursor);
      requestAnimationFrame(() => requestAnimationFrame(() => v.classList.add("on")));
      setTimeout(() => {
        v.classList.remove("on");
        setTimeout(() => v.remove(), 350);
      }, ms);
    }
    // Själva brickan ("✓ …") ritas i efterhand ovanpå videon, så att den syns även när kameran zoomar.
    void label;
  }

  const DD_ITEM = 32;
  const DD_PAD = 4;
  let dd: HTMLElement | null = null;
  /** Ritar en rullgardinsmeny (inbyggda <select>-menyer syns inte i inspelningen). Returnerar alternativens mittpunkter. */
  function dropdown(rect: { x: number; y: number; width: number; height: number }, options: string[], selected: number) {
    mount();
    if (!layer) return [];
    closeDropdown();
    const el = document.createElement("div");
    el.className = "dd";
    const width = Math.max(rect.width, 140);
    const height = options.length * DD_ITEM + DD_PAD * 2;
    const below = rect.y + rect.height + 4 + height <= window.innerHeight - 8;
    const top = below ? rect.y + rect.height + 4 : Math.max(8, rect.y - 4 - height);
    const left = Math.min(Math.max(8, rect.x), window.innerWidth - width - 8);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.style.width = `${width}px`;
    options.forEach((o, i) => {
      const d = document.createElement("div");
      d.className = "opt" + (i === selected ? " sel" : "");
      d.textContent = o;
      el.appendChild(d);
    });
    layer.insertBefore(el, cursor);
    dd = el;
    requestAnimationFrame(() => el.classList.add("on"));
    render();
    return options.map((_, i) => ({ x: left + Math.min(width / 2, 60), y: top + DD_PAD + i * DD_ITEM + DD_ITEM / 2 }));
  }
  function closeDropdown() {
    const el = dd;
    dd = null;
    if (!el) return;
    el.classList.remove("on");
    setTimeout(() => el.remove(), 200);
  }

  function card(title: string, subtitle: string | undefined, show: boolean) {
    mount();
    if (!layer) return;
    layer.classList.toggle("card-on", show);
    let el = root!.querySelector(".card") as HTMLElement | null;
    if (!show) {
      el?.classList.remove("on");
      return;
    }
    if (el?.classList.contains("on") && el.dataset.title === title) return; // redan synligt
    if (!el) {
      el = document.createElement("div");
      el.className = "card";
      layer.insertBefore(el, cursor);
    }
    el.dataset.title = title;
    const bar = document.createElement("div");
    bar.className = "bar";
    const h = document.createElement("h1");
    h.textContent = title;
    el.replaceChildren(bar, h);
    if (subtitle) {
      const p = document.createElement("p");
      p.textContent = subtitle;
      el.appendChild(p);
    }
    const c = el;
    requestAnimationFrame(() => requestAnimationFrame(() => c.classList.add("on")));
  }

  // Följ verkliga mushändelser (Playwright skickar äkta input-händelser).
  window.addEventListener(
    "mousemove",
    (e) => {
      pos = { x: e.clientX, y: e.clientY, visible: true };
      render();
    },
    { capture: true, passive: true },
  );
  window.addEventListener("mousedown", () => press(true), { capture: true, passive: true });
  window.addEventListener("mouseup", () => press(false), { capture: true, passive: true });

  // Montera så tidigt som möjligt och återmontera om ett ramverk skriver om dokumentet.
  if (document.documentElement) mount();
  document.addEventListener("DOMContentLoaded", mount);
  new MutationObserver(() => {
    if (!host || !host.isConnected) mount();
  }).observe(document, { childList: true, subtree: false });
  setInterval(() => {
    if (!host || !host.isConnected) mount();
    // Ligg sist i dokumentet så att överlägget hamnar ovanpå även modaler med maximalt z-index.
    else if (host.nextElementSibling) document.documentElement.appendChild(host);
  }, 250);

  w.__agentVideo = { setCursor, ripple, highlight, keys, card, dropdown, closeDropdown, verified, getCursor: () => pos };
}
