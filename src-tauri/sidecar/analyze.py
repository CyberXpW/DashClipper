"""Análise do Dash Clipper: extrai áudio, transcreve e pontua janelas de clipe.

stdout SOMENTE JSON lines:
{"type":"progress","stage":"transcribing"|"scoring","pct":0-100,...}
{"type":"result","count":N,"warning":"..."|null}
{"type":"error","msg":"..."}
"""

import json
import os
import re
import subprocess
import sys
import time
import gc
import wave

sys.stdout.reconfigure(encoding="utf-8")
import hw  # primeiro: limita threads do BLAS antes de carregar numpy
import numpy as np


_DLL_HANDLES = []


def setup_cuda_dlls():
    # cuBLAS/cuDNN instalados pelo app ficam no D: (C: quase cheio).
    # winmode 0: o Python usa SetDefaultDllDirectories, que ignora o PATH;
    # é preciso registrar a pasta em add_dll_directory para o CTranslate2 achar.
    # o handle precisa ficar vivo: se for coletado, o registro some
    base = os.environ.get("CLIPPER_CUDA_DLLS", "")
    if not base or not os.path.isdir(base):
        return
    for sub in ("nvidia/cublas/bin", "nvidia/cudnn/bin"):
        d = os.path.join(base, *sub.split("/"))
        if os.path.isdir(d):
            os.environ["PATH"] = d + os.pathsep + os.environ.get("PATH", "")
            try:
                _DLL_HANDLES.append(os.add_dll_directory(d))
            except (AttributeError, OSError):
                pass


setup_cuda_dlls()


def cuda_ready():
    if os.name != "nt":
        return True
    for d in os.environ.get("PATH", "").split(os.pathsep):
        if d and os.path.isfile(os.path.join(d, "cublas64_12.dll")):
            return True
    return False


def emit(**k):
    print(json.dumps(k, ensure_ascii=False), flush=True)


def extract_audio(video, wav, start=None, dur=None):
    cmd = ["ffmpeg", "-y", "-v", "error"]
    if start is not None:
        cmd += ["-ss", f"{start:.3f}"]
    cmd += ["-i", video]
    if dur is not None:
        cmd += ["-t", f"{dur:.3f}"]
    cmd += ["-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav]
    subprocess.run(cmd, check=True)


def rms_per_second(wav):
    out = []
    with wave.open(wav) as w:
        sr = w.getframerate()
        while True:
            buf = w.readframes(sr)
            if not buf:
                break
            a = np.frombuffer(buf, dtype=np.int16).astype(np.float32) / 32768
            out.append(float(np.sqrt(np.mean(a * a))))
    return np.array(out)


def wav_duration(wav):
    with wave.open(wav) as w:
        return w.getnframes() / float(w.getframerate() or 1)


def avail_commit_bytes():
    # commit disponível no Windows: é ele que limita o carregamento do Whisper
    try:
        import ctypes

        class _Mem(ctypes.Structure):
            _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                        ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong),
                        ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                        ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong),
                        ("ullAvailExtendedVirtual", ctypes.c_ulonglong)]

        st = _Mem()
        st.dwLength = ctypes.sizeof(_Mem)
        if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(st)):
            return int(st.ullAvailPageFile)
    except Exception:  # noqa: BLE001
        pass
    return None


def z(x):
    s = x.std()
    return (x - x.mean()) / s if s > 1e-9 else np.zeros_like(x)


HYPE = re.compile(r"\b(não acredito|meu deus|caramba|socorro|olha isso|inacreditável|gol|clutch|"
                  r"ace|ganhou|perdeu|segredo|nunca|sempre|erro|verdade|mentira|"
                  r"no way|oh my god|insane|crazy|wtf)\b", re.I)

HYPE_GAME = re.compile(r"\b(matei|mataram|explodiu|explosão|perseguição|polícia|estrelas|assalto|capotou|"
                       r"bateu|helicóptero|wasted|busted|heist|clutch|insano|absurdo)\b", re.I)

# abertura forte: frases que seguram quem vê o começo do corte
HOOK = re.compile(r"^[\s\-–—\"'“”]*(não acredito|meu deus|caramba|s[ée]rio|gente|olha|olha isso|mano|"
                  r"espera|assiste|inacreditável|insano|absurdo|ningu[ée]m|todo mundo|no way|oh my god|"
                  r"what|wait|holy)", re.I)
LAUGH = re.compile(r"\b(k{3,}|(?:ha){2,}|(?:rs)+|hue+h?)\b", re.I)
# reações que puxam retenção: susto, grito e reação de choque
SCARE = re.compile(r"\b(susto|assustei|assustou|assustador|jump ?scare|caraca|mds|nossa senhora|pavor|"
                   r"arrepiou|tremedeira)\b", re.I)
SCREAM = re.compile(r"\b(a{3,}|e{3,}|i{3,}|o{3,}|u{3,}|grit(?:ei|ou|o)|socorro+|pelos? deus)\b", re.I)


def read_f32(video, a, b):
    p = subprocess.run(
        ["ffmpeg", "-v", "error", "-ss", f"{a:.2f}", "-t", f"{max(0.1, b - a):.2f}", "-i", video, "-vn", "-ac", "1",
         "-ar", "16000", "-f", "f32le", "-"], capture_output=True, creationflags=hw.NOWIN)
    return np.frombuffer(p.stdout, np.float32)


def open_asr(quality, sample, emit):
    """Abre o 1º modelo que FUNCIONA. Testa de verdade (rodando o encoder num trecho
    real): o erro de cuDNN só aparece ao iterar."""
    from faster_whisper import WhisperModel, BatchedInferencePipeline
    prof = hw.load_prof()
    vram, _gpu = hw.free_vram()
    last = None
    emit(type="progress", stage="transcribing", pct=0, note=f"VRAM livre: {vram} MB")
    smp = np.asarray(sample, np.float32)
    if len(smp) < 16000:
        smp = np.pad(smp, (0, 16000 - len(smp)))
    for cfg in hw.plan(quality, vram, prof):
        name, dev, ct, bs = cfg
        threads = 8
        while True:
            try:
                m = WhisperModel(name, device=dev, compute_type=ct, cpu_threads=threads if dev == "cpu" else 0)
                g, _ = m.transcribe(smp[:16000 * 12], vad_filter=False, beam_size=1, without_timestamps=True)
                list(g)  # força o encoder a rodar agora
                pipe = BatchedInferencePipeline(model=m) if bs > 1 else None
                prof["good"] = list(cfg)
                prof["bad"].pop(hw.ckey(cfg), None)
                hw.save_prof(prof)
                emit(type="progress", stage="transcribing", pct=0, note=f"{name}/{dev}/{ct} lote {bs}")
                return {"m": m, "pipe": pipe, "bs": bs, "cfg": cfg}
            except Exception as e:
                k = hw.classify(e)
                last = e
                gc.collect()
                if k == "mem" and dev == "cpu" and threads > 2:
                    threads //= 2  # menos threads, mesma config
                    continue
                if k in ("dll", "other"):
                    prof["bad"][hw.ckey(cfg)] = {"kind": k, "err": str(e)[:600], "ts": time.time()}
                    hw.save_prof(prof)
                emit(type="log", level="warn", msg=f"{name}/{dev}/{ct} falhou ({k}): {str(e)[:300]}")
                break
    raise RuntimeError(f"nenhum modo do Whisper funcionou: {last}")


def asr(ctx, x, off, lang):
    """Transcreve um array float32; reduz o lote se faltar VRAM em vez de trocar de modelo."""
    while True:
        try:
            if ctx["pipe"]:
                g, _ = ctx["pipe"].transcribe(x, batch_size=ctx["bs"], word_timestamps=True, beam_size=1, language=lang)
            else:
                g, _ = ctx["m"].transcribe(x, vad_filter=True, word_timestamps=True, beam_size=1,
                                           condition_on_previous_text=False, language=lang)
            return [{"s": s.start + off, "e": s.end + off, "t": s.text.strip(),
                     "w": [{"s": w.start + off, "e": w.end + off, "t": w.word} for w in (s.words or [])]}
                    for s in g]
        except Exception as e:
            if hw.classify(e) == "oom" and ctx["bs"] > 1 and ctx["pipe"]:
                ctx["bs"] = max(1, ctx["bs"] // 2)
                gc.collect()
                continue
            raise


def transcribe(video, wav, work, quality="fast", lang=None):
    cache = os.path.join(work, "transcript.json")
    if os.path.isfile(cache):
        d = json.load(open(cache, encoding="utf-8"))
        emit(type="progress", stage="transcribing", pct=100, note="cache")
        if isinstance(d.get("whisper"), dict):
            emit(type="whisper", **d["whisper"])
        return d["segs"], d["total"]
    total = wav_duration(wav)
    t0 = time.time()
    x0 = read_f32(video, 0, 30)
    if len(x0) < 16000:
        raise RuntimeError("áudio vazio")
    ctx = open_asr(quality, x0, emit)
    segs, lastpct, a = [], -1, 0.0
    step = 300.0  # blocos de 5 min: o início de cada bloco não é re-transcrito
    while a < total:
        b = min(total, a + step)
        x = x0 if a == 0 else read_f32(video, a, min(total, b + 2))
        part = asr(ctx, x, a, lang)
        if b < total:  # emenda: segs que começam depois do bloco ficam para o próximo
            part = [s for s in part if s["s"] < b]
        segs += part
        pct = int(100 * b / max(total, 1))
        if pct != lastpct:
            lastpct = pct
            emit(type="progress", stage="transcribing", pct=min(pct, 99))
        a = b
    name, dev, _ct, _bs = ctx["cfg"]
    secs = time.time() - t0
    meta = {"model": name, "device": dev, "secs": round(secs, 1), "x_realtime": round(total / max(secs, .1), 1)}
    json.dump({"segs": segs, "total": total, "whisper": meta}, open(cache, "w", encoding="utf-8"), ensure_ascii=False)
    emit(type="progress", stage="transcribing", pct=100, note=f"{name}/{dev}: {meta['x_realtime']}x tempo real")
    emit(type="whisper", **meta)
    return segs, total


def transcribe_clips(video, clips, total, quality, lang, work, emit):
    wins = []
    for c in sorted(clips, key=lambda c: c["start"]):
        a, b = max(0, c["start"] - 1.5), min(total, c["end"] + 1.5)
        if wins and a - wins[-1][1] < 3:
            wins[-1][1] = b
        else:
            wins.append([a, b])
    cp = os.path.join(work, "transcript_win.json")
    try:
        cache = json.load(open(cp, encoding="utf-8"))
    except Exception:
        cache = {}
    ctx, segs = None, []
    for i, (a, b) in enumerate(wins):
        key = f"{a:.0f}_{b:.0f}"
        if key not in cache:
            x = read_f32(video, a, b)
            if len(x) < 16000:
                cache[key] = []
                continue
            if ctx is None:
                ctx = open_asr(quality, x, emit)
            cache[key] = asr(ctx, x, a, lang)
        segs += cache[key]
        emit(type="progress", stage="transcribing", pct=int(100 * (i + 1) / len(wins)),
             note=f"legendas de {len(wins)} trechos")
    json.dump(cache, open(cp, "w", encoding="utf-8"), ensure_ascii=False)
    return sorted(segs, key=lambda s: s["s"])


def save_lazy(work, segs, total):
    # legendas dos cortes ficam num arquivo separado: o transcript.json continua "completo"
    lz = os.path.join(work, "transcript_lazy.json")
    try:
        old = json.load(open(lz, encoding="utf-8")).get("segs", [])
    except Exception:
        old = []
    seen = {(round(s["s"], 2), round(s["e"], 2), s["t"]) for s in old}
    merged = old + [s for s in segs if (round(s["s"], 2), round(s["e"], 2), s["t"]) not in seen]
    merged.sort(key=lambda s: s["s"])
    json.dump({"segs": merged, "total": total},
              open(lz, "w", encoding="utf-8"), ensure_ascii=False)


def build_signals(segs, rms, total, preset="fala"):
    n = int(total)
    speech, hype, hook = np.zeros(n), np.zeros(n), np.zeros(n)
    for sg in segs:
        a, b = int(sg["s"]), min(int(sg["e"]) + 1, n)
        if b <= a:
            continue
        txt = sg["t"]
        speech[a:b] += len(txt.split()) / (b - a)
        hits = len(HYPE.findall(txt))
        if preset == "gameplay":
            hits += len(HYPE_GAME.findall(txt))
        # risada, susto e grito são os momentos que mais viralizam: pesam no hype
        laughs = len(LAUGH.findall(txt))
        scares = len(SCARE.findall(txt))
        screams = len(SCREAM.findall(txt))
        hype[a:b] += (txt.count("!") + txt.count("?") + 2 * hits
                      + 2 * laughs + 2 * scares + 2 * screams) / (b - a)
        # o gancho vale nos primeiros segundos do corte, não na frase inteira
        head = min(a + 5, n)
        if HOOK.match(txt):
            hook[a:head] += 2.0
        if txt.rstrip().endswith(("!", "?")):
            hook[a:head] += 0.5
        if laughs or scares or screams:
            hook[a:head] += 1.0
    rms = np.pad(rms, (0, max(0, n - len(rms))))[:n]
    return z(rms), z(speech), z(hype), z(hook)


def score_windows(zr, zs, zh, zk, min_s, max_s, step=5, preset="fala", zo=None):
    n, target = len(zr), (min_s + max_s) // 2
    gameplay = preset == "gameplay"
    cands = []
    for st in range(0, max(1, n - min_s), step):
        sl = slice(st, min(st + target, n))
        if gameplay:
            impact = zo[sl].max() if zo is not None else 0.0
            sc = (0.40 * zr[sl].max() + 0.22 * zr[sl].mean() + 0.10 * zs[sl].mean()
                  + 0.18 * zh[sl].mean() + 0.15 * impact + 0.10 * zk[sl].mean())
        else:
            sc = (0.32 * zr[sl].max() + 0.18 * zr[sl].mean() + 0.18 * zs[sl].mean()
                  + 0.22 * zh[sl].mean() + 0.10 * zk[sl].mean())
        cands.append((float(sc), st, min(st + target, n)))
    return cands


def snap(segs, st, en, min_s, max_s):
    # alinha às bordas de frase para não cortar no meio da fala
    starts = [s["s"] for s in segs]
    ends = [s["e"] for s in segs]
    st2 = max([x for x in starts if x <= st + 2] or [st])
    en2 = min([x for x in ends if x >= en - 2] or [en])
    if en2 - st2 > max_s:
        en2 = st2 + max_s
    if en2 - st2 < min_s:
        en2 = st2 + min_s
    return st2, en2


def pick(cands, segs, n_wanted, min_s, max_s, total, gap=3):
    cands.sort(reverse=True)
    want = None if n_wanted == "auto" else int(n_wanted)
    chosen = []

    def add(sc, st, en):
        st, en = snap(segs, st, en, min_s, max_s)
        en = min(en, total)
        if en <= st:
            return False
        if not all(en + gap <= c["start"] or st >= c["end"] + gap for c in chosen):
            return False
        chosen.append({"start": round(st, 2), "end": round(en, 2),
                       "score": round(max(0, min(100, 50 + 15 * sc)), 1)})   # 0-100
        return True

    if want is None:
        scs = np.array([c[0] for c in cands]) if cands else np.array([0.0])
        thr = scs.mean() + scs.std()
        for sc, st, en in cands:
            if sc < thr:
                break
            add(sc, st, en)
        if not chosen:
            # vídeo sem picos claros: ainda entrega os melhores trechos
            for sc, st, en in cands[:5]:
                add(sc, st, en)
    else:
        # espalha os cortes pela duração: o melhor de cada parte do vídeo.
        # é isso que evita 50 clipes todos grudados no mesmo trecho de uma live
        if want > 1 and total > 0:
            span = max(total / want, 1.0)
            buckets = {}
            for c in cands:
                buckets.setdefault(min(want - 1, int(c[1] / span)), []).append(c)
            for k in range(want):
                for sc, st, en in buckets.get(k, []):
                    if add(sc, st, en):
                        break
        for sc, st, en in cands:
            if len(chosen) >= want:
                break
            add(sc, st, en)
    return sorted(chosen, key=lambda c: c["start"])


if __name__ == "__main__":
    try:
        if len(sys.argv) > 3 and sys.argv[3] == "--captions":
            # gera legendas só das janelas escolhidas (job sem transcrição)
            video, work = sys.argv[1], sys.argv[2]
            quality = sys.argv[4] if len(sys.argv) > 4 else "fast"
            lang_arg = sys.argv[5] if len(sys.argv) > 5 else "auto"
            lang = None if lang_arg in ("", "auto") else lang_arg
            req = json.load(open(os.path.join(work, "captions_req.json"), encoding="utf-8"))
            wav = os.path.join(work, "audio.wav")
            if not os.path.isfile(wav):
                emit(type="progress", stage="transcribing", pct=0, note="extraindo áudio")
                extract_audio(video, wav)
            total = wav_duration(wav)
            segs = transcribe_clips(video, req, total, quality, lang, work, emit)
            save_lazy(work, segs, total)
            emit(type="result", count=len(segs), clips=len(req))
            sys.exit(0)
        video, work, n, mn, mx = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4]), int(sys.argv[5])
        quality = sys.argv[6] if len(sys.argv) > 6 else "fast"
        lang_arg = sys.argv[7] if len(sys.argv) > 7 else "auto"
        lang = None if lang_arg in ("", "auto") else lang_arg
        preset_arg = sys.argv[8] if len(sys.argv) > 8 else "fala"
        new_engine = preset_arg in ("gameplay", "engracado")
        # gameplay_legacy usa o motor antigo do gameplay (comparação)
        preset = "gameplay" if preset_arg in ("gameplay", "gameplay_legacy", "engracado") else "fala"
        asr_mode = sys.argv[12].strip().lower() if len(sys.argv) > 12 else ""
        if asr_mode not in ("full", "lazy", "none"):
            asr_mode = "full" if preset_arg == "fala" else "none"
        cut_share = 0.2
        if len(sys.argv) > 11:
            try:
                cut_share = max(0.0, min(0.5, float(sys.argv[11])))
            except ValueError:
                cut_share = 0.2
        lo = 0.0
        hi = None
        if len(sys.argv) > 9 and sys.argv[9].strip():
            lo = max(0.0, float(sys.argv[9]))
            if len(sys.argv) > 10 and sys.argv[10].strip():
                hi = float(sys.argv[10])
        part = hi is not None
        if part:
            asr_mode = "full"  # por partes: a legenda vem do cache global
        if part and not os.path.isfile(os.path.join(work, "transcript.json")):
            raise RuntimeError("Rode a análise completa do vídeo antes de gerar clipes por partes.")
        t_start = time.time()
        wav = os.path.join(work, "audio.part.wav" if part else "audio.wav")
        emit(type="progress", stage="transcribing", pct=0, note="extraindo áudio")
        if part:
            extract_audio(video, wav, start=lo, dur=max(1.0, hi - lo))
        else:
            extract_audio(video, wav)
        A = None
        new_err = None
        S = None
        if new_engine and not part:
            try:
                from signals2 import audio_signals
                A = audio_signals(wav, work)
            except Exception as e:
                new_err = str(e)
            try:
                import funny
                if preset_arg == "engracado" or os.path.isfile(os.path.join(work, "sig2.npz")):
                    S = funny.funny_audio(wav, work)
            except Exception:
                S = None
        rms = rms_per_second(wav)
        wav_total = wav_duration(wav)
        timings = {"audio": round(time.time() - t_start, 1)}
        asr_error = None
        segs, total = [], wav_total
        t_cap = time.time()
        if part:
            d = json.load(open(os.path.join(work, "transcript.json"), encoding="utf-8"))
            segs, total = d.get("segs") or [], d.get("total") or wav_total
        elif asr_mode == "full":
            try:
                segs, total = transcribe(video, wav, work, "precise" if quality == "precise" else "fast", lang)
            except Exception as e:
                asr_error = str(e)[:250]
                segs, total = [], wav_total
                emit(type="progress", stage="transcribing", pct=100,
                     note="transcrição falhou; gerando clipes sem legenda")
        timings["captions"] = round(time.time() - t_cap, 1)
        try:
            os.remove(wav)
        except OSError:
            pass
        if part:
            # a legenda vem do cache global; os sinais usam só o áudio desta parte
            lo = max(0.0, min(lo, max(0.0, total - 1.0)))
            hi = min(max(hi, lo + 1.0), total)
            local = []
            for sg in segs:
                if sg["e"] <= lo or sg["s"] >= hi:
                    continue
                local.append({
                    "s": max(0.0, sg["s"] - lo), "e": min(hi - lo, sg["e"] - lo), "t": sg["t"],
                    "w": [{"s": max(0.0, w["s"] - lo), "e": min(hi - lo, w["e"] - lo), "t": w["t"]}
                          for w in sg.get("w", [])],
                })
            segs_sig, total_sig = local, hi - lo
        else:
            segs_sig, total_sig = segs, total
        emit(type="progress", stage="scoring", pct=0)
        zr, zs_, zh_, zk = build_signals(segs_sig, rms, total_sig, preset)
        onset = np.clip(np.diff(rms, prepend=rms[0]), 0, None)
        zo = z(onset)
        clips = None
        fun_curve = None
        if S is not None and not part and A is not None:
            try:
                import funny
                Tz = int(min(total_sig, len(A["rms"])))
                Lz = np.log10(A["low"][:Tz] + 1e-9)
                zlow_f = z(np.clip(np.diff(Lz, prepend=Lz[0]), 0, None))
                fun_curve = funny.funny_curves(S, zlow_f)["fun"]
            except Exception:
                fun_curve = None
        t_img = time.time()
        if preset_arg == "engracado" and S is not None and A is not None and not part:
            try:
                from signals2 import analyze_funny
                clips = analyze_funny(A, S, total_sig, n, mn, mx, snap, emit)
            except Exception as e:
                emit(type="progress", stage="scoring", pct=0,
                     note=f"motor de humor falhou ({str(e)[:100]}); usando o motor de gameplay")
                try:
                    from signals2 import analyze_gameplay
                    clips = analyze_gameplay(video, A, work, segs_sig, total_sig, n, mn, mx,
                                             cut_share, zs_, zh_, snap, emit,
                                             lazy=(asr_mode == "lazy"), fun=fun_curve)
                except Exception as e2:
                    new_err = str(e2)
        elif new_engine and A is not None:
            try:
                from signals2 import analyze_gameplay
                clips = analyze_gameplay(video, A, work, segs_sig, total_sig, n, mn, mx,
                                         cut_share, zs_, zh_, snap, emit, lazy=(asr_mode == "lazy"),
                                         fun=fun_curve)
            except Exception as e:
                new_err = str(e)
        if clips is None:
            if new_err:
                emit(type="progress", stage="scoring", pct=0,
                     note=f"motor novo falhou ({new_err[:100]}); usando o antigo")
            clips = pick(score_windows(zr, zs_, zh_, zk, mn, mx, preset=preset, zo=zo),
                         segs_sig, n, mn, mx, total_sig)
        timings["image"] = round(time.time() - t_img, 1)
        if part:
            for c in clips:
                c["start"] = round(min(total, c["start"] + lo), 2)
                c["end"] = round(min(total, c["end"] + lo), 2)
        if asr_mode == "lazy" and clips:
            t_c = time.time()
            try:
                segs = transcribe_clips(video, clips, total, "precise" if quality == "precise" else "fast",
                                        lang, work, emit)
            except Exception as e:
                asr_error = str(e)[:250]
                segs = []
                emit(type="progress", stage="transcribing", pct=100,
                     note="legendas falharam; clipes saem sem legenda")
            timings["captions"] = round(timings["captions"] + time.time() - t_c, 1)
            if segs:
                try:
                    save_lazy(work, segs, total)
                except Exception:
                    pass
        for c in clips:
            inside = [s for s in segs if s["e"] > c["start"] and s["s"] < c["end"]]
            c["text"] = " ".join(s["t"] for s in inside)
            c["hook_text"] = inside[0]["t"] if inside else ""
            c["words"] = [w for s in inside for w in s["w"] if c["start"] <= w["s"] <= c["end"]]
        timings["total"] = round(time.time() - t_start, 1)
        json.dump({"clips": clips, "timings": timings, "asr_mode": asr_mode},
                  open(os.path.join(work, "analysis.json"), "w", encoding="utf-8"), ensure_ascii=False)
        emit(type="timings", asr_mode=asr_mode, **timings)
        warn = f"Whisper falhou ({asr_error}); clipes gerados sem legenda." if asr_error else (
               f"só {len(clips)} de {n} possíveis (vídeo curto ou sem trechos sem sobreposição)"
               if n != "auto" and len(clips) < int(n) else None)
        emit(type="result", count=len(clips), warning=warn,
             asr=(asr_mode != "none" and asr_error is None), asr_mode=asr_mode, timings=timings)
    except Exception as e:
        emit(type="error", msg=str(e)[:500])
        sys.exit(1)
