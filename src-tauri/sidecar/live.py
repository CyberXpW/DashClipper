"""Resolve o stream de uma live para o ffmpeg gravar.

stdout SOMENTE JSON lines:
{"type":"result","url":"...","audioUrl":"...","title":"...","live":true}
{"type":"error","msg":"..."}
"""

import json
import sys

sys.stdout.reconfigure(encoding="utf-8")


def emit(**k):
    print(json.dumps(k, ensure_ascii=False), flush=True)


def usable(fmt):
    proto = fmt.get("protocol") or ""
    return bool(fmt.get("url")) and proto.startswith(("m3u8", "http"))


def has_video(fmt):
    return (fmt.get("vcodec") or "none") != "none"


def has_audio(fmt):
    return (fmt.get("acodec") or "none") != "none"


def pick_streams(info):
    # 1) o yt-dlp já escolheu; pode ter separado vídeo e áudio (DASH de live)
    requested = [f for f in (info.get("requested_formats") or []) if f and f.get("url")]
    if requested:
        vid = next((f for f in requested if has_video(f)), None)
        aud = next((f for f in requested if has_audio(f)), None)
        if vid:
            return vid["url"], (aud or {}).get("url") or ""
    # 2) arquivo único
    if info.get("url"):
        return info["url"], ""
    # 3) varre os formatos: HLS de live costuma ter vídeo+áudio combinados
    combined = video = audio = None
    ch = vh = -1
    for fmt in info.get("formats") or []:
        if not isinstance(fmt, dict) or not usable(fmt):
            continue
        h = fmt.get("height") or 0
        hv, ha = has_video(fmt), has_audio(fmt)
        if hv and ha and h > ch:
            combined, ch = fmt, h
        elif hv and h > vh:
            video, vh = fmt, h
        elif ha and audio is None:
            audio = fmt
    if combined:
        return combined["url"], ""
    if video:
        return video["url"], (audio or {}).get("url") or ""
    if audio:
        return audio["url"], ""
    return "", ""


def extract(url, selector):
    import yt_dlp

    opts = {
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "noplaylist": True,
        "format": selector,
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        return ydl.extract_info(url, download=False) or {}


def main(url):
    try:
        info = extract(url, "best[protocol^=m3u8]/best/bv*+ba/b")
    except Exception:  # noqa: BLE001
        # alguns lives (YouTube) só têm vídeo e áudio separados em DASH
        info = extract(url, "bv*+ba/b")
    if info.get("_type") == "playlist":
        entries = [e for e in (info.get("entries") or []) if e]
        info = entries[0] if entries else info
    if not info.get("is_live"):
        raise RuntimeError("não é uma live ativa")
    stream, audio = pick_streams(info)
    if not stream:
        raise RuntimeError("não encontrei o stream da live")
    emit(type="result", url=stream, audioUrl=audio, title=info.get("title") or "", live=True)


if __name__ == "__main__":
    try:
        main(sys.argv[1])
    except Exception as e:  # noqa: BLE001
        emit(type="error", msg=str(e)[:300])
        sys.exit(1)
