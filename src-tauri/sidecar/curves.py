import math


class OneEuro:
    """Filtro One Euro: responde rápido ao movimento e segura ruído quando parado."""

    def __init__(self, mincut: float = 1.5, beta: float = 8.0, dcut: float = 1.0):
        self.mc = max(0.05, float(mincut))
        self.b = max(0.0, float(beta))
        self.dc = max(0.1, float(dcut))
        self.t = None
        self.x = 0.0
        self.dx = 0.0

    @staticmethod
    def _a(rate: float, cut: float) -> float:
        tau = 1.0 / (2.0 * math.pi * max(cut, 1e-4))
        return 1.0 / (1.0 + tau * max(rate, 1e-3))

    def __call__(self, x: float, t: float) -> float:
        if self.t is None:
            self.t, self.x = t, x
            return x
        rate = 1.0 / max(t - self.t, 1e-3)
        ad = self._a(rate, self.dc)
        self.dx = ad * ((x - self.x) * rate) + (1.0 - ad) * self.dx
        a = self._a(rate, self.mc + self.b * abs(self.dx))
        self.x = a * x + (1.0 - a) * self.x
        self.t = t
        return self.x


def rdp(pts: list[tuple[float, float]], eps: float) -> list[tuple[float, float]]:
    """Simplifica [(t, v)] mantendo a forma da curva (Ramer-Douglas-Peucker)."""
    if len(pts) < 3:
        return pts
    (t0, v0), (t1, v1) = pts[0], pts[-1]
    dmax, idx = 0.0, 0
    dt = max(t1 - t0, 1e-6)
    for i in range(1, len(pts) - 1):
        t, v = pts[i]
        vl = v0 + (v1 - v0) * (t - t0) / dt
        d = abs(v - vl)
        if d > dmax:
            dmax, idx = d, i
    if dmax <= eps:
        return [pts[0], pts[-1]]
    return rdp(pts[: idx + 1], eps)[:-1] + rdp(pts[idx:], eps)


def ramp_expr(kf: list[tuple[float, float]], scale: float = 1.0, off: float = 0.0) -> str:
    """Soma de rampas lineares em t (sem if aninhado)."""
    if not kf:
        return f"{off:.2f}"
    e = f"{kf[0][1] * scale + off:.2f}"
    for (a, va), (b, vb) in zip(kf, kf[1:]):
        d = (vb - va) * scale
        if abs(d) >= 0.05:
            e += f"+({d:.2f})*clip((t-{a:.3f})/{max(b - a, 1e-3):.3f},0,1)"
    return e


def _adaptive_ramp(
    pts: list[tuple[float, float]],
    scale: float,
    off: float,
    eps: float = 0.002,
    max_bytes: int = 7200,
) -> str:
    cur_eps = max(1e-4, float(eps))
    for _ in range(10):
        kf = rdp(pts, cur_eps)
        expr = ramp_expr(kf, scale=scale, off=off)
        if len(expr.encode("utf-8")) <= max_bytes or len(kf) <= 2:
            return expr
        cur_eps *= 1.6
    return ramp_expr(rdp(pts, cur_eps)[:120], scale=scale, off=off)


def smooth_track_pts(
    raw_pts: list[list[float]],
    mincut: float = 1.5,
    beta: float = 8.0,
    deadzone: float = 0.0,
) -> tuple[list[tuple[float, float]], list[tuple[float, float]]]:
    """Aplica OneEuro (e zona morta opcional) sobre [[t, x, y, conf], ...]."""
    if not raw_pts:
        return [(0.0, 0.5)], [(0.0, 0.5)]
    fx = OneEuro(mincut=mincut, beta=beta)
    fy = OneEuro(mincut=mincut, beta=beta)
    xs: list[tuple[float, float]] = []
    ys: list[tuple[float, float]] = []
    cur_cx, cur_cy = float(raw_pts[0][1]), float(raw_pts[0][2])
    dz = max(0.0, float(deadzone))

    for p in raw_pts:
        t = float(p[0])
        tx = float(p[1])
        ty = float(p[2])
        if dz > 0.0:
            if abs(tx - cur_cx) > dz:
                cur_cx = tx - math.copysign(dz, tx - cur_cx)
            if abs(ty - cur_cy) > dz:
                cur_cy = ty - math.copysign(dz, ty - cur_cy)
            sx = fx(cur_cx, t)
            sy = fy(cur_cy, t)
        else:
            sx = fx(tx, t)
            sy = fy(ty, t)
        xs.append((t, max(0.0, min(1.0, sx))))
        ys.append((t, max(0.0, min(1.0, sy))))
    return xs, ys


def build_overlay_track_expr(
    raw_pts: list[list[float]],
    W: int,
    H: int,
    dx: float = 0.0,
    dy: float = 0.0,
    mincut: float = 1.5,
    beta: float = 8.0,
    center_anchor: bool = True,
    max_bytes: int = 7200,
) -> tuple[str, str]:
    """Gera expressões (x, y) de overlay no FFmpeg acompanhando o track + deslocamento dx/dy (0..1)."""
    xs, ys = smooth_track_pts(raw_pts, mincut=mincut, beta=beta, deadzone=0.0)
    off_x = float(dx) * W
    off_y = float(dy) * H
    ex = _adaptive_ramp(xs, scale=float(W), off=off_x, eps=0.002, max_bytes=max_bytes)
    ey = _adaptive_ramp(ys, scale=float(H), off=off_y, eps=0.002, max_bytes=max_bytes)
    if center_anchor:
        return f"({ex})-w/2", f"({ey})-h/2"
    return f"({ex})", f"({ey})"


def build_reframe_crop_expr(
    raw_pts: list[list[float]],
    src_w: int,
    src_h: int,
    crop_w: int,
    crop_h: int,
    deadzone: float = 0.06,
    mincut: float = 0.3,
    beta: float = 1.0,
    max_bytes: int = 7200,
) -> tuple[str, str]:
    """Gera (x, y) de crop sempre dentro do quadro da fonte, com suavização lenta e zona morta."""
    xs, ys = smooth_track_pts(raw_pts, mincut=mincut, beta=beta, deadzone=deadzone)
    max_x = max(0, int(src_w) - int(crop_w))
    max_y = max(0, int(src_h) - int(crop_h))
    pxs = [(t, max(0.0, min(float(max_x), x * float(src_w) - float(crop_w) * 0.5))) for t, x in xs]
    pys = [(t, max(0.0, min(float(max_y), y * float(src_h) - float(crop_h) * 0.5))) for t, y in ys]
    eps_x = max(0.5, float(src_w) * 0.002)
    eps_y = max(0.5, float(src_h) * 0.002)
    ex = _adaptive_ramp(pxs, scale=1.0, off=0.0, eps=eps_x, max_bytes=max_bytes)
    ey = _adaptive_ramp(pys, scale=1.0, off=0.0, eps=eps_y, max_bytes=max_bytes)
    return f"clip({ex},0,{max_x})", f"clip({ey},0,{max_y})"
