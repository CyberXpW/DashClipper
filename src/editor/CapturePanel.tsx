import { Camera, Circle, Mic, Play, Square, Type } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { captureSave, mediaImport } from "../api";
import type { MediaItem } from "../types";

/** Captura no editor: grava mic/câmera (webm), com teleprompter e detecção simples do idioma do roteiro (PT/EN). */

const PT = new Set(["de", "que", "não", "uma", "para", "com", "você", "isso", "mais", "como", "mas", "muito", "aqui", "então", "porque", "também", "já", "todo", "hoje", "fala", "valeu", "tudo", "nós", "meu", "sua"]);
const EN = new Set(["the", "and", "you", "that", "this", "with", "have", "for", "not", "are", "but", "from", "they", "what", "when", "just", "like", "very", "here", "today", "your", "will", "about", "there"]);

export function detectLang(text: string): "PT" | "EN" | "" {
  const words = text.toLowerCase().match(/[a-zà-ÿ]+/gi) ?? [];
  let pt = 0;
  let en = 0;
  for (const w of words) {
    if (PT.has(w)) pt += 1;
    if (EN.has(w)) en += 1;
  }
  if (pt + en < 3) return "";
  return pt >= en ? "PT" : "EN";
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(blob);
  });
}

export function CapturePanel({ projectId, onAdded, onAdd, onError }: {
  projectId: string;
  onAdded: (items: MediaItem[]) => void;
  onAdd: (m: MediaItem) => void;
  onError: (msg: string) => void;
}) {
  const [withCam, setWithCam] = useState(true);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [script, setScript] = useState("");
  const [rolling, setRolling] = useState(false);
  const [speed, setSpeed] = useState(45);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const recRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef(0);

  const lang = useMemo(() => detectLang(script), [script]);

  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = stream;
  }, [stream]);

  useEffect(() => {
    return () => {
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [stream]);

  useEffect(() => {
    if (!recording) return;
    const t = window.setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(t);
  }, [recording]);

  useEffect(() => {
    if (!rolling) return;
    let last = performance.now();
    const tick = (now: number) => {
      const el = scrollRef.current;
      if (el) el.scrollTop += (speed * (now - last)) / 1000;
      last = now;
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [rolling, speed]);

  async function startPreview() {
    setNote(null);
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("Este WebView não expõe câmera/microfone.");
      const s = await navigator.mediaDevices.getUserMedia({
        video: withCam ? { width: 1280, height: 720 } : false,
        audio: true,
      });
      setStream(s);
    } catch (e) {
      onError(`Não consegui abrir a câmera/microfone: ${String(e)}`);
    }
  }

  function stopPreview() {
    setRolling(false);
    stream?.getTracks().forEach((t) => t.stop());
    setStream(null);
  }

  async function finishRec(mime: string) {
    setSaving(true);
    setNote(null);
    try {
      const blob = new Blob(chunksRef.current, { type: mime });
      if (!blob.size) throw new Error("A gravação saiu vazia.");
      const b64 = await blobToBase64(blob);
      const name = `captura_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}`;
      const saved = await captureSave({ projectId, name, mime, dataBase64: b64 });
      const added = await mediaImport(projectId, [saved.path]);
      onAdded(added);
      added.forEach((m) => onAdd(m));
      setNote(`Captura salva (${(saved.bytes / 1024 / 1024).toFixed(1)} MB) e adicionada à timeline.`);
    } catch (e) {
      onError(String(e));
    } finally {
      setSaving(false);
    }
  }

  function startRec() {
    if (!stream) {
      onError("Ligue a câmera/microfone antes de gravar.");
      return;
    }
    try {
      const candidates = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm", "audio/webm"];
      const mime = candidates.find((c) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(c)) ?? "";
      const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      chunksRef.current = [];
      rec.ondataavailable = (e) => {
        if (e.data.size) chunksRef.current.push(e.data);
      };
      rec.onstop = () => void finishRec(rec.mimeType || mime || "video/webm");
      rec.start(500);
      recRef.current = rec;
      setSeconds(0);
      setRecording(true);
    } catch (e) {
      onError(String(e));
    }
  }

  function stopRec() {
    if (recRef.current && recording) {
      setRecording(false);
      recRef.current.stop();
    }
  }

  return (
    <div className="ed-auto" data-testid="capture-panel">
      <div className="ed-sub">
        Grave a câmera/microfone direto no projeto. O roteiro aparece no teleprompter; o idioma é detectado (PT/EN).
      </div>

      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {!stream ? (
          <>
            <button type="button" className="dc-btn sm" onClick={() => void startPreview()}>
              <Camera size={13} /> Ligar câmera/mic
            </button>
            <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11 }}>
              <input type="checkbox" checked={withCam} onChange={(e) => setWithCam(e.target.checked)} /> vídeo
            </label>
          </>
        ) : (
          <button type="button" className="dc-btn sm" onClick={stopPreview}>
            <Mic size={13} /> Desligar
          </button>
        )}
        {!recording ? (
          <button type="button" className="dc-btn sm primary" disabled={!stream || saving} onClick={startRec}>
            <Circle size={12} color="#ef4444" /> Gravar
          </button>
        ) : (
          <button type="button" className="dc-btn sm" onClick={stopRec}>
            <Square size={12} /> Parar ({seconds}s)
          </button>
        )}
      </div>

      {stream && withCam && (
        <video ref={videoRef} autoPlay muted playsInline style={{ width: "100%", borderRadius: 8, background: "#000", transform: "scaleX(-1)" }} />
      )}

      <label className="ed-field">
        <span>
          <Type size={12} /> Roteiro do teleprompter {lang && <b>· idioma detectado: {lang}</b>}
        </span>
        <textarea
          className="dc-input"
          style={{ minHeight: 62, height: 62, padding: 6, resize: "vertical", fontSize: 12 }}
          placeholder="Cole aqui o roteiro da fala..."
          value={script}
          onChange={(e) => setScript(e.target.value)}
        />
      </label>

      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <button type="button" className="dc-btn sm" disabled={!script.trim()} onClick={() => setRolling((r) => !r)}>
          {rolling ? <Square size={12} /> : <Play size={12} />} {rolling ? "Parar rolagem" : "Rolar texto"}
        </button>
        <label className="ed-field" style={{ flex: 1 }}>
          <span>Velocidade <b>{speed} px/s</b></span>
          <input type="range" min={15} max={140} step={5} value={speed} onChange={(e) => setSpeed(Number(e.target.value))} />
        </label>
      </div>

      {script.trim() && (
        <div ref={scrollRef} style={{ height: 120, overflow: "hidden", border: "1px solid var(--border)", borderRadius: 8, padding: 10, background: "#000" }}>
          <div style={{ fontSize: 18, fontWeight: 800, lineHeight: 1.5, color: "#fff", whiteSpace: "pre-wrap" }}>{script}</div>
          <div style={{ height: 160 }} />
        </div>
      )}

      {saving && <div className="ed-sub">Salvando a captura...</div>}
      {note && <div className="ed-sub ed-warn">{note}</div>}
    </div>
  );
}
