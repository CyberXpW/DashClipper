import json
import math
import os
import subprocess
import sys

import numpy as np

sys.stdout.reconfigure(encoding="utf-8")

NOWIN = 0x08000000 if os.name == "nt" else 0
SR = 48000


def emit(**kw):
    print(json.dumps(kw, ensure_ascii=False), flush=True)


def pos_to_db(p: float) -> float:
    if p <= 0.005:
        return -100.0
    if p >= 0.8:
        return 6.0 * (p - 0.8) / 0.2
    if p <= 0.05:
        return -60.0 - 40.0 * (1.0 - (p - 0.005) / 0.045)
    return -60.0 * math.pow(1.0 - (p - 0.05) / 0.75, 1.6)


def pos_to_gain(p: float) -> float:
    db = pos_to_db(p)
    if db <= -99.0:
        return 0.0
    return math.pow(10.0, db / 20.0)


def bake_env(pts, dur: float, sr: int = SR) -> np.ndarray:
    t = np.arange(max(1, int(dur * sr))) / sr
    if not pts:
        return np.ones(len(t), dtype=np.float32)
    ordered = sorted(pts, key=lambda x: x[0])
    ts, vs = zip(*ordered)
    return np.interp(t, ts, vs).astype(np.float32)


def write_ir_wav(path: str, decay: float, sr: int = SR):
    import wave
    n = max(128, int(sr * max(0.2, min(6.0, decay))))
    rng = np.random.default_rng(42)
    env = np.power(1.0 - np.arange(n) / n, 2.6)
    samples = np.clip(rng.uniform(-1.0, 1.0, n) * env * 0.6, -1.0, 1.0)
    pcm = (samples * 32767.0).astype(np.int16)
    stereo = np.column_stack((pcm, pcm)).ravel()
    with wave.open(path, "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(stereo.tobytes())


def plugin_to_ffmpeg(slot: dict, work_dir: str, idx: int) -> str:
    pid = slot.get("plugin", "")
    p = slot.get("params") or {}

    if pid == "eq7":
        freqs = [60, 150, 400, 1000, 2500, 6000, 12000]
        parts = []
        for i, f in enumerate(freqs):
            g = float(p.get(f"g{i+1}", 0.0))
            if abs(g) > 0.05:
                parts.append(f"equalizer=f={f}:t=q:w=1.2:g={g:.2f}")
        return ",".join(parts) if parts else "anull"

    if pid == "filter":
        m = int(round(float(p.get("mode", 0))))
        f = float(p.get("freq", 1200))
        if m == 1:
            return f"highpass=f={f:.1f}"
        if m == 2:
            return f"bandpass=f={f:.1f}"
        if m == 3:
            return f"bandreject=f={f:.1f}"
        return f"lowpass=f={f:.1f}"

    if pid == "comp":
        thr = math.pow(10.0, float(p.get("thr", -20)) / 20.0)
        ratio = max(1.0, min(20.0, float(p.get("ratio", 4))))
        att = max(0.1, float(p.get("att", 10)))
        rel = max(5.0, float(p.get("rel", 120)))
        mk = math.pow(10.0, float(p.get("makeup", 0)) / 20.0)
        return f"acompressor=threshold={thr:.5f}:ratio={ratio:.2f}:attack={att:.1f}:release={rel:.1f}:makeup={mk:.3f}"

    if pid == "limiter":
        ceil_db = float(p.get("ceil", -0.5))
        limit = math.pow(10.0, ceil_db / 20.0)
        gain = math.pow(10.0, float(p.get("gain", 0)) / 20.0)
        return f"volume={gain:.4f},alimiter=limit={min(1.0, limit):.4f}"

    if pid == "gate":
        thr = math.pow(10.0, float(p.get("thr", -42)) / 20.0)
        ratio = max(1.0, min(20.0, float(p.get("ratio", 8))))
        return f"agate=threshold={thr:.6f}:ratio={ratio:.2f}"

    if pid == "deesser":
        f = float(p.get("freq", 6500))
        return f"equalizer=f={f:.0f}:t=q:w=3:g=-4.5"

    if pid == "delay":
        t_ms = max(20.0, min(1500.0, float(p.get("time", 250))))
        fb = max(0.05, min(0.85, float(p.get("fb", 0.35))))
        return f"aecho=0.8:0.8:{int(t_ms)}:{fb:.2f}"

    if pid == "reverb":
        ir_path = os.path.join(work_dir, f"ir_{idx}.wav")
        write_ir_wav(ir_path, float(p.get("decay", 1.8)))
        return "aecho=0.8:0.88:40|80:0.4|0.25"

    if pid == "chorus":
        return "chorus=0.5:0.9:50|60:0.4|0.3:0.25|0.4:2|2.3"

    if pid == "flanger":
        return "flanger"

    if pid == "phaser":
        return "aphaser"

    if pid == "distort":
        gain = max(1.0, float(p.get("drive", 2.5)))
        out_g = math.pow(10.0, float(p.get("out", 0)) / 20.0)
        return f"volume={gain:.2f},asoftclip,volume={out_g:.3f}"

    if pid == "bitcrusher":
        bits = int(max(2, min(16, round(float(p.get("bits", 8))))))
        return f"acrusher=bits={bits}:mode=log"

    if pid == "stereo":
        w = max(0.0, 1.0 + float(p.get("width", 35)) / 100.0)
        return f"extrastereo=m={w:.2f}"

    if pid == "balance":
        g = math.pow(10.0, float(p.get("gain", 0)) / 20.0)
        pan = max(-1.0, min(1.0, float(p.get("pan", 0)) / 100.0))
        return f"volume={g:.4f},stereotools=balance_out={pan:.3f}"

    if pid == "pitch":
        semi = float(p.get("semi", 0))
        factor = math.pow(2.0, semi / 12.0)
        return f"asetrate={int(SR * factor)},aresample={SR},atempo={1.0/factor:.4f}"

    return "anull"


def insert_chain_filter(ins: dict, work_dir: str) -> str:
    filters = []
    for idx, slot in enumerate(ins.get("slots") or []):
        if not slot or not slot.get("on"):
            continue
        f = plugin_to_ffmpeg(slot, work_dir, idx)
        if f and f != "anull":
            filters.append(f)

    eq = ins.get("eq") or {}
    lo_g = float((eq.get("lo") or {}).get("g", 0))
    mid_g = float((eq.get("mid") or {}).get("g", 0))
    hi_g = float((eq.get("hi") or {}).get("g", 0))
    if abs(lo_g) > 0.05:
        filters.append(f"bass=g={lo_g:.2f}")
    if abs(mid_g) > 0.05:
        f_mid = float((eq.get("mid") or {}).get("f", 1000))
        q_mid = max(0.3, float((eq.get("mid") or {}).get("q", 1)))
        filters.append(f"equalizer=f={f_mid:.0f}:t=q:w={q_mid:.2f}:g={mid_g:.2f}")
    if abs(hi_g) > 0.05:
        filters.append(f"treble=g={hi_g:.2f}")

    if ins.get("swapLR"):
        filters.append("pan=stereo|c0=c1|c1=c0")

    pan = max(-1.0, min(1.0, float(ins.get("pan", 0)) / 100.0))
    if abs(pan) > 0.01:
        filters.append(f"stereotools=balance_out={pan:.3f}")

    gain = 0.0 if ins.get("mute") else pos_to_gain(float(ins.get("vol", 0.8)))
    if ins.get("phase"):
        gain *= -1.0
    filters.append(f"volume={gain:.5f}")
    return ",".join(filters) if filters else "anull"


def main(cfg: dict):
    mode = cfg.get("mode", "preview")
    mixer = cfg.get("mixer") or {}
    sources = cfg.get("sources") or []
    work_dir = cfg["workDir"]
    os.makedirs(work_dir, exist_ok=True)

    if mode == "preview":
        out_wav = cfg["out"]
        dur = float(cfg.get("dur") or 30.0)
        if not sources:
            subprocess.run(
                ["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", f"anullsrc=r={SR}:cl=stereo", "-t", f"{dur:.2f}", out_wav],
                check=True, creationflags=NOWIN,
            )
            emit(type="result", out=out_wav)
            return

        inputs = []
        fc = []
        mix_labels = []
        inserts_by_id = {int(i["id"]): i for i in (mixer.get("inserts") or [])}
        for idx, s in enumerate(sources):
            inputs += ["-i", s["path"]]
            ins = inserts_by_id.get(int(s.get("insertId", 1)), {"vol": 0.8, "pan": 0, "eq": {}, "slots": []})
            chain = insert_chain_filter(ins, work_dir)
            lbl = f"s{idx}"
            fc.append(f"[{idx}:a]atrim=0:{dur:.2f},asetpts=PTS-STARTPTS,{chain}[{lbl}]")
            mix_labels.append(f"[{lbl}]")

        master_ins = inserts_by_id.get(0, {"vol": 0.8, "pan": 0, "eq": {}, "slots": []})
        master_chain = insert_chain_filter(master_ins, work_dir)
        target_lufs = float(mixer.get("targetLufs", -14))
        if len(mix_labels) > 1:
            fc.append(f"{''.join(mix_labels)}amix=inputs={len(mix_labels)}:normalize=0,{master_chain},loudnorm=I={target_lufs:.1f}:TP=-1.5[outa]")
        else:
            fc.append(f"{mix_labels[0]}{master_chain},loudnorm=I={target_lufs:.1f}:TP=-1.5[outa]")

        cmd = ["ffmpeg", "-y", "-v", "error", *inputs, "-filter_complex", ";".join(fc), "-map", "[outa]", "-ar", str(SR), out_wav]
        p = subprocess.run(cmd, capture_output=True, creationflags=NOWIN)
        if p.returncode != 0:
            raise RuntimeError(p.stderr.decode(errors="replace")[-350:])
        emit(type="result", out=out_wav)
        return

    if mode == "stems":
        dest_dir = cfg["destDir"]
        os.makedirs(dest_dir, exist_ok=True)
        inserts_by_id = {int(i["id"]): i for i in (mixer.get("inserts") or [])}
        by_ins = {}
        for s in sources:
            iid = int(s.get("insertId", 1))
            by_ins.setdefault(iid, []).append(s)

        exported = 0
        for iid, srcs in by_ins.items():
            ins = inserts_by_id.get(iid, {"id": iid, "name": f"Insert_{iid}", "vol": 0.8, "pan": 0, "eq": {}, "slots": []})
            safe_nm = "".join(c if c.isalnum() or c in "-_" else "_" for c in str(ins.get("name", f"Insert_{iid}")))
            out_wav = os.path.join(dest_dir, f"stem_{iid}_{safe_nm}.wav")
            inputs = []
            fc = []
            labels = []
            for idx, s in enumerate(srcs):
                inputs += ["-i", s["path"]]
                lbl = f"a{idx}"
                fc.append(f"[{idx}:a]aresample={SR}[{lbl}]")
                labels.append(f"[{lbl}]")
            chain = insert_chain_filter(ins, work_dir)
            if len(labels) > 1:
                fc.append(f"{''.join(labels)}amix=inputs={len(labels)}:normalize=0,{chain}[outa]")
            else:
                fc.append(f"{labels[0]}{chain}[outa]")
            cmd = ["ffmpeg", "-y", "-v", "error", *inputs, "-filter_complex", ";".join(fc), "-map", "[outa]", "-ar", str(SR), out_wav]
            p = subprocess.run(cmd, capture_output=True, creationflags=NOWIN)
            if p.returncode == 0:
                exported += 1
        emit(type="result", count=exported)


if __name__ == "__main__":
    with open(sys.argv[1], "r", encoding="utf-8") as f:
        cfg = json.load(f)
    try:
        main(cfg)
    except Exception as exc:
        emit(type="error", msg=str(exc))
        sys.exit(1)
