import hashlib
import json
import os
import random
from PIL import Image, ImageDraw, ImageFont


def hex_rgba(hx: str, alpha: int = 255) -> tuple[int, int, int, int]:
    s = str(hx or "#000000").strip().lstrip("#")
    if len(s) == 3:
        s = "".join(c * 2 for c in s)
    if len(s) != 6:
        return (20, 20, 20, alpha)
    try:
        return (int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16), max(0, min(255, int(alpha))))
    except ValueError:
        return (20, 20, 20, alpha)


def rough_poly(w: int, h: int, j: float, step: int = 22, seed: int = 1):
    """Retângulo com borda 'recortada à mão'."""
    r = random.Random(seed)
    J = lambda: r.uniform(-j, j)
    p = []
    p += [(x + J(), J()) for x in range(0, max(1, w), max(6, step))]
    p += [(w + J(), y + J()) for y in range(0, max(1, h), max(6, step))]
    p += [(x + J(), h + J()) for x in range(max(1, w), 0, -max(6, step))]
    p += [(J(), y + J()) for y in range(max(1, h), 0, -max(6, step))]
    return p


def card_sprites(w: int, h: int, border: int, accent, offset, seed: int):
    """Devolve (back, ring, pad) com antialiasing 2x: back = bloco colorido deslocado; ring = contorno branco."""
    ox, oy = int(offset[0]), int(offset[1])
    border = max(4, int(border))
    pad = border + 10
    W = w + 2 * pad + abs(ox)
    H = h + 2 * pad + abs(oy)
    S = 2

    back_hi = Image.new("RGBA", (W * S, H * S), (0, 0, 0, 0))
    d = ImageDraw.Draw(back_hi)
    d.polygon(
        [((x + pad + max(ox, 0)) * S, (y + pad + max(oy, 0)) * S) for x, y in rough_poly(w, h, 7.0, step=22, seed=seed + 1)],
        fill=accent,
    )
    back = back_hi.resize((W, H), Image.LANCZOS)

    ring_hi = Image.new("RGBA", (W * S, H * S), (0, 0, 0, 0))
    d = ImageDraw.Draw(ring_hi)
    d.polygon(
        [((x + pad - 5) * S, (y + pad - 5) * S) for x, y in rough_poly(w + 10, h + 10, 4.0, step=20, seed=seed)],
        fill=(255, 255, 255, 255),
    )
    d.rectangle(
        [(pad + border) * S, (pad + border) * S, (pad + w - border) * S, (pad + h - border) * S],
        fill=(0, 0, 0, 0),
    )
    ring = ring_hi.resize((W, H), Image.LANCZOS)
    return back, ring, pad


def _load_font(font_path: str | None, px: int):
    if font_path and os.path.isfile(font_path):
        try:
            return ImageFont.truetype(font_path, px)
        except Exception:
            pass
    return ImageFont.load_default()


def _wrap_text(text: str, font, max_w: int) -> list[str]:
    words = str(text or "").split()
    if not words:
        return [" "]
    lines = []
    cur = ""
    for w in words:
        cand = f"{cur} {w}".strip() if cur else w
        bb = font.getbbox(cand)
        if bb[2] - bb[0] <= max_w or not cur:
            cur = cand
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines[:3]


def title_sprite(text: str, font_path: str | None, px: int, color, shadow, strip=None, rot: float = 0.0, seed: int = 1, max_w: int = 960):
    S = 2
    px2 = max(36, int(px) * S)
    f = _load_font(font_path, px2)
    lines = _wrap_text(str(text or "TÍTULO"), f, max_w=max(480, int(max_w) * S))
    boxes = [f.getbbox(ln) for ln in lines]
    widths = [max(20, b[2] - b[0]) for b in boxes]
    heights = [max(28, b[3] - b[1]) for b in boxes]
    gap = max(12, int(px2 * 0.18))
    tw = max(widths)
    th = sum(heights) + gap * max(0, len(lines) - 1)
    m = max(28, int(px2 * 0.36))
    W2, H2 = tw + 2 * m + 28, th + 2 * m + 28
    im = Image.new("RGBA", (W2, H2), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    if strip:
        d.polygon([(x + 12, y + 12) for x, y in rough_poly(W2 - 24, H2 - 24, 10.0, step=44, seed=seed)], fill=strip)
    y_cur = m + 8
    for ln, bb, lw, lh in zip(lines, boxes, widths, heights):
        lx = (W2 - lw) // 2 - bb[0]
        ly = y_cur - bb[1]
        d.text((lx + 8, ly + 10), ln, font=f, fill=shadow)
        d.text((lx, ly), ln, font=f, fill=color)
        y_cur += lh + gap
    if abs(rot) > 0.05:
        im = im.rotate(rot, expand=True, resample=Image.BICUBIC)
    return im.resize((max(2, im.width // S), max(2, im.height // S)), Image.LANCZOS)


def halftone_tile(bg_rgba, dot_rgba, size: int = 256, step: int = 32, r: int = 4):
    """Tile halftone perfeito em RGB/RGBA com antialiasing 2x."""
    S = 2
    sz2, st2, r2 = size * S, step * S, r * S
    im = Image.new("RGBA", (sz2, sz2), bg_rgba)
    d = ImageDraw.Draw(im)
    for row, y in enumerate(range(st2 // 2, sz2, st2)):
        off = (st2 // 2) if (row % 2) else 0
        for x in range(off, sz2 + st2, st2):
            xx = x % sz2
            d.ellipse([xx - r2, y - r2, xx + r2, y + r2], fill=dot_rgba)
    return im.resize((size, size), Image.LANCZOS)


def halftone_canvas(bg_rgba, dot_rgba, width: int, height: int, step: int = 36, r: int = 4):
    """Canvas pré-ladrilhado (W+2*step, H+2*step) para crop animado fluido e nítido."""
    step = max(16, int(step))
    cw = width + step * 2
    ch = height + step * 2
    tile = halftone_tile(bg_rgba, dot_rgba, size=step * 4, step=step, r=r)
    canvas = Image.new("RGBA", (cw, ch), bg_rgba)
    tw, th = tile.size
    for y in range(0, ch, th):
        for x in range(0, cw, tw):
            canvas.paste(tile, (x, y))
    return canvas


def paper_piece(w: int, h: int, fill, seed: int = 1):
    S = 2
    W, H = w + 28, h + 28
    im = Image.new("RGBA", (W * S, H * S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    pts = [((x + 14) * S, (y + 14) * S) for x, y in rough_poly(w, h, 8.0, step=26, seed=seed)]
    d.polygon(pts, fill=fill)
    return im.resize((W, H), Image.LANCZOS)


def slot_placeholder(w: int, h: int, slot_idx: int, bg_hex: str, accent_hex: str, text_hex: str, font_path: str | None = None):
    bg = hex_rgba(bg_hex, 255)
    acc = hex_rgba(accent_hex, 200)
    txt = hex_rgba(text_hex, 230)
    im = Image.new("RGBA", (w, h), bg)
    d = ImageDraw.Draw(im)
    for k in range(-h, w + h, 44):
        d.line([(k, 0), (k + h, h)], fill=(acc[0], acc[1], acc[2], 38), width=10)
    d.rectangle([24, 24, w - 24, h - 24], outline=acc, width=4)
    f = _load_font(font_path, max(22, int(min(w, h) * 0.09)))
    lbl = f"SLOT {slot_idx + 1}"
    bb = f.getbbox(lbl)
    tw, th = bb[2] - bb[0], bb[3] - bb[1]
    d.text(((w - tw) // 2 - bb[0], (h - th) // 2 - bb[1]), lbl, font=f, fill=txt)
    return im


def cached_sprite(cache_dir: str, key_obj, build_fn):
    os.makedirs(cache_dir, exist_ok=True)
    h = hashlib.sha1(json.dumps(key_obj, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()[:24]
    path = os.path.join(cache_dir, f"{h}.png")
    if os.path.isfile(path) and os.path.getsize(path) > 64:
        return path
    im = build_fn()
    tmp = path + ".part.png"
    im.save(tmp, format="PNG")
    os.replace(tmp, path)
    return path


def track_text_sprite(
    text: str,
    style: str,
    font_path: str | None,
    px: int,
    text_rgba=(255, 255, 255, 255),
    shadow_rgba=(15, 23, 42, 210),
    accent_rgba=(56, 189, 248, 255),
    bg_rgba=(15, 23, 42, 225),
    max_w: int = 860,
):
    """Desenha sprite de texto ancorado em tracking nos estilos: tag, arrow ou pulse."""
    st = str(style or "tag").strip().lower()
    f = _load_font(font_path, max(18, int(px)))
    lines = _wrap_text(str(text or "MARCADOR"), f, max_w=max(220, int(max_w)))
    boxes = [f.getbbox(ln) for ln in lines]
    widths = [max(10, b[2] - b[0]) for b in boxes]
    heights = [max(14, b[3] - b[1]) for b in boxes]
    gap = max(6, int(px * 0.16))
    tw = max(widths)
    th = sum(heights) + gap * max(0, len(lines) - 1)
    pad_x = max(18, int(px * 0.45))
    pad_y = max(12, int(px * 0.30))

    if st == "arrow":
        arrow_h = max(24, int(px * 0.65))
        stripe_w = max(8, int(px * 0.18))
        W = tw + pad_x * 2 + stripe_w + 18
        H = th + pad_y * 2 + arrow_h + 12
        im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        d = ImageDraw.Draw(im)
        bx0, by0, bx1, by1 = 6, 6, W - 6, H - arrow_h - 6
        d.rounded_rectangle([bx0, by0, bx1, by1], radius=12, fill=bg_rgba, outline=accent_rgba, width=3)
        d.rectangle([bx0 + 6, by0 + 8, bx0 + 6 + stripe_w, by1 - 8], fill=accent_rgba)
        # Ponteira voltada para baixo-esquerda próxima ao ponto rastreado
        tip_x = min(W - 24, bx0 + 34)
        tip_y = H - 4
        d.polygon(
            [(tip_x - 10, by1 - 2), (tip_x + 14, by1 - 2), (tip_x, tip_y)],
            fill=accent_rgba,
        )
        tx_off = bx0 + stripe_w + pad_x + 4
        y_cur = by0 + pad_y
    elif st == "pulse":
        margin = max(14, int(px * 0.35))
        W = tw + pad_x * 2 + margin * 2
        H = th + pad_y * 2 + margin * 2
        im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        d = ImageDraw.Draw(im)
        glow = (accent_rgba[0], accent_rgba[1], accent_rgba[2], 95)
        d.rounded_rectangle([4, 4, W - 5, H - 5], radius=18, outline=glow, width=6)
        d.rounded_rectangle(
            [margin, margin, W - margin - 1, H - margin - 1],
            radius=12,
            fill=bg_rgba,
            outline=accent_rgba,
            width=4,
        )
        tx_off = margin + pad_x
        y_cur = margin + pad_y
    elif st in ("plain", "default"):
        pad = max(6, int(px * 0.12))
        W = tw + pad * 2 + 8
        H = th + pad * 2 + 8
        im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        d = ImageDraw.Draw(im)
        tx_off = pad + 4
        y_cur = pad + 4
    else:  # "tag"
        stripe_w = max(8, int(px * 0.18))
        W = tw + pad_x * 2 + stripe_w + 12
        H = th + pad_y * 2 + 10
        im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        d = ImageDraw.Draw(im)
        d.rounded_rectangle([4, 4, W - 5, H - 5], radius=14, fill=bg_rgba, outline=(255, 255, 255, 70), width=2)
        d.rounded_rectangle([10, 10, 10 + stripe_w, H - 11], radius=4, fill=accent_rgba)
        tx_off = 12 + stripe_w + pad_x // 2
        y_cur = 4 + pad_y

    for ln, bb, _lw, lh in zip(lines, boxes, widths, heights):
        lx = tx_off - bb[0]
        ly = y_cur - bb[1]
        d.text((lx + 2, ly + 3), ln, font=f, fill=shadow_rgba)
        d.text((lx, ly), ln, font=f, fill=text_rgba)
        y_cur += lh + gap
    return im
