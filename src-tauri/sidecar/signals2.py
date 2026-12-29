import hw  # primeiro: limita threads do BLAS antes de carregar numpy
import os, json, subprocess, wave, math, time
from concurrent.futures import ThreadPoolExecutor, as_completed
import numpy as np
NOWIN = 0x08000000 if os.name == "nt" else 0
W_, H_, FPS = 160, 90, 4

def zs(x):
    x = np.asarray(x, float); s = x.std()
    return (x - x.mean()) / s if s > 1e-9 else np.zeros_like(x)
def smooth(x, k): return np.convolve(x, np.ones(k) / k, mode="same")

# ---------- 1) áudio, 1 s por vez (sem carregar o wav inteiro) ----------
def audio_signals(wav, work):
    cache = os.path.join(work, "sig1.npz")
    if os.path.isfile(cache):
        d = np.load(cache); return {k: d[k] for k in d.files}
    rms, low, trans = [], [], []
    with wave.open(wav) as w:
        sr = w.getframerate(); hop = sr // 50                      # hops de 20 ms
        f = np.fft.rfftfreq(sr, 1 / sr); band = (f >= 30) & (f <= 150)
        while True:
            buf = w.readframes(sr)
            if not buf: break
            a = np.frombuffer(buf, dtype=np.int16).astype(np.float32) / 32768
            if len(a) < sr:                                         # último pedaço incompleto
                rms.append(float(np.sqrt(np.mean(a * a))) if len(a) else 0.0); low.append(0.0); trans.append(0); continue
            rms.append(float(np.sqrt(np.mean(a * a))))
            X = np.abs(np.fft.rfft(a)) ** 2
            low.append(float(X[band].sum() / len(a)))              # energia 30-150 Hz (explosão)
            n = len(a) // hop
            e = np.sqrt((a[:n * hop].reshape(n, hop) ** 2).mean(1))
            c = np.concatenate([[0], np.cumsum(e)]); idx = np.arange(5, n)
            pm = np.zeros(n); pm[5:] = (c[idx] - c[idx - 5]) / 5     # média dos 5 hops anteriores
            trans.append(int(((e > 2.5 * pm + 1e-4) & (e > 0.02) & (np.arange(n) >= 5)).sum()))  # transientes (tiro)
    A = {"rms": np.array(rms), "low": np.array(low), "trans": np.array(trans)}
    np.savez(cache, **A); return A

def find_peaks(ev, k, min_dist=12):
    out = []
    for i in np.argsort(-ev):
        if all(abs(int(i) - j) >= min_dist for j in out):
            out.append(int(i))
            if len(out) >= k: break
    return out

# ---------- 2) imagem (só nas janelas candidatas) ----------
# estado aprendido do hardware: uma falha do CUDA (trava ou erro do scale_cuda)
# desliga o hwaccel para o resto da execução e as próximas janelas vão de CPU
_GPU = {"ok": True}

def visual(video, st, dur):
    base = ["ffmpeg", "-nostdin", "-v", "error", "-ss", f"{st:.2f}", "-t", f"{dur:.2f}"]
    tail = ["-f", "rawvideo", "-pix_fmt", "rgb24", "-"]
    tries = []
    if _GPU["ok"]:
        tries.append(base + ["-hwaccel", "cuda", "-hwaccel_output_format", "cuda", "-i", video, "-vf",
                             f"scale_cuda={W_}:{H_},hwdownload,format=nv12,fps={FPS}"] + tail)
    tries.append(base + ["-i", video, "-vf", f"fps={FPS},scale={W_}:{H_}"] + tail)
    for cmd in tries:
        hw = "-hwaccel" in cmd
        # sem timeout o ffmpeg pode travar para sempre no CUDA e a análise fica em 0%
        try:
            p = subprocess.run(cmd, capture_output=True, creationflags=NOWIN,
                               timeout=60 if hw else 120)
        except subprocess.TimeoutExpired:
            if hw:
                _GPU["ok"] = False
            continue
        n = len(p.stdout) // (W_ * H_ * 3)
        if p.returncode == 0 and n >= FPS:
            return np.frombuffer(p.stdout[:n * W_ * H_ * 3], np.uint8).reshape(n, H_, W_, 3).astype(np.float32)
        if hw:
            _GPU["ok"] = False
    return None

def vis_feats(fr):
    g = fr.mean(3); br = g.mean((1, 2))
    mo = np.abs(np.diff(g, axis=0)).mean((1, 2)) if len(g) > 1 else np.zeros(1)
    r, gc, b = fr[..., 0], fr[..., 1], fr[..., 2]
    org = ((r > 200) & (gc > 90) & (gc < 200) & (b < 110) & (r > gc) & (gc > b)).mean((1, 2))   # laranja de fogo
    bars = (g[:, :9].mean((1, 2)) < 14) & (g[:, -9:].mean((1, 2)) < 14) & (g[:, 25:65].mean((1, 2)) > 22)  # letterbox
    dbr = np.abs(np.diff(br)) if len(br) > 1 else np.zeros(1)                                     # flash de brilho
    k = FPS * 3
    return {"motion": float(mo.mean()), "motion_p10": float(np.percentile(mo, 10)),
            "motion_first3": float(mo[:k].mean()), "flash": float(dbr.max()),
            "orange": float(org.max()), "letter": float(bars.mean())}

# ---------- 3) score, categoria, cotas ----------
DEFAULT_W = {"low": .20, "trans": .15, "rms": .15, "motion": .15, "flash": .10, "hype": .10, "hook": .10, "speech": .05, "fun": .10}
def load_weights():
    p = os.path.join(os.path.dirname(__file__), "signal_weights.json")
    try: return {**DEFAULT_W, **json.load(open(p, encoding="utf-8"))}
    except Exception: return dict(DEFAULT_W)

def categorize(v, Z, p10med):
    if v["letter"] >= 0.6: return "cutscene"
    if Z["low"] > 1.2 and (Z["flash"] > 0.8 or v["orange"] > 0.04): return "explosao"
    if Z["trans"] > 1.2: return "tiroteio"
    if Z["motion"] > 1.0 and v["motion_p10"] > p10med: return "perseguicao"
    if Z["speech"] > 1.0 and Z["motion"] < 0: return "fala"
    return "acao"

def pick2(cands, want, cut_share, gap=3):
    cands = sorted(cands, key=lambda c: -c["sc"]); ch, cnt = [], {}
    if want is None:                                   # modo auto: acima da média + 1 desvio (mín. 5)
        s = np.array([c["sc"] for c in cands]); thr = s.mean() + s.std()
        pool = [c for c in cands if c["sc"] >= thr] or cands[:5]
        if len(pool) < 5: pool = cands[:5]
        cands, eff = pool, len(pool)
    else: eff = want
    caps = {"cutscene": int(cut_share * eff)}
    for cat in ("explosao", "tiroteio", "perseguicao"): caps[cat] = max(2, math.ceil(.5 * eff))
    free = lambda c: all(c["end"] + gap <= x["start"] or c["start"] >= x["end"] + gap for x in ch)
    for relaxed in (False, True):                      # 2ª passada ignora cota só para completar a quantidade
        if relaxed and want is None: break
        for c in cands:
            if len(ch) >= eff: break
            if c in ch or not free(c): continue
            if c["cat"] == "cutscene" and cut_share == 0: continue
            if not relaxed and cnt.get(c["cat"], 0) >= caps.get(c["cat"], 10 ** 9): continue
            ch.append(c); cnt[c["cat"]] = cnt.get(c["cat"], 0) + 1
    return sorted(ch, key=lambda c: c["start"])

# ---------- 4) orquestração ----------
def analyze_gameplay(video, A, work, segs, total, n, mn, mx, cut_share, zs_speech, zs_hype, snap, emit,
                     lazy=False, fun=None):
    t0 = time.time()
    T = int(min(total, len(A["rms"]))); rms = A["rms"][:T]
    L = np.log10(A["low"][:T] + 1e-9)
    zlow = zs(np.clip(np.diff(L, prepend=L[0]), 0, None))                 # subida súbita de graves
    ztr = zs(smooth(A["trans"][:T].astype(float), 3))                    # rajada de transientes
    zr = zs(rms); zron = zs(np.clip(np.diff(rms, prepend=rms[0]), 0, None))
    ev = 0.35 * zlow + 0.30 * ztr + 0.20 * zr + 0.15 * zron
    want = None if n == "auto" else int(n)
    if lazy:                                    # lazy: menos janelas, a legenda entra depois
        K = min(80, max(20, 2 * (want or max(3, int(total / 180)))))
    else:
        K = min(200, max(30, 3 * (want or max(3, int(total / 180)))))
    cache_p = os.path.join(work, "vis_cache.json")
    try: cache = json.load(open(cache_p, encoding="utf-8"))
    except Exception: cache = {}
    jobs, seen = [], set()
    for pk in find_peaks(ev, K):
        st = max(0, pk - 6); en = min(total, st + (mn + mx) // 2)       # 6 s de preparação antes do pico
        if en - st < mn: st = max(0, en - mn)
        key = f"{st:.0f}_{en - st:.0f}"
        if key in seen: continue
        seen.add(key); jobs.append((st, en, key))

    def do(st, en, key):
        if key in cache: return key, cache[key]
        try: fr = visual(video, st, en - st)
        except Exception: fr = None
        return key, (vis_feats(fr) if fr is not None else None)

    done = 0
    def store(key, val):
        nonlocal done
        cache[key] = val; done += 1
        emit(type="progress", stage="scoring", pct=int(90 * done / max(1, len(jobs))),
             note=f"quadro {done}/{len(jobs)}")

    try: workers = max(1, min(8, int(os.environ.get("DC_VIS_WORKERS", "4") or 4)))
    except Exception: workers = 4
    pending = [j for j in jobs if j[2] not in cache]
    if pending:
        st, en, key = pending[0]        # primeira sozinha: decide se o CUDA funciona
        store(*do(st, en, key))
        rest = pending[1:]
        if rest and workers > 1:
            with ThreadPoolExecutor(max_workers=workers) as ex:
                for f in as_completed([ex.submit(do, st, en, key) for st, en, key in rest]):
                    store(*f.result())
        else:
            for st, en, key in rest:
                store(*do(st, en, key))
    json.dump(cache, open(cache_p, "w", encoding="utf-8"))
    cands = []
    for st, en, key in jobs:
        v = cache.get(key)
        if v is None: continue
        a, b = int(st), max(int(st) + 1, int(en)); h = slice(a, min(a + 3, T))
        cands.append({"start": float(st), "end": float(en), "v": v, "low": float(zlow[a:b].max()),
                      "trans": float(ztr[a:b].mean()), "rms": float(zr[a:b].max()), "rms3": float(zr[h].mean()),
                      "hype": float(zs_hype[a:b].mean()), "speech": float(zs_speech[a:b].mean())})
    if not cands: raise RuntimeError("sem sinais visuais (ffmpeg falhou nas janelas)")
    zc = zs
    col = {k: zc([c[k] for c in cands]) for k in ("low", "trans", "rms", "hype", "speech")}
    col["motion"] = zc([c["v"]["motion"] for c in cands]); col["flash"] = zc([c["v"]["flash"] for c in cands])
    col["hook"] = 0.5 * zc([c["v"]["motion_first3"] for c in cands]) + 0.5 * zc([c["rms3"] for c in cands])
    if fun is not None:                 # humor por áudio (só informativo até calibrar)
        ff = np.asarray(fun, float)[:T]
        if len(ff) < T: ff = np.pad(ff, (0, T - len(ff)))
        col["fun"] = zc([float(np.nanmean(ff[int(c["start"]):max(int(c["start"]) + 1, int(c["end"]))]))
                         for c in cands])
    p10med = float(np.median([c["v"]["motion_p10"] for c in cands])); Wt = load_weights()
    for j, c in enumerate(cands):
        Z = {k: float(col[k][j]) for k in col}
        c["sc"] = sum(Wt[k] * Z.get(k, 0.0) for k in Wt) - (0.5 if Z["hook"] < -0.8 else 0.0)   # penaliza começo parado
        c["Z"], c["cat"] = Z, categorize(c["v"], Z, p10med)
        c["start"], c["end"] = snap(segs, c["start"], c["end"], mn, mx); c["end"] = min(c["end"], total)
    out = []
    for c in pick2([c for c in cands if c["end"] > c["start"]], want, cut_share):
        out.append({"start": round(c["start"], 2), "end": round(c["end"], 2),
                    "score": round(max(0, min(100, 50 + 15 * c["sc"])), 1), "tags": [c["cat"]],
                    "feat": {"Z": {k: round(x, 2) for k, x in c["Z"].items()}, "v": {k: round(x, 3) for k, x in c["v"].items()}}})
    emit(type="progress", stage="scoring", pct=100,
         note=f"{len(cands)} candidatos analisados em {time.time() - t0:.0f} s")
    return out

# ---------- 4b) humor por áudio (sem transcrição) ----------
def analyze_funny(A, S, total, n, mn, mx, snap, emit):
    from funny import funny_curves
    t0 = time.time()
    T0 = int(min(total, len(A["rms"])))
    if T0 < 2:
        raise RuntimeError("áudio curto demais")
    rms = A["rms"][:T0]
    L = np.log10(A["low"][:T0] + 1e-9)
    zlow = zs(np.clip(np.diff(L, prepend=L[0]), 0, None))
    fc = funny_curves(S, zlow)
    fun = smooth(fc["fun"], 3)
    T = int(min(T0, len(fun)))
    if T < 2:
        raise RuntimeError("áudio curto demais")
    fun = fun[:T]
    want = None if n == "auto" else int(n)
    K = min(120, max(20, 3 * (want or max(3, int(total / 180)))))
    peaks = find_peaks(fun, K, min_dist=15)
    pre = min(8, max(1, mx // 3))
    ln = max(mn, min(mx, pre + 8))
    med = float(np.median(rms[:T]))
    cands = []
    for pk in peaks:
        st = max(0, min(pk - pre, total - mn))
        en = min(total, st + ln)
        if en - st < mn:
            st = max(0, en - mn)
        a, b = int(st), max(int(st) + 1, int(en))
        head = rms[a:min(a + 2, b)]
        calm = 0.5 if head.size and med > 0 and float(head.mean()) < 0.8 * med else 0.0   # calmaria antes da risada
        cands.append({"start": float(st), "end": float(en), "cat": "engracado",
                      "fun": float(fun[a:b].mean()), "laugh": float(fc["laugh"][a:b].mean()),
                      "scream": float(fc["scream"][a:b].mean()), "react": float(fc["react"][a:b].mean()),
                      "sc": float(fun[a:b].mean()) + calm})
    if not cands:
        raise RuntimeError("sem sinais de humor no áudio")
    for c in cands:
        c["start"], c["end"] = snap([], c["start"], c["end"], mn, mx)
        c["end"] = min(c["end"], total)
    out = []
    for c in pick2([c for c in cands if c["end"] > c["start"]], want, 0):
        out.append({"start": round(c["start"], 2), "end": round(c["end"], 2),
                    "score": round(max(0, min(100, 50 + 15 * c["sc"])), 1), "tags": ["engracado"],
                    "feat": {"Z": {"fun": round(c["fun"], 2), "laugh": round(c["laugh"], 2),
                                   "scream": round(c["scream"], 2), "react": round(c["react"], 2)},
                             "v": {}}})
    emit(type="progress", stage="scoring", pct=100,
         note=f"{len(cands)} picos de humor analisados em {time.time() - t0:.0f} s")
    return out

# ---------- 5) áudio relativo (laboratório de rótulos) ----------
def dyn_feats(rms, low, trans):
    n = len(rms); eps = 1e-6
    r = np.asarray(rms, float) + eps
    # linha de base local: mediana móvel de 60 s
    pad = np.pad(r, (30, 30), mode="edge")
    base = np.median(np.lib.stride_tricks.sliding_window_view(pad, 61), axis=1)[:n]
    rel_db = 20 * np.log10(r / (base + eps))                       # quanto acima/abaixo do normal agora
    cs = np.concatenate([[0], np.cumsum(r)])
    mean = lambda a, b: (cs[min(b, n)] - cs[max(a, 0)]) / max(min(b, n) - max(a, 0), 1)
    jump = np.array([20 * np.log10(mean(t, t + 2) / mean(t - 6, t)) if t >= 6 else 0.0 for t in range(n)])
    # calmaria: janela de 8 s com energia baixa (abaixo do percentil 25 do vídeo) e estável
    p25 = np.percentile(r, 25)
    sw = np.lib.stride_tricks.sliding_window_view(np.pad(r, (4, 3), mode="edge"), 8)[:n]
    calm = ((sw.mean(1) < p25 * 1.2) & (sw.std(1) < 0.5 * sw.mean(1))).astype(int)
    tr = np.asarray(trans, float); tr_rate = np.convolve(tr, np.ones(3) / 3, mode="same")
    return {"rel_db": rel_db, "jump_db": jump, "calm": calm, "burst": (jump > 9).astype(int), "tr_rate": tr_rate}

def agg(d, a, b):                     # agrega uma janela [a,b) em números simples
    s = slice(int(a), int(b))
    return {"rel_db_max": float(d["rel_db"][s].max()), "jump_max": float(d["jump_db"][s].max()),
            "calm_frac": float(d["calm"][s].mean()), "bursts": int(d["burst"][s].sum()),
            "tr_rate": float(d["tr_rate"][s].mean())}
