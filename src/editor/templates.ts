import type { CaptionStyle } from "./timelineTypes";

export type CaptionTemplate = Pick<
  CaptionStyle,
  | "fontName"
  | "fontSize"
  | "primaryColor"
  | "highlightColor"
  | "uppercase"
  | "wordsPerLine"
  | "outlineWidth"
  | "outlineColor"
  | "outlineAlpha"
  | "borderStyle"
  | "shadow"
  | "bold"
> & { id: string; name: string };

/** Espelha src-tauri/sidecar/clip_templates.json (o motor lê o arquivo original). */
export const CAPTION_TEMPLATES: CaptionTemplate[] = [
  { id: "viral", name: "Viral Amarelo", fontName: "Arial Black", fontSize: 84, primaryColor: "#FFFFFF", highlightColor: "#FFE600", uppercase: true, wordsPerLine: 3, outlineWidth: 6, outlineColor: "#000000", shadow: 2, borderStyle: 1 },
  { id: "minimal", name: "Minimalista Clean", fontName: "Segoe UI Semibold", fontSize: 64, primaryColor: "#FFFFFF", highlightColor: "#FFFFFF", uppercase: false, wordsPerLine: 4, outlineWidth: 2, outlineColor: "#000000", shadow: 3, borderStyle: 1 },
  { id: "podcast", name: "Podcast Azul", fontName: "Segoe UI Bold", fontSize: 58, primaryColor: "#FFFFFF", highlightColor: "#4FC3F7", uppercase: false, wordsPerLine: 4, outlineWidth: 10, outlineColor: "#000000", shadow: 0, borderStyle: 3 },
  { id: "gamer", name: "Gamer Neon", fontName: "Impact", fontSize: 90, primaryColor: "#00F0FF", highlightColor: "#FF2BD6", uppercase: true, wordsPerLine: 3, outlineWidth: 5, outlineColor: "#0A0A2A", shadow: 0, borderStyle: 1 },
  { id: "noticia_branco", name: "Notícia (caixa branca)", fontName: "Arial", fontSize: 56, primaryColor: "#111111", highlightColor: "#D00000", uppercase: false, wordsPerLine: 4, outlineWidth: 16, outlineColor: "#FFFFFF", shadow: 0, borderStyle: 3, bold: true },
  { id: "noticia_tarja", name: "Notícia (tarja azul)", fontName: "Arial", fontSize: 58, primaryColor: "#FFFFFF", highlightColor: "#FFD400", uppercase: true, wordsPerLine: 5, outlineWidth: 0, outlineColor: "#000000", shadow: 0, borderStyle: 1, bold: true },
  { id: "noticia_perfil", name: "Notícia (página)", fontName: "Arial", fontSize: 56, primaryColor: "#111111", highlightColor: "#C00000", uppercase: false, wordsPerLine: 4, outlineWidth: 16, outlineColor: "#FFFFFF", shadow: 0, borderStyle: 3, bold: true },
  { id: "meme_classico", name: "Meme Clássico", fontName: "Impact", fontSize: 96, primaryColor: "#FFFFFF", highlightColor: "#FFFFFF", uppercase: true, wordsPerLine: 3, outlineWidth: 8, outlineColor: "#000000", shadow: 0, borderStyle: 1, bold: false },
  { id: "meme_barra", name: "Meme (barra branca)", fontName: "Arial", fontSize: 58, primaryColor: "#000000", highlightColor: "#000000", uppercase: false, wordsPerLine: 5, outlineWidth: 0, outlineColor: "#FFFFFF", shadow: 0, borderStyle: 1, bold: true },
  { id: "hormozi", name: "Destaque Verde", fontName: "Arial Black", fontSize: 78, primaryColor: "#FFFFFF", highlightColor: "#00E05A", uppercase: true, wordsPerLine: 2, outlineWidth: 7, outlineColor: "#000000", shadow: 3, borderStyle: 1, bold: true },
  { id: "caixa_preta", name: "Caixa Preta Translúcida", fontName: "Segoe UI Semibold", fontSize: 60, primaryColor: "#FFFFFF", highlightColor: "#FFE600", uppercase: false, wordsPerLine: 4, outlineWidth: 12, outlineColor: "#000000", outlineAlpha: "55", shadow: 0, borderStyle: 3, bold: true },
  { id: "comic", name: "Quadrinho", fontName: "Comic Sans MS", fontSize: 80, primaryColor: "#FFE600", highlightColor: "#FFFFFF", uppercase: true, wordsPerLine: 3, outlineWidth: 6, outlineColor: "#1B1BFF", shadow: 2, borderStyle: 1, bold: true },
  { id: "gameplay_blur", name: "Gameplay (fundo desfocado)", fontName: "Arial Black", fontSize: 76, primaryColor: "#FFFFFF", highlightColor: "#FFE600", uppercase: true, wordsPerLine: 3, outlineWidth: 7, outlineColor: "#000000", shadow: 2, borderStyle: 1, bold: true },
];

export const CAPTION_EFFECTS = [
  { id: "highlight", label: "Destaque por palavra" },
  { id: "bounce", label: "Pulo rítmico" },
  { id: "pop", label: "Zoom de impacto" },
  { id: "fade", label: "Entrada suave" },
  { id: "typewriter", label: "Aparecer por palavra" },
  { id: "blink", label: "Piscar destaque" },
  { id: "none", label: "Texto estático" },
] as const;

export const CAPTION_FONTS = [
  "Arial Black",
  "Arial",
  "Impact",
  "Segoe UI",
  "Segoe UI Semibold",
  "Segoe UI Bold",
  "Verdana",
  "Bahnschrift",
  "Comic Sans MS",
  "Tahoma",
  "Trebuchet MS",
  "Consolas",
];
