import { RefreshCw, Wand2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { libList, libMaterializeToProject, onlineSaveToLibrary, onlineSearch } from "../api";
import type { LibItem, MediaItem } from "../types";
import { useEditor, useStore } from "./editorStore";
import { extractKeywords } from "./keywords";
import { buildIndex, candidates } from "./libSearch";
import { useMotionPacks } from "./motionPacks";
import {
  DEFAULTS, DEFAULT_SYNONYMS, libToPool, makeBeats, plan, type PlanShot, type PoolClip,
} from "./planner";
import { computeTransitionMaxDur, findTransitionDef } from "./transitionsCatalog";
import type { TimelineItem, TransitionOut } from "./timelineTypes";

interface PlannedShot extends PlanShot {
  scene?: boolean;
  title?: string;
  transitionOut?: TransitionOut | null;
}

export function AutoMontarPanel({ projectId, onTranscribe, transcribing, onMediaAdded, onError, onApplied }: {
  projectId: string;
  onTranscribe: () => void;
  transcribing: boolean;
  onMediaAdded: (items: MediaItem[]) => void;
  onError: (msg: string) => void;
  onApplied: (msg: string) => void;
}) {
  const store = useStore();
  const words = useEditor((s) => s.words);
  const { packs } = useMotionPacks();
  const [libItems, setLibItems] = useState<LibItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [minShot, setMinShot] = useState(DEFAULTS.minShot);
  const [kitOn, setKitOn] = useState(true);
  const [packId, setPackId] = useState("");
  const [onlineOn, setOnlineOn] = useState(false);
  const [ignoreTokens, setIgnoreTokens] = useState<string[]>([]);
  const [onlineBusy, setOnlineBusy] = useState(false);
  const [applying, setApplying] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const loadLib = useCallback(async () => {
    setLoading(true);
    try {
      const list = await libList({ limit: 1500, missing: false });
      setLibItems(list || []);
    } catch (e) {
      onError(String(e));
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    void loadLib();
  }, [loadLib]);

  const pack = useMemo(() => packs.find((p) => p.id === packId) ?? packs[0] ?? null, [packs, packId]);

  const opts = useMemo(() => ({ ...DEFAULTS, minShot, ignoreTokens }), [minShot, ignoreTokens]);
  const libIndex = useMemo(() => buildIndex(libItems, DEFAULT_SYNONYMS), [libItems]);
  const keywords = useMemo(() => extractKeywords(words, opts, 24), [words, opts]);
  const kwAnalysis = useMemo(() => {
    const matched: Array<{ kw: (typeof keywords)[number]; top: ReturnType<typeof candidates>[number] }> = [];
    const missing: Array<(typeof keywords)[number]> = [];
    for (const kw of keywords) {
      const cands = candidates(kw.token, libIndex, DEFAULT_SYNONYMS, 3);
      if (cands.length) matched.push({ kw, top: cands[0] });
      else missing.push(kw);
    }
    return { matched, missing };
  }, [keywords, libIndex]);

  const pool = useMemo(
    () => libItems.map((it) => libToPool(it)).filter((x): x is PoolClip => x !== null),
    [libItems],
  );
  const libById = useMemo(() => new Map(libItems.map((it) => [it.id, it])), [libItems]);

  const kitScene = useMemo(
    () => (pack ? pack.scenes.find((s) => s.slots === 0) ?? null : null),
    [pack],
  );

  const shots = useMemo<PlannedShot[]>(() => {
    if (!words.length) return [];
    const base: PlanShot[] = pool.length
      ? plan(words, pool, DEFAULT_SYNONYMS, opts)
      : makeBeats(words, opts).map((b, i) => ({
          id: `beat-${i}`, start: b.start, end: b.end, clipId: "", srcStart: 0, srcEnd: b.end - b.start,
          score: 0, reason: "sem correspondência", matchedTokens: [],
        }));
    const useKit = kitOn && pack && kitScene;
    const raw: PlannedShot[] = base.map((sh) => {
      const isScene = Boolean(useKit && (!sh.clipId || sh.matchedTokens.length === 0));
      if (isScene) {
        const spoken = words.filter((w) => w.s >= sh.start - 0.02 && w.s < sh.end - 0.02).map((w) => w.w).join(" ");
        return { ...sh, scene: true, title: spoken.slice(0, 40).trim() || (pack?.name ?? "Motion"), reason: `cena do pack ${pack?.name ?? ""}`.trim() };
      }
      return { ...sh, scene: false };
    });
    const trans = pack?.kit.transitions ?? [];
    const td = pack?.kit.transDur ?? [0.35, 0.8];
    return raw.map((sh, i) => {
      const nxt = raw[i + 1];
      if (!kitOn || !nxt || !trans.length || Math.abs(nxt.start - sh.end) > 0.05) {
        return { ...sh, transitionOut: null };
      }
      const kind = trans.find((k) => findTransitionDef(k));
      if (!kind) return { ...sh, transitionOut: null };
      const def = findTransitionDef(kind)!;
      const max = computeTransitionMaxDur(sh.end - sh.start, nxt.end - nxt.start, kind);
      const want = Math.min(def.defaultDur ?? 0.4, (td[0] + td[1]) / 2);
      const dur = Math.max(0.15, Math.min(max, want));
      return { ...sh, transitionOut: { kind, dur: Number(dur.toFixed(2)) } };
    });
  }, [words, pool, opts, kitOn, pack, kitScene]);

  async function fetchOnline() {
    if (!kwAnalysis.missing.length) return;
    setOnlineBusy(true);
    setNote(null);
    const errs: string[] = [];
    let saved = 0;
    try {
      for (const kw of kwAnalysis.missing.slice(0, 6)) {
        try {
          const out = await onlineSearch(kw.token, "video", "all", 1);
          const hit = (out.items || []).find((it) => it.downloadUrl && (it.kind === "video" || it.kind === "image"));
          if (!hit) continue;
          await onlineSaveToLibrary(hit, [kw.token]);
          saved += 1;
        } catch (e) {
          errs.push(`${kw.token}: ${String(e)}`);
        }
      }
      await loadLib();
      setNote(saved ? `${saved} mídia(s) online salvas na biblioteca.` : "Nada encontrado na biblioteca online.");
      if (errs.length) onError(errs.join(" · "));
    } finally {
      setOnlineBusy(false);
    }
  }

  async function apply() {
    if (!shots.length) return;
    setApplying(true);
    setNote(null);
    try {
      const paths = new Map<string, { path: string; kind: "video" | "image"; dur: number; name: string }>();
      const added: MediaItem[] = [];
      for (const sh of shots) {
        if (sh.scene || !sh.clipId || paths.has(sh.clipId)) continue;
        const lib = libById.get(sh.clipId);
        if (!lib) continue;
        const m = await libMaterializeToProject(projectId, lib.id);
        added.push(m);
        paths.set(sh.clipId, {
          path: m.path,
          kind: lib.kind === "image" ? "image" : "video",
          dur: m.dur || lib.dur,
          name: lib.name,
        });
      }
      const cur = store.get();
      const oldV1 = cur.doc.items.filter(
        (it) => it.trackId === "V1" && (it.type === "video" || it.type === "image" || it.type === "scene"),
      );
      // se a narração estava em um vídeo de V1, mantém o som em A1 antes de trocar os planos
      const keepAudio = oldV1
        .filter((it) => it.type === "video" && it.src && (cur.transcripts[it.src]?.length ?? 0) > 0)
        .filter((it) => !cur.doc.items.some((x) => x.trackId === "A1" && x.src === it.src))
        .map((it) => ({
          id: crypto.randomUUID(), trackId: "A1", type: "audio" as const, name: it.name, src: it.src,
          at: it.at, dur: it.dur, srcStart: it.srcStart, gain: 1, x: 0, y: 0, mute: false,
        }));
      const newItems: TimelineItem[] = shots.flatMap((sh): TimelineItem[] => {
        const dur = Math.max(0.2, sh.end - sh.start);
        if (sh.scene) {
          if (!pack || !kitScene) return [];
          return [{
            id: crypto.randomUUID(), trackId: "V1", type: "scene" as const,
            name: `Cena: ${kitScene.name}`, at: sh.start, dur, srcStart: 0,
            pack: pack.id, sceneId: kitScene.id,
            sceneParams: { title: sh.title ?? "", palette: 0, seed: 1, slots: [] },
            layout: "fit" as const, scale: 1, gain: 1, x: 0, y: 0, mute: false,
            transitionOut: sh.transitionOut ?? null,
          }];
        }
        const p = paths.get(sh.clipId);
        if (!p) return [];
        const isImg = p.kind === "image";
        return [{
          id: crypto.randomUUID(), trackId: "V1", type: isImg ? ("image" as const) : ("video" as const),
          name: p.name, src: p.path, at: sh.start, dur,
          srcStart: isImg ? 0 : sh.srcStart,
          maxDur: isImg ? undefined : Math.max(0.1, (p.dur || dur) - sh.srcStart),
          layout: "auto" as const, x: 0, y: 0, scale: 1, gain: 1, mute: false,
          transitionOut: sh.transitionOut ?? null,
        }];
      });
      if (!newItems.length) {
        onError("Nenhum plano pôde ser aplicado.");
        return;
      }
      store.edit((d) => ({
        ...d,
        items: [
          ...d.items.filter((it) => !(it.trackId === "V1" && (it.type === "video" || it.type === "image" || it.type === "scene"))),
          ...keepAudio,
          ...newItems,
        ],
      }));
      onMediaAdded(added);
      onApplied(`Auto-Montar aplicado: ${newItems.length} planos na V1.`);
    } catch (e) {
      onError(String(e));
    } finally {
      setApplying(false);
    }
  }

  if (!words.length) {
    return (
      <div className="ed-auto" data-testid="auto-panel">
        <div className="ed-sub">
          Para montar pela narração, transcreva as falas da timeline. O Auto-Montar escolhe B-roll da Biblioteca para cada trecho falado.
        </div>
        <button type="button" className="dc-btn sm" disabled={transcribing} onClick={onTranscribe}>
          {transcribing ? "Transcrevendo..." : "Transcrever falas"}
        </button>
      </div>
    );
  }

  return (
    <div className="ed-auto" data-testid="auto-panel">
      <div className="ed-sub" style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <Wand2 size={13} /> {words.length} palavras · {keywords.length} palavras-chave · {loading ? "carregando biblioteca..." : `${pool.length} mídias na biblioteca`}
      </div>

      <label className="ed-field">
        <span>Duração mínima do plano <b>{minShot.toFixed(1)}s</b></span>
        <input type="range" min={1} max={5} step={0.1} value={minShot} onChange={(e) => setMinShot(Number(e.target.value))} />
      </label>

      <div className="ed-auto-kws">
        <span className="ed-sub">Com mídia: {kwAnalysis.matched.length}</span>
        <span className="ed-sub">Sem mídia: {kwAnalysis.missing.length}</span>
        {kwAnalysis.missing.map((kw) => (
          <button key={kw.stem} type="button" className="ed-chip" title={kw.spans[0]?.text ?? kw.token}
            onClick={() => setIgnoreTokens((prev) => [...prev, kw.token])}>
            {kw.display} <i>×</i>
          </button>
        ))}
      </div>

      <label className="ed-field row">
        <span>Fallback da Biblioteca Online</span>
        <input type="checkbox" checked={onlineOn} onChange={(e) => setOnlineOn(e.target.checked)} />
      </label>
      {onlineOn && kwAnalysis.missing.length > 0 && (
        <button type="button" className="dc-btn sm" disabled={onlineBusy} onClick={() => void fetchOnline()}>
          {onlineBusy ? "Buscando online..." : `Buscar ${Math.min(6, kwAnalysis.missing.length)} palavra(s) sem imagem`}
        </button>
      )}

      <label className="ed-field row">
        <span>Integrar kit do Motion Pack</span>
        <input type="checkbox" checked={kitOn} onChange={(e) => setKitOn(e.target.checked)} />
      </label>
      {kitOn && packs.length > 0 && (
        <label className="ed-field">
          <span>Pack (cenas sem imagem e transições)</span>
          <select className="dc-input" style={{ height: 30 }} value={pack?.id ?? ""} onChange={(e) => setPackId(e.target.value)}>
            {packs.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      )}
      {kitOn && pack && !kitScene && <div className="ed-sub">Este pack não tem cena só de título; palavras sem mídia ficam sem plano.</div>}

      {note && <div className="ed-sub ed-warn">{note}</div>}

      <div className="ed-auto-list">
        {shots.map((sh) => {
          const lib = sh.clipId ? libById.get(sh.clipId) : null;
          const name = sh.scene ? `Cena ${pack?.name ?? "Motion"} · ${sh.title ?? ""}` : lib?.name ?? sh.clipId.slice(0, 8);
          return (
            <div key={sh.id} className="ed-auto-shot">
              <span>{sh.start.toFixed(1)}–{sh.end.toFixed(1)}s</span>
              <b title={name}>{name}</b>
              <i>{sh.reason}</i>
            </div>
          );
        })}
        {shots.length === 0 && <div className="ed-sub">Nenhum plano gerado. Verifique as palavras-chave e a biblioteca.</div>}
      </div>

      <div style={{ display: "flex", gap: 6 }}>
        <button type="button" className="dc-btn sm" onClick={() => void loadLib()} disabled={loading}>
          <RefreshCw size={12} /> Reanalisar
        </button>
        <button type="button" className="dc-btn sm primary" style={{ flex: 1, justifyContent: "center" }}
          disabled={!shots.length || applying} onClick={() => void apply()}>
          {applying ? "Aplicando..." : `Aplicar ${shots.length} planos na V1`}
        </button>
      </div>
    </div>
  );
}
