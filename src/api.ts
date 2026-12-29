import { invoke } from "@tauri-apps/api/core";
import type {
  AnalyzeOpts,
  AppSettings,
  BootstrapInfo,
  CreateProjectReq,
  DoctorCheck,
  LiveInfoOut,
  MediaBin,
  MediaItem,
  NarrationTranscript,
  ProbeResult,
  Project,
  ProjectDetail,
  ProjectPatch,
} from "./types";

export function appBootstrap(): Promise<BootstrapInfo> {
  return invoke("app_bootstrap");
}

export function saveSettings(settings: AppSettings): Promise<AppSettings> {
  return invoke("settings_save", { settings });
}

export function runDoctor(): Promise<DoctorCheck[]> {
  return invoke("system_doctor");
}

export function llmTest(cfg: AppSettings): Promise<import("./types").LlmTestOut> {
  return invoke("llm_test", { cfg });
}

export function clipAiTitle(clipId: string): Promise<string> {
  return invoke("clip_ai_title", { clipId });
}

export function openLauncher(): Promise<void> {
  return invoke("open_launcher");
}

export function openFolder(path: string): Promise<void> {
  return invoke("open_folder", { path });
}

export function clearCache(): Promise<{ removedFiles: number }> {
  return invoke("clear_cache");
}

export function projectList(): Promise<Project[]> {
  return invoke("project_list");
}

export function projectGet(id: string): Promise<ProjectDetail> {
  return invoke("project_get", { id });
}

export function projectProbe(source: string): Promise<ProbeResult> {
  return invoke("project_probe", { source });
}

export function projectCreate(req: CreateProjectReq): Promise<ProjectDetail> {
  return invoke("project_create", { req });
}

export function projectReanalyze(projectId: string, opts: AnalyzeOpts): Promise<void> {
  return invoke("project_reanalyze", { projectId, opts });
}

export function projectCancel(projectId: string): Promise<void> {
  return invoke("project_cancel", { projectId });
}

export function projectUpdate(id: string, patch: ProjectPatch): Promise<Project> {
  return invoke("project_update", { id, patch });
}

export function projectDelete(id: string): Promise<void> {
  return invoke("project_delete", { id });
}

export function clipSetReview(
  clipId: string,
  review: "pending" | "approved" | "rejected",
): Promise<void> {
  return invoke("clip_set_review", { clipId, review });
}

export function clipDelete(clipId: string): Promise<void> {
  return invoke("clip_delete", { clipId });
}

export function mediaImport(
  projectId: string,
  paths: string[],
  binId?: string,
): Promise<MediaItem[]> {
  return invoke("media_import", { projectId, paths, binId });
}

export function mediaBinCreate(projectId: string, name: string): Promise<MediaBin> {
  return invoke("media_bin_create", { projectId, name });
}

export function mediaDelete(id: string): Promise<void> {
  return invoke("media_delete", { id });
}

export function projectTranscribeNarration(
  projectId: string,
  filePath: string,
): Promise<NarrationTranscript> {
  return invoke("project_transcribe_narration", { projectId, filePath });
}

export function editorLoad(projectId: string, clipId?: string): Promise<import("./editor/timelineTypes").TimelinePayload> {
  return invoke("editor_load", { projectId, clipId });
}

export function editorSave(projectId: string, scope: string, doc: import("./editor/timelineTypes").TimelineDoc): Promise<void> {
  return invoke("editor_save", { projectId, scope, doc });
}

export function editorRender(req: {
  projectId: string;
  scope: string;
  orient: "v" | "h";
  fps: number;
  renderer: string;
  preview: boolean;
  doc: import("./editor/timelineTypes").TimelineDoc;
  words: import("./editor/timelineTypes").WordToken[];
}): Promise<import("./editor/timelineTypes").RenderOut> {
  return invoke("editor_render", { req });
}

export function editorRenderCancel(projectId: string, scope: string): Promise<void> {
  return invoke("editor_render_cancel", { projectId, scope });
}

export function editorWaveform(path: string, start: number, end: number): Promise<number[]> {
  return invoke("editor_waveform", { path, start, end });
}

export function liveStart(url: string): Promise<LiveInfoOut> {
  return invoke("live_start", { url });
}

export function liveClip(sessionId: string): Promise<number> {
  return invoke("live_clip", { sessionId });
}

export function liveFinish(sessionId: string): Promise<ProjectDetail> {
  return invoke("live_finish", { sessionId });
}

export function liveEnd(sessionId: string): Promise<void> {
  return invoke("live_end", { sessionId });
}

export function libRootsList(): Promise<import("./types").LibRoot[]> {
  return invoke("lib_roots_list");
}

export function libRootAdd(
  path: string,
  recursive = true,
): Promise<import("./types").LibScanOut> {
  return invoke("lib_root_add", { path, recursive });
}

export function libRootRemove(id: string): Promise<void> {
  return invoke("lib_root_remove", { id });
}

export function libRescan(rootId?: string): Promise<import("./types").LibScanOut> {
  return invoke("lib_rescan", { rootId });
}

export function libAddFiles(paths: string[]): Promise<import("./types").LibScanOut> {
  return invoke("lib_add_files", { paths });
}

export function libList(
  filter?: import("./types").LibFilter,
): Promise<import("./types").LibItem[]> {
  return invoke("lib_list", { filter });
}

export function libTagsSet(
  ids: string[],
  add: string[],
  remove: string[],
): Promise<void> {
  return invoke("lib_tags_set", { ids, add, remove });
}

export function libSetRating(id: string, rating: number): Promise<void> {
  return invoke("lib_set_rating", { id, rating });
}

export function libDeleteItems(ids: string[]): Promise<void> {
  return invoke("lib_delete_items", { ids });
}

export function libRelink(
  id: string,
  newPath: string,
): Promise<import("./types").LibItem> {
  return invoke("lib_relink", { id, newPath });
}

export function libMaterializeToProject(
  projectId: string,
  itemId: string,
  binId?: string,
): Promise<MediaItem> {
  return invoke("lib_materialize_to_project", { projectId, itemId, binId });
}

export function onlineSearch(
  query: string,
  kind = "all",
  provider = "all",
  page = 1,
): Promise<import("./types").OnlineSearchOut> {
  return invoke("online_search", { query, kind, provider, page });
}

export function onlineSaveToLibrary(
  item: import("./types").OnlineMediaResult,
  extraTags?: string[],
): Promise<import("./types").LibItem> {
  return invoke("online_save_to_library", { item, extraTags });
}

export function motionListPacks(): Promise<import("./types").MotionPack[]> {
  return invoke("motion_list_packs");
}

export function trackRun(req: {
  trackRunId?: string;
  projectId: string;
  itemId: string;
  path: string;
  start?: number;
  dur?: number;
  kind?: "box" | "point" | "face" | "hand";
  point?: "center" | "top" | "bottom";
  boxNorm: [number, number, number, number];
  pointNorm?: [number, number];
  boxT?: number;
  fps?: number;
  mincut?: number;
  beta?: number;
}): Promise<import("./types").TrackRecord> {
  return invoke("track_run", { req });
}

export function trackCancel(trackId: string): Promise<void> {
  return invoke("track_cancel", { trackId });
}

export function trackList(projectId: string): Promise<import("./types").TrackRecord[]> {
  return invoke("track_list", { projectId });
}

export function trackGet(id: string): Promise<import("./types").TrackRecord> {
  return invoke("track_get", { id });
}

export function trackDelete(id: string): Promise<void> {
  return invoke("track_delete", { id });
}

export function clipsAiScore(projectId: string): Promise<Array<{ id: string; aiScore: number; title: string }>> {
  return invoke("clips_ai_score", { projectId });
}

export function postAiCaption(clipId: string, platform: string): Promise<{ caption: string; hashtags: string }> {
  return invoke("post_ai_caption", { clipId, platform });
}

export function mixerPreview(req: {
  projectId: string;
  dur: number;
  targetLufs: number;
  inserts: unknown[];
  sources: Array<{ path: string; insertId: number }>;
}): Promise<{ outPath: string }> {
  return invoke("mixer_preview", req);
}

export function captureSave(req: {
  projectId: string;
  name: string;
  mime: string;
  dataBase64: string;
}): Promise<{ path: string; bytes: number }> {
  return invoke("capture_save", req);
}

export function labSample(projectId: string, n?: number, mn?: number, mx?: number): Promise<import("./types").LabSampleItem[]> {
  return invoke("lab_sample", { projectId, n, mn, mx });
}

export function labLabelsList(projectId: string): Promise<import("./types").LabLabel[]> {
  return invoke("lab_labels_list", { projectId });
}

export function labLabelSave(req: {
  projectId: string;
  startS: number;
  endS: number;
  cat: string;
  quality: number;
  hook: number;
}): Promise<void> {
  return invoke("lab_label_save", { req });
}

export function labLabelDelete(id: string): Promise<void> {
  return invoke("lab_label_delete", { id });
}

export function labReport(projectId: string): Promise<import("./types").LabReport> {
  return invoke("lab_report", { projectId });
}

export function accountList(): Promise<import("./types").Account[]> {
  return invoke("account_list");
}

export function accountAdd(platform: string, handle: string): Promise<import("./types").Account> {
  return invoke("account_add", { platform, handle });
}

export function accountRemove(id: string): Promise<void> {
  return invoke("account_remove", { id });
}

export function ytAuth(): Promise<void> {
  return invoke("yt_auth");
}

export function postList(): Promise<import("./types").PostRow[]> {
  return invoke("post_list");
}

export function postCreate(req: {
  projectId: string;
  clipId?: string | null;
  platform: string;
  accountId: string;
  title?: string | null;
  caption: string;
  scheduledAt: string;
}): Promise<string> {
  return invoke("post_create", { req });
}

export function postDelete(id: string): Promise<void> {
  return invoke("post_delete", { id });
}

export function postRun(id: string): Promise<{ videoId: string; url: string }> {
  return invoke("post_run", { id });
}
