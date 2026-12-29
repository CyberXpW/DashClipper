import { listen } from "@tauri-apps/api/event";
import { Captions as CaptionsIcon, Loader2 } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { trackCancel, trackDelete, trackRun } from "../api";
import type { MediaItem, TrackProgressEvent, TrackRecord } from "../types";
import { AutoMontarPanel } from "./AutoMontarPanel";
import { useEditor, useStore } from "./editorStore";
import { MixerPanel } from "./MixerPanel";
import { MotionPanel } from "./MotionPanel";
import { useMotionPacks } from "./motionPacks";
import { CAPTION_EFFECTS, CAPTION_FONTS, CAPTION_TEMPLATES } from "./templates";
import { itemEnd, patchItem } from "./timelineOps";
import { computeTransitionMaxDur, findTransitionDef, TRANSITION_CATEGORIES, TRANSITIONS_CATALOG } from "./transitionsCatalog";
import { fmtTime } from "./Timeline";
import type { CaptionEffect, CaptionStyle, TimelineItem, TrackMotionStyle } from "./timelineTypes";

function Slider({ label, value, min, max, step, show, onChange }: {
  label: string; value: number; min: number; max: number; step: number; show: string; onChange: (v: number) => void;
}) {
  const store = useStore();
  return (
    <label className="ed-field">
      <span>{label}<b>{show}</b></span>
      <input type="range" min={min} max={max} step={step} value={value}
        onPointerDown={() => store.beginGesture()} onPointerUp={() => store.endGesture()}
        onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

interface InspectorProps {
  projectId: string;
  media: MediaItem[];
  tracks: TrackRecord[];
  onTracksChanged: () => void;
  onMediaAdded: (items: MediaItem[]) => void;
  onTranscribe: () => void;
  transcribing: boolean;
  onApplied: (msg: string) => void;
  onError: (msg: string) => void;
}

/** Mostra só o que vale para o item selecionado; sem seleção, abas de Legendas, Motion e Auto-Montar. */
export function Inspector(props: InspectorProps) {
  const selectedId = useEditor((s) => s.selectedId);
  const item = useEditor((s) => s.doc.items.find((it) => it.id === selectedId) ?? null);
  const [tab, setTab] = useState<"captions" | "motion" | "auto" | "mixer">("captions");
  return (
    <aside className="ed-side right" data-testid="inspector">
      {item ? (
        <ItemPanel item={item} {...props} />
      ) : (
        <>
          <div className="ed-tabs" data-testid="inspector-tabs">
            <button type="button" className={tab === "captions" ? "on" : ""} onClick={() => setTab("captions")}>Legendas</button>
            <button type="button" className={tab === "motion" ? "on" : ""} onClick={() => setTab("motion")}>Motion</button>
            <button type="button" className={tab === "auto" ? "on" : ""} onClick={() => setTab("auto")}>Auto-Montar</button>
            <button type="button" className={tab === "mixer" ? "on" : ""} onClick={() => setTab("mixer")}>Mixer</button>
          </div>
          {tab === "captions" && <CaptionPanel onTranscribe={props.onTranscribe} transcribing={props.transcribing} />}
          {tab === "motion" && <MotionPanel />}
          {tab === "mixer" && <MixerPanel projectId={props.projectId} />}
          {tab === "auto" && (
            <AutoMontarPanel
              projectId={props.projectId}
              onTranscribe={props.onTranscribe}
              transcribing={props.transcribing}
              onMediaAdded={props.onMediaAdded}
              onError={props.onError}
              onApplied={props.onApplied}
            />
          )}
        </>
      )}
    </aside>
  );
}

/** Tamanho inicial do marcador: ponto = alvo pequeno no pixel; área = caixa padrão. */
const defaultBox = (mode: "point" | "box"): [number, number, number, number] =>
  mode === "point" ? [0.47, 0.47, 0.06, 0.06] : [0.35, 0.3, 0.3, 0.4];

function Title({ children }: { children: ReactNode }) {
  return <h4 className="ed-title">{children}</h4>;
}

function Section({ children }: { children: ReactNode }) {
  return <h5 className="ed-sec">{children}</h5>;
}

const MOTION_STYLES: Array<{ id: TrackMotionStyle; label: string }> = [
  { id: "default", label: "Padrão" },
  { id: "tag", label: "Tag" },
  { id: "arrow", label: "Seta" },
  { id: "pulse", label: "Contorno" },
];

function ItemPanel({ item, projectId, media, tracks, onTracksChanged, onError }: InspectorProps & { item: TimelineItem }) {
  const store = useStore();
  const items = useEditor((s) => s.doc.items);
  const set = (patch: Partial<TimelineItem>) => store.edit((d) => patchItem(d, item.id, patch));
  const visual = item.type === "video" || item.type === "image";
  const isScene = item.type === "scene";
  const sound = item.type === "video" || item.type === "audio";
  const main = item.trackId === "V1";
  const scale = item.scale ?? (main ? 1 : 0.45);
  const fadeMax = Math.max(0.05, Math.min(2, item.dur * 0.48));

  // a transição de saída só vale para clipes de V1 com o próximo clipe emendado no fim
  const nextV1 = main && (visual || isScene)
    ? items
      .filter((x) => x.id !== item.id && x.trackId === "V1" && (x.type === "video" || x.type === "image" || x.type === "scene") && x.at >= item.at - 0.001)
      .sort((a, b) => a.at - b.at)[0]
    : undefined;
  const touching = nextV1 ? Math.abs(nextV1.at - itemEnd(item)) <= 0.02 : false;
  const transition = item.transitionOut ?? null;
  const transitionDef = findTransitionDef(transition?.kind);
  const transitionMax = transition
    ? (nextV1 && touching
      ? computeTransitionMaxDur(item.dur, nextV1.dur, transition.kind)
      : computeTransitionMaxDur(item.dur, item.dur, transition.kind))
    : 0;

  const setTransitionKind = (kind: string) => {
    if (!kind) {
      set({ transitionOut: null });
      return;
    }
    const def = findTransitionDef(kind);
    const max = nextV1 && touching
      ? computeTransitionMaxDur(item.dur, nextV1.dur, kind)
      : computeTransitionMaxDur(item.dur, item.dur, kind);
    const dur = Math.max(0.15, Math.min(max, def?.defaultDur ?? 0.4));
    set({ transitionOut: { kind, dur: Number(dur.toFixed(2)) } });
  };

  const { packs } = useMotionPacks();
  const scenePack = isScene ? packs.find((p) => p.id === (item.pack || "colagem")) ?? packs[0] ?? null : null;
  const sceneDef = scenePack?.scenes.find((s) => s.id === (item.sceneId || "card_center")) ?? scenePack?.scenes[0] ?? null;
  const sceneParams = (item.sceneParams as Record<string, unknown>) || {};
  const scenePalettes = scenePack ? (scenePack.kit.palettes?.length ? scenePack.kit.palettes : [scenePack.kit.palette]) : [];
  const setSceneParam = (patch: Record<string, unknown>) => set({ sceneParams: { ...sceneParams, ...patch } });
  const slotList = Array.isArray(sceneParams.slots) ? (sceneParams.slots as Array<Record<string, unknown> | null>) : [];
  const setSceneSlot = (idx: number, mediaId: string) => {
    const n = Math.max(1, sceneDef?.slots ?? 1);
    const next: Array<Record<string, unknown> | null> = Array.from({ length: n }, (_, i) => slotList[i] ?? null);
    next[idx] = mediaId ? { mediaId } : null;
    setSceneParam({ slots: next.filter(Boolean) });
  };
  const slotMedia = useMemo(() => media.filter((m) => m.kind === "video" || m.kind === "image"), [media]);

  return (
    <>
      <Title>{item.type === "text" ? "Texto" : item.name}</Title>
      <div className="ed-sub">Início {fmtTime(item.at)} · Duração {fmtTime(item.dur)}</div>

      {item.type === "text" && (
        <>
          <textarea className="dc-input" style={{ height: 76, padding: 10, resize: "vertical" }} value={item.text ?? ""} aria-label="Texto"
            onFocus={() => store.beginGesture()} onBlur={() => store.endGesture()}
            onChange={(e) => set({ text: e.target.value })} />
          <Slider label="Tamanho" value={item.fontSize ?? 64} min={24} max={220} step={1} show={String(item.fontSize ?? 64)}
            onChange={(v) => set({ fontSize: v })} />
          <label className="ed-field row">
            <span>Cor</span>
            <input type="color" value={item.color ?? "#FFFFFF"} onChange={(e) => set({ color: e.target.value })} />
          </label>
        </>
      )}

      {isScene && (
        <>
          <Section>Cena Motion</Section>
          <div className="ed-sub">{scenePack?.name ?? item.pack} · {sceneDef?.name ?? item.sceneId}</div>
          <label className="ed-field">
            <span>Título</span>
            <input className="dc-input" style={{ height: 30 }} value={String(sceneParams.title ?? "")}
              onChange={(e) => setSceneParam({ title: e.target.value })} />
          </label>
          {scenePalettes.length > 0 && (
            <label className="ed-field">
              <span>Paleta</span>
              <select className="dc-input" style={{ height: 30 }} value={Number(sceneParams.palette ?? 0)}
                onChange={(e) => setSceneParam({ palette: Number(e.target.value) })}>
                {scenePalettes.map((p, i) => <option key={i} value={i}>{p.name || `Paleta ${i + 1}`}</option>)}
              </select>
            </label>
          )}
          {(sceneDef?.slots ?? 0) > 0 && (
            <>
              <Section>Slots da cena</Section>
              {Array.from({ length: sceneDef?.slots ?? 0 }).map((_, i) => {
                const cur = String((slotList[i] as { mediaId?: string } | null)?.mediaId ?? "");
                return (
                  <label key={i} className="ed-field">
                    <span>Slot {i + 1}</span>
                    <select className="dc-input" style={{ height: 30 }} value={cur} onChange={(e) => setSceneSlot(i, e.target.value)}>
                      <option value="">Placeholder</option>
                      {slotMedia.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                    </select>
                  </label>
                );
              })}
            </>
          )}
        </>
      )}

      {visual && (
        <>
          {main && (
            <label className="ed-field">
              <span>Encaixe</span>
              <select className="dc-input" style={{ height: 32 }} value={item.layout === "blur" ? "auto" : item.layout ?? "auto"}
                onChange={(e) => set({ layout: e.target.value as TimelineItem["layout"] })}>
                <option value="auto">Inteiro com fundo desfocado</option>
                <option value="fit">Inteiro com fundo preto</option>
                <option value="crop">Preencher o quadro</option>
              </select>
            </label>
          )}
          <Slider label="Tamanho" value={scale} min={0.1} max={3} step={0.01} show={`${Math.round(scale * 100)}%`}
            onChange={(v) => set({ scale: v })} />
        </>
      )}

      {(visual || item.type === "text") && (
        <>
          <Slider label="Horizontal" value={item.x ?? 0} min={-100} max={100} step={0.5} show={`${item.x ?? 0}%`} onChange={(v) => set({ x: v })} />
          <Slider label="Vertical" value={item.y ?? 0} min={-100} max={100} step={0.5} show={`${item.y ?? 0}%`} onChange={(v) => set({ y: v })} />
          <button type="button" className="dc-btn sm" onClick={() => set({ x: 0, y: 0, ...(visual ? { scale: main ? 1 : 0.45 } : {}) })}>
            Centralizar
          </button>
        </>
      )}

      {sound && (
        <>
          <Slider label="Volume" value={item.gain ?? 1} min={0} max={1} step={0.01} show={`${Math.round((item.gain ?? 1) * 100)}%`}
            onChange={(v) => set({ gain: v })} />
          <label className="ed-field row">
            <span>Sem som</span>
            <input type="checkbox" checked={Boolean(item.mute)} onChange={(e) => set({ mute: e.target.checked })} />
          </label>
        </>
      )}

      {main && (visual || isScene) && (
        <>
          <Section>Transição de saída</Section>
          <label className="ed-field">
            <span>Efeito</span>
            <select className="dc-input" style={{ height: 32 }} value={transition?.kind ?? ""} aria-label="Transição de saída"
              onChange={(e) => setTransitionKind(e.target.value)}>
              <option value="">Nenhuma</option>
              {TRANSITION_CATEGORIES.filter((c) => c.id !== "Todas").map((cat) => (
                <optgroup key={cat.id} label={cat.label}>
                  {TRANSITIONS_CATALOG.filter((t) => t.category === cat.id).map((t) => (
                    <option key={t.id} value={t.id}>{t.label}</option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
          {transition && transitionDef && (
            <>
              <div className="ed-sub">{transitionDef.desc}</div>
              <Slider label="Duração" value={transition.dur} min={0.15} max={Math.max(0.15, transitionMax)} step={0.05}
                show={`${transition.dur.toFixed(2)}s`}
                onChange={(v) => set({ transitionOut: { kind: transition.kind, dur: Number(v.toFixed(2)) } })} />
            </>
          )}
          {transition && !touching && (
            <div className="ed-sub">Só aparece quando o próximo clipe de V1 começa emendado no fim deste.</div>
          )}
        </>
      )}

      {(visual || isScene || item.type === "audio") && (
        <>
          <Section>Fades</Section>
          <Slider label="Fade de entrada" value={item.fi ?? 0} min={0} max={fadeMax} step={0.05}
            show={`${(item.fi ?? 0).toFixed(2)}s`} onChange={(v) => set({ fi: v > 0.001 ? v : undefined })} />
          <Slider label="Fade de saída" value={item.fo ?? 0} min={0} max={fadeMax} step={0.05}
            show={`${(item.fo ?? 0).toFixed(2)}s`} onChange={(v) => set({ fo: v > 0.001 ? v : undefined })} />
        </>
      )}

      {item.type === "video" && main && item.src && (
        <TrackingSection item={item} projectId={projectId} tracks={tracks} onTracksChanged={onTracksChanged} onError={onError} />
      )}

      {(item.type === "text" || (visual && !main)) && (
        <TrackBindSection item={item} tracks={tracks} />
      )}
    </>
  );
}

/** Rastreamento CSRT + OneEuro: rastrear área e enquadrar a câmera na área. */
function TrackingSection({ item, projectId, tracks, onTracksChanged, onError }: {
  item: TimelineItem;
  projectId: string;
  tracks: TrackRecord[];
  onTracksChanged: () => void;
  onError: (msg: string) => void;
}) {
  const store = useStore();
  const set = (patch: Partial<TimelineItem>) => store.edit((d) => patchItem(d, item.id, patch));
  const picker = useEditor((s) => s.picker);
  const active = picker?.itemId === item.id;
  const [mode, setMode] = useState<"point" | "box">("point");
  const pathTrackId = useEditor((s) => s.pathTrackId);
  const [point, setPoint] = useState<"center" | "top" | "bottom">("center");
  const [fps, setFps] = useState(30);
  const [mincut, setMincut] = useState(1.5);
  const [beta, setBeta] = useState(8);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ pct: number; note: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const runRef = useRef<string | null>(null);
  const cancelledRef = useRef(false);

  useEffect(() => {
    let alive = true;
    const un = listen<TrackProgressEvent>("dc://track", (ev) => {
      if (!alive) return;
      const p = ev.payload;
      if (!p || !runRef.current || p.id !== runRef.current) return;
      setProgress({ pct: p.pct ?? 0, note: p.note ?? "" });
      if (p.error) setErr(p.error);
    });
    return () => {
      alive = false;
      void un.then((f) => f());
    };
  }, []);

  const ownTracks = tracks.filter((t) => t.itemId === item.id);
  const reframeTrackId = item.reframeTrackId || ownTracks[0]?.id || "";

  async function startTracking() {
    if (!item.src) return;
    const rid = crypto.randomUUID();
    runRef.current = rid;
    cancelledRef.current = false;
    setBusy(true);
    setErr(null);
    setProgress({ pct: 1, note: "Iniciando rastreamento..." });
    const curPicker = store.get().picker;
    const box = (curPicker?.itemId === item.id ? curPicker.box : defaultBox(mode)) as [number, number, number, number];
    const boxT = Math.max(0, Math.min(item.dur, store.time() - item.at));
    try {
      const rec = await trackRun({
        trackRunId: rid, projectId, itemId: item.id, path: item.src,
        start: item.srcStart ?? 0, dur: item.dur, kind: mode,
        point: mode === "point" ? "center" : point,
        boxNorm: box, pointNorm: [box[0] + box[2] * 0.5, box[1] + box[3] * 0.5], boxT, fps, mincut, beta,
      });
      onTracksChanged();
      store.setPathTrack(rec.id);
      const patch: Partial<TimelineItem> = {
        reframe: true,
        reframeTrackId: item.reframeTrackId || rec.id,
        reframeSmooth: item.reframeSmooth ?? 0.35,
        reframeDeadzone: item.reframeDeadzone ?? 0.06,
      };
      store.edit((d) => patchItem(d, item.id, patch));
      store.setPicker(null);
      const lost = rec.data?.lost?.length ?? 0;
      const pts = rec.data?.pts ?? [];
      if (lost > 0 && pts.length > 0 && pts.every((p) => (p[3] ?? 1) < 0.2)) {
        const msg = "Perda contínua da área selecionada; escolha uma região com mais contraste.";
        setErr(msg);
        onError(msg);
      }
    } catch (e) {
      if (!cancelledRef.current) {
        setErr(String(e));
        onError(String(e));
      }
    } finally {
      setBusy(false);
      runRef.current = null;
    }
  }

  async function removeTrack(id: string) {
    try {
      await trackDelete(id);
      if (item.reframeTrackId === id) store.edit((d) => patchItem(d, item.id, { reframe: false, reframeTrackId: undefined }));
      onTracksChanged();
    } catch (e) {
      setErr(String(e));
    }
  }

  return (
    <>
      <Section>Tracking</Section>
      <div className="ed-chips">
        <button type="button" className={`dc-btn sm ${mode === "point" ? "primary" : ""}`} disabled={busy}
          onClick={() => {
            setMode("point");
            setMincut(0.6);
            setBeta(20);
            store.setPicker({ itemId: item.id, box: defaultBox("point"), mode: "point" });
          }}>
          Seguir ponto (pixel)
        </button>
        <button type="button" className={`dc-btn sm ${mode === "box" ? "primary" : ""}`} disabled={busy}
          onClick={() => {
            setMode("box");
            setMincut(1.5);
            setBeta(8);
            store.setPicker({ itemId: item.id, box: defaultBox("box"), mode: "box" });
          }}>
          Seguir área (caixa)
        </button>
      </div>
      <button type="button" className={`dc-btn sm ${active ? "primary" : ""}`} disabled={busy}
        onClick={() => store.setPicker(active ? null : { itemId: item.id, box: defaultBox(mode), mode })}>
        {active ? (mode === "point" ? "Concluir alvo" : "Concluir caixa") : (mode === "point" ? "Marcar o pixel" : "Desenhar a caixa")}
      </button>
      {active && (
        <div className="ed-sub">
          {mode === "point"
            ? "Clique no pixel que deve ser seguido (ex.: um ponto azul, um rosto, uma mão). O alvo amarelo segue exatamente esse ponto."
            : "Arraste a caixa no preview sobre o objeto e redimensione pelo canto."}
          {" "}O ponto de partida é a agulha.
        </div>
      )}
      <div className="ed-row2">
        <label className="ed-field">
          <span>Ponto</span>
          <select className="dc-input" style={{ height: 28 }} value={point} disabled={busy}
            onChange={(e) => setPoint(e.target.value as "center" | "top" | "bottom")}>
            <option value="center">Centro</option>
            <option value="top">Topo</option>
            <option value="bottom">Base</option>
          </select>
        </label>
        <label className="ed-field">
          <span>FPS curva</span>
          <input className="dc-input" style={{ height: 28 }} type="number" min={15} max={60} value={fps} disabled={busy}
            onChange={(e) => setFps(Math.max(15, Math.min(60, Number(e.target.value) || 30)))} />
        </label>
      </div>
      <Slider label="Suavidade" value={mincut} min={0.2} max={5} step={0.1} show={mincut.toFixed(1)} onChange={setMincut} />
      <Slider label="Resposta" value={beta} min={0} max={24} step={0.5} show={beta.toFixed(1)} onChange={setBeta} />
      {busy ? (
        <>
          <div className="ed-sub">{progress?.pct ?? 0}% · {progress?.note ?? ""}</div>
          <button type="button" className="dc-btn sm" onClick={() => { cancelledRef.current = true; if (runRef.current) void trackCancel(runRef.current); }}>
            Cancelar tracking
          </button>
        </>
      ) : (
        <button type="button" className="dc-btn sm primary" onClick={() => void startTracking()}>Executar tracking</button>
      )}

      {ownTracks.length > 0 && (
        <div className="ed-track-list">
          {ownTracks.map((tr) => {
            const lostN = tr.data?.lost?.length ?? 0;
            const ptsN = tr.data?.pts?.length ?? 0;
            const showing = pathTrackId === tr.id;
            return (
              <div key={tr.id} className="ed-track-row">
                <span>{tr.kind === "point" ? "ponto" : tr.point} · {ptsN} pts{lostN > 0 ? ` · ${lostN} perda(s)` : ""}</span>
                <button type="button" className={`dc-btn sm ${showing ? "primary" : ""}`} style={{ height: 22 }}
                  title="Mostrar a rota gerada sobre o vídeo"
                  onClick={() => store.setPathTrack(showing ? null : tr.id)}>
                  {showing ? "Ocultar rota" : "Ver rota"}
                </button>
                <button type="button" className="ed-icon" title="Remover tracking" onClick={() => void removeTrack(tr.id)}>×</button>
              </div>
            );
          })}
        </div>
      )}

      {tracks.length > 0 && (
        <>
          <label className="ed-field row">
            <span>Mover a imagem/vídeo com o rastreio</span>
            <input type="checkbox" checked={Boolean(item.reframe)}
              onChange={(e) => {
                const checked = e.target.checked;
                set({ reframe: checked, reframeTrackId: checked ? reframeTrackId : item.reframeTrackId,
                  reframeSmooth: item.reframeSmooth ?? 0.35, reframeDeadzone: item.reframeDeadzone ?? 0.06 });
              }} />
          </label>
          {item.reframe && (
            <>
              <label className="ed-field">
                <span>Track</span>
                <select className="dc-input" style={{ height: 30 }} value={reframeTrackId}
                  onChange={(e) => set({ reframeTrackId: e.target.value })}>
                  {tracks.map((tr) => (
                    <option key={tr.id} value={tr.id}>Track {tr.point} ({tr.data?.pts?.length ?? 0} pts)</option>
                  ))}
                </select>
              </label>
              <Slider label="Suavidade do enquadramento" value={item.reframeSmooth ?? 0.35} min={0.15} max={1} step={0.05}
                show={(item.reframeSmooth ?? 0.35).toFixed(2)} onChange={(v) => set({ reframeSmooth: v })} />
              <Slider label="Zona morta" value={item.reframeDeadzone ?? 0.06} min={0} max={0.18} step={0.01}
                show={`${Math.round((item.reframeDeadzone ?? 0.06) * 100)}%`} onChange={(v) => set({ reframeDeadzone: v })} />
            </>
          )}
        </>
      )}
      {err && <div className="ed-sub ed-err-txt">{err}</div>}
    </>
  );
}

/** "Prender a..." um ponto rastreado: move texto ou sobreposição junto com o objeto. */
function TrackBindSection({ item, tracks }: { item: TimelineItem; tracks: TrackRecord[] }) {
  const store = useStore();
  const bind = item.track ?? null;
  const boundTrack = bind?.trackId ? tracks.find((t) => t.id === bind.trackId) ?? null : null;
  const setBind = (patch: Partial<NonNullable<TimelineItem["track"]>> | null) => {
    if (patch === null) {
      store.edit((d) => patchItem(d, item.id, { track: null }));
      return;
    }
    const base = bind ?? { trackId: "", dx: 0, dy: item.type === "text" ? -0.1 : 0, mincut: 1.5, beta: 8, style: item.trackStyle ?? "tag" };
    store.edit((d) => patchItem(d, item.id, { track: { ...base, ...patch } }));
  };
  const style = item.trackStyle ?? bind?.style ?? "default";

  return (
    <>
      <Section>Mover com o rastreio</Section>
      <div className="ed-sub">Escolha um ponto rastreado: este texto, imagem ou vídeo passa a acompanhar o movimento.</div>
      <label className="ed-field">
        <span>Ponto rastreado</span>
        <select className="dc-input" style={{ height: 30 }} value={bind?.trackId ?? ""}
          onChange={(e) => {
            const tid = e.target.value;
            if (!tid) setBind(null);
            else setBind({ trackId: tid, dx: bind?.dx ?? 0, dy: bind?.dy ?? (item.type === "text" ? -0.1 : 0),
              mincut: bind?.mincut ?? 1.5, beta: bind?.beta ?? 8, style: item.trackStyle ?? bind?.style ?? "default" });
          }}>
          <option value="">Nenhum (posição fixa)</option>
          {tracks.map((tr) => (
            <option key={tr.id} value={tr.id}>{tr.point} · {tr.data?.pts?.length ?? 0} pts ({tr.id.slice(0, 6)})</option>
          ))}
        </select>
      </label>
      {!tracks.length && <div className="ed-sub">Rastreie uma área em um clipe de vídeo da V1 primeiro.</div>}
      {boundTrack && bind && (
        <>
          <Slider label="Deslocamento X" value={bind.dx} min={-0.5} max={0.5} step={0.01}
            show={`${Math.round(bind.dx * 100)}%`} onChange={(v) => setBind({ dx: v })} />
          <Slider label="Deslocamento Y" value={bind.dy} min={-0.5} max={0.5} step={0.01}
            show={`${Math.round(bind.dy * 100)}%`} onChange={(v) => setBind({ dy: v })} />
          {item.type === "text" && (
            <>
              <div className="ed-chips">
                {MOTION_STYLES.map((st) => (
                  <button key={st.id} type="button" className={`dc-btn sm ${style === st.id ? "primary" : ""}`}
                    onClick={() => store.edit((d) => patchItem(d, item.id, { trackStyle: st.id, track: { ...bind, style: st.id } }))}>
                    {st.label}
                  </button>
                ))}
              </div>
              <label className="ed-field row">
                <span>Cor de destaque</span>
                <input type="color" value={item.accentColor ?? "#38bdf8"}
                  onChange={(e) => store.edit((d) => patchItem(d, item.id, { accentColor: e.target.value }))} />
              </label>
            </>
          )}
        </>
      )}
    </>
  );
}

function CaptionPanel({ onTranscribe, transcribing }: { onTranscribe: () => void; transcribing: boolean }) {
  const store = useStore();
  const style = useEditor((s) => s.doc.captionStyle);
  const words = useEditor((s) => s.words);
  const set = (patch: Partial<CaptionStyle>) => store.edit((d) => ({ ...d, captionStyle: { ...d.captionStyle, ...patch } }));
  const fonts = CAPTION_FONTS.includes(style.fontName) ? CAPTION_FONTS : [style.fontName, ...CAPTION_FONTS];

  return (
    <>
      <Title>Legendas</Title>
      <div className="ed-sub">{words.length ? `${words.length} palavras na timeline` : "Nenhuma fala transcrita nesta timeline"}</div>
      <button type="button" className="dc-btn sm" disabled={transcribing} onClick={onTranscribe}>
        {transcribing ? <Loader2 size={13} className="dc-spin" /> : <CaptionsIcon size={13} />}
        {transcribing ? "Transcrevendo..." : "Transcrever falas"}
      </button>
      <label className="ed-field row">
        <span>Mostrar legendas</span>
        <input type="checkbox" checked={style.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
      </label>
      {style.enabled && (
        <>
          <label className="ed-field">
            <span>Estilo</span>
            <select className="dc-input" style={{ height: 32 }} value={style.templateId}
              onChange={(e) => {
                const t = CAPTION_TEMPLATES.find((x) => x.id === e.target.value);
                if (t) {
                  const { id, name: _name, ...rest } = t;
                  set({ templateId: id, ...rest });
                }
              }}>
              {CAPTION_TEMPLATES.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          <label className="ed-field">
            <span>Efeito</span>
            <select className="dc-input" style={{ height: 32 }} value={style.effect} aria-label="Efeito da legenda"
              onChange={(e) => set({ effect: e.target.value as CaptionEffect })}>
              {CAPTION_EFFECTS.map((fx) => <option key={fx.id} value={fx.id}>{fx.label}</option>)}
            </select>
          </label>
          <label className="ed-field">
            <span>Fonte</span>
            <select className="dc-input" style={{ height: 32 }} value={style.fontName}
              onChange={(e) => set({ fontName: e.target.value })}>
              {fonts.map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
          </label>
          <Slider label="Tamanho" value={style.fontSize} min={30} max={160} step={1} show={String(style.fontSize)} onChange={(v) => set({ fontSize: v })} />
          <Slider label="Palavras por linha" value={style.wordsPerLine} min={1} max={8} step={1} show={String(style.wordsPerLine)}
            onChange={(v) => set({ wordsPerLine: v })} />
          <Slider label="Altura no quadro" value={style.y} min={0.06} max={0.99} step={0.005} show={`${Math.round(style.y * 100)}%`} onChange={(v) => set({ y: v })} />
          <label className="ed-field row">
            <span>MAIÚSCULAS</span>
            <input type="checkbox" checked={style.uppercase} onChange={(e) => set({ uppercase: e.target.checked })} />
          </label>
          <label className="ed-field row">
            <span>Cor do texto</span>
            <input type="color" value={style.primaryColor} aria-label="Cor do texto" onChange={(e) => set({ primaryColor: e.target.value })} />
          </label>
          {style.effect !== "none" && (
            <label className="ed-field row">
              <span>Cor de destaque</span>
              <input type="color" value={style.highlightColor} aria-label="Cor de destaque" onChange={(e) => set({ highlightColor: e.target.value })} />
            </label>
          )}
        </>
      )}
    </>
  );
}
