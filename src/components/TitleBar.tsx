import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Copy, Minus, Square, X } from "lucide-react";

export function TitleBar({ userEmail }: { userEmail?: string | null }) {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const win = getCurrentWindow();
    void win.isMaximized().then(setMaximized).catch(() => {});
    const unlistenP = win.onResized(() => {
      void win.isMaximized().then(setMaximized).catch(() => {});
    });
    return () => {
      void unlistenP.then((u) => u());
    };
  }, []);

  return (
    <header className="dc-titlebar" data-tauri-drag-region>
      <div className="dc-brand" data-tauri-drag-region>
        <span className="dc-brand-mark">DC</span>
        <span>Dash Clipper</span>
        <span style={{ fontSize: 11, fontWeight: 500, color: "var(--text-faint)" }}>
          Dash Dynamics
        </span>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        {userEmail && (
          <span style={{ fontSize: 11, color: "var(--text-faint)" }}>{userEmail}</span>
        )}
        <div className="dc-win-btns">
          <button
            type="button"
            className="dc-win-btn"
            title="Minimizar"
            onClick={() => void getCurrentWindow().minimize()}
          >
            <Minus size={14} />
          </button>
          <button
            type="button"
            className="dc-win-btn"
            title={maximized ? "Restaurar" : "Maximizar"}
            onClick={() => void getCurrentWindow().toggleMaximize()}
          >
            {maximized ? <Copy size={12} /> : <Square size={12} />}
          </button>
          <button
            type="button"
            className="dc-win-btn close"
            title="Fechar"
            onClick={() => void getCurrentWindow().close()}
          >
            <X size={14} />
          </button>
        </div>
      </div>
    </header>
  );
}
