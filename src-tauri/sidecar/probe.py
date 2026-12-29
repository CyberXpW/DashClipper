"""Lê metadados do vídeo antes do download.

Uso: probe.py <url_ou_caminho>
stdout SOMENTE JSON lines:
{"type":"result","title":"...","duration":0,"thumb":"...","uploader":"...","is_live":false,"filesize":0}
{"type":"error","msg":"..."}
"""

import sys, json, os, subprocess
sys.stdout.reconfigure(encoding="utf-8")


def emit(**k):
    print(json.dumps(k, ensure_ascii=False), flush=True)


def main(src):
    if os.path.isfile(src):
        r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", src],
                           capture_output=True, text=True, creationflags=0x08000000 if os.name == "nt" else 0)
        emit(type="result", title=os.path.splitext(os.path.basename(src))[0], duration=float(r.stdout.strip() or 0),
             thumb=None, uploader=None, is_live=False)
        return
    import yt_dlp
    with yt_dlp.YoutubeDL({"quiet": True, "no_warnings": True, "noplaylist": True, "skip_download": True,
                           "extract_flat": False, "socket_timeout": 15}) as y:
        i = y.extract_info(src, download=False)
    emit(type="result", title=i.get("title", "video"), duration=float(i.get("duration") or 0),
         thumb=i.get("thumbnail"), uploader=i.get("uploader") or i.get("channel"),
         is_live=bool(i.get("is_live")), filesize=i.get("filesize_approx"))


if __name__ == "__main__":
    try:
        main(sys.argv[1])
    except Exception as e:
        emit(type="error", msg=str(e)[:400])
        sys.exit(1)
