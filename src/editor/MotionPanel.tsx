import { Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import { useStore } from "./editorStore";
import { useMotionPacks } from "./motionPacks";
import { insertItem } from "./timelineOps";
import type { TimelineItem } from "./timelineTypes";
import { SceneCss, sceneDefaultTitle } from "./ScenePreview";

/** Motion Packs: cenas prontas (Colagem) com prévia ao vivo em HTML/CSS. */
export function MotionPanel() {
  const store = useStore();
  const { packs, err } = useMotionPacks();
  const [packId, setPackId] = useState("");
  const [palIdx, setPalIdx] = useState(0);
  const [intensity, setIntensity] = useState(0);

  const pack = useMemo(() => packs.find((p) => p.id === packId) ?? packs[0] ?? null, [packs, packId]);
  const palettes = pack ? (pack.kit.palettes?.length ? pack.kit.palettes : [pack.kit.palette]) : [];
  const scenes = useMemo(() => {
    if (!pack) return [];
    const maxI = pack.kit.maxIntensity ?? 3;
    return pack.scenes.filter((s) => s.intensity <= maxI && (intensity === 0 || s.intensity === intensity));
  }, [pack, intensity]);

  function insertScene(sceneId: string, name: string, dur: number, title: string) {
    if (!pack) return;
    const id = crypto.randomUUID();
    const item: TimelineItem = {
      id, trackId: "V1", type: "scene", name, at: store.time(), dur, srcStart: 0,
      pack: pack.id, sceneId, sceneParams: { title, palette: palIdx, seed: 1, slots: [] },
      layout: "fit", scale: 1, gain: 1, x: 0, y: 0, mute: false,
    };
    store.edit((d) => insertItem(d, item));
    store.select(id);
  }

  if (!packs.length) {
    return (
      <div className="ed-sub">
        {err ? `Não foi possível carregar os Motion Packs: ${err}` : "Carregando Motion Packs..."}
      </div>
    );
  }

  return (
    <div className="ed-motion" data-testid="motion-panel">
      <div className="ed-sub" style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <Sparkles size={13} /> Cenas prontas. A prévia é ao vivo; a exportação gera o vídeo em 720p/30 com NVENC.
      </div>
      {pack?.fontFallback && pack.fontWarning && <div className="ed-sub ed-warn">{pack.fontWarning}</div>}
      <div className="ed-row2">
        <label className="ed-field">
          <span>Pack</span>
          <select className="dc-input" style={{ height: 30 }} value={pack?.id ?? ""} aria-label="Motion Pack"
            onChange={(e) => { setPackId(e.target.value); setPalIdx(0); }}>
            {packs.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label className="ed-field">
          <span>Intensidade</span>
          <select className="dc-input" style={{ height: 30 }} value={intensity} aria-label="Intensidade"
            onChange={(e) => setIntensity(Number(e.target.value))}>
            <option value={0}>Todas</option>
            <option value={1}>Nível 1</option>
            <option value={2}>Nível 2</option>
            <option value={3}>Nível 3</option>
          </select>
        </label>
      </div>
      {palettes.length > 0 && (
        <div className="ed-chips">
          {palettes.map((pal, idx) => (
            <button key={idx} type="button" className={`dc-btn sm ${palIdx === idx ? "primary" : ""}`}
              onClick={() => setPalIdx(idx)}>
              <span className="ed-dot" style={{ background: pal.accent?.[0] || "#f2a93b", borderColor: pal.bg?.[0] || "#162e54" }} />
              {pal.name || `Paleta ${idx + 1}`}
            </button>
          ))}
        </div>
      )}
      <div className="ed-scenes">
        {scenes.map((sc) => {
          const dur = Math.max(pack!.kit.minScene ?? 1.5, sc.minDur ?? 2, 3);
          const title = sceneDefaultTitle(sc);
          const packNow = pack!;
          return (
            <div key={sc.id} className="ed-scene-card" data-scene={sc.id}>
              <div className="ed-scene-thumb">
                <div className="ed-scene-css">
                  <SceneCss pack={packNow} scene={sc} params={{ title, palette: palIdx }} />
                </div>
                <span className="ed-scene-badge">Nível {sc.intensity} · {sc.slots} slot{sc.slots === 1 ? "" : "s"}</span>
              </div>
              <div className="ed-scene-foot">
                <div style={{ minWidth: 0 }}>
                  <b title={sc.name}>{sc.name}</b>
                  <span>{dur.toFixed(1)}s</span>
                </div>
                <button type="button" className="dc-btn sm primary" title="Inserir cena na V1 na agulha"
                  onClick={() => insertScene(sc.id, sc.name, dur, title)}>Inserir</button>
              </div>
            </div>
          );
        })}
        {scenes.length === 0 && <div className="ed-sub">Nenhuma cena neste filtro.</div>}
      </div>
    </div>
  );
}
