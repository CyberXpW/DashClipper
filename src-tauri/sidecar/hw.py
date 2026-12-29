"""Hardware e perfil do Whisper: limite de threads do BLAS, VRAM livre e
configurações que funcionam/falham no CTranslate2 (aprendidas entre execuções)."""

import os
import json
import time
import subprocess

NOWIN = 0x08000000 if os.name == "nt" else 0


def setup_threads(n=4):
    # evita 24 buffers de BLAS (causa do mkl_malloc/OpenBLAS)
    for k in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS", "NUMEXPR_NUM_THREADS"):
        os.environ[k] = str(n)


setup_threads()


def free_vram():
    try:
        r = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.free,name", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=6, creationflags=NOWIN)
        a = r.stdout.strip().splitlines()[0].split(",")
        return int(a[0]), a[1].strip()
    except Exception:
        return None, ""


def classify(e):
    t = str(e).lower()
    if "out of memory" in t or "cudaerrormemoryallocation" in t:
        return "oom"  # VRAM: transitório
    if any(s in t for s in ("mkl_malloc", "openblas", "memory allocation", "bad_alloc", "cannot allocate")):
        return "mem"  # RAM: transitório
    if any(s in t for s in ("cudnn", "cublas", "could not load", "dll", "not found", "no cuda", "driver")):
        return "dll"  # permanente
    return "other"


def _path():
    return os.environ.get("DC_ASR_PROFILE", "asr_profile.json")


def _versions():
    try:
        import importlib.metadata as md
        return {"fw": md.version("faster-whisper"), "ct2": md.version("ctranslate2")}
    except Exception:
        return {"fw": None, "ct2": None}


def load_prof():
    try:
        p = json.load(open(_path(), encoding="utf-8"))
    except Exception:
        p = {"good": None, "bad": {}}
    v = _versions()
    # o pacote pode ter sido atualizado desde a última vez: falhas antigas não valem mais
    if p.get("fw_version") != v["fw"] or p.get("ctranslate2_version") != v["ct2"]:
        p["bad"] = {}
        p["fw_version"] = v["fw"]
        p["ctranslate2_version"] = v["ct2"]
    return p


def save_prof(p):
    path = _path()
    tmp = path + ".tmp"
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(p, f, ensure_ascii=False, indent=1)
        os.replace(tmp, path)
    except Exception:
        pass


def ckey(c):
    return f"{c[0]}/{c[1]}/{c[2]}"


def plan(quality, vram, prof):
    big = "large-v3" if quality == "precise" else "large-v3-turbo"
    L = []
    if quality != "precise" and (vram is None or vram >= 5000):
        L.append((big, "cuda", "float16", 16))
    if vram is None or vram >= 2800:
        L.append((big, "cuda", "int8_float16", 8))
    if vram is None or vram >= 1800:
        L.append(("medium", "cuda", "int8_float16", 4))
    L.append(("small", "cpu", "int8", 1))
    bad = prof.get("bad", {})
    L = [c for c in L if bad.get(ckey(c), {}).get("kind") not in ("dll", "other")]  # nunca repetir falha permanente
    g = prof.get("good")
    if g and tuple(g) in [tuple(c) for c in L]:  # o que funcionou vai primeiro
        L.sort(key=lambda c: 0 if tuple(c) == tuple(g) else 1)
    return L
