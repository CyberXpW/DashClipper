import { createContext, useContext, useSyncExternalStore } from "react";
import { docDuration, projectWords } from "./timelineOps";
import type { TimelineDoc, TimelineItem, TimelinePayload, WordToken } from "./timelineTypes";

export interface TrackerPicker {
  itemId: string;
  box: [number, number, number, number]; // x, y, w, h normalizados (0..1)
  mode: "point" | "box"; // ponto = segue o pixel escolhido; caixa = segue a área
}

export interface EditorState {
  doc: TimelineDoc;
  transcripts: Record<string, WordToken[]>;
  words: WordToken[]; // já no tempo da timeline
  duration: number;
  selectedId: string | null;
  playing: boolean;
  revision: number; // muda a cada edição (usado pelo salvamento automático)
  canUndo: boolean;
  canRedo: boolean;
  picker: TrackerPicker | null; // marcador de rastreamento desenhado no preview
  pathTrackId: string | null; // rota do tracking mostrada sobre o quadro
}

const HISTORY_MAX = 100;

/**
 * Estado do editor. O tempo da agulha fica separado (subscribeTime): ele muda a cada
 * quadro e só o preview e a agulha precisam redesenhar.
 */
export class EditorStore {
  private state: EditorState;
  private listeners = new Set<() => void>();
  private timeListeners = new Set<() => void>();
  private past: TimelineDoc[] = [];
  private future: TimelineDoc[] = [];
  private gestureBase: TimelineDoc | null = null;
  private now = 0;

  constructor(payload: TimelinePayload) {
    this.state = {
      doc: payload.doc,
      transcripts: payload.transcripts,
      words: projectWords(payload.doc, payload.transcripts),
      duration: docDuration(payload.doc),
      selectedId: null,
      playing: false,
      revision: 0,
      canUndo: false,
      canRedo: false,
      picker: null,
      pathTrackId: null,
    };
  }

  get = () => this.state;
  time = () => this.now;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  subscribeTime = (fn: () => void) => {
    this.timeListeners.add(fn);
    return () => void this.timeListeners.delete(fn);
  };

  private set(patch: Partial<EditorState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((fn) => fn());
  }

  private setDoc(doc: TimelineDoc) {
    const selected = doc.items.some((it) => it.id === this.state.selectedId);
    this.set({
      doc,
      words: projectWords(doc, this.state.transcripts),
      duration: docDuration(doc),
      selectedId: selected ? this.state.selectedId : null,
      revision: this.state.revision + 1,
      canUndo: this.past.length > 0,
      canRedo: this.future.length > 0,
    });
  }

  private remember(doc: TimelineDoc) {
    this.past.push(doc);
    if (this.past.length > HISTORY_MAX) this.past.shift();
    this.future = [];
  }

  /** Edição única: vira um passo do desfazer. */
  edit(fn: (doc: TimelineDoc) => TimelineDoc) {
    const next = fn(this.state.doc);
    if (next === this.state.doc) return;
    if (!this.gestureBase) this.remember(this.state.doc);
    this.setDoc(next);
  }

  /** Arraste ou controle deslizante: muitas mudanças, um só passo do desfazer. */
  beginGesture() {
    if (!this.gestureBase) this.gestureBase = this.state.doc;
  }

  endGesture() {
    const base = this.gestureBase;
    this.gestureBase = null;
    if (base && base !== this.state.doc) {
      this.remember(base);
      this.set({ canUndo: true, canRedo: false });
    }
  }

  undo() {
    const prev = this.past.pop();
    if (!prev) return;
    this.future.push(this.state.doc);
    this.setDoc(prev);
  }

  redo() {
    const next = this.future.pop();
    if (!next) return;
    this.past.push(this.state.doc);
    this.setDoc(next);
  }

  select(id: string | null) {
    if (id !== this.state.selectedId) this.set({ selectedId: id });
  }

  setPicker(picker: TrackerPicker | null) {
    this.set({ picker });
  }

  patchPickerBox(box: [number, number, number, number]) {
    const cur = this.state.picker;
    if (!cur) return;
    this.set({ picker: { ...cur, box } });
  }

  setPathTrack(pathTrackId: string | null) {
    if (pathTrackId !== this.state.pathTrackId) this.set({ pathTrackId });
  }

  selected(): TimelineItem | null {
    return this.state.doc.items.find((it) => it.id === this.state.selectedId) ?? null;
  }

  addTranscript(src: string, words: WordToken[]) {
    const transcripts = { ...this.state.transcripts, [src]: words };
    this.set({ transcripts, words: projectWords(this.state.doc, transcripts) });
  }

  setPlaying(playing: boolean) {
    if (playing && this.state.duration <= 0) return;
    if (playing && this.now >= this.state.duration - 0.02) this.seek(0);
    if (playing !== this.state.playing) this.set({ playing });
  }

  seek(t: number) {
    // milissegundos, como os itens: senão algo inserido na agulha pode começar 0,4 ms depois dela
    const ms = Math.round(t * 1000) / 1000;
    this.now = Math.max(0, Math.min(ms, Math.max(0, this.state.duration)));
    this.timeListeners.forEach((fn) => fn());
  }
}

export const EditorContext = createContext<EditorStore | null>(null);

export function useStore(): EditorStore {
  const store = useContext(EditorContext);
  if (!store) throw new Error("EditorContext ausente");
  return store;
}

export function useEditor<T>(select: (s: EditorState) => T): T {
  const store = useStore();
  return useSyncExternalStore(store.subscribe, () => select(store.get()));
}

export function useTime(): number {
  const store = useStore();
  return useSyncExternalStore(store.subscribeTime, store.time);
}
