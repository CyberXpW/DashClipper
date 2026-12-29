"""Laboratório de rótulos: amostra trechos do job e gera o relatório de acerto.

uso: python lab.py <task.json>
stdout: uma linha JSON (somente).

sample -> {"items":[{start,end,src,rule_cat,rule_score,feat}]}
report -> {"confusion":{cat_real:{rule_cat:n}},"per_cat":{cat:{n,precision,recall}},"auc_quality":x,"n":N}
"""
import json
import os
import random
import sys
from collections import defaultdict

import numpy as np

sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import signals2 as S

CATS = ["perseguicao", "tiroteio", "explosao", "cutscene", "calmaria", "conversa", "parado", "outro", "engracado"]


def load_signals(work, total):
    d = np.load(os.path.join(work, "sig1.npz"))
    A = {k: np.asarray(d[k]) for k in d.files}
    T = int(min(total, len(A["rms"]))) if total > 0 else int(len(A["rms"]))
    T = max(1, T)
    d = S.dyn_feats(A["rms"][:T], A["low"][:T], A["trans"][:T])
    return A, T, d


def series(A, T):
    rms = A["rms"][:T].astype(float)
    L = np.log10(A["low"][:T] + 1e-9)
    zlow = S.zs(np.clip(np.diff(L, prepend=L[0]), 0, None))
    ztr = S.zs(S.smooth(A["trans"][:T].astype(float), 3))
    zr = S.zs(rms)
    return zr, zlow, ztr


def text_series(work, A, T):
    segs = []
    try:
        segs = json.load(open(os.path.join(work, "transcript.json"), encoding="utf-8")).get("segs") or []
    except Exception:
        pass
    if not segs:
        return np.zeros(T), np.zeros(T)
    import analyze
    _, zs_, zh_, _ = analyze.build_signals(segs, A["rms"], T)
    return zs_[:T], zh_[:T]


def ref_visual(clips):
    vs = [c.get("feat", {}).get("v") for c in clips]
    vs = [v for v in vs if isinstance(v, dict) and "motion" in v]
    if not vs:
        return None, 0.0
    out = {}
    for k in ("motion", "flash", "motion_first3"):
        a = np.array([float(v.get(k, 0.0)) for v in vs])
        out[k] = (float(a.mean()), float(a.std()) if a.std() > 1e-9 else 1.0)
    p10med = float(np.median([float(v.get("motion_p10", 0.0)) for v in vs]))
    return out, p10med


def zref(x, ref, key):
    if ref is None:
        return 0.0
    m, s = ref[key]
    return float((x - m) / s)


def vis_cache(work):
    try:
        return json.load(open(os.path.join(work, "vis_cache.json"), encoding="utf-8"))
    except Exception:
        return {}


def win_visual(video, cache, st, dur):
    key = f"{float(st):.0f}_{float(dur):.0f}"
    v = cache.get(key)
    if v:
        return v
    fr = S.visual(video, st, dur)
    return S.vis_feats(fr) if fr is not None else None


def engine_rule(a, b, v, zr, zlow, ztr, zspeech, zhype, ref, p10med):
    a, b = int(a), max(int(a) + 1, int(b))
    if v is None:
        return "outro", 0.0
    Z = {"low": float(zlow[a:b].max()), "trans": float(ztr[a:b].mean()),
         "rms": float(zr[a:b].max()), "speech": float(zspeech[a:b].mean()),
         "hype": float(zhype[a:b].mean()), "motion": zref(v["motion"], ref, "motion"),
         "flash": zref(v["flash"], ref, "flash"),
         "hook": 0.5 * zref(v["motion_first3"], ref, "motion_first3") + 0.5 * float(zr[a:min(a + 3, b)].mean())}
    Wt = S.load_weights()
    sc = sum(Wt[k] * Z.get(k, 0.0) for k in Wt) - (0.5 if Z["hook"] < -0.8 else 0.0)
    return S.categorize(v, Z, p10med), float(max(0.0, min(100.0, 50 + 15 * sc)))


def overlaps(st, en, spans, gap=1.0):
    return any(not (en + gap <= s or st >= e + gap) for s, e in spans)


def pack(st, en, src, rule_cat, rule_score, d):
    return {"start": round(float(st), 2), "end": round(float(en), 2), "src": src,
            "rule_cat": rule_cat, "rule_score": round(float(rule_score), 1),
            "feat": {k: (round(v, 3) if isinstance(v, float) else v) for k, v in S.agg(d, st, en).items()}}


def sample(task):
    work = task["work"]
    total = float(task.get("total") or 0.0)
    n = int(task.get("n") or 150)
    mn = float(task.get("mn") or 15); mx = float(task.get("mx") or 45)
    if mx < mn:
        mn, mx = mx, mn
    A, T, d = load_signals(work, total)
    total = float(T)
    zr, zlow, ztr = series(A, T)
    zspeech, zhype = text_series(work, A, T)
    try:
        clips = json.load(open(os.path.join(work, "analysis.json"), encoding="utf-8")).get("clips") or []
    except Exception:
        clips = []
    ref, p10med = ref_visual(clips)
    video = os.path.join(work, "source.mp4")
    cache = vis_cache(work)
    rnd = random.Random(42)

    want = n // 3
    items, spans = [], []
    tops = sorted([c for c in clips if c.get("start") is not None and c.get("end") is not None],
                  key=lambda c: -float(c.get("score") or 0.0))[:want]
    for c in tops:
        st, en = float(c["start"]), min(float(c["end"]), total)
        if en - st < 1:
            continue
        cat = (c.get("tags") or ["outro"])[0]
        items.append(pack(st, en, "top", cat, float(c.get("score") or 0.0), d))
        spans.append((st, en))

    def add_rule_window(src, st, en):
        v = win_visual(video, cache, st, en - st)
        cat, score = engine_rule(st, en, v, zr, zlow, ztr, zspeech, zhype, ref, p10med)
        items.append(pack(st, en, src, cat, score, d))
        spans.append((st, en))

    # 50 de calmaria: janelas majoritariamente calm==1 (antes das aleatórias, que ocupam a sobra)
    calm = d["calm"]
    starts = [i for i in range(T) if calm[i] == 1]
    rnd.shuffle(starts)
    for min_frac in (0.6, 0.3, 0.05):
        for st0 in starts:
            if len([i for i in items if i["src"] == "calm"]) >= want:
                break
            ln = rnd.uniform(mn, mx); st = float(st0)
            en = min(total, st + ln)
            if en - st < mn * 0.7:
                continue
            if float(calm[int(st):int(en)].mean()) < min_frac:
                continue
            if overlaps(st, en, spans):
                continue
            add_rule_window("calm", st, en)
        if len([i for i in items if i["src"] == "calm"]) >= want:
            break

    # 50 aleatórios, sem sobrepor os já escolhidos
    tries = 0
    while len([i for i in items if i["src"] == "random"]) < want and tries < 20000:
        tries += 1
        ln = rnd.uniform(mn, mx); st = rnd.uniform(0, max(0.1, total - ln))
        en = min(total, st + ln)
        if overlaps(st, en, spans):
            continue
        add_rule_window("random", st, en)

    # completa até n se o vídeo for curto/energético demais
    while len(items) < n and tries < 60000:
        tries += 1
        ln = rnd.uniform(mn, mx); st = rnd.uniform(0, max(0.1, total - ln))
        en = min(total, st + ln)
        if overlaps(st, en, spans):
            continue
        add_rule_window("random", st, en)

    return {"items": items}


def auc(pos, neg):
    # Mann-Whitney: probabilidade de um "bom" pontuar acima de um "ruim"
    if not pos or not neg:
        return None
    vals = sorted([(v, 1) for v in pos] + [(v, 0) for v in neg])
    ranks, i = {}, 0
    while i < len(vals):
        j = i
        while j + 1 < len(vals) and vals[j + 1][0] == vals[i][0]:
            j += 1
        r = (i + j) / 2.0 + 1
        for k in range(i, j + 1):
            ranks[k] = r
        i = j + 1
    rank_sum = sum(ranks[k] for k, (_, lab) in enumerate(vals) if lab == 1)
    return float((rank_sum - len(pos) * (len(pos) + 1) / 2) / (len(pos) * len(neg)))


def report(task):
    rows = task.get("rows") or []
    if len(rows) < 30:
        return {"n": len(rows), "message": "faltam rótulos"}
    conf = defaultdict(lambda: defaultdict(int))
    for r in rows:
        conf[r["cat"]][r["rule_cat"]] += 1
    per = {}
    for c in sorted(set(r["cat"] for r in rows) | set(r["rule_cat"] for r in rows)):
        n_real = sum(1 for r in rows if r["cat"] == c)
        hit = sum(1 for r in rows if r["cat"] == c and r["rule_cat"] == c)
        n_pred = sum(1 for r in rows if r["rule_cat"] == c)
        per[c] = {"n": n_real,
                  "precision": round(hit / n_pred, 3) if n_pred else 0.0,
                  "recall": round(hit / n_real, 3) if n_real else 0.0}
    good = [float(r["rule_score"]) for r in rows if r["quality"] == 3]
    bad = [float(r["rule_score"]) for r in rows if r["quality"] == 1]
    return {"confusion": {k: dict(v) for k, v in conf.items()}, "per_cat": per,
            "auc_quality": auc(good, bad), "n": len(rows)}


if __name__ == "__main__":
    try:
        task = json.load(open(sys.argv[1], encoding="utf-8"))
        out = sample(task) if task.get("task") == "sample" else report(task)
        print(json.dumps({"type": "result", **out}, ensure_ascii=False))
    except Exception as e:
        print(json.dumps({"type": "error", "msg": str(e)[:300]}, ensure_ascii=False))
        sys.exit(1)
