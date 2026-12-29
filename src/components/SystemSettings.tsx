import { useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { Activity, FolderOpen, Loader2, RefreshCw, Save, Sparkles, Trash2 } from "lucide-react";
import { clearCache, llmTest, openFolder, runDoctor, saveSettings } from "../api";
import type { AppSettings, DoctorCheck } from "../types";
import { LabTab } from "./LabTab";

interface Props {
  settings: AppSettings;
  nvencAvailable: boolean;
  totalRamGb: number;
  onSettingsSaved: (next: AppSettings) => void;
}

export function SystemSettings({ settings, nvencAvailable, totalRamGb, onSettingsSaved }: Props) {
  const [form, setForm] = useState<AppSettings>(settings);
  const [checks, setChecks] = useState<DoctorCheck[]>([]);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [testingLlm, setTestingLlm] = useState(false);
  const [llmResult, setLlmResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [tab, setTab] = useState<"system" | "lab">("system");

  useEffect(() => {
    setForm(settings);
  }, [settings]);

  const execDoctor = async () => {
    setChecking(true);
    try {
      setChecks(await runDoctor());
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    void execDoctor();
  }, []);

  const handleSave = async () => {
    setSaving(true);
    setNotice(null);
    try {
      const saved = await saveSettings(form);
      onSettingsSaved(saved);
      setNotice("Configurações salvas no banco local.");
    } catch (e) {
      setNotice(String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleTestLlm = async () => {
    setTestingLlm(true);
    setLlmResult(null);
    try {
      const out = await llmTest(form);
      setLlmResult({ ok: true, text: `Conexão OK · ${out.model} respondeu "${out.reply}" em ${out.ms} ms · ${out.baseUrl}` });
    } catch (e) {
      setLlmResult({ ok: false, text: String(e) });
    } finally {
      setTestingLlm(false);
    }
  };

  const handleClearCache = async () => {
    const res = await clearCache();
    setNotice(`Cache limpo: ${res.removedFiles} arquivo(s) removido(s).`);
  };

  const pickDir = async (field: "storageDir" | "cacheDir") => {
    const dir = await openDialog({ directory: true, multiple: false, defaultPath: form[field] });
    if (typeof dir === "string") setForm((prev) => ({ ...prev, [field]: dir }));
  };

  return (
    <div className="dc-container">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 800 }}>Configurações & Sistema</h1>
          <p style={{ margin: "4px 0 0", fontSize: 13, color: "var(--text-muted)" }}>
            Pastas de trabalho, chaves de IA / repositórios online e diagnóstico do ambiente.
          </p>
        </div>
        <button type="button" className="dc-btn primary" disabled={saving} onClick={() => void handleSave()}>
          <Save size={14} /> {saving ? "Salvando..." : "Salvar tudo"}
        </button>
      </div>

      <div className="ed-tabs" style={{ margin: 0 }}>
        <button type="button" className={tab === "system" ? "on" : ""} onClick={() => setTab("system")}>Sistema</button>
        <button type="button" className={tab === "lab" ? "on" : ""} onClick={() => setTab("lab")}>Lab de sinais</button>
      </div>

      {tab === "lab" && <LabTab />}

      <div style={{ display: tab === "system" ? "contents" : "none" }}>
      {notice && (
        <div className="dc-card" style={{ padding: "10px 14px", borderColor: "rgba(34, 197, 94, 0.35)", fontSize: 12, color: "#86efac" }}>
          {notice}
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: 16 }}>
        <section className="dc-card" style={{ padding: 18, display: "flex", flexDirection: "column", gap: 12 }}>
          <strong style={{ fontSize: 14 }}>Armazenamento & Cache</strong>

          <label style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            <span style={{ fontSize: 12, color: "var(--text-muted)" }}>Pasta de projetos</span>
            <div style={{ display: "flex", gap: 6 }}>
              <input className="dc-input" value={form.storageDir} onChange={(e) => setForm({ ...form, storageDir: e.target.value })} />
              <button type="button" className="dc-btn" onClick={() => void pickDir("storageDir")}>
                <FolderOpen size={14} />
              </button>
            </div>
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            <span style={{ fontSize: 12, color: "var(--text-muted)" }}>Pasta de cache (prévias e downloads)</span>
            <div style={{ display: "flex", gap: 6 }}>
              <input className="dc-input" value={form.cacheDir} onChange={(e) => setForm({ ...form, cacheDir: e.target.value })} />
              <button type="button" className="dc-btn" onClick={() => void pickDir("cacheDir")}>
                <FolderOpen size={14} />
              </button>
            </div>
          </label>

          <div style={{ display: "flex", gap: 8, paddingTop: 4 }}>
            <button type="button" className="dc-btn sm" onClick={() => void openFolder(form.storageDir)}>
              <FolderOpen size={13} /> Abrir projetos
            </button>
            <button type="button" className="dc-btn sm" onClick={() => void handleClearCache()}>
              <Trash2 size={13} /> Limpar cache
            </button>
          </div>
        </section>

        <section className="dc-card" style={{ padding: 18, display: "flex", flexDirection: "column", gap: 10 }}>
          <strong style={{ fontSize: 14 }}>IA & Repositório Online de Imagens</strong>
          <input className="dc-input" placeholder="LLM Base URL (ex.: https://api.openai.com/v1)" value={form.llmBaseUrl} onChange={(e) => setForm({ ...form, llmBaseUrl: e.target.value })} />
          <input className="dc-input" type="password" placeholder="LLM API Key" value={form.llmApiKey} onChange={(e) => setForm({ ...form, llmApiKey: e.target.value })} />
          <input className="dc-input" placeholder="LLM Model (ex.: gpt-4o-mini)" value={form.llmModel} onChange={(e) => setForm({ ...form, llmModel: e.target.value })} />
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <button type="button" className="dc-btn sm" disabled={testingLlm} onClick={() => void handleTestLlm()}>
              {testingLlm ? <Loader2 size={13} style={{ animation: "spin 1s linear infinite" }} /> : <Sparkles size={13} />} {testingLlm ? "Testando..." : "Testar chave de IA"}
            </button>
            <span style={{ fontSize: 11, color: "var(--text-faint)" }}>Usa os valores acima, sem salvar antes.</span>
          </div>
          {llmResult && (
            <div style={{ fontSize: 12, lineHeight: 1.45, color: llmResult.ok ? "#86efac" : "#fca5a5" }}>{llmResult.text}</div>
          )}
          <input className="dc-input" placeholder="Pexels API Key (imagens e vídeos)" value={form.pexelsKey} onChange={(e) => setForm({ ...form, pexelsKey: e.target.value })} />
          <input className="dc-input" placeholder="Pixabay / Unsplash API Key" value={form.pixabayKey} onChange={(e) => setForm({ ...form, pixabayKey: e.target.value })} />
          <input className="dc-input" placeholder="URL de acervo próprio JSON (opcional)" value={form.customRepoUrl} onChange={(e) => setForm({ ...form, customRepoUrl: e.target.value })} />
        </section>
      </div>

      {/* Diagnóstico enxuto */}
      <section className="dc-card" style={{ padding: 18, display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Activity size={16} color="#6366f1" />
            <strong style={{ fontSize: 14 }}>Diagnóstico do Sistema (Doctor)</strong>
            <span className="dc-badge">RAM {totalRamGb} GB</span>
            <span className={`dc-badge ${nvencAvailable ? "ok" : "warn"}`}>
              {nvencAvailable ? "NVENC Ativo" : "CPU Mode"}
            </span>
          </div>
          <button type="button" className="dc-btn sm" disabled={checking} onClick={() => void execDoctor()}>
            <RefreshCw size={13} /> {checking ? "Verificando..." : "Reverificar"}
          </button>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 10 }}>
          {checks.map((c) => (
            <div key={c.id} style={{ padding: 11, borderRadius: 10, background: "var(--surface-2)", border: "1px solid var(--border)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                <strong style={{ fontSize: 12 }}>{c.name}</strong>
                <span className={`dc-badge ${c.status}`}>{c.status.toUpperCase()}</span>
              </div>
              <div style={{ fontSize: 11, color: "var(--text-muted)", lineHeight: 1.4 }}>{c.detail}</div>
            </div>
          ))}
        </div>
      </section>
      </div>
    </div>
  );
}
