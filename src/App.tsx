import { useCallback, useEffect, useState } from "react";
import { CalendarClock, Clapperboard, FolderKanban, Settings, ShieldCheck } from "lucide-react";
import { appBootstrap, openLauncher } from "./api";
import { LibraryView } from "./components/LibraryView";
import { ProjectsView } from "./components/ProjectsView";
import { SchedulerShell } from "./components/SchedulerShell";
import { SplashScreen } from "./components/SplashScreen";
import { SystemSettings } from "./components/SystemSettings";
import { TitleBar } from "./components/TitleBar";
import { Editor } from "./editor/Editor";
import type { AppSection, BootstrapInfo, ProjectDetail } from "./types";

const NAV: Array<{ id: AppSection; label: string; icon: typeof FolderKanban }> = [
  { id: "projects", label: "Projetos", icon: FolderKanban },
  { id: "library", label: "Biblioteca", icon: Clapperboard },
  { id: "agenda", label: "Agenda", icon: CalendarClock },
  { id: "settings", label: "Configurações", icon: Settings },
];

export default function App() {
  const [section, setSection] = useState<AppSection>("projects");
  const [boot, setBoot] = useState<BootstrapInfo | null>(null);
  const [splashDone, setSplashDone] = useState(false);
  const [splashPct, setSplashPct] = useState(25);
  const [splashMsg, setSplashMsg] = useState("Inicializando banco de dados...");
  const [devBypass, setDevBypass] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ detail: ProjectDetail; clipId?: string } | null>(null);
  const [projectsKey, setProjectsKey] = useState(0);

  const loadBoot = useCallback(async (quick = false) => {
    setErr(null);
    if (!quick) {
      setSplashPct(35);
      setSplashMsg("Verificando sessão Dash Dynamics...");
    }
    try {
      const waitMin = quick ? Promise.resolve() : new Promise((r) => window.setTimeout(r, 900));
      const [info] = await Promise.all([appBootstrap(), waitMin]);
      setBoot(info);
      setSplashPct(100);
      setSplashMsg("Dash Clipper pronto.");
      if (info.session || devBypass) {
        setSplashDone(true);
      }
    } catch (e) {
      setErr(String(e));
    }
  }, [devBypass]);

  useEffect(() => {
    void loadBoot(false);
  }, [loadBoot]);

  const hasAccess = Boolean(boot?.session || devBypass);

  return (
    <div className="dc-app">
      <TitleBar userEmail={boot?.session?.user.email ?? (devBypass ? "Modo Dev" : null)} />

      {!splashDone || !boot || !hasAccess ? (
        <SplashScreen
          pct={splashPct}
          status={splashMsg}
          error={err}
          authRequired={Boolean(boot && !boot.session && !devBypass)}
          launcherAvailable={Boolean(boot?.launcherExe)}
          onOpenLauncher={() => void openLauncher()}
          onRetrySession={() => void loadBoot(true)}
          onContinueDev={
            import.meta.env.DEV
              ? () => {
                  setDevBypass(true);
                  setSplashDone(true);
                }
              : undefined
          }
        />
      ) : (
        <>
        {editing && (
          <Editor
            detail={editing.detail}
            clipId={editing.clipId}
            onClose={() => {
              setEditing(null);
              setProjectsKey((k) => k + 1);
            }}
          />
        )}
        {/* a lista continua montada (escondida) para voltar do editor no mesmo lugar */}
        <div className="dc-body" style={editing ? { display: "none" } : undefined}>
          <aside className="dc-rail">
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {NAV.map((item) => {
                const Icon = item.icon;
                const active = section === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`dc-btn ${active ? "primary" : "ghost"}`}
                    style={{ justifyContent: "flex-start" }}
                    onClick={() => setSection(item.id)}
                  >
                    <Icon size={15} /> {item.label}
                  </button>
                );
              })}
            </div>

            <div className="dc-card" style={{ padding: 10, background: "var(--surface-2)", display: "flex", flexDirection: "column", gap: 5 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, fontWeight: 700 }}>
                <ShieldCheck size={13} color="#22c55e" />
                <span>{boot.session ? boot.session.user.name : "Sessão Dev"}</span>
              </div>
              <div style={{ fontSize: 10, color: "var(--text-faint)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {boot.session ? boot.session.user.plan : "Desenvolvimento local"}
              </div>
            </div>
          </aside>

          <main className="dc-main">
            {section === "projects" && (
              <ProjectsView refreshKey={projectsKey} onOpenEditor={(detail, clipId) => setEditing({ detail, clipId })} />
            )}
            {section === "library" && <LibraryView />}
            {section === "agenda" && <SchedulerShell />}
            {section === "settings" && (
              <SystemSettings
                settings={boot.settings}
                nvencAvailable={boot.nvencAvailable}
                totalRamGb={boot.totalRamGb}
                onSettingsSaved={(next) => setBoot((prev) => (prev ? { ...prev, settings: next } : prev))}
              />
            )}
          </main>
        </div>
        </>
      )}
    </div>
  );
}
