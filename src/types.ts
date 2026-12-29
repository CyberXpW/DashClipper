export interface LauncherUser {
  id: string;
  name: string;
  email: string;
  plan: string;
  avatarUrl?: string | null;
}

export interface LauncherSession {
  token: string;
  user: LauncherUser;
  endpoint: string;
  mode: string;
  signedInAt: string;
  expiresAt?: string | null;
}

export interface AppSettings {
  storageDir: string;
  cacheDir: string;
  llmBaseUrl: string;
  llmApiKey: string;
  llmModel: string;
  pexelsKey: string;
  pixabayKey: string;
  unsplashKey: string;
  customRepoUrl: string;
}

export interface Account {
  id: string;
  platform: string;
  handle: string;
  ytConnected: boolean;
}

export interface PostRow {
  id: string;
  projectId?: string | null;
  projectName: string;
  clipId?: string | null;
  platform: string;
  accountId?: string | null;
  accountHandle: string;
  title?: string | null;
  caption?: string | null;
  scheduledAt: string;
  status: string;
  error?: string | null;
  remoteUrl?: string | null;
}

export interface LabLabel {
  id: string;
  startS: number;
  endS: number;
  cat: string;
  quality: number;
  hook: number;
}

export interface LabSampleItem {
  start: number;
  end: number;
  src?: string;
  rule_cat?: string;
  rule_score?: number;
  feat?: Record<string, unknown>;
}

export interface LabReport {
  n: number;
  aucQuality?: number | null;
  hookAvg: number;
  dist: Record<string, number>;
  message?: string;
}

export interface LlmTestOut {
  ok: boolean;
  model: string;
  reply: string;
  ms: number;
  baseUrl: string;
}

export interface BootstrapInfo {
  version: string;
  dbReady: boolean;
  session: LauncherSession | null;
  launcherExe: string | null;
  settings: AppSettings;
  nvencAvailable: boolean;
  totalRamGb: number;
}

export interface DoctorCheck {
  id: string;
  name: string;
  status: "ok" | "warn" | "err";
  detail: string;
}

export type AppSection = "projects" | "library" | "agenda" | "settings";

export type ProjectKind = "short" | "long" | "live";
export type ProjectStatus =
  | "draft"
  | "downloading"
  | "analyzing"
  | "ready"
  | "error"
  | "rendering";

export interface Project {
  id: string;
  name: string;
  kind: ProjectKind;
  mode: string;
  orient: "v" | "h";
  fps: number;
  transition: string;
  renderer: string;
  status: ProjectStatus;
  sourceUrl?: string | null;
  sourcePath?: string | null;
  workDir?: string | null;
  durationS: number;
  outFile?: string | null;
  error?: string | null;
  createdAt: string;
  updatedAt: string;
  clipCount: number;
  mediaCount: number;
}

export interface ProjectClip {
  id: string;
  projectId: string;
  startS: number;
  endS: number;
  score: number;
  hookText?: string | null;
  aiTitle?: string | null;
  aiScore?: number | null;
  review: "pending" | "approved" | "rejected";
  selected: boolean;
  outFile?: string | null;
}

export interface MediaBin {
  id: string;
  projectId: string;
  name: string;
}

export interface MediaItem {
  id: string;
  projectId: string;
  kind: string;
  name: string;
  path: string;
  dur: number;
  w: number;
  h: number;
  fps: number;
  hasAudio: boolean;
  binId?: string | null;
  thumb?: string | null;
  sizeBytes: number;
}

export interface ProjectDetail {
  project: Project;
  clips: ProjectClip[];
  media: MediaItem[];
  bins: MediaBin[];
}

export interface ProbeResult {
  type: string;
  title: string;
  duration: number;
  thumb?: string | null;
  uploader?: string | null;
  is_live?: boolean;
}

export interface CreateProjectReq {
  name?: string;
  kind: ProjectKind;
  orient?: "v" | "h";
  source?: string;
  preset?: string;
  count?: number | null;
  asrMode?: string;
  initialFiles?: string[];
}

export interface AnalyzeOpts {
  preset?: string;
  count?: number | null;
  asrMode?: string;
  minS?: number;
  maxS?: number;
  partStart?: number;
  partEnd?: number;
}

export interface ProjectPatch {
  name?: string;
  orient?: "v" | "h";
  fps?: number;
  transition?: string;
  renderer?: string;
}

export interface LiveClipOut {
  id: string;
  path: string;
  name: string;
  durS: number;
  hasAudio: boolean;
}

export interface LiveInfoOut {
  id: string;
  dir: string;
  title: string;
  url: string;
  captureStartMs?: number | null;
  clips: LiveClipOut[];
}

export interface ProjectStatusEvent {
  projectId: string;
  status: string;
  error?: string | null;
}

export interface ProjectProgressEvent {
  projectId: string;
  stage: string;
  pct: number;
  note?: string | null;
}

export interface NarrationTranscript {
  words?: Array<{ w: string; s: number; e: number }>;
  text?: string;
  segments?: Array<{ start: number; end: number; text: string }>;
}

export interface LibRoot {
  id: string;
  path: string;
  recursive: boolean;
  addedAt?: string | null;
}

export interface LibScanOut {
  added: number;
  updated: number;
  skipped: number;
}

export interface LibItem {
  id: string;
  rootId?: string | null;
  sourceType: "local" | "online";
  remoteUrl?: string | null;
  license?: string | null;
  path: string;
  kind: "video" | "image" | "audio";
  name: string;
  dur: number;
  w: number;
  h: number;
  fps: number;
  hasAudio: boolean;
  thumb?: string | null;
  sizeBytes: number;
  mtime: number;
  metaOk: boolean;
  missing: boolean;
  uses: number;
  rating: number;
  lastUsed?: string | null;
  tags: string[];
  autoTags: string[];
  folderTags: string[];
}

export interface LibFilter {
  q?: string;
  kind?: string;
  sourceType?: string;
  tags?: string[];
  missing?: boolean;
  noTags?: boolean;
  sort?: "name" | "recent" | "uses" | "rating";
  limit?: number;
  offset?: number;
}

export interface OnlineMediaResult {
  id: string;
  provider: string;
  kind: "image" | "video";
  title: string;
  previewUrl: string;
  downloadUrl: string;
  author: string;
  license: string;
  w: number;
  h: number;
  dur: number;
  tags: string[];
}

export interface OnlineSearchOut {
  items: OnlineMediaResult[];
  providersUsed: string[];
  warnings: string[];
}

export interface MotionPalette {
  name?: string;
  bg: string[];
  accent: string[];
  text: string;
  shadow: string;
}

export interface MotionKit {
  palette: MotionPalette;
  palettes?: MotionPalette[];
  fonts?: { title?: string };
  transitions?: string[];
  maxIntensity?: number;
  minScene?: number;
  transDur?: [number, number];
}

export interface MotionLayer {
  t: string;
  slot?: number;
  text?: string;
  style?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  rot?: number;
  border?: number;
  offset?: [number, number];
  size?: number;
  enter?: { kind?: string; dur?: number; delay?: number; ease?: string };
  [k: string]: unknown;
}

export interface MotionScene {
  id: string;
  name: string;
  intensity: number;
  slots: number;
  minDur?: number;
  layers: MotionLayer[];
}

export interface MotionPack {
  id: string;
  name: string;
  kit: MotionKit;
  scenes: MotionScene[];
  fontFallback?: boolean;
  fontWarning?: string | null;
}

export interface TrackRecord {
  id: string;
  projectId: string;
  itemId: string;
  kind: string;
  point: string;
  params: Record<string, unknown>;
  data: {
    fps?: number;
    t0?: number;
    dur?: number;
    pts?: number[][];
    lost?: number[][];
    w?: number;
    h?: number;
  } | null;
  createdAt: string;
}

export interface TrackProgressEvent {
  id: string;
  trackId: string;
  projectId: string;
  itemId: string;
  pct?: number;
  note?: string;
  done?: boolean;
  cancelled?: boolean;
  error?: string;
}
