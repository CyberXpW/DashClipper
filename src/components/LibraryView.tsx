import { useCallback, useEffect, useMemo, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  Cloud,
  Download,
  Film,
  FolderOpen,
  FolderPlus,
  Globe,
  HardDrive,
  Image as ImageIcon,
  Link2,
  Loader2,
  Music,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Star,
  Tag,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  libAddFiles,
  libDeleteItems,
  libList,
  libRelink,
  libRescan,
  libRootAdd,
  libRootRemove,
  libRootsList,
  libSetRating,
  libTagsSet,
  onlineSaveToLibrary,
  onlineSearch,
} from "../api";
import type { LibItem, LibRoot, OnlineMediaResult } from "../types";
import { expandTagVariants } from "../utils/tagVariants";

export function LibraryView() {
  const [mode, setMode] = useState<"local" | "online">("local");
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // ---------------- Local ----------------
  const [roots, setRoots] = useState<LibRoot[]>([]);
  const [items, setItems] = useState<LibItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState("all");
  const [sourceFilter, setSourceFilter] = useState("all");
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [sortBy, setSortBy] = useState<"name" | "recent" | "uses" | "rating">("name");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [newTagInput, setNewTagInput] = useState("");

  // ---------------- Online ----------------
  const [onlineQuery, setOnlineQuery] = useState("");
  const [onlineKind, setOnlineKind] = useState<"all" | "image" | "video">("all");
  const [onlineProvider, setOnlineProvider] = useState("all");
  const [onlineItems, setOnlineItems] = useState<OnlineMediaResult[]>([]);
  const [onlineProvidersUsed, setOnlineProvidersUsed] = useState<string[]>([]);
  const [onlineWarnings, setOnlineWarnings] = useState<string[]>([]);
  const [onlineBusy, setOnlineBusy] = useState(false);
  const [savingId, setSavingId] = useState<string | null>(null);

  const loadLocal = useCallback(async () => {
    try {
      const [r, list] = await Promise.all([
        libRootsList(),
        libList({
          q: search.trim() || undefined,
          kind: kindFilter,
          sourceType: sourceFilter,
          tags: activeTag ? [activeTag] : undefined,
          sort: sortBy,
        }),
      ]);
      setRoots(r);
      setItems(list);
      setErr(null);
    } catch (e) {
      setErr(String(e));
    } finally {
      setLoading(false);
    }
  }, [search, kindFilter, sourceFilter, activeTag, sortBy]);

  useEffect(() => {
    void loadLocal();
  }, [loadLocal]);

  const topTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const it of items) {
      for (const t of [...it.tags, ...it.autoTags]) {
        counts.set(t, (counts.get(t) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 14)
      .map(([tag]) => tag);
  }, [items]);

  const selectedItem = useMemo(
    () => items.find((i) => i.id === selectedId) ?? null,
    [items, selectedId],
  );

  async function handleAddFolder() {
    const picked = await openDialog({
      directory: true,
      multiple: false,
      title: "Adicionar pasta de B-roll / Mídias à Biblioteca",
    });
    if (typeof picked !== "string") return;
    setBusy(true);
    setErr(null);
    try {
      const res = await libRootAdd(picked, true);
      setNotice(`Pasta indexada: ${res.added} novo(s), ${res.updated} atualizado(s).`);
      await loadLocal();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleAddFiles() {
    const picked = await openDialog({
      multiple: true,
      title: "Adicionar arquivos avulsos à Biblioteca",
      filters: [
        {
          name: "Mídia",
          extensions: ["mp4", "mov", "mkv", "webm", "png", "jpg", "jpeg", "webp", "gif", "mp3", "wav"],
        },
      ],
    });
    const paths = Array.isArray(picked) ? picked : typeof picked === "string" ? [picked] : [];
    if (paths.length === 0) return;
    setBusy(true);
    try {
      const res = await libAddFiles(paths);
      setNotice(`${res.added} arquivo(s) adicionado(s) na biblioteca.`);
      await loadLocal();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleRescan() {
    setBusy(true);
    setErr(null);
    try {
      const res = await libRescan();
      setNotice(`Re-escaneado: +${res.added} novos, ${res.updated} atualizados.`);
      await loadLocal();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleAddTags(expandVariants = false) {
    if (!selectedItem || !newTagInput.trim()) return;
    const raw = newTagInput
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const toAdd = expandVariants ? expandTagVariants(raw) : raw;
    await libTagsSet([selectedItem.id], toAdd, []);
    setNewTagInput("");
    await loadLocal();
  }

  async function handleRelink(id: string) {
    const picked = await openDialog({
      multiple: false,
      title: "Localizar arquivo movido",
    });
    if (typeof picked !== "string") return;
    await libRelink(id, picked);
    setNotice("Arquivo religado com sucesso.");
    await loadLocal();
  }

  async function handleOnlineSearch() {
    if (!onlineQuery.trim()) return;
    setOnlineBusy(true);
    setErr(null);
    try {
      const res = await onlineSearch(onlineQuery.trim(), onlineKind, onlineProvider, 1);
      setOnlineItems(res.items);
      setOnlineProvidersUsed(res.providersUsed);
      setOnlineWarnings(res.warnings);
    } catch (e) {
      setErr(String(e));
    } finally {
      setOnlineBusy(false);
    }
  }

  async function handleSaveOnline(item: OnlineMediaResult) {
    setSavingId(item.id);
    setErr(null);
    try {
      const extra = expandTagVariants([onlineQuery, ...item.tags]).slice(0, 12);
      const saved = await onlineSaveToLibrary(item, extra);
      setNotice(`"${saved.name}" baixado e indexado na biblioteca offline.`);
      await loadLocal();
    } catch (e) {
      setErr(String(e));
    } finally {
      setSavingId(null);
    }
  }

  return (
    <div className="dc-container" style={{ animation: "dcRise 180ms ease" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 22, fontWeight: 800 }}>Biblioteca Unificada</h2>
          <p style={{ margin: "4px 0 0", fontSize: 13, color: "var(--text-muted)" }}>
            Banco de B-roll local com tags inteligentes e busca online integrada para o Editor e Auto-Montar.
          </p>
        </div>

        <div style={{ display: "flex", gap: 8 }}>
          <button
            type="button"
            className={`dc-btn ${mode === "local" ? "primary" : ""}`}
            onClick={() => setMode("local")}
          >
            <HardDrive size={15} /> Local ({items.length})
          </button>
          <button
            type="button"
            className={`dc-btn ${mode === "online" ? "primary" : ""}`}
            onClick={() => setMode("online")}
          >
            <Globe size={15} /> Repositório Online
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

      {/* ---------------- MODO LOCAL ---------------- */}
      {mode === "local" && (
        <>
          <div className="dc-card" style={{ padding: 14, display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button type="button" className="dc-btn primary sm" disabled={busy} onClick={() => void handleAddFolder()}>
                  <FolderPlus size={14} /> Adicionar Pasta
                </button>
                <button type="button" className="dc-btn sm" disabled={busy} onClick={() => void handleAddFiles()}>
                  <Upload size={14} /> Arquivos avulsos
                </button>
                <button type="button" className="dc-btn sm" disabled={busy} onClick={() => void handleRescan()}>
                  <RefreshCw size={14} /> {busy ? "Indexando..." : "Reescanear"}
                </button>
              </div>

              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <div style={{ position: "relative", width: 220 }}>
                  <Search
                    size={13}
                    color="var(--text-faint)"
                    style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)" }}
                  />
                  <input
                    className="dc-input"
                    style={{ paddingLeft: 30, height: 32 }}
                    placeholder="Buscar nome ou tag..."
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </div>
                <select
                  className="dc-input"
                  style={{ width: 118, height: 32 }}
                  value={kindFilter}
                  onChange={(e) => setKindFilter(e.target.value)}
                >
                  <option value="all">Todos tipos</option>
                  <option value="video">Vídeos</option>
                  <option value="image">Imagens</option>
                  <option value="audio">Áudios</option>
                </select>
                <select
                  className="dc-input"
                  style={{ width: 120, height: 32 }}
                  value={sourceFilter}
                  onChange={(e) => setSourceFilter(e.target.value)}
                >
                  <option value="all">Todas origens</option>
                  <option value="local">Do disco</option>
                  <option value="online">Baixados online</option>
                </select>
                <select
                  className="dc-input"
                  style={{ width: 125, height: 32 }}
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as "name" | "recent" | "uses" | "rating")}
                >
                  <option value="name">Ordem: Nome</option>
                  <option value="recent">Mais recentes</option>
                  <option value="uses">Mais usados</option>
                  <option value="rating">Melhor nota</option>
                </select>
              </div>
            </div>

            {roots.length > 0 && (
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                <span style={{ fontSize: 11, color: "var(--text-faint)" }}>Pastas monitoradas:</span>
                {roots.map((r) => (
                  <span key={r.id} className="dc-badge" style={{ gap: 6 }}>
                    <FolderOpen size={11} /> {r.path}
                    <button
                      type="button"
                      onClick={async () => {
                        await libRootRemove(r.id);
                        await loadLocal();
                      }}
                      style={{ background: "none", border: "none", padding: 0, cursor: "pointer", display: "inline-flex" }}
                      title="Remover pasta"
                    >
                      <X size={11} />
                    </button>
                  </span>
                ))}
              </div>
            )}

            {topTags.length > 0 && (
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                <Tag size={12} color="var(--text-faint)" />
                {topTags.map((t) => (
                  <button
                    key={t}
                    type="button"
                    className={`dc-btn sm ${activeTag === t ? "primary" : ""}`}
                    style={{ height: 24, padding: "0 8px", fontSize: 11 }}
                    onClick={() => setActiveTag((cur) => (cur === t ? null : t))}
                  >
                    #{t}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div style={{ display: "grid", gridTemplateColumns: selectedItem ? "1fr 300px" : "1fr", gap: 14, alignItems: "start" }}>
            {loading ? (
              <div className="dc-card" style={{ padding: 28, textAlign: "center", color: "var(--text-muted)" }}>
                Carregando biblioteca...
              </div>
            ) : items.length === 0 ? (
              <div className="dc-empty">
                <FolderPlus size={34} color="var(--accent)" />
                <div style={{ fontSize: 16, fontWeight: 700 }}>Sua biblioteca local está vazia</div>
                <div style={{ fontSize: 13, color: "var(--text-muted)", maxWidth: 460 }}>
                  Adicione pastas do seu PC com B-rolls, PNGs e efeitos sonoros, ou baixe mídias gratuitas na aba Repositório Online.
                </div>
              </div>
            ) : (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(195px, 1fr))", gap: 12 }}>
                {items.map((it) => {
                  const selected = selectedId === it.id;
                  return (
                    <div
                      key={it.id}
                      className="dc-card"
                      onClick={() => setSelectedId(selected ? null : it.id)}
                      style={{
                        padding: 10,
                        cursor: "pointer",
                        borderColor: selected ? "var(--accent)" : it.missing ? "rgba(239,68,68,0.45)" : undefined,
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                      }}
                    >
                      <div
                        style={{
                          height: 112,
                          borderRadius: 8,
                          overflow: "hidden",
                          background: "#090c12",
                          position: "relative",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        {it.thumb ? (
                          <img
                            src={convertFileSrc(it.thumb)}
                            alt={it.name}
                            style={{ width: "100%", height: "100%", objectFit: "cover" }}
                          />
                        ) : it.kind === "audio" ? (
                          <Music size={24} color="var(--accent-2)" />
                        ) : it.kind === "image" ? (
                          <ImageIcon size={24} color="var(--accent)" />
                        ) : (
                          <Film size={24} color="var(--text-faint)" />
                        )}
                        <span
                          className="dc-badge"
                          style={{ position: "absolute", top: 6, left: 6, background: "rgba(8,10,14,0.82)", fontSize: 10 }}
                        >
                          {it.sourceType === "online" ? <Cloud size={10} /> : null} {it.kind.toUpperCase()}
                        </span>
                      </div>

                      <div
                        style={{
                          fontSize: 12,
                          fontWeight: 600,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                        title={it.name}
                      >
                        {it.name}
                      </div>

                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 10, color: "var(--text-faint)" }}>
                        <span>{it.w > 0 ? `${it.w}x${it.h}` : it.kind}</span>
                        {it.missing ? (
                          <button
                            type="button"
                            className="dc-btn sm"
                            style={{ height: 22, fontSize: 10 }}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleRelink(it.id);
                            }}
                          >
                            <Link2 size={10} /> Religar
                          </button>
                        ) : (
                          <span>{"★".repeat(it.rating)}</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Inspetor Lateral Enxuto */}
            {selectedItem && (
              <div className="dc-card" style={{ padding: 14, display: "flex", flexDirection: "column", gap: 12, position: "sticky", top: 10 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <strong style={{ fontSize: 13 }}>Detalhes do Asset</strong>
                  <button type="button" className="dc-btn ghost sm" onClick={() => setSelectedId(null)}>
                    <X size={14} />
                  </button>
                </div>

                <div style={{ fontSize: 12, fontWeight: 700, wordBreak: "break-word" }}>{selectedItem.name}</div>
                <div style={{ fontSize: 11, color: "var(--text-faint)", wordBreak: "break-all" }}>
                  {selectedItem.w}x{selectedItem.h} · {selectedItem.dur.toFixed(1)}s · {selectedItem.uses} uso(s)
                  {selectedItem.license ? ` · Licença: ${selectedItem.license}` : ""}
                </div>

                <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={star}
                      type="button"
                      className="dc-btn ghost sm"
                      style={{ padding: "0 4px", height: 26 }}
                      onClick={async () => {
                        await libSetRating(selectedItem.id, selectedItem.rating === star ? 0 : star);
                        await loadLocal();
                      }}
                    >
                      <Star
                        size={14}
                        fill={star <= selectedItem.rating ? "#f59e0b" : "none"}
                        color={star <= selectedItem.rating ? "#f59e0b" : "var(--text-faint)"}
                      />
                    </button>
                  ))}
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <span style={{ fontSize: 11, color: "var(--text-muted)", fontWeight: 600 }}>Tags</span>
                  <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                    {[...selectedItem.tags, ...selectedItem.autoTags, ...selectedItem.folderTags].map((t) => (
                      <span key={t} className="dc-badge" style={{ gap: 4 }}>
                        {t}
                        <button
                          type="button"
                          onClick={async () => {
                            await libTagsSet([selectedItem.id], [], [t]);
                            await loadLocal();
                          }}
                          style={{ background: "none", border: "none", padding: 0, cursor: "pointer", display: "inline-flex" }}
                        >
                          <X size={10} />
                        </button>
                      </span>
                    ))}
                  </div>
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <input
                    className="dc-input"
                    style={{ height: 32, fontSize: 12 }}
                    placeholder="Ex: carro, explosão (vírgula)"
                    value={newTagInput}
                    onChange={(e) => setNewTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void handleAddTags(false);
                    }}
                  />
                  <div style={{ display: "flex", gap: 6 }}>
                    <button type="button" className="dc-btn sm" style={{ flex: 1 }} onClick={() => void handleAddTags(false)}>
                      <Plus size={12} /> Tag
                    </button>
                    <button
                      type="button"
                      className="dc-btn primary sm"
                      style={{ flex: 1 }}
                      onClick={() => void handleAddTags(true)}
                      title="Adiciona sinônimos PT/EN e plural/singular"
                    >
                      <Sparkles size={12} /> + Sinônimos
                    </button>
                  </div>
                </div>

                <button
                  type="button"
                  className="dc-btn sm"
                  style={{ borderColor: "rgba(239,68,68,0.4)", color: "#fca5a5" }}
                  onClick={async () => {
                    await libDeleteItems([selectedItem.id]);
                    setSelectedId(null);
                    await loadLocal();
                  }}
                >
                  <Trash2 size={13} /> Remover da biblioteca
                </button>
              </div>
            )}
          </div>
        </>
      )}

      {/* ---------------- MODO ONLINE ---------------- */}
      {mode === "online" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div className="dc-card" style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <input
                className="dc-input"
                style={{ flex: 1, minWidth: 220 }}
                placeholder="Pesquise fotos e B-rolls online (ex: neon city, dinheiro, foguete)..."
                value={onlineQuery}
                onChange={(e) => setOnlineQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleOnlineSearch();
                }}
              />
              <select
                className="dc-input"
                style={{ width: 120 }}
                value={onlineKind}
                onChange={(e) => setOnlineKind(e.target.value as "all" | "image" | "video")}
              >
                <option value="all">Imagens & Vídeos</option>
                <option value="image">Só Imagens</option>
                <option value="video">Só Vídeos</option>
              </select>
              <select
                className="dc-input"
                style={{ width: 165 }}
                value={onlineProvider}
                onChange={(e) => setOnlineProvider(e.target.value)}
              >
                <option value="all">Todos ativos</option>
                <option value="wikimedia">Wikimedia (Sem chave)</option>
                <option value="pexels">Pexels</option>
                <option value="pixabay">Pixabay</option>
                <option value="unsplash">Unsplash</option>
                <option value="custom">Repo JSON Custom</option>
              </select>
              <button type="button" className="dc-btn primary" disabled={onlineBusy} onClick={() => void handleOnlineSearch()}>
                {onlineBusy ? <Loader2 size={15} style={{ animation: "spin 1s linear infinite" }} /> : <Search size={15} />}
                Buscar
              </button>
            </div>

            <div style={{ fontSize: 12, color: "var(--text-faint)" }}>
              Wikimedia Commons já funciona sem API Key. Para Pexels, Pixabay, Unsplash ou seu Repositório JSON próprio, configure as chaves em <strong>Configurações</strong>.
              {onlineProvidersUsed.length > 0 ? ` · Fontes consultadas: ${onlineProvidersUsed.join(", ")}` : ""}
            </div>

            {onlineWarnings.map((w, i) => (
              <div key={i} style={{ fontSize: 12, color: "#fde68a" }}>
                {w}
              </div>
            ))}
          </div>

          {onlineItems.length === 0 ? (
            <div className="dc-empty">
              <Cloud size={34} color="var(--accent-2)" />
              <div style={{ fontSize: 16, fontWeight: 700 }}>Pesquise imagens e vídeos online</div>
              <div style={{ fontSize: 13, color: "var(--text-muted)", maxWidth: 460 }}>
                Ao clicar em "Salvar offline", o arquivo é baixado para a sua pasta de trabalho com tags automáticas em PT/EN e fica disponível offline no Editor e no Auto-Montar.
              </div>
            </div>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 12 }}>
              {onlineItems.map((it) => (
                <div key={it.id} className="dc-card" style={{ padding: 10, display: "flex", flexDirection: "column", gap: 8 }}>
                  <div
                    style={{
                      height: 130,
                      borderRadius: 8,
                      overflow: "hidden",
                      background: "#090c12",
                      position: "relative",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    {it.previewUrl ? (
                      <img
                        src={it.previewUrl}
                        alt={it.title}
                        style={{ width: "100%", height: "100%", objectFit: "cover" }}
                      />
                    ) : (
                      <Film size={24} color="var(--text-faint)" />
                    )}
                    <span className="dc-badge" style={{ position: "absolute", top: 6, left: 6, background: "rgba(8,10,14,0.82)", fontSize: 10 }}>
                      {it.provider} · {it.kind}
                    </span>
                  </div>

                  <div
                    style={{
                      fontSize: 12,
                      fontWeight: 600,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                    title={it.title}
                  >
                    {it.title}
                  </div>
                  <div style={{ fontSize: 11, color: "var(--text-faint)" }}>
                    {it.author} · {it.license}
                  </div>

                  <button
                    type="button"
                    className="dc-btn primary sm"
                    disabled={savingId === it.id}
                    onClick={() => void handleSaveOnline(it)}
                  >
                    {savingId === it.id ? (
                      <Loader2 size={13} style={{ animation: "spin 1s linear infinite" }} />
                    ) : (
                      <Download size={13} />
                    )}
                    {savingId === it.id ? "Baixando..." : "Salvar offline"}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
