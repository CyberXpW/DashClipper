import { useCallback, useEffect, useMemo, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  ArrowLeft,
  Check,
  Clapperboard,
  Film,
  FolderOpen,
  FolderPlus,
  Loader2,
  Mic,
  Plus,
  Radio,
  RefreshCw,
  Scissors,
  Search,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Video,
  X,
} from "lucide-react";
import {
  clipAiTitle,
  clipDelete,
  clipSetReview,
  clipsAiScore,
  liveClip,
  liveEnd,
  liveFinish,
  liveStart,
  mediaBinCreate,
  mediaDelete,
  mediaImport,
  openFolder,
  projectCancel,
  projectCreate,
  projectDelete,
  projectGet,
  projectList,
  projectProbe,
  projectReanalyze,
  projectTranscribeNarration,
  projectUpdate,
} from "../api";
import type {
  LiveInfoOut,
  ProbeResult,
  Project,
  ProjectDetail,
  ProjectKind,
  ProjectProgressEvent,
  ProjectStatusEvent,
} from "../types";
import { confirmDanger } from "../utils/confirmDanger";

interface ProjectsViewProps {
  /** Muda quando o editor fecha: recarrega a lista e o projeto aberto. */
  refreshKey?: number;
  onOpenEditor?: (detail: ProjectDetail, clipId?: string) => void;
}

const PRESETS = [
  { id: "auto", label: "Automático" },
  { id: "gaming", label: "Gaming" },
  { id: "engracado", label: "Engraçado" },
  { id: "podcast", label: "Podcast" },
  { id: "irl", label: "IRL / Vlog" },
  { id: "react", label: "React" },
];

const KIND_LABEL: Record<ProjectKind, string> = {
  short: "Curto",
  long: "Longo",
  live: "Ao vivo",
};

const STATUS_META: Record<string, { label: string; tone: "" | "ok" | "warn" | "err" }> = {
  draft: { label: "Rascunho", tone: "" },
  downloading: { label: "Baixando", tone: "warn" },
  analyzing: { label: "Analisando", tone: "warn" },
  rendering: { label: "Renderizando", tone: "warn" },
  ready: { label: "Pronto", tone: "ok" },
  error: { label: "Erro", tone: "err" },
};

function fmtDur(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "0:00";
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  return `${m}:${String(r).padStart(2, "0")}`;
}

export function ProjectsView({ onOpenEditor, refreshKey = 0 }: ProjectsViewProps) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [aiBusyId, setAiBusyId] = useState<string | null>(null);
  const [aiErr, setAiErr] = useState<string | null>(null);

  const [filterKind, setFilterKind] = useState<"all" | ProjectKind>("all");
  const [search, setSearch] = useState("");
  const [progressMap, setProgressMap] = useState<Record<string, ProjectProgressEvent>>({});

  // Painel de criação
  const [createOpen, setCreateOpen] = useState(false);
  const [createKind, setCreateKind] = useState<ProjectKind>("short");
  const [createName, setCreateName] = useState("");
  const [createSource, setCreateSource] = useState("");
  const [createPreset, setCreatePreset] = useState("auto");
  const [createCount, setCreateCount] = useState<string>("");
  const [createOrient, setCreateOrient] = useState<"v" | "h">("v");
  const [initialFiles, setInitialFiles] = useState<string[]>([]);
  const [probeInfo, setProbeInfo] = useState<ProbeResult | null>(null);
  const [probing, setProbing] = useState(false);
  const [creating, setCreating] = useState(false);

  // Captura ao vivo
  const [liveUrl, setLiveUrl] = useState("");
  const [liveSession, setLiveSession] = useState<LiveInfoOut | null>(null);
  const [liveBusy, setLiveBusy] = useState(false);
  const [liveMarking, setLiveMarking] = useState(false);

  // Projeto aberto em detalhes
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [reanalyzePreset, setReanalyzePreset] = useState("auto");
  const [reanalyzeCount, setReanalyzeCount] = useState("");
  const [newBinName, setNewBinName] = useState("");
  const [asrBusyId, setAsrBusyId] = useState<string | null>(null);

  const refreshList = useCallback(async () => {
    try {
      const list = await projectList();
      setProjects(list);
      setErr(null);
    } catch (e) {
      setErr(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  const openDetail = useCallback(async (id: string) => {
    setSelectedId(id);
    setDetailLoading(true);
    try {
      const d = await projectGet(id);
      setDetail(d);
    } catch (e) {
      setErr(String(e));
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshList();
  }, [refreshList]);

  useEffect(() => {
    if (!refreshKey) return;
    void refreshList();
    if (selectedId) void openDetail(selectedId);
    // só quando o editor fecha
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  useEffect(() => {
    let unStatus: (() => void) | null = null;
    let unProg: (() => void) | null = null;

    void listen<ProjectStatusEvent>("dc://project-status", (ev) => {
      const { projectId } = ev.payload;
      void refreshList();
      if (selectedId === projectId) {
        void projectGet(projectId).then(setDetail).catch(() => {});
      }
    }).then((fn) => {
      unStatus = fn;
    });

    void listen<ProjectProgressEvent>("dc://project-progress", (ev) => {
      setProgressMap((prev) => ({ ...prev, [ev.payload.projectId]: ev.payload }));
    }).then((fn) => {
      unProg = fn;
    });

    return () => {
      unStatus?.();
      unProg?.();
    };
  }, [refreshList, selectedId]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return projects.filter((p) => {
      if (filterKind !== "all" && p.kind !== filterKind) return false;
      if (q && !p.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [projects, filterKind, search]);

  async function handlePickShortFile() {
    const picked = await openDialog({
      multiple: false,
      title: "Escolher vídeo para gerar clipes",
      filters: [{ name: "Vídeo", extensions: ["mp4", "mov", "mkv", "webm", "avi"] }],
    });
    if (typeof picked === "string") {
      setCreateSource(picked);
      setProbeInfo(null);
      void runProbe(picked);
    }
  }

  async function handlePickInitialFiles() {
    const picked = await openDialog({
      multiple: true,
      title: "Escolher mídias iniciais do projeto",
      filters: [
        {
          name: "Mídia",
          extensions: ["mp4", "mov", "mkv", "webm", "mp3", "wav", "m4a", "png", "jpg", "jpeg"],
        },
      ],
    });
    if (Array.isArray(picked)) {
      setInitialFiles(picked);
    } else if (typeof picked === "string") {
      setInitialFiles([picked]);
    }
  }

  async function runProbe(src = createSource) {
    const clean = src.trim();
    if (!clean) return;
    setProbing(true);
    setErr(null);
    try {
      const info = await projectProbe(clean);
      setProbeInfo(info);
      if (!createName.trim() && info.title) {
        setCreateName(info.title);
      }
    } catch (e) {
      setErr(String(e));
    } finally {
      setProbing(false);
    }
  }

  async function handleCreate() {
    setErr(null);
    if (createKind === "short" && !createSource.trim()) {
      setErr("Informe uma URL ou selecione um arquivo de vídeo local.");
      return;
    }
    setCreating(true);
    try {
      const parsedCount = createCount.trim() ? Math.max(1, Number(createCount)) : null;
      const created = await projectCreate({
        kind: createKind,
        name: createName.trim() || undefined,
        orient: createOrient,
        source: createKind === "short" ? createSource.trim() : undefined,
        preset: createKind === "short" ? createPreset : undefined,
        count: createKind === "short" && parsedCount && !Number.isNaN(parsedCount) ? parsedCount : undefined,
        initialFiles: createKind === "long" && initialFiles.length > 0 ? initialFiles : undefined,
      });
      setCreateOpen(false);
      setCreateName("");
      setCreateSource("");
      setProbeInfo(null);
      setInitialFiles([]);
      await refreshList();
      setSelectedId(created.project.id);
      setDetail(created);
    } catch (e) {
      setErr(String(e));
    } finally {
      setCreating(false);
    }
  }

  async function handleLiveStart() {
    if (!liveUrl.trim()) {
      setErr("Cole a URL da transmissão ao vivo.");
      return;
    }
    setLiveBusy(true);
    setErr(null);
    try {
      const info = await liveStart(liveUrl.trim());
      setLiveSession(info);
      setLiveMarking(false);
    } catch (e) {
      setErr(String(e));
    } finally {
      setLiveBusy(false);
    }
  }

  async function handleLiveMark() {
    if (!liveSession) return;
    setErr(null);
    try {
      await liveClip(liveSession.id);
      setLiveMarking(true);
      setNotice("Marcando clipe ao vivo (pré-roll de 10s ativo). Clique em Finalizar quando terminar o momento.");
    } catch (e) {
      setErr(String(e));
    }
  }

  async function handleLiveFinish() {
    if (!liveSession) return;
    setLiveBusy(true);
    setErr(null);
    try {
      const created = await liveFinish(liveSession.id);
      setLiveMarking(false);
      setNotice(`Clipe ao vivo salvo no projeto "${created.project.name}".`);
      await refreshList();
    } catch (e) {
      setErr(String(e));
    } finally {
      setLiveBusy(false);
    }
  }

  async function handleLiveEnd() {
    if (!liveSession) return;
    try {
      await liveEnd(liveSession.id);
    } catch {
      // ignore
    }
    setLiveSession(null);
    setLiveMarking(false);
  }

  async function handleImportMedia() {
    if (!detail) return;
    const picked = await openDialog({
      multiple: true,
      title: "Importar mídias para o projeto",
      filters: [
        {
          name: "Mídia",
          extensions: ["mp4", "mov", "mkv", "webm", "mp3", "wav", "m4a", "png", "jpg", "jpeg", "webp"],
        },
      ],
    });
    const paths = Array.isArray(picked) ? picked : typeof picked === "string" ? [picked] : [];
    if (paths.length === 0) return;
    setErr(null);
    try {
      await mediaImport(detail.project.id, paths);
      const updated = await projectGet(detail.project.id);
      setDetail(updated);
      await refreshList();
    } catch (e) {
      setErr(String(e));
    }
  }

  async function handleCreateBin() {
    if (!detail || !newBinName.trim()) return;
    try {
      await mediaBinCreate(detail.project.id, newBinName.trim());
      setNewBinName("");
      const updated = await projectGet(detail.project.id);
      setDetail(updated);
    } catch (e) {
      setErr(String(e));
    }
  }

  async function handleTranscribe(mediaId: string, filePath: string) {
    if (!detail) return;
    setAsrBusyId(mediaId);
    setErr(null);
    try {
      const res = await projectTranscribeNarration(detail.project.id, filePath);
      const count = res.words?.length ?? 0;
      setNotice(`Narração transcrita com sucesso (${count} palavras salvas no projeto).`);
    } catch (e) {
      setErr(String(e));
    } finally {
      setAsrBusyId(null);
    }
  }

  async function handleDeleteProject(id: string) {
    const target = projects.find((p) => p.id === id);
    if (!(await confirmDanger("Excluir projeto", `Excluir o projeto "${target?.name ?? ""}"? As edições e os vídeos exportados dele também serão apagados.`, "Excluir"))) return;
    setErr(null);
    try {
      await projectDelete(id);
      if (selectedId === id) {
        setSelectedId(null);
        setDetail(null);
      }
      await refreshList();
    } catch (e) {
      setErr(String(e));
    }
  }

  function triggerEditor(targetDetail: ProjectDetail, clipId?: string) {
    if (onOpenEditor) {
      onOpenEditor(targetDetail, clipId);
    } else {
      setNotice(
        `Projeto "${targetDetail.project.name}" selecionado${clipId ? " no corte" : ""}. O Editor Unificado entra na Fase C4.`,
      );
    }
  }

  // ---------------- Tela de Detalhes do Projeto ----------------
  if (selectedId && detail) {
    const p = detail.project;
    const prog = progressMap[p.id];
    const busy = p.status === "downloading" || p.status === "analyzing" || p.status === "rendering";
    const statusInfo = STATUS_META[p.status] ?? { label: p.status, tone: "" as const };

    return (
      <div className="dc-container" style={{ animation: "dcRise 180ms ease" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <button
              type="button"
              className="dc-btn sm"
              onClick={() => {
                setSelectedId(null);
                setDetail(null);
              }}
            >
              <ArrowLeft size={14} /> Projetos
            </button>
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <h2 style={{ margin: 0, fontSize: 19, fontWeight: 700 }}>{p.name}</h2>
                <span className="dc-badge">{KIND_LABEL[p.kind]}</span>
                <span className={`dc-badge ${statusInfo.tone}`}>{statusInfo.label}</span>
              </div>
              <div style={{ fontSize: 12, color: "var(--text-faint)", marginTop: 2 }}>
                {p.orient === "v" ? "9:16 Vertical" : "16:9 Horizontal"} · {p.fps} fps ·{" "}
                {detail.clips.length} corte(s) · {detail.media.length} mídia(s)
              </div>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button
              type="button"
              className="dc-btn sm"
              onClick={async () => {
                const next = p.orient === "v" ? "h" : "v";
                await projectUpdate(p.id, { orient: next });
                await openDetail(p.id);
              }}
              title="Alternar formato 9:16 / 16:9"
            >
              {p.orient === "v" ? "9:16" : "16:9"}
            </button>
            {p.workDir && (
              <button type="button" className="dc-btn sm" onClick={() => void openFolder(p.workDir!)}>
                <FolderOpen size={14} /> Pasta
              </button>
            )}
            {busy && (
              <button type="button" className="dc-btn sm" onClick={() => void projectCancel(p.id)}>
                <Square size={13} /> Cancelar
              </button>
            )}
            <button type="button" className="dc-btn primary sm" onClick={() => triggerEditor(detail)}>
              <Clapperboard size={14} /> Abrir no Editor
            </button>
          </div>
        </div>

        {err && (
          <div className="dc-card" style={{ padding: 12, borderColor: "rgba(239,68,68,0.45)", color: "#fca5a5", fontSize: 13 }}>
            {err}
          </div>
        )}
        {notice && (
          <div className="dc-card" style={{ padding: 12, borderColor: "rgba(34,211,238,0.4)", color: "#a5f3fc", fontSize: 13 }}>
            {notice}
          </div>
        )}

        {(busy || p.error) && (
          <div className="dc-card" style={{ padding: 14, display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 7, fontWeight: 600 }}>
                {busy && <Loader2 size={14} style={{ animation: "spin 1s linear infinite" }} />}
                {p.error ? `Falha: ${p.error}` : prog?.note || statusInfo.label}
              </span>
              {prog && <span>{Math.round(prog.pct)}%</span>}
            </div>
            {busy && (
              <div style={{ height: 5, borderRadius: 99, background: "var(--surface-3)", overflow: "hidden" }}>
                <div
                  style={{
                    width: `${Math.min(100, Math.max(4, prog?.pct ?? 15))}%`,
                    height: "100%",
                    background: "linear-gradient(90deg, var(--accent), var(--accent-2))",
                    transition: "width 200ms ease",
                  }}
                />
              </div>
            )}
          </div>
        )}

        {/* Cortes automáticos (projetos short ou com clipes) */}
        {(p.kind === "short" || detail.clips.length > 0) && (
          <div className="dc-card" style={{ padding: 18, display: "flex", flexDirection: "column", gap: 14 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <Scissors size={16} color="var(--accent-2)" />
                <strong style={{ fontSize: 14 }}>Cortes ({detail.clips.length})</strong>
                <button
                  type="button"
                  className="dc-btn sm"
                  disabled={aiBusyId === "__all__" || detail.clips.length === 0}
                  title="Avaliar todos os cortes com IA (nota 0-100 e título). Usa a chave de IA em Configurações."
                  onClick={async () => {
                    setAiErr(null);
                    setAiBusyId("__all__");
                    try {
                      await clipsAiScore(p.id);
                      await openDetail(p.id);
                    } catch (e) {
                      setAiErr(String(e));
                    } finally {
                      setAiBusyId(null);
                    }
                  }}
                >
                  {aiBusyId === "__all__" ? <Loader2 size={13} style={{ animation: "spin 1s linear infinite" }} /> : <Sparkles size={13} />} Nota IA dos cortes
                </button>
              </div>

              {p.kind === "short" && p.sourcePath && !busy && (
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <select
                    className="dc-input"
                    style={{ width: 140, height: 32 }}
                    value={reanalyzePreset}
                    onChange={(e) => setReanalyzePreset(e.target.value)}
                  >
                    {PRESETS.map((pr) => (
                      <option key={pr.id} value={pr.id}>
                        {pr.label}
                      </option>
                    ))}
                  </select>
                  <input
                    className="dc-input"
                    style={{ width: 88, height: 32 }}
                    placeholder="Auto"
                    value={reanalyzeCount}
                    onChange={(e) => setReanalyzeCount(e.target.value)}
                  />
                  <button
                    type="button"
                    className="dc-btn sm"
                    onClick={async () => {
                      if (detail.clips.length > 0 && !(await confirmDanger("Analisar de novo", "Analisar de novo substitui os cortes atuais e as edições feitas neles. Continuar?", "Analisar"))) return;
                      const c = reanalyzeCount.trim() ? Number(reanalyzeCount) : undefined;
                      await projectReanalyze(p.id, {
                        preset: reanalyzePreset,
                        count: c && !Number.isNaN(c) ? c : undefined,
                      });
                      await refreshList();
                      await openDetail(p.id);
                    }}
                  >
                    <RefreshCw size={13} /> Re-analisar
                  </button>
                </div>
              )}
            </div>

            {aiErr && <div style={{ fontSize: 12, color: "#fca5a5", lineHeight: 1.45 }}>{aiErr}</div>}

            {detail.clips.length === 0 ? (
              <div style={{ fontSize: 13, color: "var(--text-muted)", padding: "12px 0" }}>
                {busy ? "Analisando áudio e vídeo para detectar os melhores cortes..." : "Nenhum corte gerado ainda."}
              </div>
            ) : (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(290px, 1fr))", gap: 12 }}>
                {detail.clips.map((c, idx) => (
                  <div
                    key={c.id}
                    className="dc-card"
                    style={{
                      padding: 13,
                      background: "var(--surface-2)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 9,
                      borderColor:
                        c.review === "approved"
                          ? "rgba(34,197,94,0.4)"
                          : c.review === "rejected"
                            ? "rgba(239,68,68,0.3)"
                            : undefined,
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span style={{ fontSize: 12, fontWeight: 700 }}>
                        Corte #{idx + 1} · {fmtDur(c.startS)} – {fmtDur(c.endS)}
                      </span>
                      <span style={{ display: "inline-flex", gap: 5, alignItems: "center" }}>
                        {c.aiScore ? <span className="dc-badge" title="Nota da IA (0-100)">IA {Math.round(c.aiScore)}</span> : null}
                        <span className="dc-badge ok">Score {Math.round(c.score)}</span>
                      </span>
                    </div>
                    <div
                      style={{
                        fontSize: 12,
                        color: "var(--text-muted)",
                        minHeight: 34,
                        display: "-webkit-box",
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: "vertical",
                        overflow: "hidden",
                      }}
                    >
                      {c.hookText || "Trecho detectado por energia, ritmo e retenção."}
                    </div>
                    {c.aiTitle && (
                      <div style={{ fontSize: 13, fontWeight: 700, display: "flex", gap: 6, alignItems: "center" }}>
                        <Sparkles size={13} color="var(--accent-2)" /> {c.aiTitle}
                      </div>
                    )}
                    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, marginTop: "auto" }}>
                      <button
                        type="button"
                        className="dc-btn primary sm"
                        style={{ flex: 1 }}
                        onClick={() => triggerEditor(detail, c.id)}
                      >
                        Editar corte
                      </button>
                      <button
                        type="button"
                        className="dc-btn sm"
                        disabled={aiBusyId === c.id || !c.hookText}
                        title={c.hookText ? "Gerar título com IA a partir do texto do corte" : "Este corte não tem texto transcrito"}
                        onClick={async () => {
                          setAiErr(null);
                          setAiBusyId(c.id);
                          try {
                            await clipAiTitle(c.id);
                            await openDetail(p.id);
                          } catch (e) {
                            setAiErr(String(e));
                          } finally {
                            setAiBusyId(null);
                          }
                        }}
                      >
                        {aiBusyId === c.id ? <Loader2 size={13} style={{ animation: "spin 1s linear infinite" }} /> : <Sparkles size={13} />} Título com IA
                      </button>
                      <button
                        type="button"
                        className="dc-btn sm"
                        title="Aprovar"
                        onClick={async () => {
                          await clipSetReview(c.id, c.review === "approved" ? "pending" : "approved");
                          await openDetail(p.id);
                        }}
                      >
                        <Check size={13} color={c.review === "approved" ? "#22c55e" : undefined} />
                      </button>
                      <button
                        type="button"
                        className="dc-btn sm"
                        title="Rejeitar"
                        onClick={async () => {
                          await clipSetReview(c.id, c.review === "rejected" ? "pending" : "rejected");
                          await openDetail(p.id);
                        }}
                      >
                        <X size={13} color={c.review === "rejected" ? "#ef4444" : undefined} />
                      </button>
                      <button
                        type="button"
                        className="dc-btn ghost sm"
                        title="Excluir corte"
                        onClick={async () => {
                          await clipDelete(c.id);
                          await openDetail(p.id);
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Mídias do projeto */}
        <div className="dc-card" style={{ padding: 18, display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Film size={16} color="var(--accent)" />
              <strong style={{ fontSize: 14 }}>Mídias do projeto ({detail.media.length})</strong>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <input
                className="dc-input"
                style={{ width: 150, height: 32 }}
                placeholder="Nova pasta..."
                value={newBinName}
                onChange={(e) => setNewBinName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleCreateBin();
                }}
              />
              <button type="button" className="dc-btn sm" onClick={() => void handleCreateBin()}>
                <FolderPlus size={14} /> Pasta
              </button>
              <button type="button" className="dc-btn primary sm" onClick={() => void handleImportMedia()}>
                <Upload size={14} /> Importar mídia
              </button>
            </div>
          </div>

          {detail.bins.length > 0 && (
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {detail.bins.map((b) => (
                <span key={b.id} className="dc-badge">
                  {b.name}
                </span>
              ))}
            </div>
          )}

          {detail.media.length === 0 ? (
            <div style={{ fontSize: 13, color: "var(--text-muted)", padding: "8px 0" }}>
              Nenhuma mídia importada ainda. Adicione vídeos, narrações ou imagens para montar na timeline.
            </div>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))", gap: 10 }}>
              {detail.media.map((m) => (
                <div
                  key={m.id}
                  className="dc-card"
                  style={{
                    padding: 10,
                    background: "var(--surface-2)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                  }}
                >
                  <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                    <div
                      style={{
                        width: 64,
                        height: 42,
                        borderRadius: 8,
                        overflow: "hidden",
                        background: "#090c12",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      {m.thumb ? (
                        <img
                          src={convertFileSrc(m.thumb)}
                          alt={m.name}
                          style={{ width: "100%", height: "100%", objectFit: "cover" }}
                        />
                      ) : (
                        <Video size={16} color="var(--text-faint)" />
                      )}
                    </div>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        style={{
                          fontSize: 12,
                          fontWeight: 600,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {m.name}
                      </div>
                      <div style={{ fontSize: 11, color: "var(--text-faint)" }}>
                        {m.kind.toUpperCase()} · {fmtDur(m.dur)} {m.w > 0 ? `· ${m.w}x${m.h}` : ""}
                      </div>
                    </div>
                  </div>

                  <div style={{ display: "flex", justifyContent: "space-between", gap: 6 }}>
                    {(m.kind === "audio" || m.hasAudio) && (
                      <button
                        type="button"
                        className="dc-btn sm"
                        style={{ flex: 1 }}
                        disabled={asrBusyId === m.id}
                        onClick={() => void handleTranscribe(m.id, m.path)}
                      >
                        {asrBusyId === m.id ? (
                          <Loader2 size={12} style={{ animation: "spin 1s linear infinite" }} />
                        ) : (
                          <Mic size={12} />
                        )}
                        Transcrever
                      </button>
                    )}
                    <button
                      type="button"
                      className="dc-btn ghost sm"
                      onClick={async () => {
                        await mediaDelete(m.id);
                        await openDetail(p.id);
                        await refreshList();
                      }}
                      title="Remover mídia"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {detailLoading && (
          <div style={{ fontSize: 12, color: "var(--text-faint)" }}>Atualizando detalhes...</div>
        )}
      </div>
    );
  }

  // ---------------- Tela Principal Unificada de Projetos ----------------
  return (
    <div className="dc-container" style={{ animation: "dcRise 180ms ease" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 22, fontWeight: 800 }}>Projetos</h2>
          <p style={{ margin: "4px 0 0", fontSize: 13, color: "var(--text-muted)" }}>
            Todos os seus vídeos curtos, longos e capturas ao vivo em um único fluxo.
          </p>
        </div>

        <button
          type="button"
          className="dc-btn primary"
          onClick={() => setCreateOpen((v) => !v)}
        >
          <Plus size={16} /> Novo projeto
        </button>
      </div>

      {err && (
        <div className="dc-card" style={{ padding: 12, borderColor: "rgba(239,68,68,0.45)", color: "#fca5a5", fontSize: 13 }}>
          {err}
        </div>
      )}
      {notice && (
        <div className="dc-card" style={{ padding: 12, borderColor: "rgba(34,211,238,0.4)", color: "#a5f3fc", fontSize: 13 }}>
          {notice}
        </div>
      )}

      {/* Sessão Ao Vivo Ativa */}
      {liveSession && (
        <div className="dc-card" style={{ padding: 16, borderColor: "rgba(239,68,68,0.45)", display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span className="dc-badge err">AO VIVO</span>
              <strong style={{ fontSize: 14 }}>{liveSession.title}</strong>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              {!liveMarking ? (
                <button type="button" className="dc-btn primary sm" onClick={() => void handleLiveMark()}>
                  <Radio size={14} /> Marcar Clipe (pré-roll 10s)
                </button>
              ) : (
                <button type="button" className="dc-btn primary sm" disabled={liveBusy} onClick={() => void handleLiveFinish()}>
                  <Check size={14} /> {liveBusy ? "Salvando..." : "Finalizar & Criar Projeto"}
                </button>
              )}
              <button type="button" className="dc-btn sm" onClick={() => void handleLiveEnd()}>
                <Square size={13} /> Encerrar Live
              </button>
            </div>
          </div>
          <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
            Gravando buffer circular em segundo plano. Cada clipe finalizado vira um projeto pronto no seu catálogo.
          </div>
        </div>
      )}

      {/* Drawer de Criação Unificada */}
      {createOpen && (
        <div className="dc-card" style={{ padding: 18, display: "flex", flexDirection: "column", gap: 16 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <div style={{ display: "flex", gap: 8 }}>
              {(
                [
                  { id: "short", label: "Curto (Cortes IA)", icon: Scissors },
                  { id: "long", label: "Longo (Livre)", icon: Film },
                  { id: "live", label: "Ao vivo (Captura)", icon: Radio },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                const active = createKind === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    className={`dc-btn sm ${active ? "primary" : ""}`}
                    onClick={() => {
                      setCreateKind(tab.id);
                      setCreateOrient(tab.id === "long" ? "h" : "v");
                    }}
                  >
                    <Icon size={14} /> {tab.label}
                  </button>
                );
              })}
            </div>

            <button type="button" className="dc-btn ghost sm" onClick={() => setCreateOpen(false)}>
              <X size={15} />
            </button>
          </div>

          {createKind === "short" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  className="dc-input"
                  placeholder="Cole URL do YouTube / Twitch ou escolha um arquivo local..."
                  value={createSource}
                  onChange={(e) => setCreateSource(e.target.value)}
                />
                <button type="button" className="dc-btn" onClick={() => void handlePickShortFile()}>
                  <FolderOpen size={14} /> Arquivo
                </button>
                <button
                  type="button"
                  className="dc-btn"
                  disabled={probing || !createSource.trim()}
                  onClick={() => void runProbe()}
                >
                  {probing ? "Verificando..." : "Inspecionar"}
                </button>
              </div>

              {probeInfo && (
                <div
                  className="dc-card"
                  style={{ padding: 10, background: "var(--surface-2)", display: "flex", alignItems: "center", gap: 12 }}
                >
                  {probeInfo.thumb && (
                    <img
                      src={probeInfo.thumb}
                      alt={probeInfo.title}
                      style={{ width: 76, height: 44, objectFit: "cover", borderRadius: 6 }}
                    />
                  )}
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>{probeInfo.title}</div>
                    <div style={{ fontSize: 11, color: "var(--text-faint)" }}>
                      Duração: {fmtDur(probeInfo.duration)} {probeInfo.uploader ? `· ${probeInfo.uploader}` : ""}
                    </div>
                  </div>
                </div>
              )}

              <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr 1fr", gap: 10 }}>
                <input
                  className="dc-input"
                  placeholder="Nome do projeto (opcional)"
                  value={createName}
                  onChange={(e) => setCreateName(e.target.value)}
                />
                <select
                  className="dc-input"
                  value={createPreset}
                  onChange={(e) => setCreatePreset(e.target.value)}
                >
                  {PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      Preset: {p.label}
                    </option>
                  ))}
                </select>
                <input
                  className="dc-input"
                  placeholder="Clipes (Auto)"
                  value={createCount}
                  onChange={(e) => setCreateCount(e.target.value)}
                />
                <select
                  className="dc-input"
                  value={createOrient}
                  onChange={(e) => setCreateOrient(e.target.value as "v" | "h")}
                >
                  <option value="v">9:16 Vertical</option>
                  <option value="h">16:9 Horizontal</option>
                </select>
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <button type="button" className="dc-btn primary" disabled={creating} onClick={() => void handleCreate()}>
                  <Sparkles size={15} /> {creating ? "Iniciando..." : "Baixar & Detectar Clipes"}
                </button>
              </div>
            </div>
          )}

          {createKind === "long" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: 10 }}>
                <input
                  className="dc-input"
                  placeholder="Nome do projeto longo (ex: Vídeo Ensaio #12)"
                  value={createName}
                  onChange={(e) => setCreateName(e.target.value)}
                />
                <select
                  className="dc-input"
                  value={createOrient}
                  onChange={(e) => setCreateOrient(e.target.value as "v" | "h")}
                >
                  <option value="h">16:9 Horizontal</option>
                  <option value="v">9:16 Vertical</option>
                </select>
              </div>

              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                <button type="button" className="dc-btn" onClick={() => void handlePickInitialFiles()}>
                  <Upload size={14} />{" "}
                  {initialFiles.length > 0 ? `${initialFiles.length} arquivo(s) selecionado(s)` : "Importar arquivos iniciais (opcional)"}
                </button>
                <button type="button" className="dc-btn primary" disabled={creating} onClick={() => void handleCreate()}>
                  <Plus size={15} /> {creating ? "Criando..." : "Criar Projeto Longo"}
                </button>
              </div>
            </div>
          )}

          {createKind === "live" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  className="dc-input"
                  placeholder="URL da live (Twitch, YouTube, Kick...)"
                  value={liveUrl}
                  onChange={(e) => setLiveUrl(e.target.value)}
                />
                <button
                  type="button"
                  className="dc-btn primary"
                  disabled={liveBusy || Boolean(liveSession)}
                  onClick={() => void handleLiveStart()}
                >
                  <Radio size={15} /> {liveBusy ? "Conectando..." : "Iniciar Captura"}
                </button>
              </div>
              <div style={{ fontSize: 12, color: "var(--text-faint)" }}>
                O Dash Clipper grava segmentos contínuos com 10s de pré-roll para você salvar momentos exatos sem perder o início da jogada.
              </div>
            </div>
          )}
        </div>
      )}

      {/* Filtros & Busca */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div style={{ display: "flex", gap: 6 }}>
          {(
            [
              { id: "all", label: "Todos" },
              { id: "short", label: "Curtos" },
              { id: "long", label: "Longos" },
              { id: "live", label: "Ao vivo" },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              className={`dc-btn sm ${filterKind === f.id ? "primary" : ""}`}
              onClick={() => setFilterKind(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div style={{ position: "relative", width: 260 }}>
          <Search
            size={14}
            color="var(--text-faint)"
            style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)" }}
          />
          <input
            className="dc-input"
            style={{ paddingLeft: 32, height: 34 }}
            placeholder="Buscar projeto..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      {/* Lista Unificada */}
      {loading ? (
        <div className="dc-card" style={{ padding: 28, textAlign: "center", color: "var(--text-muted)" }}>
          Carregando projetos...
        </div>
      ) : filtered.length === 0 ? (
        <div className="dc-empty">
          <Clapperboard size={34} color="var(--accent-2)" />
          <div style={{ fontSize: 16, fontWeight: 700 }}>
            {projects.length === 0 ? "Nenhum projeto criado ainda" : "Nenhum projeto corresponde ao filtro"}
          </div>
          <div style={{ fontSize: 13, color: "var(--text-muted)", maxWidth: 440 }}>
            Crie um projeto Curto (com detecção automática de cortes), Longo ou Ao vivo usando o botão acima.
          </div>
        </div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))", gap: 12 }}>
          {filtered.map((p) => {
            const st = STATUS_META[p.status] ?? { label: p.status, tone: "" as const };
            const prog = progressMap[p.id];
            const busy = p.status === "downloading" || p.status === "analyzing" || p.status === "rendering";

            return (
              <div
                key={p.id}
                className="dc-card"
                style={{
                  padding: 15,
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                  cursor: "pointer",
                  transition: "border-color 140ms ease",
                }}
                onClick={() => void openDetail(p.id)}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 14,
                        fontWeight: 700,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {p.name}
                    </div>
                    <div style={{ fontSize: 11, color: "var(--text-faint)", marginTop: 2 }}>
                      {p.orient === "v" ? "9:16" : "16:9"} · {p.clipCount} corte(s) · {p.mediaCount} mídia(s)
                      {p.durationS > 0 ? ` · ${fmtDur(p.durationS)}` : ""}
                    </div>
                  </div>

                  <div style={{ display: "flex", gap: 5, flexShrink: 0 }}>
                    <span className="dc-badge">{KIND_LABEL[p.kind]}</span>
                    <span className={`dc-badge ${st.tone}`}>{st.label}</span>
                  </div>
                </div>

                {busy && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                    <div style={{ fontSize: 11, color: "var(--text-muted)", display: "flex", justifyContent: "space-between" }}>
                      <span>{prog?.note || st.label}</span>
                      <span>{Math.round(prog?.pct ?? 10)}%</span>
                    </div>
                    <div style={{ height: 4, borderRadius: 99, background: "var(--surface-3)", overflow: "hidden" }}>
                      <div
                        style={{
                          width: `${Math.min(100, Math.max(5, prog?.pct ?? 12))}%`,
                          height: "100%",
                          background: "linear-gradient(90deg, var(--accent), var(--accent-2))",
                        }}
                      />
                    </div>
                  </div>
                )}

                {p.error && (
                  <div style={{ fontSize: 11, color: "#fca5a5" }}>{p.error}</div>
                )}

                <div
                  style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: "auto" }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <span style={{ fontSize: 11, color: "var(--text-faint)" }}>
                    {new Date(p.updatedAt || p.createdAt).toLocaleDateString("pt-BR")}
                  </span>
                  <div style={{ display: "flex", gap: 6 }}>
                    {busy && (
                      <button type="button" className="dc-btn sm" onClick={() => void projectCancel(p.id)}>
                        Cancelar
                      </button>
                    )}
                    <button
                      type="button"
                      className="dc-btn ghost sm"
                      title="Excluir projeto"
                      onClick={() => void handleDeleteProject(p.id)}
                    >
                      <Trash2 size={13} />
                    </button>
                    <button type="button" className="dc-btn sm" onClick={() => void openDetail(p.id)}>
                      Abrir
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
