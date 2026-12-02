/**
 * Delar upp en replik i meningar och undertextbitar. Rösten läser en hel mening i taget
 * (`splitSentences`), så att satsmelodin inte bryts mitt i meningen. En lång mening delas
 * bara i textningen (`splitIntoCues`).
 */
export const MAX_CUE_CHARS = 84;

const ABBREVIATIONS = ["t.ex.", "bl.a.", "m.m.", "d.v.s.", "dvs.", "osv.", "s.k.", "e.g.", "i.e.", "etc.", "ca.", "nr."];

export function splitIntoCues(text: string, maxChars = MAX_CUE_CHARS): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const sentences = splitSentences(clean);
  const out: string[] = [];
  for (const s of sentences) {
    if (s.length <= maxChars) out.push(s);
    else out.push(...splitLong(s, maxChars));
  }
  return out;
}

export function splitSentences(text: string): string[] {
  // Skydda förkortningar från att tolkas som meningsslut.
  let protectedText = text;
  ABBREVIATIONS.forEach((abbr, i) => {
    protectedText = protectedText.split(abbr).join(abbr.replace(/\./g, `\u0000${i}\u0000`));
  });
  const parts = protectedText.match(/[^.!?…]+(?:[.!?…]+["”»)]*|$)/g) ?? [protectedText];
  return parts
    .map((p) => p.replace(/\u0000\d+\u0000/g, ".").trim())
    .filter((p) => p.length > 0);
}

function splitLong(sentence: string, maxChars: number): string[] {
  // Försök först vid skiljetecken, därefter vid konjunktioner, sist vid närmaste mellanslag.
  const target = Math.ceil(sentence.length / Math.ceil(sentence.length / maxChars));
  const words = sentence.split(" ");
  const chunks: string[] = [];
  let cur: string[] = [];
  const len = (ws: string[]) => ws.join(" ").length;
  for (let i = 0; i < words.length; i++) {
    cur.push(words[i]);
    const w = words[i];
    const next = words[i + 1];
    const curLen = len(cur);
    const naturalBreak = /[,;:–—]$/.test(w);
    const beforeConj = next !== undefined && /^(och|men|eller|så|som|för|när|där|då|eftersom|innan|medan|and|but|or|so|which|when)$/i.test(next);
    const remaining = len(words.slice(i + 1));
    if (next === undefined) break;
    if (remaining < 12) continue; // undvik ensamma småord på slutet
    if ((naturalBreak && curLen >= target * 0.45) || (beforeConj && curLen >= target * 0.6) || curLen >= target) {
      if (curLen + 1 + next.length > maxChars || naturalBreak || beforeConj || curLen >= target) {
        chunks.push(cur.join(" "));
        cur = [];
      }
    }
  }
  if (cur.length) chunks.push(cur.join(" "));
  return chunks;
}

/** Bryter en undertext i högst två ungefär lika långa rader. */
export function wrapCue(text: string, maxLine = 46): string[] {
  if (text.length <= maxLine) return [text];
  const words = text.split(" ");
  let best: [string, string] = [text, ""];
  let bestScore = Infinity;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(" ");
    const b = words.slice(i).join(" ");
    // Föredra jämna rader och brytning efter skiljetecken.
    const score = Math.abs(a.length - b.length) - (/[,;:]$/.test(a) ? 8 : 0) + (b.length > a.length ? 2 : 0);
    if (score < bestScore) {
      bestScore = score;
      best = [a, b];
    }
  }
  return best;
}

const SV_SPOKEN: [RegExp, string][] = [
  [/\bt\.\s?ex\./gi, "till exempel"],
  [/\bbl\.\s?a\./gi, "bland annat"],
  [/\bm\.\s?m\./gi, "med mera"],
  [/\bosv\./gi, "och så vidare"],
  [/\bd\.\s?v\.\s?s\.|\bdvs\./gi, "det vill säga"],
  [/\bs\.\s?k\./gi, "så kallad"],
  [/\bca\.?(?=\s\d)/gi, "cirka"],
  [/\bnr\.?(?=\s?\d)/gi, "nummer"],
  [/(\d)\s?kr\b/g, "$1 kronor"],
  [/(\d)\s?%/g, "$1 procent"],
  [/\s&\s/g, " och "],
  [/\s→\s|\s->\s/g, ", sedan "],
];

/**
 * Gör om text till hur den ska uttalas (för svenska): vanliga förkortningar
 * skrivs ut. Undertexten behåller originaltexten.
 */
export function toSpokenText(text: string, language = "sv-SE"): string {
  if (!language.toLowerCase().startsWith("sv")) return text;
  let out = text;
  for (const [re, rep] of SV_SPOKEN) out = out.replace(re, rep);
  return out;
}
