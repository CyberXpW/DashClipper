"""Motor único de render e prévia do Dash Clipper.

Uso: python engine.py <job.json>
Emite linhas JSON no stdout:
  {"type":"progress","stage":"segments","pct":0..100,"note":"..."}
  {"type":"log","level":"info"|"warn","msg":"..."}
  {"type":"result","out":"...","renderer":"gpu"|"cpu"}
  {"type":"error","msg":"..."}

Como funciona: a timeline é convertida para quadros inteiros. Cada trecho de V1 vira um
vídeo SEM som com o número exato de quadros e um WAV com o número exato de amostras.
Juntar AAC por cópia somaria ~20 ms de atraso por corte; assim não há deriva.
"""

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import wave

import numpy as np

_HERE = os.path.dirname(os.path.abspath(__file__))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)

import curves  # noqa: E402
import motion  # noqa: E402
import sprites  # noqa: E402

sys.stdout.reconfigure(encoding="utf-8")

NOWIN = 0x08000000 if os.name == "nt" else 0
IMG_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}
SR = 48000
CACHE_VERSION = 6
FF = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error"]


def emit(**kw):
    print(json.dumps(kw, ensure_ascii=False), flush=True)


def num(v, default=0.0):
    return float(default if v is None else v)


def is_img(src):
    return os.path.splitext(src or "")[1].lower() in IMG_EXTS


_AUDIO_CACHE = {}


def has_audio_stream(src):
    if not src or is_img(src) or not os.path.isfile(src):
        return False
    if src not in _AUDIO_CACHE:
        r = subprocess.run(
            ["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=index", "-of", "csv=p=0", src],
            capture_output=True, text=True, creationflags=NOWIN)
        _AUDIO_CACHE[src] = bool(r.stdout.strip())
    return _AUDIO_CACHE[src]


_DIMS_CACHE = {}


def probe_dims(src):
    if not src:
        return 1920, 1080
    if src not in _DIMS_CACHE:
        r = subprocess.run(
            ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0:s=x", src],
            capture_output=True, text=True, creationflags=NOWIN)
        w, h = 1920, 1080
        if "x" in (r.stdout or ""):
            try:
                a, b = r.stdout.strip().split("x")[:2]
                w, h = max(16, int(a)), max(16, int(b))
            except ValueError:
                pass
        _DIMS_CACHE[src] = (w, h)
    return _DIMS_CACHE[src]


def has_nvenc():
    # estar na lista de encoders não basta (driver/placa): codifica um quadro de verdade
    r = subprocess.run(FF + ["-f", "lavfi", "-i", "color=s=256x256:d=0.1", "-c:v", "h264_nvenc", "-f", "null", "-"],
                       capture_output=True, creationflags=NOWIN)
    return r.returncode == 0


def run_ffmpeg(args, dur=0.0, cwd=None, on_pct=None):
    with tempfile.TemporaryFile(mode="w+", encoding="utf-8", errors="replace") as err:
        p = subprocess.Popen(FF + ["-progress", "pipe:1", "-nostats"] + args, cwd=cwd,
                             stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=err,
                             text=True, creationflags=NOWIN)
        for line in p.stdout:
            if on_pct and line.startswith("out_time_us="):
                try:
                    on_pct(min(1.0, int(line.split("=")[1]) / 1e6 / max(dur, 0.1)))
                except ValueError:
                    pass
        p.wait()
        if p.returncode != 0:
            err.seek(0)
            raise RuntimeError(err.read()[-600:] or "ffmpeg falhou")


class Encoder:
    """Codifica com NVENC e, se ele falhar, passa para a CPU no resto do render."""

    def __init__(self, gpu, preview):
        self.gpu = gpu
        self.preview = preview

    def args(self):
        if self.gpu:
            return ["-c:v", "h264_nvenc", "-preset", "p2" if self.preview else "p4",
                    "-cq", "26" if self.preview else "20", "-pix_fmt", "yuv420p"]
        return ["-c:v", "libx264", "-preset", "ultrafast" if self.preview else "veryfast",
                "-crf", "25" if self.preview else "19", "-pix_fmt", "yuv420p"]

    def run(self, build, out, dur, cwd, on_pct=None):
        tmp = out + ".tmp.mp4"
        try:
            try:
                run_ffmpeg(build(self.gpu) + self.args() + ["-video_track_timescale", "15360", tmp], dur, cwd, on_pct)
            except RuntimeError as exc:
                if not self.gpu:
                    raise
                emit(type="log", level="warn", msg=f"NVENC falhou, continuando na CPU: {str(exc)[-200:]}")
                self.gpu = False
                run_ffmpeg(build(False) + self.args() + ["-video_track_timescale", "15360", tmp], dur, cwd, on_pct)
            os.replace(tmp, out)
        finally:
            if os.path.isfile(tmp):
                os.remove(tmp)


def even(v):
    return max(2, int(round(v / 2.0)) * 2)


def samples_at(frame, fps):
    return int(round(frame * SR / fps))


# ---------------- Trechos de V1 ----------------

def v1_filter(seg, W, H, fps, frames):
    """O quadro é composto igual ao preview: mídia (contain/cover) x escala, deslocada do centro."""
    layout = seg["layout"]
    s = max(0.1, min(4.0, seg["scale"]))
    bw, bh = even(W * s), even(H * s)
    ox, oy = W * seg["x"] / 100.0, H * seg["y"] / 100.0
    dur = frames / fps
    fi, fo = min(seg["fi"], dur * 0.48), min(seg["fo"], dur * 0.48)
    refr = seg.get("reframe") if seg["kind"] != "gap" else None
    if refr and refr.get("pts"):
        sw, sh = probe_dims(seg["src"])
        z_ref = max(1.0, min(3.0, float(refr.get("zoom") or 1.0)))
        if sw / sh > W / H:
            ch = int(round(sh / z_ref / 2.0) * 2)
            cw = max(2, int(round(ch * W / H / 2.0) * 2))
        else:
            cw = int(round(sw / z_ref / 2.0) * 2)
            ch = max(2, int(round(cw * H / W / 2.0) * 2))
        cw, ch = max(16, min(sw, cw)), max(16, min(sh, ch))
        if cw >= sw - 4 and ch >= sh - 4:
            cw = max(16, int(round(sw / 1.22 / 2.0) * 2))
            ch = max(16, int(round(sh / 1.22 / 2.0) * 2))
        ex, ey = curves.build_reframe_crop_expr(
            refr["pts"], sw, sh, cw, ch,
            deadzone=float(refr.get("deadzone") if refr.get("deadzone") is not None else 0.06),
            mincut=float(refr.get("mincut") if refr.get("mincut") is not None else 0.3),
            beta=float(refr.get("beta") if refr.get("beta") is not None else 1.0),
        )
        pre = (f"setpts=PTS-STARTPTS,fps={fps},crop=w={cw}:h={ch}:x='{ex}':y='{ey}',"
               f"scale={W}:{H}:flags=lanczos,setsar=1,format=yuv420p")
        if abs(seg["x"]) < 0.05 and abs(seg["y"]) < 0.05 and abs(s - 1.0) < 0.005:
            g = f"[0:v]{pre}"
        else:
            g = (f"[0:v]{pre},scale={bw}:{bh},setsar=1[fg];color=c=black:s={W}x{H}:r={fps}[bg];"
                 f"[bg][fg]overlay=x='(W-w)/2+{ox:.2f}':y='(H-h)/2+{oy:.2f}':shortest=1")
        g += ",tpad=stop=-1:stop_mode=clone,format=yuv420p"
        if fi > 0.02:
            g += f",fade=t=in:st=0:d={fi:.3f}"
        if fo > 0.02:
            g += f",fade=t=out:st={dur - fo:.3f}:d={fo:.3f}"
        return g + "[v]"
    fit = "increase" if layout == "crop" else "decrease"
    # yuv420p já aqui: a placa entrega NV12 e o boxblur embaralha as cores nesse formato
    pre = f"setpts=PTS-STARTPTS,fps={fps},scale='trunc(iw*sar/2)*2':'trunc(ih/2)*2',setsar=1,format=yuv420p"
    fg = f"scale={bw}:{bh}:force_original_aspect_ratio={fit}:force_divisible_by=2,setsar=1"
    pos = f"x='(W-w)/2+{ox:.2f}':y='(H-h)/2+{oy:.2f}'"
    if layout in ("fit", "crop"):
        g = (f"color=c=black:s={W}x{H}:r={fps}[bg];[0:v]{pre},{fg}[fg];"
             f"[bg][fg]overlay={pos}:shortest=1")
    else:
        # desfoca em 1/4 do tamanho: mesmo visual, muito mais rápido
        qw, qh = even(W / 4), even(H / 4)
        g = (f"[0:v]{pre},split[a][b];"
             f"[a]scale={qw}:{qh}:force_original_aspect_ratio=increase,crop={qw}:{qh},boxblur=6:3,scale={W}:{H},setsar=1[bg];"
             f"[b]{fg}[fg];[bg][fg]overlay={pos}")
    g += ",tpad=stop=-1:stop_mode=clone,format=yuv420p"
    if fi > 0.02:
        g += f",fade=t=in:st=0:d={fi:.3f}"
    if fo > 0.02:
        g += f",fade=t=out:st={dur - fo:.3f}:d={fo:.3f}"
    return g + "[v]"


def seg_key(seg, *extra):
    sig = [0, 0]
    if seg["src"] and os.path.isfile(seg["src"]):
        st = os.stat(seg["src"])
        sig = [st.st_size, st.st_mtime_ns]
    payload = json.dumps([CACHE_VERSION, sig, sorted((k, v) for k, v in seg.items() if k != "transition"), extra],
                         sort_keys=True)
    return hashlib.sha1(payload.encode()).hexdigest()[:20]


def render_segment_video(seg, W, H, fps, out, enc, cwd, packs_dir=None, fonts_dir=None):
    frames = seg["frames"] + seg["tail"]
    dur = frames / fps
    src = seg["src"]

    if seg["kind"] == "scene":
        req = {
            "pack": seg.get("pack") or "colagem",
            "sceneId": seg.get("sceneId") or "card_center",
            "dur": dur,
            "params": seg.get("params") or {},
            "fadeIn": min(seg.get("fi") or 0.0, dur * 0.48),
            "fadeOut": min(seg.get("fo") or 0.0, dur * 0.48),
        }
        key = hashlib.sha1(f"{seg.get('src')}{req}".encode()).hexdigest()[:10]
        cache_sprites = os.path.join(cwd, "motion_cache", "sprites")
        attempts = ([True, False] if enc.gpu else [False])
        last = None
        for use_gpu in attempts:
            try:
                motion.render_scene(
                    req, out, W=W, H=H, fps=fps,
                    sprite_cache_dir=cache_sprites,
                    work_dir=os.path.join(cwd, f"scene_work_{key}_{'gpu' if use_gpu else 'cpu'}"),
                    media_paths=seg.get("slotPaths") or [],
                    packs_dir=packs_dir, fonts_dir=fonts_dir, gpu=use_gpu,
                )
                return
            except Exception as exc:
                last = exc
                if use_gpu:
                    emit(type="log", level="warn", msg=f"NVENC falhou na cena; refeita na CPU: {str(exc)[-200:]}")
                else:
                    enc.gpu = False
        raise RuntimeError(str(last)[-400:])

    def build(gpu):
        if seg["kind"] == "gap":
            inp = ["-f", "lavfi", "-i", f"color=c=black:s={W}x{H}:r={fps}"]
            graph = "[0:v]format=yuv420p[v]"
        elif is_img(src):
            inp = ["-loop", "1", "-framerate", str(fps), "-t", f"{dur + 0.1:.3f}", "-i", src]
            graph = v1_filter(seg, W, H, fps, seg["frames"])
        else:
            inp = (["-hwaccel", "cuda"] if gpu else []) + ["-ss", f"{seg['srcStart']:.3f}", "-t", f"{dur + 0.1:.3f}", "-i", src]
            graph = v1_filter(seg, W, H, fps, seg["frames"])
        return inp + ["-filter_complex", graph, "-map", "[v]", "-an", "-frames:v", str(frames)]

    enc.run(build, out, dur, cwd)


def render_segment_audio(seg, n_samples, fps, out):
    dur = n_samples / SR
    plan = seg["frames"] / fps
    if seg["kind"] in ("gap", "scene") or seg["gain"] < 0.005 or not has_audio_stream(seg["src"]):
        args = ["-f", "lavfi", "-i", f"anullsrc=r={SR}:cl=stereo", "-af", f"atrim=end_sample={n_samples}"]
    else:
        # first_pts=0 mantém o som no lugar quando ele começa depois da imagem
        af = f"aresample={SR}:async=1:first_pts=0,aformat=sample_fmts=s16:channel_layouts=stereo,volume={min(4.0, seg['gain']):.3f}"
        fi, fo = min(seg["fi"], plan * 0.48), min(seg["fo"], plan * 0.48)
        if fi > 0.02:
            af += f",afade=t=in:st=0:d={fi:.3f}"
        if fo > 0.02:
            af += f",afade=t=out:st={plan - fo:.3f}:d={fo:.3f}"
        af += f",apad,atrim=end_sample={n_samples}"
        args = ["-ss", f"{seg['srcStart']:.3f}", "-t", f"{dur + 0.1:.3f}", "-i", seg["src"], "-vn", "-af", af]
    tmp = out + ".tmp.wav"
    run_ffmpeg(args + ["-c:a", "pcm_s16le", tmp])
    os.replace(tmp, out)


def join_audio(paths, segs, starts, out):
    """Soma os WAVs na posição exata; na transição, um desce enquanto o outro sobe."""
    with wave.open(out, "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        carry = np.zeros((0, 2), np.float32)
        for i, path in enumerate(paths):
            with wave.open(path, "rb") as r:
                a = np.frombuffer(r.readframes(r.getnframes()), np.int16).reshape(-1, 2).astype(np.float32)
            plan = starts[i + 1] - starts[i]
            if len(a) < plan:
                a = np.pad(a, ((0, plan - len(a)), (0, 0)))
            if len(carry):
                n = min(len(carry), len(a))
                ramp = np.linspace(0.0, 1.0, n, dtype=np.float32)[:, None]
                a[:n] = a[:n] * ramp + carry[:n] * (1.0 - ramp)
            carry = a[plan:] if segs[i]["tail"] else np.zeros((0, 2), np.float32)
            w.writeframes(np.clip(a[:plan], -32768, 32767).astype(np.int16).tobytes())


def write_concat(path, files):
    with open(path, "w", encoding="utf-8") as f:
        for p in files:
            f.write("file '" + p.replace("\\", "/").replace("'", "'\\''") + "'\n")


def join_video(paths, segs, fps, out, work, enc):
    # agrupa cortes secos (cópia, sem perda) e só recodifica onde há transição
    def concat(files, dest):
        if len(files) == 1:
            shutil.copyfile(files[0], dest)
            return
        lst = os.path.join(work, "concat.txt")
        write_concat(lst, files)
        run_ffmpeg(["-f", "concat", "-safe", "0", "-i", lst, "-c", "copy", "-video_track_timescale", "15360", dest], cwd=work)

    groups, cur, frames = [], [], 0
    for path, seg in zip(paths, segs):
        cur.append(path)
        frames += seg["frames"]
        if seg["tail"]:
            groups.append((cur, frames, seg["tail"], seg["transition"]))
            cur, frames = [], 0
    if cur:
        groups.append((cur, frames, 0, None))

    if len(groups) == 1:
        concat(groups[0][0], out)
        return

    acc = os.path.join(work, "join_0.mp4")
    concat(groups[0][0], acc)
    acc_frames = groups[0][1]
    for i in range(1, len(groups)):
        nxt = os.path.join(work, "join_next.mp4")
        concat(groups[i][0], nxt)
        tail, kind = groups[i - 1][2], groups[i - 1][3]
        dest = out if i == len(groups) - 1 else os.path.join(work, f"join_{i % 2}_{i}.mp4")
        graph = (f"[0:v]settb=AVTB,fps={fps}[a];[1:v]settb=AVTB,fps={fps}[b];"
                 f"[a][b]xfade=transition={kind}:duration={tail / fps:.4f}:offset={acc_frames / fps:.4f},format=yuv420p[v]")
        total = acc_frames + groups[i][1] + groups[i][2]
        prev = acc
        enc.run(lambda gpu: ["-i", prev, "-i", nxt, "-filter_complex", graph, "-map", "[v]", "-an", "-frames:v", str(total)],
                dest, total / fps, work)
        acc, acc_frames = dest, acc_frames + groups[i][1]


# ---------------- Legendas e textos (ASS) ----------------

def bgr(hex_color):
    h = str(hex_color or "#FFFFFF").lstrip("#")
    if not re.fullmatch(r"[0-9a-fA-F]{6}", h):
        h = "FFFFFF"
    return (h[4:6] + h[2:4] + h[0:2]).upper()


def ass_ts(t):
    cs = int(round(max(0.0, t) * 100))
    h, cs = divmod(cs, 360000)
    m, cs = divmod(cs, 6000)
    s, cs = divmod(cs, 100)
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def ass_text(t):
    t = str(t or "").replace("\\", "\u29f5").replace("{", "(").replace("}", ")").strip()
    return t.replace("\r", "").replace("\n", "\\N")


def ass_bold(font):
    # fontes que já são pesadas não recebem negrito artificial
    return 0 if re.search(r"black|impact", font, re.I) else -1


def group_words(ws, per_line):
    """Mesma regra de groupWords() em src/editor/timelineOps.ts."""
    groups, cur = [], []
    for i, item in enumerate(ws):
        cur.append(item)
        pause = i + 1 < len(ws) and ws[i + 1][0] - item[1] > 0.75
        if len(cur) >= per_line or re.search(r"[.!?…]$", item[2]) or pause:
            groups.append(cur)
            cur = []
    if cur:
        groups.append(cur)
    return groups


CAPTION_EFFECTS = ("highlight", "bounce", "pop", "fade", "typewriter", "blink", "none")


def caption_motion(effect, elapsed):
    """Mesmos números de pulseAt()/wordOpacity() em src/editor/Stage.tsx."""
    t = int(max(0.0, elapsed) / 0.04 + 1e-7) * 0.04
    pulse = max(0.0, 1 - abs(t - 0.12) / 0.12)
    return (-18 * pulse if effect == "bounce" else 0,
            1 + 0.18 * pulse if effect == "pop" else 1,
            min(1.0, t / 0.2) if effect == "fade" else 1)


def caption_word_opacity(effect, time, start, active):
    if effect == "typewriter" and time < start:
        return 0
    if effect == "blink" and active:
        t = int(max(0.0, time - start) / 0.04 + 1e-7) * 0.04
        return 0.25 if int(t / 0.2 + 1e-7) % 2 else 1
    return 1


def write_ass(words, texts, total_dur, tpl, style, path, W, H):
    k = H / 1920.0
    font = str(style.get("fontName") or tpl.get("fontName") or "Arial Black").replace(",", " ")
    primary = bgr(style.get("primaryColor") or tpl.get("primaryColor"))
    high = bgr(style.get("highlightColor") or tpl.get("highlightColor") or "#FFE600")
    outline = bgr(style.get("outlineColor") or tpl.get("outlineColor") or "#000000")
    out_a = str(style.get("outlineAlpha") or tpl.get("outlineAlpha") or "00").upper()
    border_style = int(num(style.get("borderStyle"), tpl.get("borderStyle", 1)))
    shadow = int(num(style.get("shadow"), tpl.get("shadow", 0)))
    size = max(8, round(num(style.get("fontSize"), tpl.get("fontSize", 74)) * k))
    margin = max(0, min(H - 20, round((1.0 - num(style.get("y"), 0.78)) * H)))
    border = max(0, round(num(style.get("outlineWidth"), tpl.get("outlineWidth", 5)) * k))
    side = round(W * 0.055)
    bold_opt = style.get("bold") if style.get("bold") is not None else tpl.get("bold")
    bold = (-1 if bold_opt else 0) if bold_opt is not None else ass_bold(font)

    events = []
    if style.get("enabled", True):
        ws = []
        for w in words:
            s, e = max(0.0, num(w.get("s"))), min(total_dur, num(w.get("e")))
            txt = ass_text(w.get("w"))
            if txt and e > s:
                ws.append((s, max(s + 0.06, e), txt.upper() if style.get("uppercase", True) else txt))
        effect = style.get("effect") or "highlight"
        if effect not in CAPTION_EFFECTS:
            effect = "highlight"
        groups = group_words(ws, max(1, int(num(style.get("wordsPerLine"), 3))))
        for gi, grp in enumerate(groups):
            start = grp[0][0]
            next_start = groups[gi + 1][0][0] if gi + 1 < len(groups) else total_dur
            end = min(grp[-1][1] + 0.15, next_start, total_dur)
            if effect == "none":
                line = " ".join(g[2] for g in grp)
                events.append((0, start, max(start + 0.05, end), "Caption", f"{{\\1c&H{primary}&}}{line}"))
                continue
            boundaries = {start, end}
            for s, e, _ in grp:
                boundaries.update((s, min(e, end)))
                if effect in ("bounce", "pop"):
                    boundaries.update(s + step * 0.04 for step in range(1, 7) if s + step * 0.04 < min(e, end))
                elif effect == "blink":
                    boundaries.update(s + step * 0.2 for step in range(1, int((e - s) / 0.2) + 1) if s + step * 0.2 < end)
            if effect == "fade":
                boundaries.update(start + step * 0.04 for step in range(1, 6) if start + step * 0.04 < end)
            cuts = sorted(t for t in boundaries if start <= t <= end)
            for s, e in zip(cuts, cuts[1:]):
                if ass_ts(s) == ass_ts(e):
                    continue
                active = next((j for j in range(len(grp) - 1, -1, -1) if grp[j][0] <= s + 1e-7 < grp[j][1] - 1e-7), -1)
                origin = start if effect == "fade" else (grp[active][0] if active >= 0 else s - 1)
                dy, scale, opacity = caption_motion(effect, s - origin)
                tag = ""
                if effect in ("bounce", "pop"):
                    tag = (f"\\an2\\pos({W / 2:.2f},{H - margin + dy * k:.2f})"
                           f"\\fscx{scale * 100:.2f}\\fscy{scale * 100:.2f}")
                parts = []
                for j, (word_s, _, text) in enumerate(grp):
                    color = high if j == active else primary
                    alpha = round(255 * (1 - opacity * caption_word_opacity(effect, s, word_s, j == active)))
                    parts.append(f"{{\\1c&H{color}&\\alpha&H{alpha:02X}&}}{text}")
                    if j != len(grp) - 1:
                        parts.append(" ")
                prefix = f"{{{tag}}}" if tag else ""
                events.append((0, s, max(s + 0.01, e), "Caption", prefix + "".join(parts)))

    for tx in texts:
        s = num(tx.get("at"))
        x = W / 2 + W * num(tx.get("x")) / 100.0
        y = H / 2 + H * num(tx.get("y"), -25.0) / 100.0
        fs = max(8, round(num(tx.get("fontSize"), 64) * k))
        events.append((1, s, s + num(tx.get("dur"), 2.5), "Text",
                       f"{{\\an5\\pos({x:.1f},{y:.1f})\\fs{fs}\\c&H{bgr(tx.get('color'))}&}}{ass_text(tx.get('text'))}"))
    if not events:
        return False

    def ass_style(name, fnt, sz, color, bw, align, mv, out_color, out_alpha="00", border_style=1, shadow_px=0, bold_px=0):
        return (f"Style: {name},{fnt},{sz},&H00{color},&H00{color},&H{out_alpha}{out_color},&H80000000,{bold_px},0,0,0,"
                f"100,100,0,0,{border_style},{bw},{shadow_px},{align},{side},{side},{mv},1\n")

    with open(path, "w", encoding="utf-8") as f:
        f.write(
            f"[Script Info]\nScriptType: v4.00+\nPlayResX: {W}\nPlayResY: {H}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n"
            "[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, "
            "Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, "
            "Alignment, MarginL, MarginR, MarginV, Encoding\n"
            + ass_style("Caption", font, size, primary, border, 2, margin, outline, out_a, border_style, shadow, bold)
            + ass_style("Text", "Arial", 64, "FFFFFF", max(1, round(5 * k)), 5, 0, "000000", bold_px=ass_bold("Arial"))
            + "\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n")
        for layer, s, e, name, txt in events:
            f.write(f"Dialogue: {layer},{ass_ts(s)},{ass_ts(e)},{name},,0,0,0,,{txt}\n")
    return True


# ---------------- Composição final ----------------

def composite(base_mp4, base_wav, doc, words, templates, out, W, H, fps, total_frames, work, enc, on_pct, tracks_data=None):
    tracks = {t["id"]: t for t in (doc.get("tracks") or [])}
    tracks_data = tracks_data if isinstance(tracks_data, dict) else {}
    total_dur = total_frames / fps
    overlays, texts, audios, tracked_texts = [], [], [], []

    def quant(it):
        a = int(round(num(it.get("at")) * fps))
        b = int(round((num(it.get("at")) + num(it.get("dur"), 1)) * fps))
        return a / fps, max(1, b - a) / fps

    def timeline_pts(tr):
        t0 = num(tr.get("t0"))
        ref = next((x for x in doc.get("items") or [] if x.get("id") == tr.get("itemId")), None)
        origin = (num(ref.get("at")) + (t0 - num(ref.get("srcStart")))) if ref else 0.0
        out_pts = []
        for p in tr.get("pts") or []:
            if isinstance(p, (list, tuple)) and len(p) >= 3:
                out_pts.append([num(p[0]) + origin, num(p[1]), num(p[2]), num(p[3], 1.0) if len(p) > 3 else 1.0])
        return out_pts

    def window_pts(pts, s, e):
        sub = [p for p in pts if (s - 0.5) <= p[0] <= (e + 0.5)]
        return sub if len(sub) >= 2 else pts

    for it in doc.get("items") or []:
        tr = tracks.get(it.get("trackId")) or {}
        typ, src = it.get("type"), it.get("src") or ""
        if typ == "text":
            bind = it.get("track") if isinstance(it.get("track"), dict) else None
            trk = tracks_data.get(str(bind.get("trackId") or "")) if bind else None
            if not tr.get("mute") and str(it.get("text") or "").strip():
                pts = timeline_pts(trk) if isinstance(trk, dict) else []
                if bind and pts:
                    tracked_texts.append((it, bind, pts))
                else:
                    texts.append(it)
            continue
        if it.get("trackId") == "V1":
            continue
        if not os.path.isfile(src):
            raise RuntimeError(f"Arquivo não encontrado: {src}")
        if typ in ("video", "image"):
            overlays.append(it)
        gain = 0.0 if tr.get("mute") or it.get("mute") else num(it.get("gain"), 1) * num(tr.get("gain"), 1)
        if typ in ("video", "audio") and gain > 0.005 and has_audio_stream(src):
            audios.append((it, gain))

    # faixas de cima da lista cobrem as de baixo
    order = {tid: i for i, tid in enumerate(tracks)}
    overlays.sort(key=lambda it: (-order.get(it.get("trackId"), 0), num(it.get("at"))))

    style = doc.get("captionStyle") or {}
    tpl = templates.get(style.get("templateId")) or {}
    has_ass = write_ass(words, texts, total_dur, tpl, style, os.path.join(work, "overlay.ass"), W, H)

    def build(gpu):
        inputs, fc = ["-i", base_mp4, "-i", base_wav], []
        cur, idx = "[0:v]", 2
        for n, it in enumerate(overlays):
            at, dur = quant(it)
            s = max(0.02, min(4.0, num(it.get("scale"), 0.45)))
            if is_img(it["src"]):
                inputs += ["-loop", "1", "-framerate", str(fps), "-t", f"{dur:.4f}", "-i", it["src"]]
            else:
                inputs += ["-ss", f"{num(it.get('srcStart')):.3f}", "-t", f"{dur:.4f}", "-i", it["src"]]
            f = (f"[{idx}:v]setpts=PTS-STARTPTS,fps={fps},scale='trunc(iw*sar/2)*2':'trunc(ih/2)*2',setsar=1,"
                 f"scale={even(W * s)}:-2,format=rgba")
            fi, fo = min(num(it.get("fi")), dur * 0.45), min(num(it.get("fo")), dur * 0.45)
            if fi > 0.02:
                f += f",fade=t=in:st=0:d={fi:.3f}:alpha=1"
            if fo > 0.02:
                f += f",fade=t=out:st={dur - fo:.3f}:d={fo:.3f}:alpha=1"
            fc.append(f"{f},setpts=PTS+{at:.4f}/TB[ov{n}]")
            half = 0.5 / fps
            bind = it.get("track") if isinstance(it.get("track"), dict) else None
            trk = tracks_data.get(str(bind.get("trackId") or "")) if bind else None
            if bind and isinstance(trk, dict) and trk.get("pts"):
                w_pts = window_pts(timeline_pts(trk), at, at + dur)
                ox_e, oy_e = curves.build_overlay_track_expr(
                    w_pts, W, H, dx=num(bind.get("dx")), dy=num(bind.get("dy")),
                    mincut=num(bind.get("mincut"), 1.5), beta=num(bind.get("beta"), 8.0), center_anchor=True)
                ox_s, oy_s = f"'{ox_e}'", f"'{oy_e}'"
            else:
                ox_s = f"'(W-w)/2+{W * num(it.get('x')) / 100:.2f}'"
                oy_s = f"'(H-h)/2+{H * num(it.get('y')) / 100:.2f}'"
            fc.append(f"{cur}[ov{n}]overlay=x={ox_s}:y={oy_s}"
                      f":enable='between(t,{at - half:.4f},{at + dur - half:.4f})':eof_action=repeat[vc{n}]")
            cur = f"[vc{n}]"
            idx += 1
        # textos presos a um tracking viram sprites sobrepostos (tag, seta, contorno ou texto solto)
        for tn, (it, bind, pts) in enumerate(tracked_texts):
            at, dur = quant(it)
            txt = str(it.get("text") or "").strip()
            if not txt:
                continue
            style = str(bind.get("style") or it.get("trackStyle") or "plain").lower()
            if style not in ("tag", "arrow", "pulse"):
                style = "plain"
            px = max(24, int(round(min(W, H) * 0.036)))
            fpath, _, _ = motion.resolve_font(it.get("fontName") or "Arial Black")
            acc = sprites.hex_rgba(str(it.get("accentColor") or "#38bdf8"), 255)
            sp_path = sprites.cached_sprite(
                os.path.join(work, "sprites"),
                {"k": "track_txt", "txt": txt, "st": style, "px": px, "acc": acc, "fp": fpath, "v": 2},
                lambda txt=txt, style=style, fpath=fpath, px=px, acc=acc: sprites.track_text_sprite(
                    txt, style, fpath, px, accent_rgba=acc),
            )
            inputs += ["-loop", "1", "-framerate", str(fps), "-t", f"{dur:.4f}", "-i", sp_path]
            w_pts = window_pts(pts, at, at + dur)
            ox_e, oy_e = curves.build_overlay_track_expr(
                w_pts, W, H, dx=num(bind.get("dx")), dy=num(bind.get("dy")),
                mincut=num(bind.get("mincut"), 1.5), beta=num(bind.get("beta"), 8.0), center_anchor=True)
            pre = f"[{idx}:v]format=rgba"
            if style == "pulse":
                pre += ",scale=w='iw*(1+0.05*sin(2*PI*2*t))':h='ih*(1+0.05*sin(2*PI*2*t))':eval=frame"
            fc.append(f"{pre},setpts=PTS-STARTPTS+{at:.4f}/TB[tx{tn}]")
            fc.append(f"{cur}[tx{tn}]overlay=x='{ox_e}':y='{oy_e}':format=auto"
                      f":enable='between(t,{at:.4f},{at + dur:.4f})':eof_action=pass[vt{tn}]")
            cur = f"[vt{tn}]"
            idx += 1
        # caminho relativo ao cwd: evita escapar "D:" e aspas no filtro
        fc.append(f"{cur}{'subtitles=overlay.ass,' if has_ass else ''}format=yuv420p[vout]")

        labels = ["[1:a]"]
        for n, (it, gain) in enumerate(audios):
            at, dur = quant(it)
            inputs += ["-ss", f"{num(it.get('srcStart')):.3f}", "-t", f"{dur:.4f}", "-i", it["src"]]
            f = (f"[{idx}:a]aresample={SR}:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo,"
                 f"volume={min(4.0, gain):.3f}")
            fi, fo = min(num(it.get("fi")), dur * 0.48), min(num(it.get("fo")), dur * 0.48)
            if fi > 0.02:
                f += f",afade=t=in:st=0:d={fi:.3f}"
            if fo > 0.02:
                f += f",afade=t=out:st={dur - fo:.3f}:d={fo:.3f}"
            fc.append(f"{f},adelay={int(round(at * 1000))}:all=1[au{n}]")
            labels.append(f"[au{n}]")
            idx += 1
        mix = f"{''.join(labels)}amix=inputs={len(labels)}:duration=first:normalize=0," if audios else "[1:a]"
        fc.append(f"{mix}alimiter=limit=0.97:level=false[aout]")

        graph = os.path.join(work, "graph.txt")
        with open(graph, "w", encoding="utf-8") as f:
            f.write(";\n".join(fc))
        # "-/opção arquivo" substitui -filter_complex_script, removido nas versões novas do ffmpeg
        return inputs + ["-/filter_complex", graph, "-map", "[vout]", "-map", "[aout]",
                         "-frames:v", str(total_frames), "-t", f"{total_dur:.4f}",
                         "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"]

    enc.run(build, out, total_dur, work, on_pct)


def _scene_slot_paths(params, slots_map):
    out = []
    for sl in (params or {}).get("slots") or []:
        if isinstance(sl, str):
            out.append((slots_map or {}).get(sl) or (sl if os.path.isfile(sl) else None))
        elif isinstance(sl, dict):
            cand = None
            for key in ("mediaId", "libId", "localPath", "path"):
                v = sl.get(key)
                if isinstance(v, str) and v:
                    cand = (slots_map or {}).get(v) or (v if os.path.isfile(v) else None)
                    if cand:
                        break
            out.append(cand)
        else:
            out.append(None)
    return out


def build_v1(doc, fps, tracks=None, motion_slots=None):
    tracks_data = tracks if isinstance(tracks, dict) else {}
    track_map = {t["id"]: t for t in (doc.get("tracks") or [])}
    tr = track_map.get("V1") or {}
    items = doc.get("items") or []
    if not items:
        raise RuntimeError("A timeline está vazia.")
    end = max(int(round((num(it.get("at")) + num(it.get("dur"))) * fps)) for it in items)

    def gap(n):
        return {"kind": "gap", "src": "", "srcStart": 0.0, "frames": n, "tail": 0, "layout": "fit", "x": 0.0, "y": 0.0,
                "scale": 1.0, "fi": 0.0, "fo": 0.0, "gain": 0.0, "transition": None}

    segs, cursor = [], 0
    v1 = [it for it in items if it.get("trackId") == "V1" and it.get("type") in ("video", "image", "scene")]
    for it in sorted(v1, key=lambda x: num(x.get("at"))):
        is_scene = it.get("type") == "scene"
        if not is_scene and not os.path.isfile(it.get("src") or ""):
            raise RuntimeError(f"Arquivo não encontrado: {it.get('src')}")
        a = int(round(num(it.get("at")) * fps))
        b = int(round((num(it.get("at")) + num(it.get("dur"))) * fps))
        src_start = num(it.get("srcStart"))
        if a < cursor:  # sobreposição: corta o começo para não empurrar o resto
            src_start += (cursor - a) / fps
            a = cursor
        if b <= a:
            continue
        if a > cursor:
            segs.append(gap(a - cursor))
        t = it.get("transitionOut") or {}
        if is_scene:
            params = it.get("sceneParams") if isinstance(it.get("sceneParams"), dict) else {}
            segs.append({
                "kind": "scene", "src": "", "srcStart": 0.0, "frames": b - a, "tail": 0,
                "layout": "fit", "x": 0.0, "y": 0.0, "scale": 1.0,
                "fi": num(it.get("fi")), "fo": num(it.get("fo")), "gain": 0.0,
                "pack": str(it.get("pack") or "colagem"),
                "sceneId": str(it.get("sceneId") or "card_center"),
                "params": params,
                "slotPaths": _scene_slot_paths(params, motion_slots),
                "transition": t.get("kind") if num(t.get("dur")) >= 0.1 else None,
                "transitionDur": num(t.get("dur")),
            })
            cursor = b
            continue
        seg = {
            "kind": it["type"], "src": it["src"], "srcStart": round(src_start, 4), "frames": b - a, "tail": 0,
            "layout": it.get("layout") or "auto", "x": num(it.get("x")), "y": num(it.get("y")),
            "scale": num(it.get("scale"), 1), "fi": num(it.get("fi")), "fo": num(it.get("fo")),
            "gain": 0.0 if it.get("mute") or tr.get("mute") else num(it.get("gain"), 1) * num(tr.get("gain"), 1),
            "transition": t.get("kind") if num(t.get("dur")) >= 0.1 else None,
            "transitionDur": num(t.get("dur")),
        }
        tid = str(it.get("reframeTrackId") or "").strip()
        tr_data = tracks_data.get(tid) if (it.get("reframe") and tid) else None
        if isinstance(tr_data, dict) and tr_data.get("pts"):
            shift = num(tr_data.get("t0")) - src_start
            pts = [
                [num(p[0]) + shift, num(p[1]), num(p[2]), num(p[3], 1.0) if len(p) > 3 else 1.0]
                for p in tr_data["pts"] if isinstance(p, (list, tuple)) and len(p) >= 3
            ]
            if pts:
                smooth = num(it.get("reframeSmooth") if it.get("reframeSmooth") is not None else 0.35, 0.35)
                seg["reframe"] = {
                    "pts": pts,
                    "mincut": max(0.12, min(1.2, smooth)),
                    "beta": 1.0,
                    "deadzone": max(0.0, min(0.25, num(it.get("reframeDeadzone") if it.get("reframeDeadzone") is not None else 0.06, 0.06))),
                    "zoom": num(it.get("zoom"), 1.0),
                }
        segs.append(seg)
        cursor = b
    if end > cursor:
        segs.append(gap(end - cursor))
    for i, seg in enumerate(segs[:-1]):
        td = seg.pop("transitionDur", 0.0)
        if seg["transition"] and segs[i + 1]["kind"] != "gap":
            seg["tail"] = max(2, min(int(round(td * fps)), int(min(seg["frames"], segs[i + 1]["frames"]) * 0.45)))
    segs[-1].pop("transitionDur", None)
    return segs


def main():
    with open(sys.argv[1], encoding="utf-8") as f:
        job = json.load(f)

    work = job["workDir"]
    seg_dir = os.path.join(work, "segments")
    os.makedirs(seg_dir, exist_ok=True)
    preview = bool(job.get("preview"))
    short, long = (540, 960) if preview else (1080, 1920)
    W, H = (short, long) if (job.get("orient") or "v") == "v" else (long, short)
    fps = max(1, int(job.get("fps") or 30))
    doc = job.get("doc") or {}
    out = job["out"]
    enc = Encoder((job.get("renderer") or "gpu") == "gpu" and has_nvenc(), preview)

    templates = {}
    if os.path.isfile(job.get("templatesPath") or ""):
        with open(job["templatesPath"], encoding="utf-8") as f:
            templates = {t["id"]: t for t in json.load(f)}

    tracks = job.get("tracks") if isinstance(job.get("tracks"), dict) else {}
    motion_slots = job.get("motionSlots") if isinstance(job.get("motionSlots"), dict) else {}
    motion_packs_dir = job.get("motionPacksDir") or os.path.join(_HERE, "motion", "packs")
    motion_fonts_dir = job.get("motionFontsDir") or os.path.join(_HERE, "motion", "fonts")
    segs = build_v1(doc, fps, tracks, motion_slots)
    bounds = [0]
    for s in segs:
        bounds.append(bounds[-1] + s["frames"])
    starts = [samples_at(b, fps) for b in bounds]

    videos, wavs, used = [], [], set()
    for i, seg in enumerate(segs):
        emit(type="progress", stage="segments", pct=2 + int(i / len(segs) * 58), note=f"Trecho {i + 1} de {len(segs)}")
        key = seg_key(seg, W, H, fps, preview)
        n = samples_at(bounds[i + 1] + seg["tail"], fps) - starts[i]
        mp4, wav = os.path.join(seg_dir, f"{key}.mp4"), os.path.join(seg_dir, f"{key}_{n}.wav")
        if not os.path.isfile(mp4):
            render_segment_video(seg, W, H, fps, mp4, enc, work, motion_packs_dir, motion_fonts_dir)
        if not os.path.isfile(wav):
            render_segment_audio(seg, n, fps, wav)
        videos.append(mp4)
        wavs.append(wav)
        used.update((os.path.basename(mp4), os.path.basename(wav)))

    emit(type="progress", stage="join", pct=62, note="Juntando os trechos")
    base_mp4, base_wav = os.path.join(work, "base.mp4"), os.path.join(work, "base.wav")
    join_video(videos, segs, fps, base_mp4, work, enc)
    join_audio(wavs, segs, starts, base_wav)

    part = out + ".part.mp4"
    composite(base_mp4, base_wav, doc, job.get("words") or [], templates, part, W, H, fps, bounds[-1], work, enc,
              lambda p: emit(type="progress", stage="composite", pct=66 + int(p * 33), note="Finalizando o vídeo"),
              tracks_data=tracks)
    os.replace(part, out)

    # o cache guarda só o que a versão atual da timeline usa
    for name in os.listdir(seg_dir):
        if name not in used:
            os.remove(os.path.join(seg_dir, name))
    for name in os.listdir(work):
        if name.startswith("join_") or name in ("base.mp4", "base.wav"):
            os.remove(os.path.join(work, name))

    emit(type="progress", stage="done", pct=100, note="Concluído")
    emit(type="result", out=out, renderer="gpu" if enc.gpu else "cpu")


if __name__ == "__main__":
    try:
        main()
    except Exception as ex:
        emit(type="error", msg=str(ex)[-600:])
        sys.exit(1)
