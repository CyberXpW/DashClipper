export type TrackKind = "video" | "text" | "audio";

export interface Track {
  id: string;
  name: string;
  kind: TrackKind;
  mute: boolean;
  locked: boolean;
  gain: number;
}

export interface TransitionOut {
  kind: string;
  dur: number;
}

export type TimelineItemType = "video" | "image" | "audio" | "text" | "scene";

export type TrackMotionStyle = "default" | "tag" | "arrow" | "pulse";

export interface ItemTrackBinding {
  trackId: string;
  dx: number; // deslocamento horizontal em fração da largura
  dy: number; // deslocamento vertical em fração da altura
  mincut?: number;
  beta?: number;
  style?: TrackMotionStyle;
}

export interface TimelineItem {
  id: string;
  trackId: string;
  type: TimelineItemType;
  name: string;
  src?: string;
  at: number;
  dur: number;
  srcStart: number;
  maxDur?: number;
  layout?: "auto" | "crop" | "blur" | "fit";
  x?: number; // % deslocamento a partir do centro (-100..100)
  y?: number; // % deslocamento a partir do centro (-100..100)
  scale?: number; // fator multiplicador (1.0 = padrão)
  zoom?: number;
  cropX?: number;
  gain?: number;
  fi?: number; // fade in em segundos
  fo?: number; // fade out em segundos
  mute?: boolean;
  text?: string;
  fontSize?: number;
  color?: string;
  transitionOut?: TransitionOut | null;
  pack?: string;
  sceneId?: string;
  sceneParams?: Record<string, unknown>;
  // tracking estilo After Effects
  reframe?: boolean; // enquadrar a câmera na área rastreada
  reframeTrackId?: string;
  reframeSmooth?: number; // 0.15..1.0 (vira mincut do OneEuro)
  reframeDeadzone?: number; // 0..0.18
  track?: ItemTrackBinding | null; // prender o item a um ponto rastreado
  trackStyle?: TrackMotionStyle;
  accentColor?: string;
}

export type CaptionEffect = "highlight" | "bounce" | "pop" | "fade" | "typewriter" | "blink" | "none";

export interface CaptionStyle {
  enabled: boolean;
  templateId: string;
  effect: CaptionEffect;
  fontName: string;
  fontSize: number;
  primaryColor: string;
  highlightColor: string;
  uppercase: boolean;
  wordsPerLine: number;
  y: number; // 0..1 posição vertical no quadro
  outlineWidth?: number;
  outlineColor?: string;
  outlineAlpha?: string; // transparência ASS em hex (00 = opaco, FF = invisível)
  borderStyle?: number; // 1 = contorno, 3 = caixa
  shadow?: number;
  bold?: boolean;
}

export interface MixerSlot {
  id: string;
  plugin: string;
  on: boolean;
  params: Record<string, number>;
}

export interface MixerChannel {
  vol: number; // 0..1.3 (0.8 = 0 dB no mixgraph)
  pan: number; // -100..100
  mute: boolean;
  eq: { lo: number; mid: number; hi: number; midF: number };
  slots: MixerSlot[];
}

export interface MixerState {
  targetLufs: number;
  channels: Record<string, MixerChannel>; // "master" ou id da trilha
}

export interface TimelineDoc {
  tracks: Track[];
  items: TimelineItem[];
  captionStyle: CaptionStyle;
  mixer?: MixerState;
}

export interface WordToken {
  w: string;
  s: number;
  e: number;
}

export interface TimelinePayload {
  projectId: string;
  scope: string;
  doc: TimelineDoc;
  transcripts: Record<string, WordToken[]>;
}

export interface RenderOut {
  outPath: string;
  preview: boolean;
  renderer: string;
}

export interface RenderProgressEvent {
  projectId: string;
  scope: string;
  preview: boolean;
  pct: number;
  note: string;
}
