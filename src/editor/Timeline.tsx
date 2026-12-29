import { Eye, EyeOff, Volume2, VolumeX } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { editorWaveform } from "../api";
import { useEditor, useStore, useTime } from "./editorStore";
import { itemEnd, moveItem, snapTime, trackAccepts, trimEnd, trimStart } from "./timelineOps";
import { findTransitionDef } from "./transitionsCatalog";
import type { TimelineItem, Track } from "./timelineTypes";

const HEAD_W = 118;
const ROW_H = 46;
const SNAP_PX = 8;

export function fmtTime(t: number, dec = 1): string {
  const s = Math.max(0, t);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const sec = (s % 60).toFixed(dec).padStart(dec ? 3 + dec : 2, "0");
  return h ? `${h}:${String(m % 60).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

function rulerStep(pps: number): number {
  return [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800].find((s) => s * pps >= 70) ?? 3600;
}

export function Timeline({ pps, setPps }: { pps: number; setPps: (fn: (v: number) => number) => void }) {
  const store = useStore();
  const doc = useEditor((s) => s.doc);
  const duration = useEditor((s) => s.duration);
  const selectedId = useEditor((s) => s.selectedId);
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ left: 0, width: 1200 });

  const measure = useCallback(() => {
    const el = scroller.current;
    if (el) setView({ left: el.scrollLeft, width: el.clientWidth });
  }, []);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    // ctrl + roda = zoom mantendo o ponto sob o mouse (precisa de listener não passivo)
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const x = e.clientX - el.getBoundingClientRect().left - HEAD_W;
      setPps((v) => {
        const next = Math.max(0.5, Math.min(300, v * (e.deltaY < 0 ? 1.2 : 1 / 1.2)));
        const t = (el.scrollLeft + x) / v;
        requestAnimationFrame(() => { el.scrollLeft = t * next - x; });
        return next;
      });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      ro.disconnect();
      el.removeEventListener("wheel", wheel);
    };
  }, [measure, setPps]);

  const width = Math.max(view.width - HEAD_W, (duration + 10) * pps);
  const step = rulerStep(pps);
  const from = Math.max(0, Math.floor(view.left / pps / step) - 1);
  const to = Math.ceil((view.left + view.width) / pps / step) + 1;
  const ticks = Array.from({ length: Math.max(0, to - from) }, (_, i) => (from + i) * step);

  const scrub = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    const el = e.currentTarget;
    const at = (x: number) => store.seek((x - el.getBoundingClientRect().left) / pps);
    store.setPlaying(false);
    at(e.clientX);
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => at(ev.clientX);
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  const patchTrack = (id: string, patch: Partial<Track>) =>
    store.edit((d) => ({ ...d, tracks: d.tracks.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));

  return (
    <div className="ed-tl" ref={scroller} onScroll={measure} data-testid="timeline">
      <div style={{ width: width + HEAD_W, position: "relative" }}>
        <div className="ed-ruler-row">
          <div className="ed-head corner" style={{ width: HEAD_W }} />
          <div className="ed-ruler" style={{ width }} onPointerDown={scrub} data-testid="ruler">
            {ticks.map((t) => (
              <span key={t} style={{ left: t * pps }}>{fmtTime(t, step < 1 ? 1 : 0)}</span>
            ))}
          </div>
        </div>
        {doc.tracks.map((tr) => {
          const Icon = tr.kind === "text" ? (tr.mute ? EyeOff : Eye) : tr.mute ? VolumeX : Volume2;
          return (
            <div key={tr.id} className="ed-row" style={{ height: ROW_H }}>
              <div className="ed-head" style={{ width: HEAD_W }}>
                <button type="button" className={`ed-icon ${tr.mute ? "off" : ""}`} onClick={() => patchTrack(tr.id, { mute: !tr.mute })}
                  title={tr.kind === "text" ? "Mostrar ou esconder" : "Ligar ou desligar o som"}>
                  <Icon size={13} />
                </button>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="ed-track-name">{tr.name}</div>
                  {tr.kind !== "text" && (
                    <input type="range" min={0} max={1} step={0.01} value={tr.gain} title={`Volume ${Math.round(tr.gain * 100)}%`}
                      onPointerDown={() => store.beginGesture()} onPointerUp={() => store.endGesture()}
                      onChange={(e) => patchTrack(tr.id, { gain: Number(e.target.value) })} />
                  )}
                </div>
              </div>
              <div className="ed-lane" style={{ width }} data-track={tr.id}
                onPointerDown={(e) => {
                  if (e.target === e.currentTarget) {
                    store.select(null);
                    scrub(e);
                  }
                }}>
                {doc.items
                  .filter((it) => it.trackId === tr.id && itemEnd(it) * pps > view.left - 200 && it.at * pps < view.left + view.width + 200)
                  .map((it) => (
                    <Clip key={it.id} item={it} pps={pps} selected={it.id === selectedId} view={view} />
                  ))}
              </div>
            </div>
          );
        })}
        <Playhead pps={pps} scroller={scroller} />
      </div>
    </div>
  );
}

function Playhead({ pps, scroller }: { pps: number; scroller: React.RefObject<HTMLDivElement | null> }) {
  const time = useTime();
  const playing = useEditor((s) => s.playing);
  const x = time * pps;
  useEffect(() => {
    const el = scroller.current;
    if (!el || !playing) return;
    const w = el.clientWidth - HEAD_W;
    if (x < el.scrollLeft || x > el.scrollLeft + w - 40) el.scrollLeft = Math.max(0, x - 60);
  }, [x, playing, scroller]);
  return <div className="ed-playhead" style={{ transform: `translateX(${HEAD_W + x}px)` }} data-testid="playhead" />;
}

function Clip({ item, pps, selected, view }: { item: TimelineItem; pps: number; selected: boolean; view: { left: number; width: number } }) {
  const store = useStore();

  const drag = (mode: "move" | "start" | "end") => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    store.select(item.id);
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const base = store.get().doc; // sempre a partir do original: o arraste não acumula erro
    const x0 = e.clientX;
    const tol = SNAP_PX / pps;
    let moved = false;
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - x0) / pps;
      if (!moved && Math.abs(ev.clientX - x0) < 3 && Math.abs(ev.clientY - e.clientY) < 8) return;
      if (!moved) store.beginGesture();
      moved = true;
      const snap = (t: number) => (ev.altKey ? t : snapTime(base, t, tol, item.id, store.time()));
      if (mode === "start") {
        store.edit(() => trimStart(base, item.id, snap(item.at + dx)));
      } else if (mode === "end") {
        store.edit(() => trimEnd(base, item.id, snap(itemEnd(item) + dx)));
      } else {
        const want = item.at + dx;
        const a = snap(want);
        const b = snap(want + item.dur) - item.dur;
        const at = a !== want && (b === want || Math.abs(a - want) <= Math.abs(b - want)) ? a : b;
        const lane = document.elementsFromPoint(ev.clientX, ev.clientY)
          .map((n) => (n as HTMLElement).dataset?.track).find(Boolean);
        const track = base.tracks.find((t) => t.id === lane);
        store.edit(() => moveItem(base, item.id, at, track && trackAccepts(track, item) ? track.id : undefined));
      }
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      if (moved) store.endGesture();
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  const w = Math.max(3, item.dur * pps);
  const fadeInW = item.fi && item.fi > 0.01 ? Math.min(w * 0.45, item.fi * pps) : 0;
  const fadeOutW = item.fo && item.fo > 0.01 ? Math.min(w * 0.45, item.fo * pps) : 0;
  const trans = item.trackId === "V1" && item.transitionOut?.kind ? item.transitionOut : null;
  const transLabel = trans ? findTransitionDef(trans.kind)?.label ?? trans.kind : "";
  const transTitle = trans ? `Transição de saída: ${transLabel} (${trans.dur.toFixed(2)}s)` : "";
  return (
    <div className={`ed-clip ${item.type} ${selected ? "selected" : ""}`} style={{ left: item.at * pps, width: w }}
      onPointerDown={drag("move")} data-clip={item.id}
      title={`${item.name} · ${fmtTime(item.dur)}${trans ? ` · ${transTitle}` : ""}`}>
      {(item.type === "audio" || item.type === "video") && w > 24 && <Wave item={item} pps={pps} view={view} />}
      {fadeInW > 0 && <b className="ed-fade l" style={{ width: fadeInW }} />}
      {fadeOutW > 0 && <b className="ed-fade r" style={{ width: fadeOutW }} />}
      {trans && <b className="ed-trans" title={transTitle} />}
      <span>{item.type === "text" ? item.text : item.name}</span>
      <i className="l" onPointerDown={drag("start")} data-edge="start" />
      <i className="r" onPointerDown={drag("end")} data-edge="end" />
    </div>
  );
}

// ---------------- Forma de onda ----------------

const PEAKS_PER_S = 50;
const PAD_S = 60;
interface Chunk { start: number; end: number; peaks: number[] }
const waves = new Map<string, Chunk[]>();
const pending = new Set<string>();

function Wave({ item, pps, view }: { item: TimelineItem; pps: number; view: { left: number; width: number } }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [, refresh] = useState(0);
  const src = item.src ?? "";
  const from = item.srcStart;
  const to = item.srcStart + item.dur;
  const chunk = waves.get(src)?.find((c) => c.start <= from + 0.01 && c.end >= to - 0.01);

  useEffect(() => {
    if (!src || chunk || to - from > 1800) return; // trechos enormes: sem onda, para não pesar
    const timer = window.setTimeout(() => {
      const start = Math.max(0, from - PAD_S);
      const end = to + PAD_S;
      const key = `${src}|${Math.round(start)}|${Math.round(end)}`;
      if (pending.has(key)) return;
      pending.add(key);
      editorWaveform(src, start, end)
        .catch(() => [] as number[]) // sem áudio: guarda vazio e não tenta de novo
        .then((peaks) => {
          waves.set(src, [...(waves.get(src) ?? []), { start, end, peaks }]);
          pending.delete(key);
          refresh((n) => n + 1);
        });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [src, from, to, chunk]);

  // outro clipe da mesma mídia pode ter carregado o trecho
  useEffect(() => {
    if (chunk || !src) return;
    const t = window.setInterval(() => refresh((n) => n + 1), 1000);
    const stop = window.setTimeout(() => window.clearInterval(t), 30000);
    return () => {
      window.clearInterval(t);
      window.clearTimeout(stop);
    };
  }, [chunk, src]);

  // desenha só a parte visível: um clipe de horas não cria um canvas gigante
  const x0 = Math.max(0, view.left - item.at * pps - 100);
  const x1 = Math.min(item.dur * pps, view.left + view.width - item.at * pps + 100);
  const w = Math.max(1, Math.round(x1 - x0));
  useEffect(() => {
    const cv = ref.current;
    const ctx = cv?.getContext("2d");
    if (!cv || !ctx) return;
    cv.width = w;
    cv.height = 24;
    if (!chunk?.peaks.length) return;
    ctx.fillStyle = "rgba(255,255,255,0.42)";
    for (let x = 0; x < w; x += 2) {
      const t = from + (x0 + x) / pps - chunk.start;
      const a = Math.floor(t * PEAKS_PER_S);
      const b = Math.max(a + 1, Math.floor((t + 2 / pps) * PEAKS_PER_S));
      let peak = 0;
      for (let i = a; i < b; i++) peak = Math.max(peak, chunk.peaks[i] ?? 0);
      const h = Math.max(1, (peak / 100) * 22);
      ctx.fillRect(x, 23 - h, 1.4, h);
    }
  }, [chunk, w, x0, pps, from]);

  return <canvas ref={ref} className="ed-wave" style={{ left: x0, width: w }} />;
}
