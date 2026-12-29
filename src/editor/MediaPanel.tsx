import { convertFileSrc } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { Film, Layers, Loader2, Music, Plus, Type, Upload } from "lucide-react";
import { useEffect, useState } from "react";
import { libList, libMaterializeToProject, mediaImport } from "../api";
import type { LibItem, MediaItem } from "../types";
import { CapturePanel } from "./CapturePanel";
import { useStore } from "./editorStore";
import { docDuration, insertItem } from "./timelineOps";
import { fmtTime } from "./Timeline";
import type { TimelineItem } from "./timelineTypes";

export function MediaPanel({ projectId, media, onAdded, onError }: {
  projectId: string;
  media: MediaItem[];
  onAdded: (items: MediaItem[]) => void;
  onError: (msg: string) => void;
}) {
  const store = useStore();
  const [tab, setTab] = useState<"project" | "library" | "capture">("project");
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [lib, setLib] = useState<LibItem[]>([]);

  useEffect(() => {
    if (tab !== "library") return;
    const timer = window.setTimeout(() => {
      libList({ q: query.trim() || undefined, missing: false, limit: 60 }).then(setLib).catch((e) => onError(String(e)));
    }, 200);
    return () => window.clearTimeout(timer);
  }, [tab, query, onError]);

  function insert(partial: Partial<TimelineItem> & Pick<TimelineItem, "trackId" | "type" | "name" | "dur" | "at">) {
    const id = crypto.randomUUID();
    store.edit((d) => insertItem(d, { id, srcStart: 0, x: 0, y: 0, gain: 1, ...partial }));
    store.select(id);
  }

  /** Vídeo e imagem entram no fim da faixa principal; "sobrepor" e áudio entram na agulha. */
  function addMedia(m: MediaItem, overlay = false) {
    const image = m.kind === "image";
    const dur = image ? 5 : Math.max(0.1, m.dur);
    const common = { name: m.name, src: m.path, dur, maxDur: image ? undefined : dur };
    const doc = store.get().doc;
    if (m.kind === "audio") {
      const voiceBusy = doc.items.some((it) => it.trackId === "A1" && it.at < store.time() + dur && it.at + it.dur > store.time());
      insert({ ...common, type: "audio", trackId: voiceBusy ? "A2" : "A1", at: store.time() });
    } else if (overlay) {
      insert({ ...common, type: image ? "image" : "video", trackId: "V2", at: store.time(), scale: 0.45 });
    } else {
      const end = docDuration({ ...doc, items: doc.items.filter((it) => it.trackId === "V1") });
      insert({ ...common, type: image ? "image" : "video", trackId: "V1", at: end, layout: "auto", scale: 1 });
    }
  }

  async function run(fn: () => Promise<MediaItem[]>) {
    setBusy(true);
    try {
      const added = await fn();
      onAdded(added);
      return added;
    } catch (e) {
      onError(String(e));
      return [];
    } finally {
      setBusy(false);
    }
  }

  async function pick() {
    const picked = await openDialog({
      multiple: true,
      title: "Importar mídias",
      filters: [{ name: "Mídia", extensions: ["mp4", "mov", "mkv", "webm", "avi", "mp3", "wav", "m4a", "aac", "ogg", "flac", "png", "jpg", "jpeg", "webp"] }],
    });
    const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
    if (paths.length) await run(() => mediaImport(projectId, paths));
  }

  async function useLibrary(it: LibItem) {
    const [m] = await run(async () => [await libMaterializeToProject(projectId, it.id)]);
    if (m) {
      addMedia(m);
      setTab("project");
    }
  }

  return (
    <aside className="ed-side left" data-testid="media-panel">
      <div className="ed-tabs">
        <button type="button" className={tab === "project" ? "on" : ""} onClick={() => setTab("project")}>Projeto</button>
        <button type="button" className={tab === "library" ? "on" : ""} onClick={() => setTab("library")}>Biblioteca</button>
        <button type="button" className={tab === "capture" ? "on" : ""} onClick={() => setTab("capture")}>Captura</button>
      </div>

      {tab === "capture" ? (
        <CapturePanel projectId={projectId} onAdded={onAdded} onAdd={(m) => addMedia(m)} onError={onError} />
      ) : tab === "project" ? (
        <>
          <div style={{ display: "flex", gap: 6 }}>
            <button type="button" className="dc-btn sm" style={{ flex: 1 }} disabled={busy} onClick={() => void pick()}>
              {busy ? <Loader2 size={13} className="dc-spin" /> : <Upload size={13} />} Importar
            </button>
            <button type="button" className="dc-btn sm" style={{ flex: 1 }}
              onClick={() => insert({ type: "text", trackId: "T1", name: "Texto", text: "Seu texto", dur: 3, at: store.time(), y: -25, fontSize: 80, color: "#FFFFFF" })}>
              <Type size={13} /> Texto
            </button>
          </div>
          {media.length === 0 && <div className="ed-sub">Nenhuma mídia no projeto ainda.</div>}
          {media.map((m) => (
            <div key={m.id} className="ed-asset" data-media={m.name}>
              <Thumb src={m.thumb} kind={m.kind} />
              <div className="ed-asset-info">
                <b title={m.name}>{m.name}</b>
                <span>{m.kind === "image" ? "Imagem" : fmtTime(m.dur, 0)}</span>
              </div>
              {m.kind !== "audio" && (
                <button type="button" className="ed-icon" title="Sobrepor na agulha" onClick={() => addMedia(m, true)}><Layers size={13} /></button>
              )}
              <button type="button" className="ed-icon" title="Adicionar à timeline" onClick={() => addMedia(m)}><Plus size={14} /></button>
            </div>
          ))}
        </>
      ) : (
        <>
          <input className="dc-input" style={{ height: 32 }} placeholder="Buscar nome ou tag" value={query} onChange={(e) => setQuery(e.target.value)} />
          {lib.length === 0 && <div className="ed-sub">Nada encontrado na biblioteca.</div>}
          {lib.map((it) => (
            <div key={it.id} className="ed-asset" data-lib={it.name}>
              <Thumb src={it.thumb} kind={it.kind} />
              <div className="ed-asset-info">
                <b title={it.name}>{it.name}</b>
                <span>{it.kind === "image" ? "Imagem" : fmtTime(it.dur, 0)}</span>
              </div>
              <button type="button" className="ed-icon" disabled={busy} title="Usar no projeto" onClick={() => void useLibrary(it)}><Plus size={14} /></button>
            </div>
          ))}
        </>
      )}
    </aside>
  );
}

function Thumb({ src, kind }: { src?: string | null; kind: string }) {
  return (
    <div className="ed-thumb">
      {src ? <img src={convertFileSrc(src)} alt="" draggable={false} /> : kind === "audio" ? <Music size={14} /> : <Film size={14} />}
    </div>
  );
}
