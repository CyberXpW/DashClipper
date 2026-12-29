import { listen } from "@tauri-apps/api/event";
import { ArrowLeft, Download, FolderOpen, Pause, Play, Redo2, Scissors, Trash2, Undo2, X, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  editorLoad, editorRender, editorRenderCancel, editorSave, openFolder, projectTranscribeNarration, projectUpdate, trackList,
} from "../api";
import type { MediaItem, ProjectDetail, TrackRecord } from "../types";
import { EditorContext, EditorStore, useEditor, useStore, useTime } from "./editorStore";
import { Inspector } from "./Inspector";
import { MediaPanel } from "./MediaPanel";
import { Stage } from "./Stage";
import { fmtTime, Timeline } from "./Timeline";
import { removeItem, splitAt } from "./timelineOps";
import type { RenderProgressEvent } from "./timelineTypes";

interface EditorProps {
  detail: ProjectDetail;
  clipId?: string;
  onClose: () => void;
}

export function Editor({ detail, clipId, onClose }: EditorProps) {
  const [store, setStore] = useState<EditorStore | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    editorLoad(detail.project.id, clipId)
      .then((p) => alive && setStore(new EditorStore(p)))
      .catch((e) => alive && setErr(String(e)));
    return () => {
      alive = false;
    };
  }, [detail.project.id, clipId]);

  if (!store) {
    return (
      <div className="ed-root" style={{ alignItems: "center", justifyContent: "center", gap: 12 }}>
        <div>{err ?? "Abrindo o editor..."}</div>
        {err && <button type="button" className="dc-btn" onClick={onClose}>Voltar</button>}
      </div>
    );
  }
  return (
    <EditorContext.Provider value={store}>
      <Workspace detail={detail} scope={clipId ?? "main"} onClose={onClose} />
    </EditorContext.Provider>
  );
}

type SaveState = "saved" | "saving" | "error";

function Workspace({ detail, scope, onClose }: { detail: ProjectDetail; scope: string; onClose: () => void }) {
  const store = useStore();
  const { project } = detail;
  const revision = useEditor((s) => s.revision);
  const playing = useEditor((s) => s.playing);
  const selectedId = useEditor((s) => s.selectedId);
  const canUndo = useEditor((s) => s.canUndo);
  const canRedo = useEditor((s) => s.canRedo);
  const duration = useEditor((s) => s.duration);

  const [orient, setOrient] = useState(project.orient);
  const [media, setMedia] = useState<MediaItem[]>(detail.media);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean; folder?: string } | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [render, setRender] = useState<{ pct: number; note: string } | null>(null);
  const [transcribing, setTranscribing] = useState(false);
  const [tracks, setTracks] = useState<TrackRecord[]>([]);
  const refreshTracks = useCallback(() => {
    trackList(project.id).then(setTracks).catch(() => setTracks([]));
  }, [project.id]);
  useEffect(() => {
    refreshTracks();
  }, [refreshTracks]);
  const cancelled = useRef(false);
  // começa mostrando a timeline inteira
  const [pps, setPps] = useState(() => Math.max(0.5, Math.min(80, (window.innerWidth - 220) / Math.max(5, store.get().duration * 1.08))));

  const fail = useCallback((text: string) => setMsg({ text, bad: true }), []);

  // ---- salvamento automático (uma gravação por vez, sempre a versão mais nova) ----
  const savedRev = useRef(0);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const flush = useCallback((): Promise<boolean> => {
    const run = queue.current.then(async () => {
      const { doc, revision: rev } = store.get();
      if (rev === savedRev.current) return true;
      setSaveState("saving");
      try {
        await editorSave(project.id, scope, doc);
        savedRev.current = rev;
        setSaveState("saved");
        return true;
      } catch (e) {
        setSaveState("error");
        fail(`Não consegui salvar: ${String(e)}`);
        return false;
      }
    });
    queue.current = run.then(() => undefined);
    return run;
  }, [store, project.id, scope, fail]);

  useEffect(() => {
    if (revision === savedRev.current) return;
    setSaveState("saving");
    const t = window.setTimeout(() => void flush(), 600);
    return () => window.clearTimeout(t);
  }, [revision, flush]);

  const close = useCallback(async () => {
    store.setPlaying(false);
    store.endGesture();
    if (await flush()) onClose(); // se não salvou, continua aberto para não perder nada
  }, [store, flush, onClose]);

  // ---- ações ----
  const split = useCallback(() => {
    store.edit((d) => splitAt(d, store.time(), store.get().selectedId, () => crypto.randomUUID()));
  }, [store]);

  const remove = useCallback((ripple: boolean) => {
    const id = store.get().selectedId;
    if (id) store.edit((d) => removeItem(d, id, ripple));
  }, [store]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      const typing = el.tagName === "TEXTAREA" || el.tagName === "SELECT" || (el.tagName === "INPUT" && !/range|checkbox|color/.test((el as HTMLInputElement).type));
      if (typing) return;
      const ctrl = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      const frame = 1 / project.fps;
      if (ctrl && key === "z") (e.shiftKey ? store.redo() : store.undo());
      else if (ctrl && key === "y") store.redo();
      else if (ctrl) return;
      else if (key === " ") store.setPlaying(!store.get().playing);
      else if (key === "s") split();
      else if (key === "delete" || key === "backspace") remove(!e.shiftKey);
      else if (key === "arrowleft") store.seek(store.time() - (e.shiftKey ? 1 : frame));
      else if (key === "arrowright") store.seek(store.time() + (e.shiftKey ? 1 : frame));
      else if (key === "home") store.seek(0);
      else if (key === "end") store.seek(store.get().duration);
      else return;
      e.preventDefault();
      el.blur?.(); // espaço não deve acionar o último botão clicado
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [store, split, remove, project.fps]);

  useEffect(() => {
    const un = listen<RenderProgressEvent>("dc://render-progress", (ev) => {
      if (ev.payload.projectId === project.id && ev.payload.scope === scope) {
        setRender((r) => (r ? { pct: ev.payload.pct, note: ev.payload.note } : r));
      }
    });
    return () => void un.then((f) => f());
  }, [project.id, scope]);

  async function exportVideo() {
    store.setPlaying(false);
    cancelled.current = false;
    setMsg(null);
    setRender({ pct: 0, note: "Preparando" });
    try {
      const { doc, words } = store.get();
      const out = await editorRender({
        projectId: project.id, scope, orient, fps: project.fps, renderer: project.renderer, preview: false, doc, words,
      });
      setMsg({ text: `Vídeo exportado: ${out.outPath}`, folder: out.outPath });
    } catch (e) {
      if (cancelled.current) setMsg({ text: "Exportação cancelada." });
      else fail(`A exportação falhou: ${String(e)}`);
    } finally {
      setRender(null);
    }
  }

  async function transcribe() {
    const { doc, transcripts } = store.get();
    const srcs = new Set<string>();
    for (const it of doc.items) {
      const tr = doc.tracks.find((t) => t.id === it.trackId);
      const speech = (it.trackId === "V1" && it.type === "video") || it.trackId === "A1";
      if (it.src && speech && !it.mute && !tr?.mute && !transcripts[it.src]) srcs.add(it.src);
    }
    if (!srcs.size) {
      setMsg({ text: "Todas as falas da timeline já foram transcritas." });
      return;
    }
    setTranscribing(true);
    setMsg(null);
    try {
      const failed: string[] = [];
      for (const src of srcs) {
        try {
          const res = await projectTranscribeNarration(project.id, src);
          store.addTranscript(src, res.words ?? []);
        } catch (e) {
          failed.push(`${src.split(/[\\/]/).pop()}: ${String(e)}`); // segue com os outros arquivos
        }
      }
      if (store.get().words.length) {
        store.edit((d) => (d.captionStyle.enabled ? d : { ...d, captionStyle: { ...d.captionStyle, enabled: true } }));
      }
      if (failed.length) fail(`Não consegui transcrever ${failed.join(" · ")}`);
      else if (!store.get().words.length) setMsg({ text: "Nenhuma fala encontrada nesta timeline." });
    } finally {
      setTranscribing(false);
    }
  }

  async function toggleOrient() {
    const next = orient === "v" ? "h" : "v";
    try {
      await projectUpdate(project.id, { orient: next });
      setOrient(next);
    } catch (e) {
      fail(String(e));
    }
  }

  return (
    <div className="ed-root" data-testid="editor">
      <header className="ed-top">
        <button type="button" className="dc-btn sm" onClick={() => void close()}><ArrowLeft size={14} /> Voltar</button>
        <strong className="ed-name">{project.name}</strong>
        <span className="ed-sub" data-testid="save-state">
          {saveState === "saved" ? "Salvo" : saveState === "saving" ? "Salvando..." : "Não salvo"}
        </span>
        <div style={{ flex: 1 }} />
        <button type="button" className="dc-btn sm" onClick={() => void toggleOrient()} disabled={Boolean(render)} title="Alternar formato">
          {orient === "v" ? "9:16" : "16:9"}
        </button>
        {render ? (
          <div className="ed-render">
            <span>{render.note} · {Math.round(render.pct)}%</span>
            <div><i style={{ width: `${render.pct}%` }} /></div>
            <button type="button" className="ed-icon" title="Cancelar exportação"
              onClick={() => { cancelled.current = true; void editorRenderCancel(project.id, scope); }}><X size={14} /></button>
          </div>
        ) : (
          <button type="button" className="dc-btn primary sm" disabled={duration <= 0} onClick={() => void exportVideo()}>
            <Download size={14} /> Exportar
          </button>
        )}
      </header>

      {msg && (
        <div className={`ed-msg ${msg.bad ? "bad" : ""}`} data-testid="editor-msg">
          <span>{msg.text}</span>
          {msg.folder && <button type="button" className="dc-btn sm" onClick={() => void openFolder(msg.folder!)}><FolderOpen size={13} /> Abrir pasta</button>}
          <button type="button" className="ed-icon" onClick={() => setMsg(null)} title="Fechar aviso"><X size={13} /></button>
        </div>
      )}

      <div className="ed-mid">
        <MediaPanel projectId={project.id} media={media} onAdded={(m) => setMedia((cur) => [...cur, ...m])} onError={fail} />
        <Stage orient={orient} fps={project.fps} tracks={tracks} mediaItems={media} />
        <Inspector
          projectId={project.id}
          media={media}
          tracks={tracks}
          onTracksChanged={refreshTracks}
          onMediaAdded={(m) => setMedia((cur) => [...cur, ...m])}
          onTranscribe={() => void transcribe()}
          transcribing={transcribing}
          onApplied={(text) => setMsg({ text })}
          onError={fail}
        />
      </div>

      <div className="ed-bar">
        <button type="button" className="dc-btn primary sm" onClick={() => store.setPlaying(!playing)} title="Espaço" aria-label={playing ? "Pausar" : "Reproduzir"}>
          {playing ? <Pause size={14} /> : <Play size={14} />}
        </button>
        <Clock />
        <button type="button" className="dc-btn sm" onClick={split} title="S"><Scissors size={13} /> Dividir</button>
        <button type="button" className="dc-btn sm" disabled={!selectedId} onClick={() => remove(true)} title="Delete fecha o espaço; Shift+Delete deixa o espaço">
          <Trash2 size={13} /> Excluir
        </button>
        <button type="button" className="ed-icon" disabled={!canUndo} onClick={() => store.undo()} title="Desfazer (Ctrl+Z)"><Undo2 size={15} /></button>
        <button type="button" className="ed-icon" disabled={!canRedo} onClick={() => store.redo()} title="Refazer (Ctrl+Y)"><Redo2 size={15} /></button>
        <div style={{ flex: 1 }} />
        <button type="button" className="ed-icon" onClick={() => setPps((v) => Math.max(0.5, v / 1.4))} title="Diminuir zoom (Ctrl + roda)"><ZoomOut size={15} /></button>
        <button type="button" className="ed-icon" onClick={() => setPps((v) => Math.min(300, v * 1.4))} title="Aumentar zoom (Ctrl + roda)"><ZoomIn size={15} /></button>
      </div>
      <Timeline pps={pps} setPps={setPps} />
    </div>
  );
}

function Clock() {
  const time = useTime();
  const duration = useEditor((s) => s.duration);
  return <span className="ed-clock" data-testid="clock">{fmtTime(time)} / {fmtTime(duration)}</span>;
}
