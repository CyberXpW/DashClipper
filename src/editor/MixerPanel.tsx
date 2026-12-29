import { convertFileSrc } from "@tauri-apps/api/core";
import { Headphones, Square, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { mixerPreview } from "../api";
import { useEditor, useStore } from "./editorStore";
import type { MixerChannel, MixerSlot, MixerState } from "./timelineTypes";

/** Mesa de áudio: 16 tipos de efeito (até 32 inserts somados), EQ 3 bandas, pan e fader por trilha. O DSP é do mixgraph.py. */

type Field = { key: string; label: string; min: number; max: number; step: number; def: number };
const PLUGINS: Array<{ id: string; name: string; fields: Field[] }> = [
  { id: "comp", name: "Compressor", fields: [{ key: "thr", label: "Limiar dB", min: -60, max: 0, step: 1, def: -20 }, { key: "ratio", label: "Taxa", min: 1, max: 20, step: 0.5, def: 4 }, { key: "makeup", label: "Ganho dB", min: -12, max: 18, step: 0.5, def: 0 }] },
  { id: "limiter", name: "Limiter", fields: [{ key: "ceil", label: "Teto dB", min: -12, max: 0, step: 0.5, def: -0.5 }, { key: "gain", label: "Ganho dB", min: -12, max: 18, step: 0.5, def: 0 }] },
  { id: "gate", name: "Gate", fields: [{ key: "thr", label: "Limiar dB", min: -80, max: -5, step: 1, def: -42 }, { key: "ratio", label: "Taxa", min: 1, max: 20, step: 0.5, def: 8 }] },
  { id: "eq7", name: "EQ 7 bandas", fields: [{ key: "g1", label: "60 Hz", min: -18, max: 18, step: 0.5, def: 0 }, { key: "g2", label: "150 Hz", min: -18, max: 18, step: 0.5, def: 0 }, { key: "g3", label: "400 Hz", min: -18, max: 18, step: 0.5, def: 0 }, { key: "g4", label: "1 kHz", min: -18, max: 18, step: 0.5, def: 0 }, { key: "g5", label: "2,5 kHz", min: -18, max: 18, step: 0.5, def: 0 }, { key: "g6", label: "6 kHz", min: -18, max: 18, step: 0.5, def: 0 }, { key: "g7", label: "12 kHz", min: -18, max: 18, step: 0.5, def: 0 }] },
  { id: "filter", name: "Filtro", fields: [{ key: "mode", label: "0 baixo / 1 alto / 2 banda / 3 rejeita", min: 0, max: 3, step: 1, def: 0 }, { key: "freq", label: "Frequência Hz", min: 40, max: 16000, step: 10, def: 1200 }] },
  { id: "deesser", name: "De-esser", fields: [{ key: "freq", label: "Frequência Hz", min: 3000, max: 10000, step: 100, def: 6500 }] },
  { id: "delay", name: "Delay", fields: [{ key: "time", label: "Tempo ms", min: 20, max: 1500, step: 10, def: 250 }, { key: "fb", label: "Retorno", min: 0.05, max: 0.85, step: 0.05, def: 0.35 }] },
  { id: "reverb", name: "Reverb", fields: [{ key: "decay", label: "Decaimento s", min: 0.2, max: 6, step: 0.1, def: 1.8 }] },
  { id: "chorus", name: "Chorus", fields: [] },
  { id: "flanger", name: "Flanger", fields: [] },
  { id: "phaser", name: "Phaser", fields: [] },
  { id: "distort", name: "Distorção", fields: [{ key: "drive", label: "Drive", min: 1, max: 10, step: 0.5, def: 2.5 }, { key: "out", label: "Saída dB", min: -18, max: 6, step: 0.5, def: 0 }] },
  { id: "bitcrusher", name: "Bitcrusher", fields: [{ key: "bits", label: "Bits", min: 2, max: 16, step: 1, def: 8 }] },
  { id: "stereo", name: "Estéreo", fields: [{ key: "width", label: "Largura %", min: 0, max: 200, step: 5, def: 35 }] },
  { id: "balance", name: "Balanço", fields: [{ key: "gain", label: "Ganho dB", min: -18, max: 18, step: 0.5, def: 0 }, { key: "pan", label: "Pan", min: -100, max: 100, step: 5, def: 0 }] },
  { id: "pitch", name: "Pitch", fields: [{ key: "semi", label: "Semitons", min: -12, max: 12, step: 1, def: 0 }] },
];

const INSERT_IDS: Record<string, number> = { master: 0, V1: 1, V2: 2, A1: 3, A2: 4 };
const MAX_INSERTS = 32;

function blankChannel(vol = 0.8): MixerChannel {
  return { vol, pan: 0, mute: false, eq: { lo: 0, mid: 0, hi: 0, midF: 1000 }, slots: [] };
}

function getMixer(doc: { mixer?: MixerState }): MixerState {
  return doc.mixer ?? { targetLufs: -14, channels: {} };
}

function slotDefaults(pluginId: string): MixerSlot {
  const def = PLUGINS.find((p) => p.id === pluginId);
  const params: Record<string, number> = {};
  for (const f of def?.fields ?? []) params[f.key] = f.def;
  return { id: crypto.randomUUID(), plugin: pluginId, on: true, params };
}

export function MixerPanel({ projectId }: { projectId: string }) {
  const store = useStore();
  const doc = useEditor((s) => s.doc);
  const mixer = getMixer(doc);
  const tracks = doc.tracks.filter((t) => t.kind === "audio" || t.kind === "video");
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);

  useEffect(() => () => setAudioUrl(null), []);

  const channelIds = useMemo(() => ["master", ...tracks.map((t) => t.id)], [tracks]);
  const totalSlots = Object.values(mixer.channels).reduce((n, c) => n + c.slots.length, 0);

  function patchChannel(id: string, fn: (c: MixerChannel) => MixerChannel) {
    store.edit((d) => {
      const m = getMixer(d);
      const cur = m.channels[id] ?? blankChannel(id === "master" ? 0.8 : 0.8);
      return { ...d, mixer: { ...m, channels: { ...m.channels, [id]: fn(cur) } } };
    });
  }

  function addPlugin(id: string, plugin: string) {
    if (totalSlots >= MAX_INSERTS) {
      setErr(`Limite de ${MAX_INSERTS} inserts de efeito atingido.`);
      return;
    }
    setErr(null);
    patchChannel(id, (c) => ({ ...c, slots: [...c.slots, slotDefaults(plugin)] }));
  }

  async function previewMix() {
    setErr(null);
    setBusy(true);
    try {
      const m = getMixer(store.get().doc);
      const channels = m.channels;
      const inserts = channelIds.map((id, idx) => {
        const c = channels[id] ?? blankChannel();
        return {
          id: INSERT_IDS[id] ?? idx + 5,
          name: id === "master" ? "Master" : id,
          vol: c.vol,
          pan: c.pan,
          mute: c.mute,
          eq: { lo: { g: c.eq.lo }, mid: { g: c.eq.mid, f: c.eq.midF, q: 1 }, hi: { g: c.eq.hi } },
          slots: c.slots.map((s) => ({ plugin: s.plugin, on: s.on, params: s.params })),
        };
      });
      const sources: Array<{ path: string; insertId: number }> = [];
      for (const it of store.get().doc.items) {
        if (!it.src || (it.type !== "video" && it.type !== "audio") || it.mute) continue;
        const tr = store.get().doc.tracks.find((t) => t.id === it.trackId);
        if (tr?.mute) continue;
        const insertId = INSERT_IDS[it.trackId];
        if (insertId === undefined) continue;
        sources.push({ path: it.src, insertId });
      }
      if (!sources.length) throw new Error("Nenhum item com áudio na timeline para o mixer.");
      const dur = Math.min(15, Math.max(1, store.get().duration || 10));
      const out = await mixerPreview({
        projectId,
        dur,
        targetLufs: m.targetLufs,
        inserts,
        sources,
      });
      setAudioUrl(convertFileSrc(out.outPath));
      window.setTimeout(() => void audioRef.current?.play().catch(() => {}), 150);
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ed-auto" data-testid="mixer-panel">
      <div className="ed-sub">
        Mesa de áudio: EQ, pan, fader e efeitos por trilha. {totalSlots}/{MAX_INSERTS} inserts em uso.
      </div>
      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <button type="button" className="dc-btn sm primary" disabled={busy} onClick={() => void previewMix()}>
          <Headphones size={13} /> {busy ? "Renderizando mix..." : "Ouvir mix (até 15 s)"}
        </button>
        {audioUrl && (
          <button type="button" className="ed-icon" title="Parar" onClick={() => { audioRef.current?.pause(); }}>
            <Square size={13} />
          </button>
        )}
      </div>
      {audioUrl && <audio ref={audioRef} src={audioUrl} controls style={{ width: "100%", height: 30 }} />}
      {err && <div className="ed-sub ed-warn">{err}</div>}

      {channelIds.map((id) => {
        const c = mixer.channels[id] ?? blankChannel();
        const label = id === "master" ? "Máster" : (tracks.find((t) => t.id === id)?.name ?? id);
        return (
          <div key={id} className="ed-auto-shot" style={{ flexDirection: "column", alignItems: "stretch", gap: 6 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
              <b>{label}</b>
              <button type="button" className="ed-icon" title="Silenciar" onClick={() => patchChannel(id, (x) => ({ ...x, mute: !x.mute }))}>
                {c.mute ? "🔇" : "🔊"}
              </button>
            </div>
            <label className="ed-field">
              <span>Volume <b>{Math.round(c.vol * 100)}%</b></span>
              <input type="range" min={0} max={1.3} step={0.01} value={c.vol}
                onPointerDown={() => store.beginGesture()} onPointerUp={() => store.endGesture()}
                onChange={(e) => patchChannel(id, (x) => ({ ...x, vol: Number(e.target.value) }))} />
            </label>
            <label className="ed-field">
              <span>Pan <b>{c.pan > 0 ? `D ${c.pan}` : c.pan < 0 ? `E ${-c.pan}` : "centro"}</b></span>
              <input type="range" min={-100} max={100} step={5} value={c.pan}
                onPointerDown={() => store.beginGesture()} onPointerUp={() => store.endGesture()}
                onChange={(e) => patchChannel(id, (x) => ({ ...x, pan: Number(e.target.value) }))} />
            </label>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 6 }}>
              {(["lo", "mid", "hi"] as const).map((band) => (
                <label key={band} className="ed-field">
                  <span>{band === "lo" ? "Grave" : band === "mid" ? "Médio" : "Agudo"} <b>{c.eq[band]}</b></span>
                  <input type="range" min={-18} max={18} step={0.5} value={c.eq[band]}
                    onPointerDown={() => store.beginGesture()} onPointerUp={() => store.endGesture()}
                    onChange={(e) => patchChannel(id, (x) => ({ ...x, eq: { ...x.eq, [band]: Number(e.target.value) } }))} />
                </label>
              ))}
            </div>
            {c.slots.map((s, si) => {
              const def = PLUGINS.find((p) => p.id === s.plugin);
              return (
                <div key={s.id} style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 6, display: "flex", flexDirection: "column", gap: 4 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 4 }}>
                    <label style={{ display: "flex", gap: 5, alignItems: "center", fontSize: 12 }}>
                      <input type="checkbox" checked={s.on} onChange={(e) => patchChannel(id, (x) => ({ ...x, slots: x.slots.map((y, k) => k === si ? { ...y, on: e.target.checked } : y) }))} />
                      <b>{def?.name ?? s.plugin}</b>
                    </label>
                    <button type="button" className="ed-icon" title="Remover efeito" onClick={() => patchChannel(id, (x) => ({ ...x, slots: x.slots.filter((_, k) => k !== si) }))}>
                      <Trash2 size={12} />
                    </button>
                  </div>
                  {(def?.fields ?? []).map((f) => (
                    <label key={f.key} className="ed-field">
                      <span>{f.label} <b>{s.params[f.key] ?? f.def}</b></span>
                      <input type="range" min={f.min} max={f.max} step={f.step} value={s.params[f.key] ?? f.def}
                        onPointerDown={() => store.beginGesture()} onPointerUp={() => store.endGesture()}
                        onChange={(e) => patchChannel(id, (x) => ({ ...x, slots: x.slots.map((y, k) => k === si ? { ...y, params: { ...y.params, [f.key]: Number(e.target.value) } } : y) }))} />
                    </label>
                  ))}
                </div>
              );
            })}
            <select className="dc-input" style={{ height: 28 }} value="" onChange={(e) => { if (e.target.value) addPlugin(id, e.target.value); }}>
              <option value="">+ Adicionar efeito...</option>
              {PLUGINS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
        );
      })}
    </div>
  );
}
