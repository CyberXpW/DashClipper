import { FlaskConical, RefreshCw, Save, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { labLabelDelete, labLabelSave, labLabelsList, labReport, labSample, projectList } from "../api";
import type { LabLabel, LabReport, LabSampleItem, Project } from "../types";

const CATS = ["perseguicao", "tiroteio", "explosao", "cutscene", "calmaria", "conversa", "parado", "outro", "engracado"];

/** Lab de sinais: amostra trechos, recebe rótulos humanos e mostra o relatório de acerto. */
export function LabTab() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState("");
  const [items, setItems] = useState<LabSampleItem[]>([]);
  const [labels, setLabels] = useState<LabLabel[]>([]);
  const [report, setReport] = useState<LabReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, { cat: string; quality: number; hook: number }>>({});

  useEffect(() => {
    projectList().then((list) => {
      setProjects(list);
      if (list.length && !projectId) setProjectId(list[0].id);
    }).catch((e) => setErr(String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadLabels = useCallback(async (pid: string) => {
    if (!pid) return;
    try {
      setLabels(await labLabelsList(pid));
    } catch (e) {
      setErr(String(e));
    }
  }, []);

  useEffect(() => {
    setItems([]);
    setReport(null);
    setDraft({});
    setNote(null);
    void loadLabels(projectId);
  }, [projectId, loadLabels]);

  async function sample() {
    if (!projectId) return;
    setBusy(true);
    setErr(null);
    setNote(null);
    setReport(null);
    try {
      const list = await labSample(projectId, 30, 8, 20);
      setItems(list);
      const d: Record<string, { cat: string; quality: number; hook: number }> = {};
      for (const it of list) d[key(it)] = { cat: it.rule_cat ?? "outro", quality: 2, hook: 5 };
      setDraft(d);
      if (!list.length) setNote("Nenhum trecho amostrado.");
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  function key(it: LabSampleItem) {
    return `${it.start}-${it.end}`;
  }

  async function saveItem(it: LabSampleItem) {
    const d = draft[key(it)];
    if (!d) return;
    setErr(null);
    try {
      await labLabelSave({ projectId, startS: it.start, endS: it.end, cat: d.cat, quality: d.quality, hook: d.hook });
      await loadLabels(projectId);
      setNote(`Rótulo salvo: ${it.start.toFixed(0)}–${it.end.toFixed(0)}s (${d.cat}).`);
    } catch (e) {
      setErr(String(e));
    }
  }

  async function runReport() {
    if (!projectId) return;
    setErr(null);
    try {
      setReport(await labReport(projectId));
    } catch (e) {
      setErr(String(e));
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <section className="dc-card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <FlaskConical size={16} color="#6366f1" />
          <strong style={{ fontSize: 14 }}>Lab de Sinais</strong>
          <span className="dc-badge">{labels.length} rótulo(s) neste projeto</span>
        </div>
        <div style={{ fontSize: 12, color: "var(--text-muted)", lineHeight: 1.45 }}>
          O Lab amostra trechos do projeto, você marca a categoria/qualidade e ele mostra o relatório: AUC da nota do corte
          (qualidade 3 vs 1) e a distribuição de categorias. Use o Lab para calibrar os pesos de análise.
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <select className="dc-input" style={{ width: 240, height: 32 }} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <button type="button" className="dc-btn sm primary" disabled={busy || !projectId} onClick={() => void sample()}>
            <RefreshCw size={13} /> {busy ? "Amostrando..." : "Amostrar trechos"}
          </button>
          <button type="button" className="dc-btn sm" onClick={() => void loadLabels(projectId)}>
            Rótulos salvos
          </button>
          <button type="button" className="dc-btn sm" onClick={() => void runReport()}>
            Relatório
          </button>
        </div>
        {err && <div style={{ fontSize: 12, color: "#fca5a5" }}>{err}</div>}
        {note && <div style={{ fontSize: 12, color: "#86efac" }}>{note}</div>}
      </section>

      {report && (
        <section className="dc-card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 8 }}>
          <strong style={{ fontSize: 13 }}>Relatório</strong>
          <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
            Rótulos: <b>{report.n}</b> · AUC qualidade (3 vs 1): <b>{report.aucQuality === null || report.aucQuality === undefined ? "—" : report.aucQuality.toFixed(2)}</b> · Gancho médio: <b>{report.hookAvg}</b>
          </div>
          <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
            {Object.entries(report.dist).map(([k, v]) => `${k}: ${v}`).join(" · ") || "Sem rótulos."}
          </div>
          {report.message && <div style={{ fontSize: 12, color: "#fbbf24" }}>{report.message}</div>}
        </section>
      )}

      {items.length > 0 && (
        <section className="dc-card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 8 }}>
          <strong style={{ fontSize: 13 }}>Trechos amostrados ({items.length})</strong>
          {items.map((it) => {
            const k = key(it);
            const d = draft[k] ?? { cat: it.rule_cat ?? "outro", quality: 2, hook: 5 };
            const saved = labels.find((l) => Math.abs(l.startS - it.start) < 0.05 && Math.abs(l.endS - it.end) < 0.05);
            return (
              <div key={k} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", padding: "6px 0", borderBottom: "1px solid var(--border)" }}>
                <span style={{ fontSize: 12, width: 92 }}>{it.start.toFixed(0)}–{it.end.toFixed(0)}s</span>
                <span className="dc-badge">{it.src ?? "trecho"}</span>
                <span style={{ fontSize: 11, color: "var(--text-faint)", width: 96 }}>regra: {it.rule_cat} {it.rule_score !== undefined ? `(${Math.round(it.rule_score)})` : ""}</span>
                <select className="dc-input" style={{ width: 130, height: 28 }} value={d.cat}
                  onChange={(e) => setDraft({ ...draft, [k]: { ...d, cat: e.target.value } })}>
                  {CATS.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
                <label style={{ fontSize: 11, display: "flex", gap: 4, alignItems: "center" }}>
                  Qualidade
                  <select className="dc-input" style={{ width: 52, height: 28 }} value={d.quality}
                    onChange={(e) => setDraft({ ...draft, [k]: { ...d, quality: Number(e.target.value) } })}>
                    {[1, 2, 3, 4, 5].map((q) => <option key={q} value={q}>{q}</option>)}
                  </select>
                </label>
                <label style={{ fontSize: 11, display: "flex", gap: 4, alignItems: "center" }}>
                  Gancho
                  <input className="dc-input" style={{ width: 52, height: 28 }} type="number" min={0} max={10} value={d.hook}
                    onChange={(e) => setDraft({ ...draft, [k]: { ...d, hook: Number(e.target.value) } })} />
                </label>
                <button type="button" className="dc-btn sm" onClick={() => void saveItem(it)}>
                  <Save size={12} /> {saved ? "Atualizar" : "Salvar"}
                </button>
                {saved && (
                  <>
                    <span style={{ fontSize: 11, color: "#86efac" }}>salvo: {saved.cat} · q{saved.quality} · h{saved.hook}</span>
                    <button type="button" className="dc-btn ghost sm" title="Excluir rótulo" onClick={async () => { await labLabelDelete(saved.id); await loadLabels(projectId); }}>
                      <Trash2 size={12} />
                    </button>
                  </>
                )}
              </div>
            );
          })}
        </section>
      )}
    </div>
  );
}
