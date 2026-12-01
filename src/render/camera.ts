import type { Box, FocusEvent } from "../browser/director.js";

/**
 * Lugn kamera: planerar mjuka in-/utzoomningar utifrån var saker händer.
 *
 * Avsiktligt återhållsam – en kamera som jagar pekaren gör tittaren åksjuk:
 *  - efterföljande steg som ryms i samma vy blir en "scen" med EN rörelse
 *  - kameran står still medan en scen pågår – den följer aldrig pekaren
 *  - zoomar bara när det som händer är litet (annars helbild), högst 1,5×
 *  - ingen justering om det nya området redan syns i nuvarande vy
 *  - långsamma övergångar och en minsta vilotid mellan rörelser
 *  - titelkort och steg med camera: wide visar alltid helbild
 */

export interface View {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CameraStep {
  start: number;
  end: number;
  mode: "auto" | "wide";
  hasCard: boolean;
}

export interface CameraOptions {
  maxZoom: number;
  /** Förstoringar under denna gräns blir helbild (inte värt en rörelse). */
  minZoom: number;
  /** Övergångens längd, sekunder. */
  transition: number;
  /** Minsta tid kameran står still mellan två rörelser, sekunder. */
  minHold: number;
  /** Luft runt området, CSS-pixlar. */
  padding: number;
}

export const DEFAULT_CAMERA: CameraOptions = {
  maxZoom: 1.5,
  minZoom: 1.2,
  transition: 1.2,
  minHold: 1.6,
  padding: 90,
};

/** En kamerarörelse: från föregående vy till `to` under [start, end]. */
export interface CameraMove {
  start: number;
  end: number;
  to: View;
}

export const contains = (outer: View, inner: View, slack = 2) =>
  inner.x >= outer.x - slack &&
  inner.y >= outer.y - slack &&
  inner.x + inner.w <= outer.x + outer.w + slack &&
  inner.y + inner.h <= outer.y + outer.h + slack;

function union(boxes: Box[]): Box {
  const x1 = Math.min(...boxes.map((b) => b.x));
  const y1 = Math.min(...boxes.map((b) => b.y));
  const x2 = Math.max(...boxes.map((b) => b.x + b.width));
  const y2 = Math.max(...boxes.map((b) => b.y + b.height));
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

/** Den vy (med fönstrets bildformat) som visar området med luft, eller null om helbild är bättre. */
export function viewFor(region: Box, vp: { width: number; height: number }, o: CameraOptions): View | null {
  const aspect = vp.width / vp.height;
  let w = region.width + o.padding * 2;
  let h = region.height + o.padding * 2;
  if (w / h > aspect) h = w / aspect;
  else w = h * aspect;
  // Aldrig mer än maxZoom.
  w = Math.max(w, vp.width / o.maxZoom);
  h = w / aspect;
  const zoom = vp.width / w;
  if (zoom < o.minZoom) return null;
  const cx = region.x + region.width / 2;
  const cy = region.y + region.height / 2;
  const x = Math.min(Math.max(cx - w / 2, 0), vp.width - w);
  const y = Math.min(Math.max(cy - h / 2, 0), vp.height - h);
  return { x, y, w, h };
}

export function planCamera(
  steps: CameraStep[],
  focus: FocusEvent[],
  vp: { width: number; height: number },
  opts: Partial<CameraOptions> = {},
): CameraMove[] {
  const o = { ...DEFAULT_CAMERA, ...opts };
  const full: View = { x: 0, y: 0, w: vp.width, h: vp.height };

  // 1. Gruppera efterföljande steg till "scener" så länge allt som händer ryms
  //    i en och samma inzoomade vy. En scen = en kamerarörelse. Det är detta som
  //    hindrar kameran från att pendla mellan närliggande områden.
  interface Scene {
    start: number;
    end: number;
    firstEvent: number;
    boxes: Box[];
    wide: boolean;
  }
  const scenes: Scene[] = [];
  let cur: Scene | null = null;
  for (const s of steps) {
    const events = focus.filter((f) => f.t >= s.start && f.t < s.end);
    if (s.hasCard || s.mode === "wide") {
      cur = { start: s.start, end: s.end, firstEvent: s.start, boxes: [], wide: true };
      scenes.push(cur);
      continue;
    }
    if (!events.length) {
      // Bara berättande: kameran står kvar där den är.
      if (cur) cur.end = s.end;
      else scenes.push((cur = { start: s.start, end: s.end, firstEvent: s.start, boxes: [], wide: true }));
      continue;
    }
    const boxes = events.map((e) => e.box);
    if (cur && !cur.wide && viewFor(union([...cur.boxes, ...boxes]), vp, o)) {
      cur.boxes.push(...boxes);
      cur.end = s.end;
      continue;
    }
    cur = { start: s.start, end: s.end, firstEvent: events[0].t, boxes, wide: false };
    scenes.push(cur);
  }

  // 2. En rörelse per scen – om den behövs och hinns med i lugn takt.
  const moves: CameraMove[] = [];
  let current = full;
  let lastMoveEnd = -Infinity;
  for (const sc of scenes) {
    const target = sc.wide || !sc.boxes.length ? full : viewFor(union(sc.boxes), vp, o) ?? full;
    const same = Math.abs(target.x - current.x) < 1 && Math.abs(target.y - current.y) < 1 && Math.abs(target.w - current.w) < 1;
    if (same) continue;
    // Redan inzoomad och allt syns? Stå kvar hellre än att justera lite grann.
    if (target !== full && current !== full && contains(current, target)) continue;
    const at = target === full ? sc.start : Math.max(sc.start, sc.firstEvent - 0.3);
    const start = Math.max(at, lastMoveEnd + o.minHold);
    // För kort scen för en lugn rörelse? Hoppa över.
    if (target !== full && sc.end - start < o.transition + o.minHold) continue;
    if (start + o.transition > sc.end + 0.5) continue;
    moves.push({ start, end: start + o.transition, to: target });
    current = target;
    lastMoveEnd = start + o.transition;
  }
  return moves;
}

const easeExpr = (u: string) => `if(lt(${u},0.5),4*pow(${u},3),1-pow(-2*${u}+2,3)/2)`;

/**
 * ffmpeg-filter som utför kamerarörelserna med `perspective` (fast bildstorlek,
 * subpixelprecision – mjukt utan skakningar). Returnerar null om ingen rörelse finns.
 */
export function cameraFilter(moves: CameraMove[], vp: { width: number; height: number }, W: number, H: number, fps: number): string | null {
  if (!moves.length) return null;
  const k = W / vp.width;
  type Corner = (v: View) => number;
  const corners: Record<string, Corner> = {
    x0: (v) => v.x * k,
    y0: (v) => v.y * k,
    x1: (v) => (v.x + v.w) * k,
    y1: (v) => v.y * k,
    x2: (v) => v.x * k,
    y2: (v) => (v.y + v.h) * k,
    x3: (v) => (v.x + v.w) * k,
    y3: (v) => (v.y + v.h) * k,
  };
  const full: View = { x: 0, y: 0, w: vp.width, h: vp.height };
  const params = Object.entries(corners).map(([name, f]) => {
    // Bygg inifrån och ut: efter sista rörelsen gäller sista vyn.
    let expr = f(moves[moves.length - 1].to).toFixed(2);
    for (let i = moves.length - 1; i >= 0; i--) {
      const m = moves[i];
      const from = f(i === 0 ? full : moves[i - 1].to);
      const to = f(m.to);
      const fs = (m.start * fps).toFixed(2);
      const fe = (m.end * fps).toFixed(2);
      const u = `((in-${fs})/(${fe}-${fs}))`;
      const moving = `${from.toFixed(2)}+(${(to - from).toFixed(2)})*${easeExpr(u)}`;
      expr = `if(lt(in,${fs}),${from.toFixed(2)},if(lt(in,${fe}),${moving},${expr}))`;
    }
    return `${name}='${expr}'`;
  });
  return `perspective=${params.join(":")}:interpolation=cubic:eval=frame`;
}
