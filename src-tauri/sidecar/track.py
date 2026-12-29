import json
import os
import subprocess
import sys

_HERE = os.path.dirname(os.path.abspath(__file__))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)

import hw  # noqa: E402,F401 - limita threads antes de cv2/numpy
import cv2
import numpy as np

from curves import OneEuro

sys.stdout.reconfigure(encoding="utf-8")
NOWIN = 0x08000000 if os.name == "nt" else 0


def emit(**kw):
    print(json.dumps(kw, ensure_ascii=False), flush=True)


def _probe_dims(video: str) -> tuple[int, int]:
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0:s=x", video],
        capture_output=True, text=True, creationflags=NOWIN,
    )
    out = r.stdout.strip()
    if "x" not in out:
        return 1280, 720
    w, h = out.split("x")[:2]
    return max(2, int(w)), max(2, int(h))


def _make_csrt():
    if hasattr(cv2, "TrackerCSRT_create"):
        return cv2.TrackerCSRT_create()
    if hasattr(cv2, "legacy") and hasattr(cv2.legacy, "TrackerCSRT_create"):
        return cv2.legacy.TrackerCSRT_create()
    if hasattr(cv2, "TrackerCSRT") and hasattr(cv2.TrackerCSRT, "create"):
        return cv2.TrackerCSRT.create()
    raise RuntimeError("TrackerCSRT não disponível neste OpenCV.")


def _read_frames(video: str, ss: float, dur: float, fps: int, w: int, h: int) -> list[np.ndarray]:
    cmd = [
        "ffmpeg", "-v", "error",
        "-ss", f"{ss:.3f}", "-t", f"{dur:.3f}", "-i", video,
        "-vf", f"fps={fps},scale={w}:{h}",
        "-f", "rawvideo", "-pix_fmt", "bgr24", "-",
    ]
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=NOWIN)
    n = w * h * 3
    frames = []
    try:
        while True:
            b = p.stdout.read(n)
            if not b or len(b) < n:
                break
            frames.append(np.frombuffer(b, np.uint8).reshape(h, w, 3).copy())
    finally:
        p.wait()
    if p.returncode != 0 and not frames:
        err = (p.stderr.read() or b"").decode("utf-8", "replace")[-300:]
        raise RuntimeError(f"Falha ao decodificar frames para tracking: {err}")
    return frames


def _clamp_box(bx, by, bw, bh, W, H):
    bw = max(12.0, min(float(W - 2), float(bw)))
    bh = max(12.0, min(float(H - 2), float(bh)))
    bx = max(0.0, min(float(W - bw - 1), float(bx)))
    by = max(0.0, min(float(H - bh - 1), float(by)))
    return (int(round(bx)), int(round(by)), int(round(bw)), int(round(bh)))


def _template_match_recover(gray_frame: np.ndarray, templ: np.ndarray, last_box, W: int, H: int):
    """Tenta reencontrar a região selecionada ao redor da última posição conhecida."""
    th, tw = templ.shape[:2]
    if tw < 8 or th < 8 or tw >= W or th >= H:
        return None
    lx, ly, lw, lh = last_box
    pad_x = max(60, int(lw * 1.8))
    pad_y = max(60, int(lh * 1.8))
    x0 = max(0, int(lx - pad_x))
    y0 = max(0, int(ly - pad_y))
    x1 = min(W, int(lx + lw + pad_x))
    y1 = min(H, int(ly + lh + pad_y))
    if (x1 - x0) <= tw + 4 or (y1 - y0) <= th + 4:
        return None
    roi = gray_frame[y0:y1, x0:x1]
    res = cv2.matchTemplate(roi, templ, cv2.TM_CCOEFF_NORMED)
    _, max_val, _, max_loc = cv2.minMaxLoc(res)
    if max_val >= 0.68:
        nx = x0 + max_loc[0]
        ny = y0 + max_loc[1]
        return (nx, ny, tw, th), float(max_val)
    return None


def _track_direction(frames: list[np.ndarray], indices: list[int], init_box, templ: np.ndarray, W: int, H: int, detect_fps: int, on_step=None):
    """Rastreia em uma direção (para frente ou para trás a partir de anchor_idx)."""
    results = {}
    if not indices:
        return results

    tracker = _make_csrt()
    first_idx = indices[0]
    tracker.init(frames[first_idx], init_box)
    results[first_idx] = (init_box, 1.0, True)
    last_box = init_box
    missed = 0
    hold_frames = max(1, int(round(0.3 * detect_fps)))

    for step_i, idx in enumerate(indices[1:], start=1):
        fr = frames[idx]
        ok, box = tracker.update(fr)
        conf = 0.9 if ok else 0.0
        bx, by, bw, bh = box if ok else last_box

        # Verificação leve para evitar saída impossível da caixa
        if ok and (bw < 6 or bh < 6 or bx + bw < -10 or by + bh < -10 or bx > W + 10 or by > H + 10):
            ok = False
            conf = 0.0

        if not ok:
            missed += 1
            gray = cv2.cvtColor(fr, cv2.COLOR_BGR2GRAY)
            rec = _template_match_recover(gray, templ, last_box, W, H)
            if rec is not None:
                rbox, rscore = rec
                tracker = _make_csrt()
                tracker.init(fr, rbox)
                last_box = rbox
                missed = 0
                results[idx] = (rbox, rscore, True)
            else:
                # Mantém última posição boa por até 0,3 s antes de marcar perda
                is_lost = missed > hold_frames
                results[idx] = (last_box, 0.0 if is_lost else 0.35, not is_lost)
        else:
            missed = 0
            last_box = _clamp_box(bx, by, bw, bh, W, H)
            results[idx] = (last_box, conf, True)

        if on_step and step_i % 8 == 0:
            on_step(step_i)
    return results


def _point_box(px, py, r, W, H):
    r = max(6.0, float(r))
    bx = max(0.0, min(float(W) - 2.0 * r, float(px) - r))
    by = max(0.0, min(float(H) - 2.0 * r, float(py) - r))
    return (bx, by, 2.0 * r, 2.0 * r)


def _features_around(gray: np.ndarray, px: float, py: float, r: float):
    """Cantos ao redor do pixel escolhido; eles seguram o ponto no fluxo óptico."""
    mask = np.zeros(gray.shape[:2], np.uint8)
    cv2.circle(mask, (int(round(px)), int(round(py))), int(max(4, round(r))), 255, -1)
    pts = cv2.goodFeaturesToTrack(gray, maxCorners=40, qualityLevel=0.01, minDistance=3, mask=mask)
    if pts is None or len(pts) < 4:
        pts = cv2.goodFeaturesToTrack(gray, maxCorners=60, qualityLevel=0.002, minDistance=2, mask=mask)
    if pts is None or len(pts) < 4:
        return None
    return pts.reshape(-1, 2).astype(np.float32)


def _track_point_direction(frames: list[np.ndarray], indices: list[int], pt, radius: float, W: int, H: int, on_step=None):
    """Segue exatamente o pixel marcado (fluxo óptico LK com ida e volta)."""
    results = {}
    if not indices:
        return results
    lk = dict(winSize=(21, 21), maxLevel=3, criteria=(cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 30, 0.01))
    prev_gray = cv2.cvtColor(frames[indices[0]], cv2.COLOR_BGR2GRAY)
    cur = np.array([float(pt[0]), float(pt[1])], np.float32)
    feats = _features_around(prev_gray, cur[0], cur[1], radius)
    if feats is None:
        # região lisa (ex.: parede lisa): usa uma grade de pontos em volta
        gx, gy = np.meshgrid(np.linspace(-radius, radius, 5), np.linspace(-radius, radius, 5))
        feats = np.stack([gx.ravel(), gy.ravel()], axis=1).astype(np.float32) + cur
    offsets = feats - cur
    results[indices[0]] = (_point_box(cur[0], cur[1], radius, W, H), 1.0, True)
    missed = 0
    hold = 2
    for step_i, idx in enumerate(indices[1:], 1):
        gray = cv2.cvtColor(frames[idx], cv2.COLOR_BGR2GRAY)
        p0 = feats.reshape(-1, 1, 2).astype(np.float32)
        p1, st, _ = cv2.calcOpticalFlowPyrLK(prev_gray, gray, p0, None, **lk)
        ok = (st.reshape(-1) == 1) if st is not None else np.zeros(len(feats), bool)
        moved = None
        conf = 0.0
        if ok.sum() >= 4:
            back, st2, _ = cv2.calcOpticalFlowPyrLK(gray, prev_gray, p1, None, **lk)
            fb = np.linalg.norm(p0.reshape(-1, 2) - back.reshape(-1, 2), axis=1) if st2 is not None else np.full(len(feats), 99.0, np.float32)
            step = np.linalg.norm(p1.reshape(-1, 2) - p0.reshape(-1, 2), axis=1)
            keep = ok & (fb < 1.0) & (step < max(48.0, radius * 6.0))
            if keep.sum() >= 4:
                centers = p1.reshape(-1, 2)[keep] - offsets[keep]
                cand = np.median(centers, axis=0).astype(np.float32)
                if float(np.linalg.norm(cand - cur)) <= max(12.0, radius * 4.0):
                    moved = cand
                    feats = p1.reshape(-1, 2)[keep].astype(np.float32)
                    offsets = offsets[keep]
                    conf = float(np.clip(0.35 + 0.65 * float(keep.mean()), 0.0, 1.0))
        if moved is not None:
            cur = moved
            missed = 0
            results[idx] = (_point_box(cur[0], cur[1], radius, W, H), conf, True)
        else:
            missed += 1
            if missed <= hold:
                results[idx] = (_point_box(cur[0], cur[1], radius, W, H), 0.35, True)
            else:
                feats2 = _features_around(gray, cur[0], cur[1], max(radius, 10.0))
                if feats2 is not None:
                    feats = feats2
                    offsets = feats - cur
                    missed = 0
                    results[idx] = (_point_box(cur[0], cur[1], radius, W, H), 0.3, True)
                else:
                    results[idx] = (_point_box(cur[0], cur[1], radius, W, H), 0.0, False)
        prev_gray = gray
        if on_step and step_i % 8 == 0:
            on_step(step_i)
    return results


def main(cfg: dict):
    video = cfg["video"]
    if not os.path.isfile(video):
        raise RuntimeError(f"Vídeo não encontrado: {video}")
    ss = max(0.0, float(cfg.get("start") or 0.0))
    dur = max(0.3, min(600.0, float(cfg.get("dur") or 5.0)))
    target_fps = max(15, min(60, int(cfg.get("fps") or 30)))
    detect_fps = max(8, min(30, int(cfg.get("detectFps") or 15)))
    kind = str(cfg.get("kind") or "box")
    point = "center" if kind == "point" else str(cfg.get("point") or "center")
    box_norm = cfg.get("box") or [0.42, 0.42, 0.16, 0.16]
    box_t = max(0.0, min(dur, float(cfg.get("boxT") or 0.0)))
    mincut = float(cfg.get("mincut") if cfg.get("mincut") is not None else 1.5)
    beta = float(cfg.get("beta") if cfg.get("beta") is not None else 8.0)

    src_w, src_h = _probe_dims(video)
    max_side = 640
    if src_w >= src_h:
        w = min(max_side, src_w) // 2 * 2
        h = max(64, int(round(w * src_h / max(1, src_w) / 2) * 2))
    else:
        h = min(max_side, src_h) // 2 * 2
        w = max(64, int(round(h * src_w / max(1, src_h) / 2) * 2))

    emit(type="progress", pct=5, note="decodificando quadros")
    frames = _read_frames(video, ss, dur, detect_fps, w, h)
    if not frames:
        raise RuntimeError("Nenhum quadro pôde ser decodificado no trecho escolhido.")

    n_det = len(frames)
    anchor_idx = max(0, min(n_det - 1, int(round(box_t * detect_fps))))
    bx_f = float(box_norm[0]) * w
    by_f = float(box_norm[1]) * h
    bw_f = max(14.0, float(box_norm[2]) * w)
    bh_f = max(14.0, float(box_norm[3]) * h)
    init_box = _clamp_box(bx_f, by_f, bw_f, bh_f, w, h)

    anchor_gray = cv2.cvtColor(frames[anchor_idx], cv2.COLOR_BGR2GRAY)
    ix, iy, iw, ih = init_box
    templ = anchor_gray[iy : iy + ih, ix : ix + iw].copy()
    px = ix + iw * 0.5
    py = iy + ih * 0.5
    radius = max(8.0, min(float(iw), float(ih)) * 0.5)

    fwd_indices = list(range(anchor_idx, n_det))
    bwd_indices = list(range(anchor_idx, -1, -1))
    total_steps = max(1, len(fwd_indices) + len(bwd_indices) - 2)
    done_steps = 0

    note_fwd = "seguindo o ponto" if kind == "point" else "rastreando região"
    note_bwd = "seguindo o ponto para trás" if kind == "point" else "rastreando para trás"

    def report_fwd(s):
        emit(type="progress", pct=min(90, 10 + int(80 * (s / total_steps))), note=note_fwd)

    def report_bwd(s):
        emit(type="progress", pct=min(90, 10 + int(80 * ((len(fwd_indices) - 1 + s) / total_steps))), note=note_bwd)

    is_point = kind == "point"
    emit(type="progress", pct=10, note="seguindo o ponto" if is_point else "rastreando região")
    if is_point:
        fwd_res = _track_point_direction(frames, fwd_indices, (px, py), radius, w, h, on_step=report_fwd)
        done_steps = len(fwd_indices)
        bwd_res = _track_point_direction(frames, bwd_indices, (px, py), radius, w, h, on_step=report_bwd)
    else:
        fwd_res = _track_direction(frames, fwd_indices, init_box, templ, w, h, detect_fps, on_step=report_fwd)
        done_steps = len(fwd_indices)
        bwd_res = _track_direction(frames, bwd_indices, init_box, templ, w, h, detect_fps, on_step=report_bwd)

    combined = {}
    combined.update(bwd_res)
    combined.update(fwd_res)

    def box_anchor(b):
        x, y, bw, bh = b
        cx = (x + bw * 0.5) / w
        if point == "top":
            cy = (y + bh * 0.15) / h
        elif point == "bottom":
            cy = (y + bh * 0.85) / h
        else:
            cy = (y + bh * 0.5) / h
        return max(0.0, min(1.0, cx)), max(0.0, min(1.0, cy))

    det_samples = []
    for i in range(n_det):
        b, conf, ok_flag = combined.get(i, (init_box, 0.0, False))
        ax, ay = box_anchor(b)
        det_samples.append((i / detect_fps, ax, ay, float(conf), bool(ok_flag)))

    # Interpola 15 fps -> target_fps e aplica OneEuro em x e y
    n_out = max(2, int(round(dur * target_fps)))
    det_ts = np.array([s[0] for s in det_samples], dtype=np.float64)
    det_xs = np.array([s[1] for s in det_samples], dtype=np.float64)
    det_ys = np.array([s[2] for s in det_samples], dtype=np.float64)
    det_cs = np.array([s[3] for s in det_samples], dtype=np.float64)

    fx = OneEuro(mincut=mincut, beta=beta)
    fy = OneEuro(mincut=mincut, beta=beta)

    pts = []
    lost = []
    cur_lost_start = None

    for j in range(n_out):
        t = min(dur, j / target_fps)
        rx = float(np.interp(t, det_ts, det_xs))
        ry = float(np.interp(t, det_ts, det_ys))
        rc = float(np.interp(t, det_ts, det_cs))
        sx = round(max(0.0, min(1.0, fx(rx, t))), 5)
        sy = round(max(0.0, min(1.0, fy(ry, t))), 5)
        pts.append([round(t, 4), sx, sy, round(rc, 3)])
        if rc < 0.2:
            if cur_lost_start is None:
                cur_lost_start = t
        else:
            if cur_lost_start is not None:
                lost.append([round(cur_lost_start, 3), round(t, 3)])
                cur_lost_start = None
    if cur_lost_start is not None:
        lost.append([round(cur_lost_start, 3), round(dur, 3)])

    out_obj = {
        "fps": target_fps,
        "t0": ss,
        "dur": dur,
        "kind": kind,
        "point": point,
        "anchor": [round(px / w, 5), round(py / h, 5)],
        "box": [float(v) for v in box_norm],
        "boxT": box_t,
        "pts": pts,
        "lost": lost,
        "w": src_w,
        "h": src_h,
    }
    out_path = cfg["out"]
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    tmp_path = out_path + ".part.json"
    with open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(out_obj, f, ensure_ascii=False)
    os.replace(tmp_path, out_path)

    emit(type="result", out=out_path, count=len(pts), lostCount=len(lost))


if __name__ == "__main__":
    try:
        main(json.load(open(sys.argv[1], encoding="utf-8")))
    except Exception as e:
        emit(type="error", msg=str(e)[:400])
        sys.exit(1)
