import { CalendarClock, ExternalLink, Loader2, Plus, Send, Sparkles, Trash2, Youtube } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  accountAdd, accountList, accountRemove, postAiCaption, postCreate, postDelete, postList, postRun, projectGet, projectList, ytAuth,
} from "../api";
import type { Account, PostRow, Project, ProjectClip } from "../types";

const PLATFORMS = [
  { id: "youtube", label: "YouTube Shorts" },
  { id: "tiktok", label: "TikTok" },
  { id: "instagram", label: "Instagram" },
  { id: "x", label: "X" },
  { id: "facebook", label: "Facebook" },
  { id: "kick", label: "Kick" },
];

const STATUS_LABEL: Record<string, string> = {
  scheduled: "Agendado",
  uploading: "Enviando...",
  posted: "Publicado",
  error: "Erro",
};

function defaultWhen(): string {
  const d = new Date(Date.now() + 3600_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Agenda & Publicação: contas, fila de posts agendados e upload para o YouTube. */
export function SchedulerShell() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [posts, setPosts] = useState<PostRow[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [busy, setBusy] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const [accHandle, setAccHandle] = useState("");
  const [accPlatform, setAccPlatform] = useState("youtube");

  const [projectId, setProjectId] = useState("");
  const [clips, setClips] = useState<ProjectClip[]>([]);
  const [clipId, setClipId] = useState("");
  const [platform, setPlatform] = useState("youtube");
  const [accountId, setAccountId] = useState("");
  const [title, setTitle] = useState("");
  const [caption, setCaption] = useState("");
  const [when, setWhen] = useState(defaultWhen());
  const [aiBusy, setAiBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [a, p, pr] = await Promise.all([accountList(), postList(), projectList()]);
      setAccounts(a);
      setPosts(p);
      setProjects(pr);
      setAccountId((cur) => cur || a[0]?.id || "");
      setProjectId((cur) => cur || pr[0]?.id || "");
    } catch (e) {
      setErr(String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!projectId) {
      setClips([]);
      return;
    }
    projectGet(projectId)
      .then((d) => {
        setClips(d.clips);
        setClipId((cur) => (d.clips.some((c) => c.id === cur) ? cur : ""));
      })
      .catch((e) => setErr(String(e)));
  }, [projectId]);

  async function addAccount() {
    setErr(null);
    try {
      const a = await accountAdd(accPlatform, accHandle);
      setAccHandle("");
      await load();
      setAccountId(a.id);
    } catch (e) {
      setErr(String(e));
    }
  }

  async function connectYoutube() {
    setErr(null);
    setNote(null);
    setBusy(true);
    try {
      await ytAuth();
      setNote("Canal do YouTube conectado. A conta já pode publicar.");
      await load();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function generateCaption() {
    if (!clipId) {
      setErr("Escolha um corte com transcrição para a IA escrever a legenda.");
      return;
    }
    setAiBusy(true);
    setErr(null);
    try {
      const out = await postAiCaption(clipId, platform);
      setCaption(`${out.caption}${out.hashtags ? `\n${out.hashtags}` : ""}`);
    } catch (e) {
      setErr(String(e));
    } finally {
      setAiBusy(false);
    }
  }

  async function schedule() {
    setErr(null);
    setNote(null);
    if (!projectId || !accountId) {
      setErr("Escolha o projeto e a conta.");
      return;
    }
    setBusy(true);
    try {
      await postCreate({
        projectId,
        clipId: clipId || null,
        platform,
        accountId,
        title: title.trim() || null,
        caption,
        scheduledAt: when,
      });
      setCaption("");
      setTitle("");
      setNote("Post agendado. O envio acontece no horário (primeiro no YouTube).");
      await load();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function runNow(id: string) {
    setErr(null);
    setNote(null);
    setBusyId(id);
    try {
      const out = await postRun(id);
      setNote(`Publicado: ${out.url}`);
      await load();
    } catch (e) {
      setErr(String(e));
      await load();
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="dc-container">
      <div>
        <h1 style={{ margin: 0, fontSize: 22, fontWeight: 800 }}>Agenda &amp; Publicação</h1>
        <p style={{ margin: "4px 0 0", fontSize: 13, color: "var(--text-muted)" }}>
          Contas conectadas e fila de publicações automáticas. O envio para o YouTube usa OAuth do Google (variáveis DC_YT_ID e DC_YT_SECRET).
        </p>
      </div>

      {err && <div className="dc-card" style={{ padding: "10px 14px", borderColor: "rgba(239,68,68,0.35)", fontSize: 12, color: "#fca5a5" }}>{err}</div>}
      {note && <div className="dc-card" style={{ padding: "10px 14px", borderColor: "rgba(34,197,94,0.35)", fontSize: 12, color: "#86efac" }}>{note}</div>}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: 16 }}>
        <section className="dc-card" style={{ padding: 18, display: "flex", flexDirection: "column", gap: 10 }}>
          <strong style={{ fontSize: 14 }}>Contas</strong>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <select className="dc-input" style={{ width: 130, height: 32 }} value={accPlatform} onChange={(e) => setAccPlatform(e.target.value)}>
              {PLATFORMS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
            <input className="dc-input" style={{ flex: 1, minWidth: 120, height: 32 }} placeholder="@canal" value={accHandle} onChange={(e) => setAccHandle(e.target.value)} />
            <button type="button" className="dc-btn sm" onClick={() => void addAccount()}>
              <Plus size={13} /> Adicionar
            </button>
          </div>
          {accounts.length === 0 && <div style={{ fontSize: 12, color: "var(--text-muted)" }}>Nenhuma conta cadastrada.</div>}
          {accounts.map((a) => (
            <div key={a.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, padding: "6px 0", borderBottom: "1px solid var(--border)" }}>
              <span className="dc-badge">{a.platform}</span>
              <b>{a.handle}</b>
              {a.platform === "youtube" && <span className={`dc-badge ${a.ytConnected ? "ok" : "warn"}`}>{a.ytConnected ? "conectada" : "sem OAuth"}</span>}
              <div style={{ flex: 1 }} />
              <button type="button" className="dc-btn ghost sm" title="Remover conta" onClick={async () => { await accountRemove(a.id); await load(); }}>
                <Trash2 size={13} />
              </button>
            </div>
          ))}
          <button type="button" className="dc-btn sm" disabled={busy} onClick={() => void connectYoutube()}>
            {busy ? <Loader2 size={13} className="dc-spin" /> : <Youtube size={13} />} Conectar YouTube (OAuth no navegador)
          </button>
        </section>

        <section className="dc-card" style={{ padding: 18, display: "flex", flexDirection: "column", gap: 10 }}>
          <strong style={{ fontSize: 14 }}>Agendar post</strong>
          <div style={{ display: "flex", gap: 6 }}>
            <select className="dc-input" style={{ flex: 1, height: 32 }} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <select className="dc-input" style={{ flex: 1, height: 32 }} value={clipId} onChange={(e) => setClipId(e.target.value)}>
              <option value="">Vídeo completo do projeto</option>
              {clips.map((c, i) => <option key={c.id} value={c.id}>Corte #{i + 1} · {c.startS.toFixed(0)}–{c.endS.toFixed(0)}s</option>)}
            </select>
          </div>
          <div style={{ display: "flex", gap: 6 }}>
            <select className="dc-input" style={{ flex: 1, height: 32 }} value={platform} onChange={(e) => setPlatform(e.target.value)}>
              {PLATFORMS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
            <select className="dc-input" style={{ flex: 1, height: 32 }} value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.handle} ({a.platform})</option>)}
            </select>
          </div>
          <input className="dc-input" style={{ height: 32 }} placeholder="Título (opcional)" value={title} onChange={(e) => setTitle(e.target.value)} />
          <textarea
            className="dc-input"
            style={{ minHeight: 70, padding: 8, fontSize: 12, resize: "vertical" }}
            placeholder="Legenda / título do post..."
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
          />
          <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
            <input className="dc-input" style={{ width: 190, height: 32 }} type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
            <button type="button" className="dc-btn sm" disabled={aiBusy} onClick={() => void generateCaption()}>
              {aiBusy ? <Loader2 size={13} className="dc-spin" /> : <Sparkles size={13} />} Legenda com IA
            </button>
            <button type="button" className="dc-btn sm primary" disabled={busy} onClick={() => void schedule()}>
              <CalendarClock size={13} /> Agendar
            </button>
          </div>
          <div style={{ fontSize: 11, color: "var(--text-faint)" }}>
            Para publicar, exporte antes o vídeo (ou o corte) no editor. Hoje o envio automático funciona para o YouTube.
          </div>
        </section>
      </div>

      <section className="dc-card" style={{ padding: 18, display: "flex", flexDirection: "column", gap: 10 }}>
        <strong style={{ fontSize: 14 }}>Fila de publicações ({posts.length})</strong>
        {posts.length === 0 && <div style={{ fontSize: 12, color: "var(--text-muted)" }}>Nenhuma postagem agendada.</div>}
        {posts.map((p) => (
          <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", padding: "8px 0", borderBottom: "1px solid var(--border)", fontSize: 12 }}>
            <span className="dc-badge">{p.platform}</span>
            <b>{p.accountHandle || "conta"}</b>
            <span style={{ color: "var(--text-muted)" }}>{p.projectName} · {p.scheduledAt.replace("T", " ")}</span>
            <span className={`dc-badge ${p.status === "posted" ? "ok" : p.status === "error" ? "warn" : ""}`}>{STATUS_LABEL[p.status] ?? p.status}</span>
            <span style={{ flex: 1, color: "var(--text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 280 }} title={p.caption ?? ""}>
              {p.title || p.caption}
            </span>
            {p.remoteUrl && (
              <a href={p.remoteUrl} target="_blank" rel="noreferrer" style={{ color: "var(--accent-2)", display: "inline-flex", alignItems: "center", gap: 3 }}>
                <ExternalLink size={12} /> ver
              </a>
            )}
            {p.status === "error" && p.error && <span style={{ width: "100%", color: "#fca5a5", fontSize: 11 }}>{p.error}</span>}
            <div style={{ flex: 1 }} />
            {p.status !== "posted" && (
              <button type="button" className="dc-btn sm" disabled={busyId === p.id} onClick={() => void runNow(p.id)}>
                {busyId === p.id ? <Loader2 size={13} className="dc-spin" /> : <Send size={12} />} Publicar agora
              </button>
            )}
            <button type="button" className="dc-btn ghost sm" title="Excluir post" onClick={async () => { await postDelete(p.id); await load(); }}>
              <Trash2 size={13} />
            </button>
          </div>
        ))}
      </section>
    </div>
  );
}
