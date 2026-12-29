// Rodar: npm test   (executor nativo do Node, sem dependências)
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  docDuration, freePosition, groupWords, moveItem, projectWords, removeItem, snapTime, splitAt, trimEnd, trimStart,
} from "./timelineOps.ts";
import type { TimelineDoc, TimelineItem } from "./timelineTypes.ts";

const clip = (id: string, at: number, dur: number, srcStart = 0, over: Partial<TimelineItem> = {}): TimelineItem => ({
  id, trackId: "V1", type: "video", name: id, src: "a.mp4", at, dur, srcStart, maxDur: 100, ...over,
});
const track = (id: string, kind: "video" | "audio" | "text") => ({ id, name: id, kind, mute: false, locked: false, gain: 1 });
const mk = (...items: TimelineItem[]): TimelineDoc => ({
  tracks: [track("T1", "text"), track("V2", "video"), track("V1", "video"), track("A1", "audio")],
  items,
  captionStyle: {} as TimelineDoc["captionStyle"],
});
let n = 0;
const id = () => `n${++n}`;

test("dividir preserva duração e continua a origem", () => {
  const d = splitAt(mk(clip("a", 2, 10, 5)), 6, null, id);
  assert.deepEqual(d.items.map((i) => [i.at, i.dur, i.srcStart]), [[2, 4, 5], [6, 6, 9]]);
  assert.equal(splitAt(d, 6, null, id), d); // em cima do corte não faz nada
});

test("dividir respeita a seleção", () => {
  const d = splitAt(mk(clip("a", 0, 10), clip("b", 0, 10, 0, { trackId: "V2" })), 5, "b", id);
  assert.equal(d.items.length, 3);
});

test("mover nunca sobrepõe", () => {
  const d = mk(clip("a", 0, 5), clip("b", 5, 5), clip("c", 12, 3));
  assert.equal(moveItem(d, "c", 3).items[2].at, 10);
  assert.equal(moveItem(d, "c", -4).items[2].at, 10);
  assert.equal(freePosition(d.items, "V1", 2, 10.5), 10);
  assert.equal(moveItem(d, "c", 50).items[2].at, 50);
});

test("mover para faixa incompatível mantém a faixa", () => {
  const d = mk(clip("a", 0, 5));
  assert.equal(moveItem(d, "a", 1, "A1").items[0].trackId, "V1");
  assert.equal(moveItem(d, "a", 1, "V2").items[0].scale, 0.45);
});

test("aparar respeita origem e vizinhos", () => {
  const d = mk(clip("a", 0, 5), clip("b", 8, 4, 2));
  const s = trimStart(d, "b", 0).items[1];
  assert.deepEqual([s.at, s.dur, s.srcStart], [6, 6, 0]); // só há 2 s antes na origem
  assert.equal(trimEnd(d, "a", 99).items[0].dur, 8);
  assert.equal(trimEnd(d, "b", 999).items[1].dur, 98);
  assert.equal(trimStart(d, "a", 99).items[0].dur, 0.1);
});

test("excluir com e sem fechar o espaço", () => {
  const d = mk(clip("a", 0, 5), clip("b", 5, 5), clip("m", 6, 2, 0, { trackId: "V2" }));
  assert.equal(removeItem(d, "a", true).items[0].at, 0);
  assert.equal(removeItem(d, "a", true).items[1].at, 6);
  assert.equal(removeItem(d, "a", false).items[0].at, 5);
  assert.equal(docDuration(d), 10);
});

test("ímã", () => {
  const d = mk(clip("a", 0, 5));
  assert.equal(snapTime(d, 5.05, 0.1, "x", 0), 5);
  assert.equal(snapTime(d, 5.2, 0.1, "x", 0), 5.2);
});

test("legenda acompanha o corte e passa dos 20 segundos", () => {
  const words = Array.from({ length: 60 }, (_, i) => ({ w: `p${i}`, s: i, e: i + 0.5 }));
  const d = mk(clip("a", 0, 10, 0), clip("b", 10, 30, 25));
  const out = projectWords(d, { "a.mp4": words });
  assert.equal(out.length, 40);
  assert.deepEqual(out[10], { w: "p25", s: 10, e: 10.5 });
  assert.equal(out[39].s, 39);
});

test("agrupamento de legenda", () => {
  const w = (t: string, s: number) => ({ w: t, s, e: s + 0.3 });
  assert.deepEqual(groupWords([w("a", 0), w("b.", 0.3), w("c", 0.6), w("d", 3)], 3).map((g) => g.length), [2, 1, 1]);
});
