import { DEFAULTS, isContent, norm, stem, tokenize, type Opts, type W } from "./planner";

export type KwSpan = { s: number; e: number; text: string };

export type Kw = {
  token: string;
  stem: string;
  display: string;
  count: number;
  firstAt: number;
  spans: KwSpan[];
};

export function extractKeywords(words: W[], o: Partial<Opts> = {}, top = 40): Kw[] {
  const opts = { ...DEFAULTS, ...o };
  const ignore = new Set((opts.ignoreTokens || []).map((t) => norm(t).replace(/\s+/g, "")));
  const map = new Map<string, Kw>();

  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const cleanWord = w.w.trim();
    for (const tok of tokenize(cleanWord)) {
      if (!isContent(tok, ignore)) continue;
      const st = stem(tok);
      const key = st || tok;
      const ctxStart = Math.max(0, i - 3);
      const ctxEnd = Math.min(words.length, i + 4);
      const snippet = words.slice(ctxStart, ctxEnd).map((x) => x.w.trim()).join(" ");
      const existing = map.get(key);
      if (existing) {
        existing.count += 1;
        if (existing.spans.length < 5) existing.spans.push({ s: w.s, e: w.e, text: snippet });
      } else {
        map.set(key, {
          token: tok,
          stem: key,
          display: cleanWord.replace(/[.,!?;:()"'«»]+/g, "") || tok,
          count: 1,
          firstAt: w.s,
          spans: [{ s: w.s, e: w.e, text: snippet }],
        });
      }
    }
  }
  return Array.from(map.values())
    .sort((a, b) => b.count - a.count || a.firstAt - b.firstAt)
    .slice(0, top);
}
