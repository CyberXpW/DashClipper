import { convertFileSrc } from "@tauri-apps/api/core";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import type { MediaItem, TrackRecord } from "../types";
import { useEditor, useStore, useTime } from "./editorStore";
import type { TrackerPicker as TrackerPickerState } from "./editorStore";
import { useMotionPacks } from "./motionPacks";
import { SceneCss, sceneDefaultTitle } from "./ScenePreview";
import { sampleTrackAtPlayhead } from "./trackMath";
import { groupWords, itemEnd, patchItem } from "./timelineOps";
import type { CaptionStyle, TimelineDoc, TimelineItem, WordToken } from "./timelineTypes";

const PRELOAD_S = 2; // monta o próximo clipe antes de precisar dele
const DRIFT_S = 0.2;

const isVisual = (it: TimelineItem) => it.type === "video" || it.type === "image" || it.type === "scene";
const clamp01 = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** libass mede a fonte pela altura da linha; o CSS, pelo quadratim. Converte para o preview bater com o arquivo. */
const ratioCache = new Map<string, number>();
export function assFontRatio(font: string): number {
  const hit = ratioCache.get(font);
  if (hit) return hit;
  const ctx = document.createElement("canvas").getContext("2d");
  let ratio = 0.88;
  if (ctx) {
    ctx.font = `100px "${font}"`;
    const m = ctx.measureText("Hg");
    const h = m.fontBoundingBoxAscent + m.fontBoundingBoxDescent;
    if (h > 0) ratio = 100 / h;
  }
  ratioCache.set(font, ratio);
  return ratio;
}

const weightOf = (font: string) => (/black|impact/i.test(font) ? 400 : 700);

function outline(px: number, color = "#000"): CSSProperties {
  return { WebkitTextStroke: `${px * 2}px ${color}`, paintOrder: "stroke fill" };
}

/** Mesmo fade de fi/fo que o engine.py aplica no vídeo e no som. */
function fadeAlpha(it: TimelineItem, t: number): number {
  let a = 1;
  const fi = it.fi ?? 0;
  const fo = it.fo ?? 0;
  const end = itemEnd(it);
  if (fi > 0.001 && t < it.at + fi) a = Math.min(a, Math.max(0, (t - it.at) / fi));
  if (fo > 0.001 && t > end - fo) a = Math.min(a, Math.max(0, (end - t) / fo));
  return a;
}

function hexRgba(hex: string, alpha: number): string {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  const n = parseInt(full, 16);
  if (!Number.isFinite(n)) return `rgba(0,0,0,${alpha})`;
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

export function Stage({ orient, fps, tracks, mediaItems }: { orient: "v" | "h"; fps: number; tracks: TrackRecord[]; mediaItems: MediaItem[] }) {
  const store = useStore();
  const doc = useEditor((s) => s.doc);
  const selectedId = useEditor((s) => s.selectedId);
  const playing = useEditor((s) => s.playing);
  const picker = useEditor((s) => s.picker);
  const { packs } = useMotionPacks();
  const time = useTime();

  const hostRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const media = useRef(new Map<string, HTMLMediaElement>());

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const fit = () => {
      const ar = orient === "v" ? 9 / 16 : 16 / 9;
      const h = Math.min(host.clientHeight, host.clientWidth / ar);
      setBox({ w: Math.floor(h * ar), h: Math.floor(h) });
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(host);
    return () => ro.disconnect();
  }, [orient]);

  const register = useCallback((id: string, el: HTMLMediaElement | null) => {
    if (el) media.current.set(id, el);
    else media.current.delete(id);
  }, []);

  // Relógio: avança pelo tempo real, mas espera se um vídeo na tela ainda está carregando.
  useEffect(() => {
    const trackOf = new Map(doc.tracks.map((t) => [t.id, t]));
    const sync = (t: number, run: boolean): boolean => {
      let ready = true;
      for (const it of doc.items) {
        const el = media.current.get(it.id);
        if (!el) continue;
        const active = t >= it.at && t < itemEnd(it);
        const tr = trackOf.get(it.trackId);
        const gain = (it.mute || tr?.mute ? 0 : (it.gain ?? 1) * (tr?.gain ?? 1)) * fadeAlpha(it, t);
        el.volume = Math.max(0, Math.min(1, gain));
        const want = it.srcStart + Math.max(0, Math.min(it.dur, t - it.at));
        if (active && run) {
          if (!el.error && (el.readyState < 3 || el.seeking)) ready = false;
          if (Math.abs(el.currentTime - want) > DRIFT_S && !el.seeking) el.currentTime = want;
          if (el.paused) void el.play().catch(() => {});
        } else {
          if (!el.paused) el.pause();
          if (Math.abs(el.currentTime - want) > 0.5 / fps && !el.seeking) el.currentTime = want;
        }
      }
      return ready;
    };

    if (!playing) {
      sync(store.time(), false);
      // reaplica quando uma busca pendente termina (arraste rápido da agulha)
      const again = () => sync(store.time(), false);
      const off = store.subscribeTime(again);
      const timer = window.setInterval(again, 120);
      return () => {
        off();
        window.clearInterval(timer);
      };
    }

    let raf = 0;
    let last = performance.now();
    let stalled = 0;
    const tick = (now: number) => {
      const dt = Math.min(0.25, (now - last) / 1000);
      last = now;
      const ready = sync(store.time(), true);
      stalled = ready ? 0 : stalled + dt;
      if (ready || stalled > 4) {
        const next = store.time() + dt;
        if (next >= store.get().duration) {
          store.seek(store.get().duration);
          store.setPlaying(false);
          return;
        }
        store.seek(next);
      } else {
        // segura os outros sons junto para nada sair de sincronia
        media.current.forEach((el) => {
          if (el.readyState >= 3 && !el.paused && !el.seeking) el.pause();
        });
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      media.current.forEach((el) => el.pause());
    };
  }, [doc, playing, store, fps]);

  const order = useMemo(() => new Map(doc.tracks.map((t, i) => [t.id, i])), [doc.tracks]);
  const near = doc.items.filter((it) => (it.src || it.type === "scene") && time >= it.at - PRELOAD_S && time < itemEnd(it) + 0.5);
  const visuals = near.filter(isVisual).sort((a, b) => (order.get(b.trackId) ?? 0) - (order.get(a.trackId) ?? 0));
  const sounds = near.filter((it) => it.type === "audio");
  const texts = doc.items.filter(
    (it) => it.type === "text" && time >= it.at && time < itemEnd(it) && !doc.tracks.find((t) => t.id === it.trackId)?.mute,
  );

  return (
    <div className="ed-stage" ref={hostRef} onPointerDown={() => store.select(null)}>
      <div className="ed-frame" style={{ width: box.w, height: box.h }} data-testid="stage-frame">
        {visuals.map((it) => (
          it.type === "scene" ? (
            <SceneItem key={it.id} item={it} packs={packs} media={mediaItems} visible={time >= it.at && time < itemEnd(it)}
              alpha={fadeAlpha(it, time)} selected={it.id === selectedId} />
          ) : (
            <VisualItem key={it.id} item={it} box={box} visible={time >= it.at && time < itemEnd(it)} alpha={fadeAlpha(it, time)}
              selected={it.id === selectedId} register={register} items={doc.items} tracks={tracks} time={time} />
          )
        ))}
        {texts.map((it) => (
          <TextItem key={it.id} item={it} box={box} selected={it.id === selectedId} items={doc.items} tracks={tracks} time={time} />
        ))}
        <Captions box={box} time={time} />
        {picker && doc.items.some((it) => it.id === picker.itemId) && (
          <TrackerPicker picker={picker} hostW={box.w} hostH={box.h} />
        )}
        <TrackPathLayer doc={doc} tracks={tracks} box={box} time={time} media={media} />
        {sounds.map((it) => (
          <audio key={it.id} ref={(el) => register(it.id, el)} src={convertFileSrc(it.src!)} preload="auto" />
        ))}
        {doc.items.length === 0 && <div className="ed-hint">Adicione uma mídia para começar</div>}
      </div>
    </div>
  );
}

/** Arrasta um item no quadro; x/y são % a partir do centro, com ímã no meio. */
function useDragXY(item: TimelineItem, box: { w: number; h: number }) {
  const store = useStore();
  return (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    store.select(item.id);
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const from = { px: e.clientX, py: e.clientY, x: item.x ?? 0, y: item.y ?? (item.type === "text" ? -25 : 0) };
    let moved = false;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - from.px;
      const dy = ev.clientY - from.py;
      if (!moved && Math.hypot(dx, dy) < 3) return;
      if (!moved) store.beginGesture();
      moved = true;
      const mag = (v: number) => (Math.abs(v) < 1.5 ? 0 : Math.round(v * 10) / 10);
      const x = mag(from.x + (dx / box.w) * 100);
      const y = mag(from.y + (dy / box.h) * 100);
      store.edit((d) => patchItem(d, item.id, { x, y }));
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
}

function VisualItem({ item, box, visible, alpha, selected, register, items, tracks, time }: {
  item: TimelineItem;
  box: { w: number; h: number };
  visible: boolean;
  alpha: number;
  selected: boolean;
  register: (id: string, el: HTMLMediaElement | null) => void;
  items: TimelineItem[];
  tracks: TrackRecord[];
  time: number;
}) {
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const mediaRef = useRef<HTMLVideoElement | HTMLImageElement | null>(null);
  const bgRef = useRef<HTMLCanvasElement>(null);
  const onDown = useDragXY(item, box);
  const main = item.trackId === "V1";
  const layout = item.layout ?? "auto";
  const blurred = main && layout !== "fit" && layout !== "crop";

  // mesma conta do engine.py: contain/cover x escala
  const scale = item.scale ?? (main ? 1 : 0.45);
  let w = box.w * scale;
  let h = box.h * scale;
  if (dims) {
    const k = main
      ? (layout === "crop" ? Math.max : Math.min)(w / dims.w, h / dims.h)
      : w / dims.w;
    w = dims.w * k;
    h = dims.h * k;
  }

  useEffect(() => {
    if (!blurred || !visible || !dims) return;
    let raf = 0;
    let last = 0;
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      const cv = bgRef.current;
      const src = mediaRef.current;
      if (!cv || !src || now - last < 66) return;
      last = now;
      const k = Math.max(cv.width / dims.w, cv.height / dims.h);
      cv.getContext("2d")?.drawImage(src, (cv.width - dims.w * k) / 2, (cv.height - dims.h * k) / 2, dims.w * k, dims.h * k);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [blurred, visible, dims]);

  const setVideo = useCallback((el: HTMLVideoElement | null) => {
    mediaRef.current = el;
    register(item.id, el);
  }, [item.id, register]);

  const bind = item.track && item.track.trackId ? item.track : null;
  const bindSample = bind ? sampleTrackAtPlayhead(tracks.find((t) => t.id === bind.trackId), items, time) : null;
  const refr = item.reframe && main && item.reframeTrackId ? tracks.find((t) => t.id === item.reframeTrackId) : undefined;
  const refrSample = refr ? sampleTrackAtPlayhead(refr, items, time) : null;
  const style: CSSProperties = {
    width: w,
    height: h,
    left: bindSample && bind ? box.w * (bindSample.x + bind.dx) - w / 2 : box.w / 2 + (box.w * (item.x ?? 0)) / 100 - w / 2,
    top: bindSample && bind ? box.h * (bindSample.y + bind.dy) - h / 2 : box.h / 2 + (box.h * (item.y ?? 0)) / 100 - h / 2,
  };
  const refrTf = refrSample ? `translate(${(0.5 - refrSample.x) * w * 1.22}px, ${(0.5 - refrSample.y) * h * 1.22}px) scale(1.22)` : undefined;
  const src = convertFileSrc(item.src!);

  return (
    <div className="ed-layer" style={{ visibility: visible ? "visible" : "hidden", background: main ? "#000" : undefined, pointerEvents: "none", opacity: alpha }}>
      {blurred && (
        <canvas ref={bgRef} className="ed-blur" width={box.w > box.h ? 160 : 90} height={box.w > box.h ? 90 : 160}
          style={{ filter: `blur(${Math.max(4, box.w * 0.022)}px)` }} />
      )}
      <div className={`ed-media ${selected ? "selected" : ""}`} style={{ ...style, transform: refrTf, transformOrigin: "center", pointerEvents: visible ? "auto" : "none" }}
        onPointerDown={onDown} data-item={item.id}>
        {item.type === "image" ? (
          <img ref={(el) => { mediaRef.current = el; }} src={src} alt="" draggable={false}
            onLoad={(e) => setDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            onError={() => setFailed(true)} />
        ) : (
          <video ref={setVideo} src={src} preload="auto" playsInline
            onLoadedMetadata={(e) => setDims({ w: e.currentTarget.videoWidth || 16, h: e.currentTarget.videoHeight || 9 })}
            onError={() => setFailed(true)} />
        )}
        {failed && <div className="ed-hint">A prévia não abre este formato, mas a exportação funciona se o arquivo existir.</div>}
      </div>
    </div>
  );
}

function TextItem({ item, box, selected, items, tracks, time }: {
  item: TimelineItem;
  box: { w: number; h: number };
  selected: boolean;
  items: TimelineItem[];
  tracks: TrackRecord[];
  time: number;
}) {
  const onDown = useDragXY(item, box);
  const k = box.h / 1920;
  const bind = item.track && item.track.trackId ? item.track : null;
  const sample = bind ? sampleTrackAtPlayhead(tracks.find((t) => t.id === bind.trackId), items, time) : null;
  if (sample && bind) {
    const st = item.trackStyle ?? bind.style ?? "default";
    const accent = item.accentColor ?? "#38bdf8";
    const base: CSSProperties = {
      left: box.w * (sample.x + bind.dx), top: box.h * (sample.y + bind.dy),
      fontFamily: "'Arial Black', Arial, sans-serif", fontWeight: 800,
      fontSize: Math.max(10, (item.fontSize ?? 64) * k * 0.9), lineHeight: 1.15,
      color: item.color ?? "#FFFFFF", cursor: "move", touchAction: "none",
    };
    if (st === "tag") {
      return (
        <div className={`ed-text tracked ${selected ? "selected" : ""}`} onPointerDown={onDown} data-item={item.id}
          style={{ ...base, background: "rgba(15,23,42,0.9)", padding: "0.22em 0.55em", borderRadius: "0.35em",
            borderLeft: `0.24em solid ${accent}`, textShadow: "1px 2px 2px rgba(0,0,0,.6)" }}>
          {item.text}
        </div>
      );
    }
    if (st === "arrow") {
      return (
        <div className={`ed-text tracked ${selected ? "selected" : ""}`} onPointerDown={onDown} data-item={item.id}
          style={{ ...base, background: "rgba(15,23,42,0.9)", padding: "0.22em 0.55em", borderRadius: "0.35em",
            border: `1px solid ${accent}`, borderBottom: `0.5em solid ${accent}`, textShadow: "1px 2px 2px rgba(0,0,0,.6)" }}>
          {item.text}
        </div>
      );
    }
    if (st === "pulse") {
      return (
        <div className={`ed-text tracked ${selected ? "selected" : ""}`} onPointerDown={onDown} data-item={item.id}
          style={{ ...base, background: "rgba(15,23,42,0.9)", padding: "0.22em 0.55em", borderRadius: "0.35em",
            border: `0.14em solid ${accent}`, boxShadow: `0 0 0 0.22em ${hexRgba(accent, 0.3)}`,
            animation: "edTrackPulse 1s ease-in-out infinite alternate" }}>
          {item.text}
        </div>
      );
    }
    return (
      <div className={`ed-text tracked ${selected ? "selected" : ""}`} onPointerDown={onDown} data-item={item.id}
        style={{ ...base, ...outline(Math.max(2, 3 * k)) }}>
        {item.text}
      </div>
    );
  }
  return (
    <div className={`ed-text ${selected ? "selected" : ""}`} onPointerDown={onDown} data-item={item.id}
      style={{
        left: box.w / 2 + (box.w * (item.x ?? 0)) / 100,
        top: box.h / 2 + (box.h * (item.y ?? -25)) / 100,
        fontFamily: "Arial",
        fontWeight: 700,
        fontSize: (item.fontSize ?? 64) * k * assFontRatio("Arial"),
        lineHeight: `${(item.fontSize ?? 64) * k}px`,
        color: item.color ?? "#FFFFFF",
        ...outline(5 * k),
      }}>
      {item.text}
    </div>
  );
}

function SceneItem({ item, packs, media, visible, alpha, selected }: {
  item: TimelineItem;
  packs: import("../types").MotionPack[];
  media: MediaItem[];
  visible: boolean;
  alpha: number;
  selected: boolean;
}) {
  const pack = packs.find((p) => p.id === (item.pack || "colagem")) ?? packs[0];
  const scene = pack?.scenes.find((s) => s.id === (item.sceneId || "card_center")) ?? pack?.scenes[0];
  const params = (item.sceneParams as Record<string, unknown>) || {};
  return (
    <div className={`ed-layer ${selected ? "selected" : ""}`} style={{ visibility: visible ? "visible" : "hidden", opacity: alpha }}>
      {pack && scene ? (
        <SceneCss pack={pack} scene={scene} params={{ ...params, title: params.title ?? sceneDefaultTitle(scene) }} media={media} />
      ) : (
        <div className="ed-hint">{item.name}</div>
      )}
    </div>
  );
}

/** Marcador do tracking: alvo no pixel (modo ponto) ou caixa (modo área). */
function TrackerPicker({ picker, hostW, hostH }: { picker: TrackerPickerState; hostW: number; hostH: number }) {
  const store = useStore();
  const [x, y, w, h] = picker.box;
  const pointMode = picker.mode === "point";
  // clique no quadro coloca o marcador no pixel escolhido
  const place = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const host = e.currentTarget.getBoundingClientRect();
    const size = pointMode ? 0.06 : Math.max(0.04, w);
    const cy = clamp01((e.clientY - host.top) / Math.max(1, hostH), 0, 1);
    const cx = clamp01((e.clientX - host.left) / Math.max(1, hostW), 0, 1);
    store.patchPickerBox([
      clamp01(cx - size / 2, 0, 1 - size),
      clamp01(cy - size / 2, 0, 1 - size),
      size,
      pointMode ? size : Math.max(0.04, h),
    ]);
  };
  const drag = (mode: "move" | "size") => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const from = { px: e.clientX, py: e.clientY, box: picker.box };
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - from.px) / Math.max(1, hostW);
      const dy = (ev.clientY - from.py) / Math.max(1, hostH);
      if (mode === "move") {
        store.patchPickerBox([
          clamp01(from.box[0] + dx, 0, 1 - from.box[2]),
          clamp01(from.box[1] + dy, 0, 1 - from.box[3]),
          from.box[2], from.box[3],
        ]);
      } else {
        store.patchPickerBox([
          from.box[0], from.box[1],
          clamp01(from.box[2] + dx, 0.04, 1 - from.box[0]),
          clamp01(from.box[3] + dy, 0.04, 1 - from.box[1]),
        ]);
      }
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  return (
    <>
      <div className="ed-pick-layer" onPointerDown={place} title="Clique no objeto que deve ser seguido" />
      <div className={`ed-picker ${pointMode ? "point" : ""}`}
        style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` }}
        onPointerDown={drag("move")}
        title={pointMode ? "Arraste até o pixel exato (ex.: ponto azul, olho, mão)" : "Arraste a caixa sobre o objeto; o canto redimensiona"}>
        <span />
        {pointMode ? <b className="ed-pick-dot" /> : <i onPointerDown={drag("size")} />}
      </div>
    </>
  );
}

/** Retângulo do vídeo desenhado no quadro: o caminho do tracking precisa usar a mesma conta. */
function mediaRect(item: TimelineItem, box: { w: number; h: number }, el: HTMLMediaElement | undefined) {
  const main = item.trackId === "V1";
  const layout = item.layout ?? "auto";
  const scale = item.scale ?? (main ? 1 : 0.45);
  let w = box.w * scale;
  let h = box.h * scale;
  const vw = el instanceof HTMLVideoElement ? el.videoWidth : el instanceof HTMLImageElement ? el.naturalWidth : 0;
  const vh = el instanceof HTMLVideoElement ? el.videoHeight : el instanceof HTMLImageElement ? el.naturalHeight : 0;
  if (vw && vh) {
    const k = main ? (layout === "crop" ? Math.max : Math.min)(w / vw, h / vh) : w / vw;
    w = vw * k;
    h = vh * k;
  }
  return {
    left: box.w / 2 + (box.w * (item.x ?? 0)) / 100 - w / 2,
    top: box.h / 2 + (box.h * (item.y ?? 0)) / 100 - h / 2,
    w,
    h,
  };
}

/** Linha da rota gerada pelo tracking, com o ponto atual e as perdas em vermelho. */
function TrackPathLayer({ doc, tracks, box, time, media }: {
  doc: TimelineDoc;
  tracks: TrackRecord[];
  box: { w: number; h: number };
  time: number;
  media: React.RefObject<Map<string, HTMLMediaElement>>;
}) {
  const pathTrackId = useEditor((s) => s.pathTrackId);
  const tr = pathTrackId ? tracks.find((t) => t.id === pathTrackId) : undefined;
  const pts = tr?.data?.pts ?? [];
  const srcItem = tr ? doc.items.find((it) => it.id === tr.itemId) : undefined;

  const geo = useMemo(() => {
    if (!tr || !srcItem || pts.length === 0) return null;
    const rect = mediaRect(srcItem, box, media.current?.get(srcItem.id));
    const line = pts
      .map((p) => `${(rect.left + p[1] * rect.w).toFixed(1)},${(rect.top + p[2] * rect.h).toFixed(1)}`)
      .join(" ");
    const bad = pts.filter((p) => (p[3] ?? 1) < 0.2).map((p) => ({
      x: rect.left + p[1] * rect.w,
      y: rect.top + p[2] * rect.h,
    }));
    const cur = sampleTrackAtPlayhead(tr, doc.items, time, srcItem.at);
    return {
      line,
      bad,
      cur: cur ? { x: rect.left + cur.x * rect.w, y: rect.top + cur.y * rect.h } : null,
    };
  }, [tr, srcItem, pts, box, time, doc.items, media]);

  if (!geo) return null;
  return (
    <svg className="ed-path" width={box.w} height={box.h} viewBox={`0 0 ${box.w} ${box.h}`} aria-hidden="true">
      <polyline points={geo.line} fill="none" stroke="#facc15" strokeWidth={2.5} strokeLinejoin="round"
        strokeDasharray="none" opacity={0.95} />
      {geo.bad.map((p, i) => (
        <circle key={i} cx={p.x} cy={p.y} r={2.5} fill="#f87171" />
      ))}
      {geo.cur && (
        <>
          <circle cx={geo.cur.x} cy={geo.cur.y} r={9} fill="none" stroke="#facc15" strokeWidth={2} />
          <circle cx={geo.cur.x} cy={geo.cur.y} r={3} fill="#facc15" />
          <line x1={geo.cur.x - 14} y1={geo.cur.y} x2={geo.cur.x + 14} y2={geo.cur.y} stroke="#facc15" strokeWidth={1.5} />
          <line x1={geo.cur.x} y1={geo.cur.y - 14} x2={geo.cur.x} y2={geo.cur.y + 14} stroke="#facc15" strokeWidth={1.5} />
        </>
      )}
    </svg>
  );
}

const EFFECT_STEP = 0.04; // mesmo passo de caption_motion() no engine.py
function pulseAt(elapsed: number): number {
  const t = Math.floor(Math.max(0, elapsed) / EFFECT_STEP + 1e-7) * EFFECT_STEP;
  return Math.max(0, 1 - Math.abs(t - 0.12) / 0.12);
}

function wordOpacity(effect: CaptionStyle["effect"], time: number, start: number, active: boolean): number {
  if (effect === "typewriter" && time < start) return 0;
  if (effect === "blink" && active) {
    const t = Math.floor(Math.max(0, time - start) / EFFECT_STEP + 1e-7) * EFFECT_STEP;
    return Math.floor(t / 0.2 + 1e-7) % 2 ? 0.25 : 1;
  }
  return 1;
}

function Captions({ box, time }: { box: { w: number; h: number }; time: number }) {
  const store = useStore();
  const words = useEditor((s) => s.words);
  const style = useEditor((s) => s.doc.captionStyle);
  const groups = useMemo(() => groupWords(words, style.wordsPerLine), [words, style.wordsPerLine]);
  if (!style.enabled) return null;
  const effect = style.effect;
  const gi = groups.findIndex((g, i) => {
    const end = Math.min(g[g.length - 1].e + 0.15, i + 1 < groups.length ? groups[i + 1][0].s : Infinity);
    return time >= g[0].s && time < end;
  });
  if (gi < 0) return null;
  const group = groups[gi];

  const k = box.h / 1920;
  const active = activeIndex(group, time);

  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const el = e.currentTarget;
    const from = { py: e.clientY, y: style.y };
    store.beginGesture();
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const y = Math.max(0.06, Math.min(0.99, from.y + (ev.clientY - from.py) / box.h));
      store.edit((d) => ({ ...d, captionStyle: { ...d.captionStyle, y: Math.round(y * 1000) / 1000 } }));
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      store.endGesture();
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  // movimento da linha inteira (pulo, zoom e entrada suave), igual ao ASS do motor
  const origin = effect === "fade" ? group[0].s : active >= 0 ? group[active].s : time;
  const pulse = effect === "bounce" || effect === "pop" ? pulseAt(time - origin) : 0;
  const dy = effect === "bounce" ? -18 * k * pulse : 0;
  const scale = effect === "pop" ? 1 + 0.18 * pulse : 1;
  const fadeStep = Math.floor(Math.max(0, time - group[0].s) / EFFECT_STEP + 1e-7) * EFFECT_STEP;
  const lineOpacity = effect === "fade" ? Math.min(1, fadeStep / 0.2) : 1;

  return (
    <div className="ed-caption" onPointerDown={onDown} title="Arraste para cima ou para baixo" data-testid="caption"
      style={{
        bottom: (1 - style.y) * box.h, ...captionCss(style, k),
        opacity: lineOpacity, transform: `translateY(${dy}px) scale(${scale})`, transformOrigin: "center bottom",
      }}>
      {group.map((w, i) => (
        <span key={i} style={{
          display: "inline-block",
          color: effect !== "none" && i === active ? style.highlightColor : style.primaryColor,
          opacity: wordOpacity(effect, time, w.s, i === active),
        }}>
          {i ? " " : ""}{style.uppercase ? w.w.toUpperCase() : w.w}
        </span>
      ))}
    </div>
  );
}

function activeIndex(group: WordToken[], time: number): number {
  let idx = 0;
  group.forEach((w, i) => {
    if (time >= w.s) idx = i;
  });
  return idx;
}

function captionCss(style: CaptionStyle, k: number): CSSProperties {
  const base: CSSProperties = {
    fontFamily: `"${style.fontName}"`,
    fontWeight: style.bold === true ? 700 : style.bold === false ? 400 : weightOf(style.fontName),
    fontSize: style.fontSize * k * assFontRatio(style.fontName),
    lineHeight: `${style.fontSize * k}px`,
  };
  const bw = Math.max(0, style.outlineWidth ?? 5);
  const color = style.outlineColor ?? "#000000";
  if ((style.borderStyle ?? 1) === 3) {
    const parsed = parseInt(style.outlineAlpha ?? "00", 16);
    const alpha = Number.isFinite(parsed) ? 1 - Math.min(255, Math.max(0, parsed)) / 255 : 1;
    return {
      ...base,
      backgroundColor: hexRgba(color, alpha),
      padding: `${bw * k * 0.45}px ${bw * k * 0.8}px`,
      borderRadius: 3,
    };
  }
  return { ...base, ...(bw > 0 ? outline(bw * k, color) : {}) };
}
