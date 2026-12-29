const PT_EN_MAP: Record<string, string[]> = {
  carro: ["car", "auto", "veiculo", "vehicle", "automovel"],
  dinheiro: ["money", "cash", "financas", "finance", "moeda"],
  computador: ["computer", "pc", "laptop", "tecnologia", "tech"],
  cidade: ["city", "urbano", "urban", "predios", "rua"],
  pessoa: ["person", "people", "human", "rosto", "face"],
  fogo: ["fire", "flame", "chama", "explosao"],
  ceu: ["sky", "clouds", "nuvens", "sunset"],
  floresta: ["forest", "trees", "arvores", "natureza", "nature"],
  mar: ["sea", "ocean", "oceano", "praia", "beach"],
  grafico: ["chart", "graph", "dados", "data", "analytics"],
  codigo: ["code", "programming", "software", "dev"],
  musica: ["music", "sound", "beat", "audio"],
  relogio: ["clock", "time", "tempo", "timer"],
  cerebro: ["brain", "ia", "ai", "ideia", "idea"],
};

export function expandTagVariants(rawTags: string[]): string[] {
  const out = new Set<string>();
  for (const raw of rawTags) {
    const clean = raw
      .trim()
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
    if (!clean) continue;
    out.add(clean);
    if (clean.endsWith("s") && clean.length > 3) {
      out.add(clean.slice(0, -1));
    } else if (clean.length > 2) {
      out.add(`${clean}s`);
    }
    if (PT_EN_MAP[clean]) {
      for (const v of PT_EN_MAP[clean]) out.add(v);
    }
    for (const [k, vals] of Object.entries(PT_EN_MAP)) {
      if (vals.includes(clean)) {
        out.add(k);
        for (const v of vals) out.add(v);
      }
    }
  }
  return Array.from(out);
}
