export type TransitionCategory = "Basicas" | "Movimento" | "Zoom" | "Geometricas";

export interface TransitionDef {
  id: string;
  label: string;
  category: TransitionCategory;
  defaultDur: number;
  maxDur: number;
  accent: string;
  desc: string;
}

export const TRANSITION_CATEGORIES: Array<{ id: TransitionCategory | "Todas"; label: string }> = [
  { id: "Todas", label: "Todas" },
  { id: "Basicas", label: "Básicas & Fade" },
  { id: "Movimento", label: "Movimento & Whip" },
  { id: "Zoom", label: "Zoom & Blur" },
  { id: "Geometricas", label: "Geométricas & Criativas" },
];

export const TRANSITIONS_CATALOG: TransitionDef[] = [
  { id: "fade", label: "Dissolver Suave", category: "Basicas", defaultDur: 0.45, maxDur: 2.0, accent: "#60a5fa", desc: "Crossfade clássico entre dois clipes." },
  { id: "fadeblack", label: "Fade Preto", category: "Basicas", defaultDur: 0.50, maxDur: 2.0, accent: "#94a3b8", desc: "Passagem escurecendo para o preto." },
  { id: "fadewhite", label: "Flash Branco", category: "Basicas", defaultDur: 0.40, maxDur: 1.5, accent: "#f8fafc", desc: "Clarão rápido estilo vlog/impacto." },
  { id: "fadegrays", label: "Cinza / P&B", category: "Basicas", defaultDur: 0.50, maxDur: 1.8, accent: "#cbd5e1", desc: "Dessatura antes de revelar o próximo clipe." },
  { id: "dissolve", label: "Dissolver Granulado", category: "Basicas", defaultDur: 0.55, maxDur: 2.0, accent: "#a78bfa", desc: "Mistura pontilhada estilo película." },

  { id: "smoothleft", label: "Empurrar Suave ←", category: "Movimento", defaultDur: 0.45, maxDur: 1.4, accent: "#38bdf8", desc: "Deslizamento suave para a esquerda." },
  { id: "smoothright", label: "Empurrar Suave →", category: "Movimento", defaultDur: 0.45, maxDur: 1.4, accent: "#38bdf8", desc: "Deslizamento suave para a direita." },
  { id: "smoothup", label: "Empurrar Cima ↑", category: "Movimento", defaultDur: 0.45, maxDur: 1.4, accent: "#38bdf8", desc: "Transição fluida subindo o quadro." },
  { id: "smoothdown", label: "Empurrar Baixo ↓", category: "Movimento", defaultDur: 0.45, maxDur: 1.4, accent: "#38bdf8", desc: "Transição fluida descendo o quadro." },
  { id: "slideleft", label: "Slide Esquerda", category: "Movimento", defaultDur: 0.40, maxDur: 1.2, accent: "#f59e0b", desc: "Entrada em trilho da direita para esquerda." },
  { id: "slideright", label: "Slide Direita", category: "Movimento", defaultDur: 0.40, maxDur: 1.2, accent: "#f59e0b", desc: "Entrada em trilho da esquerda para direita." },
  { id: "wipeleft", label: "Cortina Esquerda", category: "Movimento", defaultDur: 0.40, maxDur: 1.4, accent: "#fb923c", desc: "Revelação em cortina lateral." },
  { id: "wiperight", label: "Cortina Direita", category: "Movimento", defaultDur: 0.40, maxDur: 1.4, accent: "#fb923c", desc: "Revelação em cortina para a direita." },
  { id: "coverleft", label: "Cobrir ←", category: "Movimento", defaultDur: 0.40, maxDur: 1.2, accent: "#34d399", desc: "Novo clipe desliza cobrindo o anterior." },
  { id: "coverup", label: "Cobrir ↑", category: "Movimento", defaultDur: 0.40, maxDur: 1.2, accent: "#34d399", desc: "Novo clipe sobe cobrindo o anterior." },
  { id: "revealright", label: "Revelar →", category: "Movimento", defaultDur: 0.40, maxDur: 1.2, accent: "#2dd4bf", desc: "Clipe antigo sai revelando o novo." },
  { id: "hlwind", label: "Vento Rápido ←", category: "Movimento", defaultDur: 0.35, maxDur: 1.0, accent: "#22d3ee", desc: "Arrasto estilizado com velocidade horizontal." },
  { id: "hrwind", label: "Vento Rápido →", category: "Movimento", defaultDur: 0.35, maxDur: 1.0, accent: "#22d3ee", desc: "Arrasto estilizado para a direita." },

  { id: "zoomin", label: "Zoom In Rápido", category: "Zoom", defaultDur: 0.40, maxDur: 1.2, accent: "#f43f5e", desc: "Aproxima o quadro antigo revelando o novo." },
  { id: "hblur", label: "Desfoque Whip", category: "Zoom", defaultDur: 0.40, maxDur: 1.2, accent: "#ec4899", desc: "Transição com borrado horizontal rápido." },
  { id: "squeezeh", label: "Comprimir Horizontal", category: "Zoom", defaultDur: 0.40, maxDur: 1.1, accent: "#fb7185", desc: "Espreme horizontalmente na passagem." },
  { id: "squeezev", label: "Comprimir Vertical", category: "Zoom", defaultDur: 0.40, maxDur: 1.1, accent: "#fb7185", desc: "Espreme verticalmente na passagem." },

  { id: "circleopen", label: "Íris Abre", category: "Geometricas", defaultDur: 0.50, maxDur: 1.5, accent: "#eab308", desc: "Abertura circular a partir do centro." },
  { id: "circleclose", label: "Íris Fecha", category: "Geometricas", defaultDur: 0.50, maxDur: 1.5, accent: "#eab308", desc: "Fechamento em círculo para o novo clipe." },
  { id: "radial", label: "Varredura Radial", category: "Geometricas", defaultDur: 0.50, maxDur: 1.5, accent: "#a855f7", desc: "Giro de relógio revelando o próximo plano." },
  { id: "pixelize", label: "Pixelizar / Glitch", category: "Geometricas", defaultDur: 0.40, maxDur: 1.2, accent: "#4ade80", desc: "Mosaico digital na virada de cena." },
  { id: "diagtl", label: "Diagonal ↘", category: "Geometricas", defaultDur: 0.45, maxDur: 1.3, accent: "#818cf8", desc: "Corte angular do canto superior esquerdo." },
  { id: "diagbr", label: "Diagonal ↖", category: "Geometricas", defaultDur: 0.45, maxDur: 1.3, accent: "#818cf8", desc: "Corte angular do canto inferior direito." },
  { id: "horzopen", label: "Persiana Horizontal", category: "Geometricas", defaultDur: 0.45, maxDur: 1.3, accent: "#c084fc", desc: "Abre do centro para as laterais." },
  { id: "vertopen", label: "Persiana Vertical", category: "Geometricas", defaultDur: 0.45, maxDur: 1.3, accent: "#c084fc", desc: "Abre do centro para cima e baixo." },
  { id: "hlslice", label: "Fatiado Lateral", category: "Geometricas", defaultDur: 0.45, maxDur: 1.2, accent: "#f472b6", desc: "Fatias escalonadas em movimento." },
];

export function findTransitionDef(kind?: string | null): TransitionDef | undefined {
  if (!kind) return undefined;
  return TRANSITIONS_CATALOG.find((t) => t.id === kind);
}

export function computeTransitionMaxDur(prevDur: number, nextDur: number, kind?: string | null): number {
  const defMax = findTransitionDef(kind)?.maxDur ?? 2.0;
  const pairLimit = Math.max(0.15, Math.min(prevDur, nextDur) * 0.45);
  return Math.max(0.15, Math.min(defMax, Number(pairLimit.toFixed(2))));
}
