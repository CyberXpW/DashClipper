import type { LibItem } from "../types";
import type { WordToken } from "./timelineTypes";

/** Planejador do Auto-Montar M3: escolhe B-roll da biblioteca para cada trecho da narração. */

export type W = WordToken;
export type Syn = Record<string, string[]>;

export type Opts = {
  minShot: number;
  maxShot: number;
  pauseSplit: number;
  hysteresis: number;
  repeatPenalty: number;
  ratingBoost: number;
  defaultImageDur: number;
  ignoreTokens?: string[];
};

export const DEFAULTS: Opts = {
  minShot: 1.8,
  maxShot: 6.5,
  pauseSplit: 0.45,
  hysteresis: 0.35,
  repeatPenalty: 0.55,
  ratingBoost: 0.08,
  defaultImageDur: 4.0,
};

export type PoolClip = {
  id: string;
  kind: "video" | "image";
  dur: number;
  name: string;
  tags: string[];
  autoTags: string[];
  folderTags: string[];
  rating?: number;
  uses?: number;
  path?: string;
  libItem?: LibItem;
};

export type PlanShot = {
  id: string;
  start: number;
  end: number;
  clipId: string;
  srcStart: number;
  srcEnd: number;
  score: number;
  reason: string;
  matchedTokens: string[];
  locked?: boolean;
};

export type Beat = {
  start: number;
  end: number;
  tokens: string[];
  stems: string[];
  words: W[];
};

export const STOPWORDS_PT = new Set([
  "a", "as", "o", "os", "um", "uma", "uns", "umas",
  "de", "do", "da", "dos", "das", "no", "na", "nos", "nas",
  "em", "por", "para", "pra", "pro", "com", "sem", "sob", "sobre",
  "e", "ou", "mas", "porem", "contudo", "entao", "logo", "pois", "porque", "que", "se",
  "eu", "tu", "ele", "ela", "nos", "vos", "eles", "elas", "voces", "voce",
  "meu", "minha", "meus", "minhas", "seu", "sua", "seus", "suas", "nosso", "nossa",
  "este", "esta", "estes", "estas", "esse", "essa", "esses", "essas", "aquele", "aquela",
  "isto", "isso", "aquilo", "aqui", "ali", "la", "ai", "onde", "quando", "como", "quanto",
  "muito", "muita", "muitos", "muitas", "pouco", "pouca", "mais", "menos", "bem", "mal",
  "sim", "nao", "ja", "ainda", "sempre", "nunca", "tambem", "so", "apenas", "ate",
  "ser", "estar", "ter", "haver", "fazer", "ir", "vir", "ver", "dar", "poder", "querer",
  "foi", "era", "sao", "esta", "estao", "tem", "tinha", "vai", "vao", "pode", "fala",
  "todo", "toda", "todos", "todas", "cada", "outro", "outra", "outros", "outras", "mesmo",
  "coisa", "coisas", "forma", "jeito", "tipo", "vez", "vezes", "dia", "dias", "ano", "anos",
]);

export const DEFAULT_SYNONYMS: Syn = {
  carro: ["veiculo", "automovel", "transito", "estrada", "dirigir", "dirigindo", "pista", "car", "carros", "andando de carro"],
  graficos: ["grafico", "sombras", "sombra", "iluminacao", "brilho", "cores", "cor", "colorido", "colorida", "textura", "render", "fps", "resolucao", "contraste", "nitidez", "shader", "visual"],
  iluminacao: ["luz", "luzes", "brilho", "neon", "colorido", "colorida", "cores", "sombra", "sombras", "graficos", "claro", "escuro", "light"],
  colorido: ["colorida", "cores", "cor", "neon", "vibrante", "iluminacao", "brilho", "arco iris", "saturacao"],
  dinheiro: ["grana", "moeda", "nota", "banco", "riqueza", "lucro", "financeiro", "pagamento", "preco", "valor", "money", "dolar", "real"],
  cidade: ["urbano", "predio", "rua", "avenida", "metropole", "centro", "transito", "city", "predios"],
  natureza: ["floresta", "arvore", "mata", "verde", "montanha", "rio", "mar", "ceu", "praia", "sol", "chuva", "nature"],
  tecnologia: ["computador", "pc", "codigo", "tela", "digital", "sistema", "ia", "robo", "celular", "app", "software", "internet", "tech"],
  jogos: ["jogo", "game", "gamer", "gameplay", "controle", "console", "personagem", "fase", "missao", "nivel", "play"],
  pessoa: ["gente", "rosto", "olho", "mao", "equipe", "grupo", "multidao", "personagem", "protagonista", "apresentador", "humano", "person"],
  personagem: ["pessoa", "protagonista", "heroi", "vilao", "avatar", "boneco", "rosto", "fala", "reacao", "character"],
  trabalho: ["escritorio", "reuniao", "projeto", "negocio", "empresa", "work", "estudo", "mesa"],
  explosao: ["fogo", "fumaca", "impacto", "destruicao", "chama", "quebra", "batida", "fire"],
  alerta: ["aviso", "perigo", "atencao", "erro", "problema", "crise", "cuidado", "urgente", "bug"],
  sucesso: ["vitoria", "trofeu", "meta", "crescimento", "grafico", "subindo", "recorde", "campeao", "win"],
  musica: ["som", "audio", "batida", "ritmo", "cancao", "fone", "microfone", "cantando", "music"],
  casa: ["quarto", "sala", "cozinha", "janela", "porta", "lar", "apartamento", "home"],
};

export function norm(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function tokenize(s: string): string[] {
  const n = norm(s);
  return n ? n.split(/\s+/).filter(Boolean) : [];
}

export function stem(word: string): string {
  let w = norm(word).replace(/\s+/g, "");
  if (w.length <= 3) return w;
  w = w
    .replace(/(amentos|imentos|acoes|icoes)$/, "")
    .replace(/(amento|imento|acao|icao|idade|mente)$/, "")
    .replace(/(ando|endo|indo|ado|ida|ados|idas|ido|idos)$/, (m) => (w.length - m.length >= 4 ? "" : m))
    .replace(/(adores|adoras|ador|adora)$/, (m) => (w.length - m.length >= 3 ? "" : m))
    .replace(/(eis|is|oes|aes|es|s)$/, (m) => (w.length - m.length >= 3 ? "" : m));
  if (w.length >= 5 && (w.endsWith("a") || w.endsWith("o") || w.endsWith("e"))) w = w.slice(0, -1);
  return w;
}

export function isContent(token: string, ignore?: Set<string>): boolean {
  const t = norm(token).replace(/\s+/g, "");
  if (t.length < 3) return false;
  if (/^\d+$/.test(t)) return false;
  if (STOPWORDS_PT.has(t)) return false;
  if (ignore && ignore.has(t)) return false;
  return true;
}

export function synGroups(syn: Syn = DEFAULT_SYNONYMS): Map<string, Set<string>> {
  const groups = new Map<string, Set<string>>();
  const addLink = (a: string, b: string) => {
    if (!a || !b || a === b) return;
    let set = groups.get(a);
    if (!set) {
      set = new Set<string>();
      groups.set(a, set);
    }
    set.add(b);
  };
  for (const [rawKey, list] of Object.entries(syn)) {
    const k = norm(rawKey).replace(/\s+/g, "");
    const ks = stem(k);
    const items = [k, ks, ...list.flatMap((x) => {
      const nx = norm(x).replace(/\s+/g, "");
      return nx ? [nx, stem(nx)] : [];
    })].filter(Boolean);
    for (const a of items) for (const b of items) addLink(a, b);
  }
  return groups;
}

export type IndexedClip = {
  clip: PoolClip;
  weights: Map<string, number>;
  sourceLabel: Map<string, string>;
};

export function indexClip(clip: PoolClip, syn: Syn = DEFAULT_SYNONYMS): IndexedClip {
  const weights = new Map<string, number>();
  const sourceLabel = new Map<string, string>();
  const groups = synGroups(syn);

  const addToken = (tok: string, weight: number, label: string) => {
    if (!tok || tok.length < 2) return;
    const prev = weights.get(tok) ?? 0;
    if (weight > prev) {
      weights.set(tok, weight);
      sourceLabel.set(tok, label);
    }
    const st = stem(tok);
    if (st && st !== tok) {
      const prevSt = weights.get(st) ?? 0;
      const stW = weight * 0.92;
      if (stW > prevSt) {
        weights.set(st, stW);
        sourceLabel.set(st, label);
      }
    }
  };

  for (const t of clip.tags || []) {
    const phrase = norm(t);
    const toks = tokenize(t);
    if (phrase && toks.length > 1) {
      addToken(phrase, 1.6, `tag manual "${t}"`);
      for (let i = 0; i < toks.length - 1; i++) addToken(`${toks[i]} ${toks[i + 1]}`, 1.45, `tag manual "${t}"`);
    }
    for (const tok of toks) addToken(tok, toks.length > 1 ? 1.35 : 1.6, `tag manual "${t}"`);
  }
  for (const t of [...(clip.autoTags || []), clip.name || ""]) {
    for (const tok of tokenize(t)) addToken(tok, 1.0, `nome/auto "${tok}"`);
  }
  for (const t of clip.folderTags || []) {
    for (const tok of tokenize(t)) addToken(tok, 0.7, `pasta "${t}"`);
  }
  const baseEntries = Array.from(weights.entries());
  for (const [tok, w] of baseEntries) {
    const syns = groups.get(tok);
    if (!syns) continue;
    for (const s of syns) {
      const sw = Math.min(w * 0.56, 0.56 * 1.6);
      const prev = weights.get(s) ?? 0;
      if (sw > prev) {
        weights.set(s, sw);
        sourceLabel.set(s, `sinonimo (${sourceLabel.get(tok) ?? tok})`);
      }
    }
  }
  return { clip, weights, sourceLabel };
}

export function libToPool(item: LibItem, defaultImageDur = DEFAULTS.defaultImageDur): PoolClip | null {
  if (item.missing) return null;
  if (item.kind !== "video" && item.kind !== "image") return null;
  const dur = item.kind === "image" ? defaultImageDur : item.dur && item.dur > 0.2 ? item.dur : 5.0;
  return {
    id: item.id,
    kind: item.kind,
    dur,
    name: item.name,
    tags: item.tags || [],
    autoTags: item.autoTags || [],
    folderTags: item.folderTags || [],
    rating: item.rating || 0,
    uses: item.uses || 0,
    path: item.path,
    libItem: item,
  };
}

export function makeBeats(words: W[], o: Partial<Opts> = {}): Beat[] {
  const opts = { ...DEFAULTS, ...o };
  const ignore = new Set((opts.ignoreTokens || []).map((t) => norm(t).replace(/\s+/g, "")));
  if (!words.length) return [];
  const sorted = [...words].sort((a, b) => a.s - b.s);
  const beats: Beat[] = [];
  let cur: W[] = [];

  const flush = (endOverride?: number) => {
    if (!cur.length) return;
    const start = cur[0].s;
    const end = endOverride ?? cur[cur.length - 1].e;
    const tokens: string[] = [];
    const stems: string[] = [];
    const contentSeq: string[] = [];
    for (const w of cur) {
      for (const tok of tokenize(w.w)) {
        if (isContent(tok, ignore)) {
          tokens.push(tok);
          stems.push(stem(tok));
          contentSeq.push(tok);
        }
      }
    }
    for (let i = 0; i < contentSeq.length - 1; i++) tokens.push(`${contentSeq[i]} ${contentSeq[i + 1]}`);
    beats.push({
      start,
      end: Math.max(end, start + 0.1),
      tokens: Array.from(new Set(tokens)),
      stems: Array.from(new Set(stems)),
      words: cur,
    });
    cur = [];
  };

  for (const w of sorted) {
    if (!cur.length) {
      cur.push(w);
      continue;
    }
    const prev = cur[cur.length - 1];
    const span = w.e - cur[0].s;
    const gap = w.s - prev.e;
    const endsSentence = /[.!?…]$/.test(prev.w.trim());
    const shouldSplit =
      span >= opts.maxShot ||
      (cur[cur.length - 1].e - cur[0].s >= opts.minShot && (gap >= opts.pauseSplit || endsSentence));
    if (shouldSplit) {
      const midGap = gap > 0 ? prev.e + Math.min(gap * 0.5, 0.25) : prev.e;
      flush(midGap);
      cur.push(w);
    } else {
      cur.push(w);
    }
  }
  flush();

  const merged: Beat[] = [];
  for (const b of beats) {
    const prev = merged[merged.length - 1];
    if (prev && (prev.end - prev.start < opts.minShot || (b.end - b.start < opts.minShot && merged.length > 0))) {
      if (b.end - b.start < opts.minShot) {
        prev.end = b.end;
        prev.tokens = Array.from(new Set([...prev.tokens, ...b.tokens]));
        prev.stems = Array.from(new Set([...prev.stems, ...b.stems]));
        prev.words = [...prev.words, ...b.words];
        continue;
      }
    }
    merged.push(b);
  }
  if (merged.length >= 2) {
    const last = merged[merged.length - 1];
    if (last.end - last.start < opts.minShot) {
      const prev = merged[merged.length - 2];
      prev.end = last.end;
      prev.tokens = Array.from(new Set([...prev.tokens, ...last.tokens]));
      prev.stems = Array.from(new Set([...prev.stems, ...last.stems]));
      prev.words = [...prev.words, ...last.words];
      merged.pop();
    }
  }
  return merged;
}

export function plan(
  words: W[],
  pool: PoolClip[],
  syn: Syn = DEFAULT_SYNONYMS,
  o: Partial<Opts> = {},
  lockedShots: PlanShot[] = [],
): PlanShot[] {
  const opts = { ...DEFAULTS, ...o };
  if (!words.length || !pool.length) return [...lockedShots];
  const indexed = pool.map((c) => indexClip(c, syn));
  const beats = makeBeats(words, opts);
  const usedCount = new Map<string, number>();
  for (const s of lockedShots) usedCount.set(s.clipId, (usedCount.get(s.clipId) ?? 0) + 1);
  const overlapsLocked = (start: number, end: number) =>
    lockedShots.find((s) => !(end <= s.start + 0.05 || start >= s.end - 0.05));

  const out: PlanShot[] = [...lockedShots.map((s) => ({ ...s, locked: true }))];
  let prevClipId: string | null = null;
  let prevScore = 0;

  for (let idx = 0; idx < beats.length; idx++) {
    const b = beats[idx];
    const hit = overlapsLocked(b.start, b.end);
    if (hit) {
      prevClipId = hit.clipId;
      prevScore = hit.score;
      continue;
    }
    const dur = Math.max(opts.minShot, b.end - b.start);
    let best: { ic: IndexedClip; score: number; matched: string[]; reason: string } | null = null;

    for (const ic of indexed) {
      let score = 0;
      const matched: string[] = [];
      const reasons: string[] = [];
      for (const tok of b.tokens) {
        const w = ic.weights.get(tok);
        if (w) {
          score += w;
          matched.push(tok);
          const lbl = ic.sourceLabel.get(tok);
          if (lbl && !reasons.includes(lbl)) reasons.push(lbl);
        }
      }
      for (const st of b.stems) {
        if (matched.includes(st)) continue;
        const w = ic.weights.get(st);
        if (w) {
          score += w * 0.85;
          matched.push(st);
          const lbl = ic.sourceLabel.get(st);
          if (lbl && !reasons.includes(lbl)) reasons.push(lbl);
        }
      }
      score += (ic.clip.rating ?? 0) * opts.ratingBoost;
      const rep = usedCount.get(ic.clip.id) ?? 0;
      if (rep > 0) score -= rep * opts.repeatPenalty;
      if ((ic.clip.uses ?? 0) > 0) score -= Math.min(0.25, (ic.clip.uses ?? 0) * 0.03);
      if (ic.clip.kind === "video" && ic.clip.dur >= dur) score += 0.12;
      if (!best || score > best.score) {
        best = { ic, score, matched, reason: reasons.slice(0, 3).join(", ") || "fallback sequencial" };
      }
    }
    if (!best) continue;
    if (prevClipId && best.ic.clip.id !== prevClipId && best.score - prevScore < opts.hysteresis && best.matched.length === 0) {
      const prevIc = indexed.find((x) => x.clip.id === prevClipId);
      if (prevIc) best = { ic: prevIc, score: prevScore, matched: [], reason: "continuidade" };
    }
    const clip = best.ic.clip;
    const rep = usedCount.get(clip.id) ?? 0;
    usedCount.set(clip.id, rep + 1);
    let srcStart = 0;
    if (clip.kind === "video" && clip.dur > dur + 0.5) srcStart = (rep * 2.5) % Math.max(0.5, clip.dur - dur);
    const srcEnd = clip.kind === "image" ? dur : Math.min(clip.dur, srcStart + dur);
    out.push({
      id: `shot-${idx}-${clip.id.slice(0, 6)}`,
      start: b.start,
      end: b.end,
      clipId: clip.id,
      srcStart,
      srcEnd,
      score: Number(best.score.toFixed(2)),
      reason: best.reason,
      matchedTokens: best.matched,
      locked: false,
    });
    prevClipId = clip.id;
    prevScore = best.score;
  }
  out.sort((a, b) => a.start - b.start);
  return out;
}
