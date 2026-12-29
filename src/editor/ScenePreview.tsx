import { convertFileSrc } from "@tauri-apps/api/core";
import type { CSSProperties } from "react";
import type { MediaItem, MotionPack, MotionPalette, MotionScene } from "../types";

const IMG_RE = /\.(png|jpe?g|webp|gif|bmp)$/i;

function paletteOf(pack: MotionPack, idx: number): MotionPalette {
  const pals = pack.kit?.palettes;
  if (Array.isArray(pals) && pals.length) return pals[Math.max(0, Math.min(pals.length - 1, idx || 0))];
  return pack.kit?.palette ?? { bg: ["#162E54", "#0F223F"], accent: ["#F2A93B", "#4F8EF7"], text: "#FFFFFF", shadow: "#0A1222" };
}

function hexA(hex: string, alpha: number): string {
  const h = String(hex || "#FFFFFF").replace("#", "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  const n = parseInt(full, 16);
  if (!Number.isFinite(n)) return `rgba(255,255,255,${alpha})`;
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

export function sceneDefaultTitle(scene: MotionScene): string {
  const tl = scene.layers.find((l) => l.t === "title");
  return typeof tl?.text === "string" && tl.text.trim() ? tl.text : scene.name.toUpperCase();
}

/** Prévia ao vivo da cena em HTML/CSS (o arquivo final é gerado por motion.py). */
export function SceneCss({ pack, scene, params, media, animate = true }: {
  pack: MotionPack;
  scene: MotionScene;
  params?: Record<string, unknown>;
  media?: MediaItem[];
  animate?: boolean;
}) {
  const pal = paletteOf(pack, Number(params?.palette ?? 0));
  const rawSlots = Array.isArray(params?.slots) ? (params?.slots as unknown[]) : [];
  const layers = scene.layers || [];
  const bgLayer = layers.find((l) => l.t === "bg") || { pattern: "halftone", pieces: 2 };
  const cards = layers.filter((l) => l.t === "card");
  const titles = layers.filter((l) => l.t === "title");
  const pieces = Math.max(0, Math.min(4, Number((bgLayer as { pieces?: number }).pieces || 0)));
  const split = cards.length > 1;
  const root: CSSProperties = {
    position: "absolute", inset: 0, overflow: "hidden", containerType: "size",
    background: pal.bg?.[0] ?? "#162E54", color: pal.text ?? "#fff",
  };

  const slotPath = (slot: number): string | null => {
    const sl = rawSlots[slot] as { mediaId?: string; libId?: string; localPath?: string } | string | undefined;
    if (!sl) return null;
    if (typeof sl === "string") return media?.find((m) => m.id === sl)?.path ?? null;
    if (sl.localPath) return sl.localPath;
    if (sl.mediaId) return media?.find((m) => m.id === sl.mediaId)?.path ?? null;
    return null;
  };

  return (
    <div style={root}>
      {(bgLayer as { pattern?: string }).pattern !== "none" && (
        <div
          style={{
            position: "absolute", inset: "-10%",
            backgroundImage: `radial-gradient(${hexA(pal.text ?? "#FFFFFF", 0.14)} 1.5px, transparent 1.8px)`,
            backgroundSize: "5% 3%",
            animation: animate ? "edSceneDrift 7s linear infinite" : undefined,
          }}
        />
      )}
      {Array.from({ length: pieces }).map((_, i) => (
        <div key={i} style={{
          position: "absolute", left: `${8 + i * 22}%`, top: `${14 + (i * 24) % 70}%`,
          width: "30%", height: "11%", background: hexA(pal.accent?.[1] ?? pal.accent?.[0] ?? "#4F8EF7", 0.55),
          transform: `rotate(${i % 2 ? -8 : 7}deg)`, borderRadius: 3,
          animation: animate ? "edSceneSlide 5s ease-in-out infinite alternate" : undefined,
        }} />
      ))}
      {cards.map((cl, ci) => {
        const slot = Number(cl.slot ?? 0);
        const path = slotPath(slot);
        const w = Number(!split ? cl.w ?? 0.68 : cl.w ?? 0.4) * 100;
        const h = Number(!split ? cl.h ?? 0.44 : cl.h ?? 0.5) * 100;
        const x = Number(cl.x ?? 0.5) * 100;
        const y = Number(cl.y ?? 0.43) * 100;
        const rot = Number(cl.rot ?? 0);
        const ox = Number(Array.isArray(cl.offset) ? cl.offset[0] : 16);
        const oy = Number(Array.isArray(cl.offset) ? cl.offset[1] : 18);
        return (
          <div key={ci} style={{
            position: "absolute", left: `${x - w / 2}%`, top: `${y - h / 2}%`, width: `${w}%`, height: `${h}%`,
            transform: `rotate(${rot}deg)`,
            background: pal.bg?.[1] ?? "#0F223F",
            border: `0.55em solid #fff`, borderColor: "#fff",
            boxShadow: `${Math.max(3, ox * 0.35)}px ${Math.max(3, oy * 0.35)}px 0 ${pal.accent?.[0] ?? "#F2A93B"}`,
            borderRadius: 4, overflow: "hidden", boxSizing: "border-box",
            animation: animate ? `edScenePop 0.45s cubic-bezier(.2,1.3,.4,1) both` : undefined,
            animationDelay: `${ci * 0.08}s`,
          }}>
            {path ? (
              IMG_RE.test(path) ? (
                <img src={convertFileSrc(path)} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} draggable={false} />
              ) : (
                <video src={convertFileSrc(path)} muted loop autoPlay playsInline style={{ width: "100%", height: "100%", objectFit: "cover" }} />
              )
            ) : (
              <div style={{
                width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center",
                fontSize: "0.8em", fontWeight: 700, letterSpacing: 1,
                background: `repeating-linear-gradient(135deg, ${pal.bg?.[1] ?? "#0F223F"} 0 12px, ${hexA(pal.accent?.[0] ?? "#F2A93B", 0.22)} 12px 22px)`,
                color: hexA(pal.text ?? "#FFFFFF", 0.8),
              }}>
                SLOT {slot + 1}
              </div>
            )}
          </div>
        );
      })}
      {titles.map((tl, ti) => {
        const override = ti === 0 && typeof params?.title === "string" && params.title.trim() ? params.title : null;
        const txt = String(override ?? tl.text ?? "TÍTULO").trim();
        if (!txt) return null;
        const tx = Number(tl.x ?? 0.5) * 100;
        const ty = Number(tl.y ?? 0.78) * 100;
        const rot = Number(tl.rot ?? 0);
        const style = String(tl.style ?? "strip");
        const strip = style === "strip" || style === "box";
        return (
          <div key={`t${ti}`} style={{
            position: "absolute", left: `${tx}%`, top: `${ty}%`,
            transform: `translate(-50%, -50%) rotate(${rot}deg)`,
            fontFamily: "'Arial Black', Impact, sans-serif", fontWeight: 900,
            fontSize: `${Number(tl.size ?? 0.054) * 100}cqw`,
            lineHeight: 1.05, whiteSpace: "nowrap", color: pal.text ?? "#fff",
            textShadow: `0.06em 0.07em 0 ${pal.shadow ?? "#0A1222"}`,
            background: strip ? pal.accent?.[0] ?? "#F2A93B" : undefined,
            padding: strip ? "0.12em 0.38em" : undefined,
            boxShadow: strip ? `0.08em 0.08em 0 ${pal.shadow ?? "#0A1222"}` : undefined,
            animation: animate ? "edSceneTitle 0.5s ease both" : undefined,
          }}>{txt}</div>
        );
      })}
    </div>
  );
}
