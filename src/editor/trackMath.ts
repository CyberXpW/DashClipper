import type { TrackRecord } from "../types";
import type { TimelineItem } from "./timelineTypes";

export interface TrackPointSample {
  x: number;
  y: number;
  conf: number;
}

/** Tempo na timeline de um ponto do track, alinhado ao item de origem. */
export function resolveTrackTimelineOrigin(tr: TrackRecord, items: TimelineItem[], fallbackAt = 0): number {
  const refItem = items.find((it) => it.id === tr.itemId);
  const t0 = tr.data?.t0 ?? 0;
  if (refItem) return refItem.at + (t0 - (refItem.srcStart || 0));
  return fallbackAt;
}

/** Amostra linearmente (x, y, conf) 0..1 do track no instante `playhead` da timeline. */
export function sampleTrackAtPlayhead(
  tr: TrackRecord | undefined | null,
  items: TimelineItem[],
  playhead: number,
  fallbackAt = 0,
): TrackPointSample | null {
  const pts = tr?.data?.pts;
  if (!tr || !pts || pts.length === 0) return null;
  const relT = playhead - resolveTrackTimelineOrigin(tr, items, fallbackAt);
  if (relT <= pts[0][0]) return { x: pts[0][1], y: pts[0][2], conf: pts[0][3] ?? 1 };
  const last = pts[pts.length - 1];
  if (relT >= last[0]) return { x: last[1], y: last[2], conf: last[3] ?? 1 };
  let lo = 0;
  let hi = pts.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid][0] <= relT) lo = mid;
    else hi = mid;
  }
  const a = pts[lo];
  const b = pts[hi];
  const dt = Math.max(1e-5, b[0] - a[0]);
  const f = Math.max(0, Math.min(1, (relT - a[0]) / dt));
  return {
    x: a[1] + (b[1] - a[1]) * f,
    y: a[2] + (b[2] - a[2]) * f,
    conf: (a[3] ?? 1) + ((b[3] ?? 1) - (a[3] ?? 1)) * f,
  };
}
