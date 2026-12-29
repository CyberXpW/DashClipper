"""Motor de cenas dos Motion Packs (Pillow + ffmpeg).

Sprites com antialiasing 2x (LANCZOS), fundo halftone em canvas pré-ladrilhado
com crop animado, preview 720p@30 e NVENC automático com queda para a CPU.

Usado por engine.py (exportação) e pela lista de packs do editor.
"""

import hashlib
import json
import os
import subprocess

from sprites import (
    cached_sprite,
    card_sprites,
    halftone_canvas,
    hex_rgba,
    paper_piece,
    slot_placeholder,
    title_sprite,
)

_HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_PACKS_DIR = os.path.join(_HERE, "motion", "packs")
DEFAULT_FONTS_DIR = os.path.join(_HERE, "motion", "fonts")

NOWIN = 0x08000000 if os.name == "nt" else 0
IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif"}
SCENE_ENGINE_VERSION = 4

_WIN_FONT_CANDIDATES = [
    r"C:\Windows\Fonts\impact.ttf",
    r"C:\Windows\Fonts\arialbd.ttf",
    r"C:\Windows\Fonts\segoeuib.ttf",
    r"C:\Windows\Fonts\arial.ttf",
]


def resolve_font(font_name: str | None, pack_dir: str | None = None, fonts_dir: str | None = None):
    """Retorna (font_path, font_fallback, font_warning) usando só fontes locais/do Windows."""
    fdir = fonts_dir or DEFAULT_FONTS_DIR
    candidates = []
    if font_name:
        if os.path.isabs(font_name):
            candidates.append(font_name)
        candidates.append(os.path.join(fdir, font_name))
        if pack_dir:
            candidates.append(os.path.join(pack_dir, "fonts", font_name))
            candidates.append(os.path.join(pack_dir, font_name))
    for dir_path in [fdir] + ([os.path.join(pack_dir, "fonts")] if pack_dir else []):
        if os.path.isdir(dir_path):
            for fn in sorted(os.listdir(dir_path)):
                if fn.lower().endswith((".ttf", ".otf")):
                    candidates.append(os.path.join(dir_path, fn))
                    break
    for path in candidates:
        if path and os.path.isfile(path):
            return path, False, None
    for wp in _WIN_FONT_CANDIDATES:
        if os.path.isfile(wp):
            label = os.path.basename(wp)
            warn = (
                f"Fonte '{font_name or 'padrão'}' não encontrada em motion/fonts/. "
                f"Usando fonte padrão do Windows ({label})."
            )
            return wp, True, warn
    return None, True, "Nenhuma fonte encontrada em motion/fonts/ nem em C:\\Windows\\Fonts; usando fonte bitmap básica."


def load_packs(packs_dir: str | None = None, fonts_dir: str | None = None) -> list[dict]:
    pdir = packs_dir or DEFAULT_PACKS_DIR
    out = []
    if not os.path.isdir(pdir):
        return out
    for name in sorted(os.listdir(pdir)):
        sub = os.path.join(pdir, name)
        pj = os.path.join(sub, "pack.json")
        if not os.path.isdir(sub) or not os.path.isfile(pj):
            continue
        try:
            with open(pj, encoding="utf-8") as f:
                pack = json.load(f)
            if not isinstance(pack, dict) or "id" not in pack:
                continue
            kit = pack.get("kit") or {}
            font_name = (kit.get("fonts") or {}).get("title")
            fpath, fb, fwarn = resolve_font(font_name, pack_dir=sub, fonts_dir=fonts_dir)
            pack["_dir"] = sub
            pack["_fontPath"] = fpath
            pack["fontFallback"] = fb
            pack["fontWarning"] = fwarn
            out.append(pack)
        except Exception:
            continue
    return out


def get_pack_and_scene(pack_id: str, scene_id: str, packs_dir: str | None = None, fonts_dir: str | None = None):
    packs = load_packs(packs_dir=packs_dir, fonts_dir=fonts_dir)
    pack = next((p for p in packs if p.get("id") == pack_id), None) or (packs[0] if packs else None)
    if not pack:
        raise RuntimeError(f"Motion pack '{pack_id}' não encontrado.")
    scenes = pack.get("scenes") or []
    scene = next((s for s in scenes if s.get("id") == scene_id), None) or (scenes[0] if scenes else None)
    if not scene:
        raise RuntimeError(f"Cena '{scene_id}' não encontrada no pack '{pack_id}'.")
    return pack, scene


def resolve_palette(pack: dict, palette_idx: int) -> dict:
    kit = pack.get("kit") or {}
    pals = kit.get("palettes")
    if isinstance(pals, list) and len(pals) > 0:
        idx = max(0, min(len(pals) - 1, int(palette_idx or 0)))
        return pals[idx]
    return kit.get("palette") or {
        "bg": ["#162E54", "#0F223F"],
        "accent": ["#F2A93B", "#4F8EF7"],
        "text": "#FFFFFF",
        "shadow": "#0A1222",
    }


def _fit_card_dims(layer: dict, W: int, H: int, split_mode: bool = False):
    """Converte frações da cena para pixels seguros em 9:16 e em 16:9."""
    wf = float(layer.get("w") or 0.68)
    hf = float(layer.get("h") or 0.44)
    cx = float(layer.get("x") or 0.5)
    cy = float(layer.get("y") or 0.5)
    horiz = W > H
    if horiz and split_mode:
        slot = int(layer.get("slot") or 0)
        cx = 0.28 if slot == 0 else 0.72
        cy = 0.43
        wf = min(0.40, wf)
        hf = min(0.56, hf * 1.45)
    elif horiz:
        wf = min(wf * 0.62, 0.72)
        hf = min(hf * 1.35, 0.68)
    sw = max(120, int(round(W * wf / 2) * 2))
    sh = max(90, int(round(H * hf / 2) * 2))
    return sw, sh, cx, cy


def _is_img(path: str | None) -> bool:
    if not path:
        return False
    return os.path.splitext(path)[1].lower() in IMAGE_EXTS


def E(kind: str, p: str) -> str:
    return {
        "linear": p,
        "outCubic": f"(1-pow(1-({p}),3))",
        "inOutCubic": f"if(lt(({p}),0.5),4*pow(({p}),3),1-pow(-2*({p})+2,3)/2)",
        "outBack": f"(1+2.70158*pow(({p})-1,3)+1.70158*pow(({p})-1,2))",
    }.get(kind, p)


def P_expr(t0: float, d: float) -> str:
    return f"clip((t-{t0:.3f})/{max(d, 1e-3):.3f},0,1)"


def A(a: float, b: float, t0: float, d: float, kind: str = "outCubic") -> str:
    return f"({a:.2f}+({b - a:.2f})*{E(kind, P_expr(t0, d))})"


def _run_ffmpeg_graph(inputs: list[str], fg: str, work_dir: str, out_mp4: str, gpu: bool, audio_input_idx: int | None = None):
    os.makedirs(work_dir, exist_ok=True)
    fg_path = os.path.join(work_dir, "graph.txt")
    with open(fg_path, "w", encoding="utf-8") as f:
        f.write(fg)

    v_enc = (
        ["-c:v", "h264_nvenc", "-preset", "p4", "-cq", "21"]
        if gpu
        else ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20"]
    )
    a_map = ["-map", f"{audio_input_idx}:a", "-c:a", "aac", "-b:a", "192k", "-shortest"] if audio_input_idx is not None else []
    tmp_out = out_mp4 + ".part.mp4"
    try:
        p = subprocess.run(
            [
                "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                *inputs,
                "-/filter_complex", fg_path,
                "-map", "[vout]",
                *a_map,
                *v_enc,
                "-pix_fmt", "yuv420p",
                "-movflags", "+faststart",
                tmp_out,
            ],
            capture_output=True, text=True, creationflags=NOWIN,
        )
        if p.returncode == 0 and os.path.isfile(tmp_out) and os.path.getsize(tmp_out) > 1000:
            os.replace(tmp_out, out_mp4)
            return
        raise RuntimeError((p.stderr or "")[-400:] or "ffmpeg scene render failed")
    finally:
        if os.path.isfile(tmp_out):
            try:
                os.remove(tmp_out)
            except OSError:
                pass


def render_scene(
    scene_req: dict,
    out_mp4: str,
    W: int,
    H: int,
    fps: int,
    sprite_cache_dir: str,
    work_dir: str,
    media_paths: list[str | None] | None = None,
    packs_dir: str | None = None,
    fonts_dir: str | None = None,
    gpu: bool = False,
) -> dict:
    """Renderiza uma cena declarativa (Colagem/Motion Pack) via Pillow + ffmpeg."""
    pack_id = str(scene_req.get("pack") or "colagem")
    scene_id = str(scene_req.get("sceneId") or "card_center")
    params = scene_req.get("params") or {}
    dur = max(0.8, float(scene_req.get("dur") or 3.0))
    pal_idx = int(params.get("palette") or 0)
    seed = int(params.get("seed") or 1)
    title_override = params.get("title")

    pack, scene = get_pack_and_scene(pack_id, scene_id, packs_dir=packs_dir, fonts_dir=fonts_dir)
    pal = resolve_palette(pack, pal_idx)
    bg_cols = pal.get("bg") or ["#162E54", "#0F223F"]
    acc_cols = pal.get("accent") or ["#F2A93B", "#4F8EF7"]
    text_hex = pal.get("text") or "#FFFFFF"
    shadow_hex = pal.get("shadow") or "#0A1222"
    font_path = pack.get("_fontPath")

    bg_hex = str(bg_cols[0]).lstrip("#")
    bg_rgba = hex_rgba(bg_cols[0], 255)
    acc0_rgba = hex_rgba(acc_cols[0], 255)
    acc1_rgba = hex_rgba(acc_cols[1] if len(acc_cols) > 1 else acc_cols[0], 175)
    dot_rgba = (255, 255, 255, 31)
    text_rgba = hex_rgba(text_hex, 255)
    shadow_rgba = hex_rgba(shadow_hex, 235)

    layers = scene.get("layers") or []
    card_layers = [l for l in layers if l.get("t") == "card"]
    split_mode = len(card_layers) > 1

    inputs: list[str] = []
    n_inputs = 0
    fc: list[str] = []

    def add_input(*args: str) -> int:
        nonlocal n_inputs
        idx = n_inputs
        n_inputs += 1
        inputs.extend(args)
        return idx

    def add_loop_img(path: str) -> int:
        return add_input("-loop", "1", "-framerate", str(fps), "-t", f"{dur:.3f}", "-i", path)

    # 1. Fundo
    bg_layer = next((l for l in layers if l.get("t") == "bg"), {"pattern": "halftone", "drift": [0.004, 0.002], "pieces": 2})
    pattern = bg_layer.get("pattern") or "halftone"
    drift = bg_layer.get("drift") or [0.004, 0.002]
    pieces_n = max(0, min(4, int(bg_layer.get("pieces") or 0)))

    cur_v = "[bgbase]"
    fc.append(f"color=c=0x{bg_hex}:s={W}x{H}:r={fps}:d={dur:.3f},format=rgba{cur_v}")

    if pattern == "halftone":
        step = max(24, int(round(36 * min(W, H) / 1080.0)))
        rad = max(3, int(round(4.5 * min(W, H) / 1080.0)))
        canvas_path = cached_sprite(
            sprite_cache_dir,
            ["ht_canvas", bg_cols[0], "dot31", W, H, step, rad, SCENE_ENGINE_VERSION],
            lambda W=W, H=H, step=step, rad=rad: halftone_canvas(bg_rgba, dot_rgba, W, H, step=step, r=rad),
        )
        t_idx = add_loop_img(canvas_path)
        vx = max(8.0, abs(float(drift[0] or 0.004)) * W * 6.0)
        vy = max(4.0, abs(float(drift[1] or 0.002)) * H * 4.0)
        mod_w = step * 2
        fc.append(
            f"[{t_idx}:v]format=rgba,crop=w={W}:h={H}:x='mod(t*{vx:.1f},{mod_w})':y='mod(t*{vy:.1f},{mod_w})'[scrolled];"
            f"{cur_v}[scrolled]overlay=0:0:shortest=1[bg0]"
        )
        cur_v = "[bg0]"

    for pi in range(pieces_n):
        pw = max(140, int(W * (0.28 if H > W else 0.19)))
        ph = max(100, int(H * (0.11 if H > W else 0.16)))
        p_col = acc1_rgba if pi % 2 == 0 else (255, 255, 255, 42)
        p_path = cached_sprite(
            sprite_cache_dir,
            ["paper", pw, ph, p_col, seed + pi * 17, SCENE_ENGINE_VERSION],
            lambda pw=pw, ph=ph, p_col=p_col, pi=pi: paper_piece(pw, ph, p_col, seed=seed + pi * 17),
        )
        p_idx = add_loop_img(p_path)
        from_left = pi % 2 == 0
        x0 = -0.18 * W if from_left else 0.88 * W
        x1 = 0.72 * W if from_left else -0.18 * W
        yf = (0.14 + (pi * 0.24)) % 0.82
        nxt = f"[bgp{pi}]"
        fc.append(f"{cur_v}[{p_idx}:v]overlay=x='{A(x0, x1, 0, dur, 'linear')}':y='{yf * H:.1f}'{nxt}")
        cur_v = nxt

    # 2. Cartões
    mpaths = media_paths or []
    scale_ratio = min(W, H) / 1080.0
    for ci, cl in enumerate(card_layers):
        slot_idx = int(cl.get("slot") or 0)
        sw, sh, cx, cy = _fit_card_dims(cl, W, H, split_mode=split_mode)
        border = max(6, int(round(float(cl.get("border") or 14) * scale_ratio)))
        off = cl.get("offset") or [16, 18]
        ox = int(round(float(off[0]) * scale_ratio))
        oy = int(round(float(off[1]) * scale_ratio))
        rot = float(cl.get("rot") or 0.0)
        cseed = seed + ci * 31

        back_path = cached_sprite(
            sprite_cache_dir,
            ["card_back", sw, sh, border, acc_cols[0], ox, oy, cseed, SCENE_ENGINE_VERSION],
            lambda sw=sw, sh=sh, border=border, ox=ox, oy=oy, cseed=cseed: card_sprites(sw, sh, border, acc0_rgba, (ox, oy), cseed)[0],
        )
        ring_path = cached_sprite(
            sprite_cache_dir,
            ["card_ring", sw, sh, border, acc_cols[0], ox, oy, cseed, SCENE_ENGINE_VERSION],
            lambda sw=sw, sh=sh, border=border, ox=ox, oy=oy, cseed=cseed: card_sprites(sw, sh, border, acc0_rgba, (ox, oy), cseed)[1],
        )
        pad = border + 10

        mpath = mpaths[slot_idx] if slot_idx < len(mpaths) else None
        if mpath and os.path.isfile(mpath):
            if _is_img(mpath):
                m_idx = add_loop_img(mpath)
                m_prep = f"[{m_idx}:v]scale={sw}:{sh}:force_original_aspect_ratio=increase,crop={sw}:{sh},format=rgba[m{ci}]"
            else:
                m_idx = add_input("-stream_loop", "-1", "-t", f"{dur:.3f}", "-i", mpath)
                m_prep = f"[{m_idx}:v]fps={fps},setpts=PTS-STARTPTS,scale={sw}:{sh}:force_original_aspect_ratio=increase,crop={sw}:{sh},format=rgba[m{ci}]"
        else:
            ph_path = cached_sprite(
                sprite_cache_dir,
                ["slot_ph", sw, sh, slot_idx, bg_cols[1] if len(bg_cols) > 1 else bg_cols[0], acc_cols[0], text_hex, SCENE_ENGINE_VERSION],
                lambda sw=sw, sh=sh, slot_idx=slot_idx: slot_placeholder(
                    sw, sh, slot_idx, bg_cols[1] if len(bg_cols) > 1 else bg_cols[0], acc_cols[0], text_hex, font_path=font_path
                ),
            )
            m_idx = add_loop_img(ph_path)
            m_prep = f"[{m_idx}:v]scale={sw}:{sh},format=rgba[m{ci}]"

        b_idx = add_loop_img(back_path)
        r_idx = add_loop_img(ring_path)

        enter = cl.get("enter") or {"kind": "pop", "dur": 0.45, "ease": "outBack"}
        ekind = enter.get("kind") or "pop"
        edur = max(0.15, float(enter.get("dur") or 0.45))
        eease = enter.get("ease") or "outBack"
        S = A(0.55, 1.0, 0.0, edur, eease) if ekind == "pop" else "1"
        wob = f"({rot:.2f}+(1-{E(eease, P_expr(0, edur))})*-9)" if ekind == "pop" else f"{rot:.2f}"

        fc.append(m_prep)
        fc.append(
            f"[{b_idx}:v]format=rgba[b{ci}];"
            f"[b{ci}][m{ci}]overlay={pad}:{pad}:format=auto[bm{ci}];"
            f"[bm{ci}][{r_idx}:v]overlay=0:0:format=auto[cd{ci}];"
            f"[cd{ci}]rotate=a='{wob}*PI/180':bilinear=1:c=none:ow='hypot(iw,ih)':oh='hypot(iw,ih)'[rt{ci}];"
            f"[rt{ci}]scale=w='max(2,trunc(iw*{S}/2)*2)':h='max(2,trunc(ih*{S}/2)*2)':eval=frame:flags=bilinear[sc{ci}]"
        )

        if ekind == "slideL":
            ox_expr = f"{A(-0.6 * W, cx * W, 0, edur, eease)}-w/2"
        else:
            ox_expr = f"{cx * W:.1f}-w/2"

        idle = cl.get("idle") or {}
        amp = float(idle.get("amp") or 0.0) * H if idle.get("kind") == "float" else 0.0
        base_y = A(1.38 * H, cy * H, 0, edur, eease) if ekind in ("slideB", "drop") else f"{cy * H:.1f}"
        oy_expr = f"{base_y}+sin(t*1.8+{ci})*{amp:.2f}-h/2" if amp > 0.1 else f"{base_y}-h/2"

        nxt = f"[vc{ci}]"
        fc.append(f"{cur_v}[sc{ci}]overlay=x='{ox_expr}':y='{oy_expr}'{nxt}")
        cur_v = nxt

    # 3. Títulos
    title_layers = [l for l in layers if l.get("t") == "title"]
    for ti, tl in enumerate(title_layers):
        txt = str(title_override if (ti == 0 and title_override) else (tl.get("text") or "TÍTULO")).strip()
        if not txt:
            continue
        style = tl.get("style") or "strip"
        tx = float(tl.get("x") or 0.5)
        ty = float(tl.get("y") or 0.78)
        if W > H and ty > 0.74:
            ty = 0.84
        trot = float(tl.get("rot") or 0.0)
        tsize = float(tl.get("size") or 0.054)
        px = max(24, int(round(min(W, H) * tsize)))
        strip_col = acc0_rgba if style in ("strip", "box") else None
        t_path = cached_sprite(
            sprite_cache_dir,
            ["title", txt, font_path or "", px, text_hex, shadow_hex, acc_cols[0] if strip_col else "", trot, seed + ti * 13, int(W * 0.86), SCENE_ENGINE_VERSION],
            lambda txt=txt, px=px, strip_col=strip_col, trot=trot, ti=ti: title_sprite(
                txt, font_path, px, text_rgba, shadow_rgba, strip=strip_col, rot=trot, seed=seed + ti * 13, max_w=int(W * 0.86)
            ),
        )
        t_idx = add_loop_img(t_path)
        enter = tl.get("enter") or {"kind": "pop", "dur": 0.38, "delay": 0.14, "ease": "outBack"}
        ekind = enter.get("kind") or "pop"
        edur = max(0.15, float(enter.get("dur") or 0.38))
        edelay = max(0.0, float(enter.get("delay") or 0.0))
        eease = enter.get("ease") or "outBack"

        t_lbl = f"[tt{ti}]"
        if ekind == "pop":
            ts = A(0.6, 1.0, edelay, edur, eease)
            fc.append(f"[{t_idx}:v]format=rgba,scale=w='max(2,trunc(iw*{ts}/2)*2)':h='max(2,trunc(ih*{ts}/2)*2)':eval=frame:flags=bilinear{t_lbl}")
        else:
            fc.append(f"[{t_idx}:v]format=rgba{t_lbl}")

        ty_expr = A(min(0.95 * H, (ty + 0.14) * H), ty * H, edelay, edur, "outCubic")
        nxt = f"[vt{ti}]"
        en = f":enable='gte(t,{edelay:.3f})'" if edelay > 0.01 else ""
        fc.append(f"{cur_v}{t_lbl}overlay=x='{tx * W:.1f}-w/2':y='{ty_expr}-h/2'{en}{nxt}")
        cur_v = nxt

    tail = "setsar=1,format=yuv420p"
    fi = max(0.0, float(scene_req.get("fadeIn") or 0.0))
    fo = max(0.0, float(scene_req.get("fadeOut") or 0.0))
    cap = dur * 0.48
    fi, fo = min(fi, cap), min(fo, cap)
    if fi > 0.02:
        tail += f",fade=t=in:st=0:d={fi:.3f}"
    if fo > 0.02:
        tail += f",fade=t=out:st={max(0.0, dur - fo):.3f}:d={fo:.3f}"
    fc.append(f"{cur_v}{tail}[vout]")

    # 4. Áudio silencioso padronizado
    a_idx = add_input("-f", "lavfi", "-t", f"{dur:.3f}", "-i", "anullsrc=r=48000:cl=stereo")

    os.makedirs(os.path.dirname(out_mp4), exist_ok=True)
    _run_ffmpeg_graph(inputs, ";".join(fc), work_dir, out_mp4, gpu=gpu, audio_input_idx=a_idx)
    return {
        "out": out_mp4,
        "fontFallback": bool(pack.get("fontFallback")),
        "fontWarning": pack.get("fontWarning"),
    }


def scene_cache_key(scene_req: dict, media_paths: list[str | None], W: int, H: int, fps: int, enc: str) -> str:
    sigs = []
    for mp in media_paths:
        if mp and os.path.isfile(mp):
            st = os.stat(mp)
            sigs.append([st.st_size, int(st.st_mtime)])
        else:
            sigs.append([0, 0])
    dur_val = scene_req.get("dur")
    raw = json.dumps(
        {
            "v": SCENE_ENGINE_VERSION,
            "pack": scene_req.get("pack"),
            "sceneId": scene_req.get("sceneId"),
            "dur": round(float(dur_val or 3.0), 3),
            "params": scene_req.get("params") or {},
            "sigs": sigs,
            "W": W,
            "H": H,
            "fps": fps,
            "enc": enc,
        },
        sort_keys=True,
        ensure_ascii=False,
    )
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:20]
