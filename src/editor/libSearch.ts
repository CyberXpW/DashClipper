import type { LibItem } from "../types";
import {
  DEFAULT_SYNONYMS, indexClip, libToPool, norm, stem, tokenize,
  type IndexedClip, type Syn,
} from "./planner";

export type CandidateMatch = {
  item: LibItem;
  score: number;
  matchLevel: "manual" | "auto" | "folder" | "syn";
  matchedReason: string;
};

export type LibSearchIndex = {
  entries: Array<{ item: LibItem; indexed: IndexedClip }>;
};

export function buildIndex(items: LibItem[], syn: Syn = DEFAULT_SYNONYMS): LibSearchIndex {
  const entries: Array<{ item: LibItem; indexed: IndexedClip }> = [];
  for (const item of items) {
    const pool = libToPool(item);
    if (!pool) continue;
    entries.push({ item, indexed: indexClip(pool, syn) });
  }
  return { entries };
}

export function candidates(
  kw: string,
  idx: LibSearchIndex,
  _syn: Syn = DEFAULT_SYNONYMS,
  max = 12,
): CandidateMatch[] {
  const tokens = tokenize(kw);
  if (!tokens.length) {
    const clean = norm(kw).replace(/\s+/g, "");
    if (clean) tokens.push(clean);
  }
  if (!tokens.length) return [];
  const results: CandidateMatch[] = [];
  for (const { item, indexed } of idx.entries) {
    let score = 0;
    let bestReason = "";
    let bestWeight = 0;
    for (const tok of tokens) {
      const w = indexed.weights.get(tok) ?? indexed.weights.get(stem(tok)) ?? 0;
      if (w > 0) {
        score += w;
        if (w > bestWeight) {
          bestWeight = w;
          bestReason = indexed.sourceLabel.get(tok) ?? indexed.sourceLabel.get(stem(tok)) ?? tok;
        }
      }
    }
    if (score > 0) {
      let matchLevel: CandidateMatch["matchLevel"] = "syn";
      if (bestWeight >= 1.45) matchLevel = "manual";
      else if (bestWeight >= 0.9) matchLevel = "auto";
      else if (bestWeight >= 0.65) matchLevel = "folder";
      score += (item.rating || 0) * 0.05;
      results.push({ item, score: Number(score.toFixed(2)), matchLevel, matchedReason: bestReason });
    }
  }
  return results.sort((a, b) => b.score - a.score || (b.item.rating || 0) - (a.item.rating || 0)).slice(0, max);
}
