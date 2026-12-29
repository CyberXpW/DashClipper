"""Transcreve um arquivo de mídia com tempo por palavra.

Uso: narr_asr.py <task.json>   (file, srcStart, dur, tlStart, out)
Usa a mesma escolha de modelo/placa do analyze.py.
"""

import json
import subprocess
import sys

from analyze import asr, emit, open_asr, read_f32, wav_duration, extract_audio  # também prepara CUDA e stdout
import os

STEP = 300.0  # blocos de 5 min


def has_audio(src):
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=index", "-of", "csv=p=0", src],
                       capture_output=True, text=True, creationflags=0x08000000 if os.name == "nt" else 0)
    return r.returncode != 0 or bool(r.stdout.strip())


def main(cfg):
    src = cfg["file"]
    start = float(cfg.get("srcStart") or 0.0)
    tl_start = float(cfg.get("tlStart") or 0.0)
    out_path = cfg["out"]
    dur = float(cfg.get("dur") or 0.0)

    emit(type="progress", stage="audio", pct=5)
    if not has_audio(src):
        dur = 0.0  # vídeo mudo: não há fala, e isso não é erro
    elif dur <= 0:
        wav = out_path + ".wav"
        try:
            extract_audio(src, wav)
            dur = wav_duration(wav) - start
        finally:
            if os.path.isfile(wav):
                os.remove(wav)

    words, texts = [], []
    if dur >= 0.4:
        end = start + dur
        ctx, a = None, start
        while a < end:
            b = min(end, a + STEP)
            x = read_f32(src, a, min(end, b + 2))
            if len(x) >= 1600:
                if ctx is None:
                    ctx = open_asr("fast", x[:16000 * 30], emit)
                for seg in asr(ctx, x, a, "pt"):
                    if b < end and seg["s"] >= b:
                        continue  # começa no próximo bloco
                    texts.append(seg["t"])
                    for w in seg["w"]:
                        txt = w["t"].strip()
                        # a fala que cruza a emenda dos blocos aparece nos dois
                        if txt and not (words and w["s"] - start + tl_start < words[-1]["e"] - 0.05):
                            words.append({"w": txt, "s": round(w["s"] - start + tl_start, 3),
                                          "e": round(w["e"] - start + tl_start, 3)})
            emit(type="progress", stage="transcribe", pct=int(100 * (b - start) / dur))
            a = b

    payload = {"words": words, "text": " ".join(texts).strip()}
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False)
    emit(type="result", **payload)


if __name__ == "__main__":
    try:
        with open(sys.argv[1], "r", encoding="utf-8") as f:
            main(json.load(f))
    except Exception as exc:
        emit(type="error", msg=str(exc)[:500])
        sys.exit(1)
