import { ExternalLink, RefreshCw, ShieldAlert } from "lucide-react";

interface Props {
  pct: number;
  status: string;
  authRequired?: boolean;
  launcherAvailable?: boolean;
  error?: string | null;
  onOpenLauncher?: () => void;
  onRetrySession?: () => void;
  onContinueDev?: () => void;
}

export function SplashScreen({
  pct,
  status,
  authRequired = false,
  launcherAvailable = false,
  error = null,
  onOpenLauncher,
  onRetrySession,
  onContinueDev,
}: Props) {
  return (
    <div className="dc-splash">
      <div className="dc-splash-emblem">DC</div>
      <div style={{ textAlign: "center" }}>
        <h1 style={{ margin: 0, fontSize: 28, fontWeight: 900, letterSpacing: "-0.02em" }}>
          Dash Clipper
        </h1>
        <div style={{ fontSize: 12, color: "var(--text-faint)", marginTop: 4 }}>
          Dash Dynamics Studio · v0.2
        </div>
      </div>

      {!authRequired && !error && (
        <>
          <div className="dc-splash-bar">
            <div className="dc-splash-fill" style={{ width: `${Math.max(8, pct)}%` }} />
          </div>
          <div style={{ fontSize: 12, color: "var(--text-muted)" }}>{status}</div>
        </>
      )}

      {error && (
        <div className="dc-card" style={{ maxWidth: 440, padding: 18, borderColor: "rgba(239,68,68,0.35)" }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: "#fca5a5", marginBottom: 6 }}>
            Falha ao iniciar o Dash Clipper
          </div>
          <div style={{ fontSize: 12, color: "var(--text-muted)" }}>{error}</div>
        </div>
      )}

      {authRequired && (
        <div
          className="dc-card"
          style={{
            maxWidth: 440,
            width: "100%",
            padding: 20,
            display: "flex",
            flexDirection: "column",
            gap: 12,
            borderColor: "rgba(99, 102, 241, 0.35)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <ShieldAlert size={18} color="#a5b4fc" />
            <strong style={{ fontSize: 14 }}>Sessão do Dash Dynamics necessária</strong>
          </div>
          <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)", lineHeight: 1.55 }}>
            O acesso ao Dash Clipper é liberado após o login no Launcher <strong>Dash Dynamics</strong>.
          </p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {launcherAvailable && onOpenLauncher && (
              <button type="button" className="dc-btn primary" onClick={onOpenLauncher}>
                <ExternalLink size={14} /> Abrir Dash Dynamics
              </button>
            )}
            {onRetrySession && (
              <button type="button" className="dc-btn" onClick={onRetrySession}>
                <RefreshCw size={14} /> Já fiz login, verificar
              </button>
            )}
            {onContinueDev && (
              <button type="button" className="dc-btn ghost sm" onClick={onContinueDev}>
                Entrar em modo Dev
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
