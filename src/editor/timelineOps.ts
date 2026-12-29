import type { TimelineDoc, TimelineItem, Track, WordToken } from "./timelineTypes";

/** Operações puras da timeline: recebem um documento e devolvem outro. */

export const MIN_DUR = 0.1;
export const IMAGE_MAX = 3600;

const r3 = (v: number) => Math.round(v * 1000) / 1000;
export const itemEnd = (it: TimelineItem) => it.at + it.dur;
export const hasSource = (it: TimelineItem) => it.type === "video" || it.type === "audio";

export function docDuration(doc: TimelineDoc): number {
  return doc.items.reduce((m, it) => Math.max(m, itemEnd(it)), 0);
}

export function trackAccepts(track: Track, it: TimelineItem): boolean {
  if (it.type === "text") return track.kind === "text";
  if (it.type === "audio") return track.kind === "audio";
  return track.kind === "video";
}

function siblings(items: TimelineItem[], trackId: string, exceptId?: string): TimelineItem[] {
  return items
    .filter((it) => it.trackId === trackId && it.id !== exceptId)
    .sort((a, b) => a.at - b.at);
}

/** Posição livre mais próxima da desejada (nunca sobrepõe na mesma faixa). */
export function freePosition(items: TimelineItem[], trackId: string, dur: number, wanted: number, exceptId?: string): number {
  const sib = siblings(items, trackId, exceptId);
  const want = Math.max(0, wanted);
  let best = Infinity;
  let prevEnd = 0;
  for (let i = 0; i <= sib.length; i++) {
    const gapEnd = i < sib.length ? sib[i].at : Infinity;
    if (gapEnd - prevEnd >= dur - 0.0005) {
      const pos = Math.min(Math.max(want, prevEnd), gapEnd - dur);
      if (Math.abs(pos - want) < Math.abs(best - want)) best = pos;
    }
    if (i < sib.length) prevEnd = Math.max(prevEnd, itemEnd(sib[i]));
  }
  return r3(Math.max(0, best));
}

function replace(doc: TimelineDoc, id: string, patch: Partial<TimelineItem>): TimelineDoc {
  return { ...doc, items: doc.items.map((it) => (it.id === id ? { ...it, ...patch } : it)) };
}

export function patchItem(doc: TimelineDoc, id: string, patch: Partial<TimelineItem>): TimelineDoc {
  return replace(doc, id, patch);
}

export function moveItem(doc: TimelineDoc, id: string, at: number, trackId?: string): TimelineDoc {
  const it = doc.items.find((x) => x.id === id);
  if (!it) return doc;
  const target = doc.tracks.find((t) => t.id === (trackId ?? it.trackId));
  const tid = target && trackAccepts(target, it) ? target.id : it.trackId;
  const pos = freePosition(doc.items, tid, it.dur, at, id);
  const patch: Partial<TimelineItem> = { at: pos, trackId: tid };
  // V1 preenche o quadro; as outras faixas de vídeo entram como janela menor
  if (tid !== it.trackId && it.type !== "text" && it.type !== "audio") {
    patch.scale = tid === "V1" ? 1 : 0.45;
    patch.x = 0;
    patch.y = 0;
  }
  return replace(doc, id, patch);
}

export function trimStart(doc: TimelineDoc, id: string, newAt: number): TimelineDoc {
  const it = doc.items.find((x) => x.id === id);
  if (!it) return doc;
  const end = itemEnd(it);
  const prevEnd = siblings(doc.items, it.trackId, id)
    .filter((s) => s.at < it.at)
    .reduce((m, s) => Math.max(m, itemEnd(s)), 0);
  const min = hasSource(it) ? Math.max(prevEnd, it.at - it.srcStart) : prevEnd;
  const at = r3(Math.min(Math.max(newAt, min), end - MIN_DUR));
  return replace(doc, id, {
    at,
    dur: r3(end - at),
    srcStart: hasSource(it) ? r3(Math.max(0, it.srcStart + at - it.at)) : it.srcStart,
  });
}

export function trimEnd(doc: TimelineDoc, id: string, newEnd: number): TimelineDoc {
  const it = doc.items.find((x) => x.id === id);
  if (!it) return doc;
  const next = siblings(doc.items, it.trackId, id).find((s) => s.at >= it.at);
  let max = next ? next.at : Infinity;
  max = Math.min(max, it.at + (hasSource(it) && it.maxDur ? it.maxDur - it.srcStart : IMAGE_MAX));
  const end = Math.max(it.at + MIN_DUR, Math.min(newEnd, max));
  return replace(doc, id, { dur: r3(end - it.at) });
}

/** Divide o item selecionado; sem seleção sob a agulha, divide todos os que ela cruza. */
export function splitAt(doc: TimelineDoc, t: number, selectedId: string | null, newId: () => string): TimelineDoc {
  const under = doc.items.filter((it) => t > it.at + MIN_DUR / 2 && t < itemEnd(it) - MIN_DUR / 2);
  const sel = under.filter((it) => it.id === selectedId);
  const targets = new Set((sel.length ? sel : under).map((it) => it.id));
  if (!targets.size) return doc;
  const items = doc.items.flatMap((it) => {
    if (!targets.has(it.id)) return [it];
    const left = r3(t - it.at);
    return [
      { ...it, dur: left, transitionOut: null },
      {
        ...it,
        id: newId(),
        at: r3(t),
        dur: r3(it.dur - left),
        srcStart: hasSource(it) ? r3(it.srcStart + left) : it.srcStart,
      },
    ];
  });
  return { ...doc, items };
}

/** ripple = fecha o buraco puxando o que vem depois na mesma faixa. */
export function removeItem(doc: TimelineDoc, id: string, ripple: boolean): TimelineDoc {
  const it = doc.items.find((x) => x.id === id);
  if (!it) return doc;
  const items = doc.items
    .filter((x) => x.id !== id)
    .map((x) => (ripple && x.trackId === it.trackId && x.at >= it.at ? { ...x, at: r3(Math.max(0, x.at - it.dur)) } : x));
  return { ...doc, items };
}

export function insertItem(doc: TimelineDoc, item: TimelineItem): TimelineDoc {
  const at = freePosition(doc.items, item.trackId, item.dur, item.at);
  return { ...doc, items: [...doc.items, { ...item, at }] };
}

/** Gruda em inícios/fins de outros itens, na agulha e no zero. */
export function snapTime(doc: TimelineDoc, t: number, tolerance: number, exceptId: string, playhead: number): number {
  let best = t;
  let dist = tolerance;
  const points = [0, playhead];
  for (const it of doc.items) if (it.id !== exceptId) points.push(it.at, itemEnd(it));
  for (const p of points) {
    const d = Math.abs(p - t);
    if (d < dist) {
      dist = d;
      best = p;
    }
  }
  return best;
}

/** Projeta as palavras (tempo do arquivo) na timeline: a legenda acompanha cortes e movimentos. */
export function projectWords(doc: TimelineDoc, transcripts: Record<string, WordToken[]>): WordToken[] {
  const out: WordToken[] = [];
  for (const it of doc.items) {
    if (!it.src || it.mute) continue;
    const track = doc.tracks.find((t) => t.id === it.trackId);
    if (!track || track.mute || !(track.id === "V1" || track.kind === "audio")) continue;
    const words = transcripts[it.src];
    if (!words) continue;
    const from = it.srcStart;
    const to = it.srcStart + it.dur;
    for (const w of words) {
      const mid = (w.s + w.e) / 2; // a palavra fica do lado do corte onde está a maior parte dela
      if (mid < from || mid >= to) continue;
      out.push({
        w: w.w,
        s: r3(it.at + Math.max(w.s, from) - from),
        e: r3(it.at + Math.min(w.e, to) - from),
      });
    }
  }
  return out.sort((a, b) => a.s - b.s);
}

/** Mesma regra de group_words() em sidecar/engine.py. */
export function groupWords(words: WordToken[], perLine: number): WordToken[][] {
  const groups: WordToken[][] = [];
  let cur: WordToken[] = [];
  words.forEach((w, i) => {
    cur.push(w);
    const pause = i + 1 < words.length && words[i + 1].s - w.e > 0.75;
    if (cur.length >= Math.max(1, perLine) || /[.!?…]$/.test(w.w) || pause) {
      groups.push(cur);
      cur = [];
    }
  });
  if (cur.length) groups.push(cur);
  return groups;
}
