"""Ingest do Dash Clipper: baixa um vídeo (yt-dlp) ou copia/remuxa um arquivo local.

stdout SOMENTE JSON lines:
{"type":"progress","stage":"downloading","pct":0-100,...}
{"type":"result","video":"...","title":"...","duration":0.0}
{"type":"error","msg":"..."}
"""

import json
import os
import shutil
import subprocess
import sys
import threading
import time

sys.stdout.reconfigure(encoding="utf-8")


def emit(**k):
    print(json.dumps(k, ensure_ascii=False), flush=True)


def run_ffmpeg(args):
    proc = subprocess.run(
        ["ffmpeg", "-y", "-v", "error", *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if proc.returncode != 0:
        detail = (proc.stderr or "").strip()
        raise RuntimeError(detail[-500:] if detail else "ffmpeg falhou")


def probe_duration(path):
    try:
        proc = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=30,
        )
        return float((proc.stdout or "").strip())
    except Exception:  # noqa: BLE001
        return 0.0


def is_youtube(src):
    s = src.lower()
    return "youtube.com" in s or "youtu.be" in s


def make_opts(work, hook, h_max=1080, use_aria=True):
    o = {
        # prefere H.264+AAC: não precisa reencodar no merge e o decode CUDA do render funciona sempre
        "format": f"bv*[height<={h_max}][vcodec^=avc1]+ba[acodec^=mp4a]/bv*[height<={h_max}]+ba/b[height<={h_max}]/b",
        "merge_output_format": "mp4",
        "outtmpl": os.path.join(work, "source.%(ext)s"),
        "progress_hooks": [hook],
        "quiet": True, "no_warnings": True, "noprogress": True, "noplaylist": True,
        "retries": 5, "fragment_retries": 10,
        "concurrent_fragment_downloads": 16,      # HLS/DASH (Twitch, Kick)
        "http_chunk_size": 10485760,              # só vale sem aria2c
    }
    # YouTube limita a taxa por conexão: com aria2c começa rápido e cai para ~1 MB/s;
    # o nativo com pedaços de 10 MB escapa do limite
    if use_aria and shutil.which("aria2c"):
        o["external_downloader"] = {"default": "aria2c", "m3u8": "native", "dash": "native"}
        o["external_downloader_args"] = {"aria2c": ["-x16", "-s16", "-k1M", "--file-allocation=none", "--summary-interval=0"]}
    return o


def main(src, work, h_max=1080):
    os.makedirs(work, exist_ok=True)
    dest = os.path.join(work, "source.mp4")

    if os.path.isfile(src):
        emit(type="progress", stage="downloading", pct=0, note="copiando arquivo local")
        if src.lower().endswith(".mp4"):
            shutil.copy2(src, dest)
        else:
            run_ffmpeg(["-i", src, "-c", "copy", dest])
        duration = probe_duration(dest)
        title = os.path.splitext(os.path.basename(src))[0]
        size = os.path.getsize(dest)
        emit(type="progress", stage="downloading", pct=100)
        emit(type="result", video=dest, title=title, duration=duration,
             avg_mbs=round(size / 1048576, 1), downloader="nativo")
        return

    import yt_dlp

    h_max = h_max if h_max in (720, 1080) else 1080
    last_pct = -1

    def hook(data):
        nonlocal last_pct
        if data.get("status") == "downloading":
            total = data.get("total_bytes") or data.get("total_bytes_estimate") or 0
            pct = int(100 * data.get("downloaded_bytes", 0) / total) if total else 0
            pct = min(pct, 99)
            if pct != last_pct:
                last_pct = pct
                speed = data.get("speed")
                speed_txt = f"{speed / 1048576:.1f} MB/s" if speed else None
                emit(
                    type="progress",
                    stage="downloading",
                    pct=pct,
                    speed=speed_txt,
                    eta=data.get("eta"),
                )
        elif data.get("status") == "finished":
            emit(type="progress", stage="downloading", pct=99, note="juntando áudio e vídeo")

    approx = 0.0
    try:
        with yt_dlp.YoutubeDL({"quiet": True, "no_warnings": True, "noprogress": True,
                               "noplaylist": True}) as ydl:
            probe = ydl.extract_info(src, download=False) or {}
        approx = float(probe.get("filesize_approx") or 0)
    except Exception:  # noqa: BLE001
        approx = 0.0

    stop = threading.Event()

    def watcher():
        prev_b, prev_t = 0.0, time.time()
        while not stop.wait(1):
            total = 0
            try:
                names = os.listdir(work)
            except OSError:
                continue
            for name in names:
                if name.startswith("source") and (".part" in name or name.startswith("source.f")):
                    try:
                        total += os.path.getsize(os.path.join(work, name))
                    except OSError:
                        pass
            now = time.time()
            speed = (total - prev_b) / max(now - prev_t, 0.001)
            prev_b, prev_t = float(total), now
            pct = min(99, int(100 * total / approx)) if approx else 0
            emit(type="progress", stage="downloading", pct=pct,
                 speed=f"{speed / 1048576:.1f} MB/s", eta=None)

    watched = None

    def run(use_aria):
        nonlocal watched
        opts = make_opts(work, hook, h_max, use_aria)
        if use_aria:
            stop.clear()
            watched = threading.Thread(target=watcher, daemon=True)
            watched.start()
        with yt_dlp.YoutubeDL(opts) as ydl:
            return ydl.extract_info(src, download=True)

    aria = bool(shutil.which("aria2c")) and not is_youtube(src)
    downloader = "aria2c" if aria else "nativo"
    t0 = time.time()
    try:
        info = run(aria)
    except Exception as exc:  # noqa: BLE001
        text = str(exc).lower()
        if aria and any(k in text for k in ("403", "aria2", "exit code")):
            emit(type="progress", stage="downloading", pct=0,
                 note="aria2c falhou, usando downloader padrão")
            downloader = "nativo"
            info = run(False)
        else:
            raise
    finally:
        stop.set()
        if watched is not None:
            watched.join(timeout=2)
    elapsed = max(time.time() - t0, 0.1)

    if not os.path.isfile(dest):
        for name in os.listdir(work):
            if name.startswith("source.") and not name.endswith(".mp4"):
                leftover = os.path.join(work, name)
                emit(type="progress", stage="downloading", pct=99, note="convertendo para mp4")
                run_ffmpeg(["-i", leftover, "-c", "copy", dest])
                os.remove(leftover)
                break

    if not os.path.isfile(dest):
        raise RuntimeError("o download terminou sem gerar source.mp4")

    duration = info.get("duration") or probe_duration(dest)
    size = os.path.getsize(dest)
    emit(type="progress", stage="downloading", pct=100)
    emit(
        type="result",
        video=dest,
        title=info.get("title") or "video",
        duration=float(duration or 0),
        avg_mbs=round(size / 1048576 / elapsed, 1),
        downloader=downloader,
    )


if __name__ == "__main__":
    try:
        main(sys.argv[1], sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else 1080)
    except Exception as exc:  # noqa: BLE001
        emit(type="error", msg=str(exc)[:500])
        sys.exit(1)
