import hw  # primeiro: limita threads do BLAS antes de carregar numpy
import os
import wave
import numpy as np

SR = 16000
HOP = SR // 100          # 10 ms -> envelope de 100 Hz
WIN = 512


def zs(x):
    x = np.asarray(x, float)
    s = x.std()
    return (x - x.mean()) / s if s > 1e-9 else np.zeros_like(x)


def smooth(x, k):
    if len(x) < 2:
        return np.asarray(x, float)
    return np.convolve(np.asarray(x, float), np.ones(k) / k, mode="same")


def _read_mono(path):
    with wave.open(path) as w:
        sr, n, ch, sw = w.getframerate(), w.getnframes(), w.getnchannels(), w.getsampwidth()
        raw = w.readframes(n)
    dtype = {1: np.int8, 2: np.int16, 4: np.int32}.get(sw, np.int16)
    a = np.frombuffer(raw, dtype=dtype).astype(np.float32) / float(2 ** (8 * sw - 1))
    if ch > 1:
        a = a.reshape(-1, ch).mean(1)
    if sr != SR and len(a) > 1:
        idx = np.arange(int(len(a) * SR / sr)) * (sr / SR)
        a = np.interp(idx, np.arange(len(a)), a).astype(np.float32)
    if len(a) < SR:
        a = np.pad(a, (0, SR - len(a)))
    return a


def _sec(x):
    x = np.asarray(x, float)
    n = len(x) // 100
    if n < 1:
        return np.zeros(1, float)
    return x[: n * 100].reshape(n, 100).mean(1)


def funny_audio(wav, work):
    """Envelope (100 Hz), fração de voz (300-3400 Hz) e centroide por quadro."""
    cache = os.path.join(work, "sig2.npz")
    if os.path.isfile(cache):
        try:
            d = np.load(cache)
            return {k: d[k] for k in d.files}
        except Exception:
            pass
    a = _read_mono(wav)
    pad = np.pad(a, (0, max(0, WIN - len(a))))
    fr = np.lib.stride_tricks.sliding_window_view(pad, WIN)[::HOP]
    env = np.sqrt((fr.astype(np.float32) ** 2).mean(1)).astype(np.float32)
    w = np.hanning(WIN).astype(np.float32)
    mag = np.abs(np.fft.rfft(fr * w, axis=1))
    freqs = np.fft.rfftfreq(WIN, 1 / SR)
    voice = (freqs >= 300) & (freqs <= 3400)
    tot = mag.sum(1) + 1e-9
    frac = (mag[:, voice].sum(1) / tot).astype(np.float32)
    cent = ((mag * freqs).sum(1) / tot / 1000.0).astype(np.float32)
    out = {"env100": env, "frac": frac, "cent": cent}
    try:
        np.savez(cache, **out)
    except Exception:
        pass
    return out


def funny_curves(S, zlow):
    """Curvas por segundo: risada, grito, reação e humor combinado (z)."""
    e = np.asarray(S["env100"], float)
    # risada: modulação rítmica de 3-8 Hz na energia da voz
    mod = np.clip(e - smooth(e, 51), 0, None)
    den = float(np.dot(mod, mod)) + 1e-9
    ac = np.zeros(len(e))
    for lag in range(12, 34):                 # 0.12-0.33 s entre pulsos
        ac += mod * np.roll(mod, -lag)
    ac = np.clip(ac / den * 22, 0, None)
    laugh = zs(smooth(_sec(ac) * np.clip(_sec(S["frac"]), 0, 1), 3))
    loud = _sec(e)
    bright = _sec(S["cent"])
    scream = zs(np.clip(loud - np.median(loud), 0, None)
                * np.clip(bright - np.median(bright), 0, None))
    dz = np.diff(smooth(loud, 3), prepend=smooth(loud, 3)[0])
    react = zs(np.clip(dz, 0, None))
    zl = np.asarray(zlow, float)
    if len(zl) < len(laugh):
        zl = np.pad(zl, (0, len(laugh) - len(zl)))
    fun = zs(0.45 * laugh + 0.25 * scream + 0.20 * react + 0.10 * zl[: len(laugh)])
    return {"laugh": laugh, "scream": scream, "react": react, "fun": fun}
