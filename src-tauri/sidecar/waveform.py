"""Waveform do Dash Clipper: picos para a timeline do editor.

Uso: waveform.py <video> <start> <end>
stdout SOMENTE JSON lines:
{"type":"result","start":12.0,"pps":50,"peaks":[0-100,...]}
{"type":"error","msg":"..."}
"""

import json
import os
import subprocess
import sys

sys.stdout.reconfigure(encoding="utf-8")

import numpy as np

PPS = 50                          # picos por segundo
BUCKET = 160                      # 8000 Hz / 50 = 160 amostras por pico
NOWIN = 0x08000000 if os.name == "nt" else 0


def emit(**k):
    print(json.dumps(k, ensure_ascii=False), flush=True)


def main(video, start, end):
    dur = max(0.0, end - start)
    cmd = ["ffmpeg", "-v", "error", "-ss", f"{start:.3f}", "-t", f"{dur:.3f}", "-i", video,
           "-vn", "-ac", "1", "-ar", "8000", "-f", "s16le", "-"]
    p = subprocess.run(cmd, capture_output=True, creationflags=NOWIN)
    if p.returncode != 0:
        raise RuntimeError(p.stderr.decode("utf-8", "replace")[-400:])
    a = np.frombuffer(p.stdout, dtype=np.int16).astype(np.float32) / 32768
    n = int(np.ceil(len(a) / BUCKET))
    peaks = []
    for i in range(n):
        chunk = a[i * BUCKET:(i + 1) * BUCKET]
        peaks.append(float(np.sqrt(np.mean(chunk * chunk))) if chunk.size else 0.0)
    mx = max(peaks) if peaks else 0.0
    peaks = [round(100 * (pk / mx) ** 0.5) if mx > 1e-9 else 0 for pk in peaks]
    emit(type="result", start=start, pps=PPS, peaks=peaks)


if __name__ == "__main__":
    try:
        main(sys.argv[1], float(sys.argv[2]), float(sys.argv[3]))
    except Exception as e:
        emit(type="error", msg=str(e)[:500])
        sys.exit(1)
