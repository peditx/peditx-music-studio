/**
 * Tauri 2 IPC bridge for PeDitX Music Studio.
 *
 * Downloads/installs are strictly user-initiated (one Prepare step). A
 * prepared install auto-starts its engine + selected model on launch via
 * engineAutoStart; this module itself never acts on import.
 */

import type { DiskSpaceInfo } from './diskSpace';

export type { DiskSpaceInfo };

export interface EnvProbe {
  python: { found: boolean; version: string | null; path: string | null };
  uv: { found: boolean; version: string | null; path: string | null };
  git: { found: boolean; version: string | null };
  venv: {
    exists: boolean;
    python: string | null;
    version: string | null;
    /** Exact .venv folder probed. */
    dir?: string;
    /** missing | healthy | broken — healthy is earned (python ran, 3.11/3.12, pyvenv.cfg). */
    state?: 'missing' | 'healthy' | 'broken';
    /** Plain-English reason when state is broken. */
    error?: string | null;
  };
  hardware: {
    platform: string;
    device: string;
    vram_gb: number | null;
    tier: string;
    cuda_available: boolean;
    mps_available: boolean;
    rocm_available: boolean;
  };
  /**
   * Legacy single figure = free GB on the checkpoints drive (where models
   * download). Prefer install_disk / checkpoints_disk, which name the
   * drive measured. Null = unknown, never a guessed/default drive.
   */
  disk_free_gb: number | null;
  /** Free space of the drive holding the chosen install folder. */
  install_disk?: DiskSpaceInfo;
  /** Free space of the drive holding the checkpoints folder. */
  checkpoints_disk?: DiskSpaceInfo;
  ace_project_dir: string;
  api_default_url: string;
  install_dir: string;
  data_dir: string;
  checkpoints_dir: string;
  /** torch+fastapi present in .venv site-packages (false = deps missing). */
  deps_installed?: boolean;
  /** Model ids with real weights/config on disk in checkpoints. */
  downloaded_models?: string[];
  /** Absolute path of engine-control.log (live log lines land here too). */
  log_file?: string;
  /** Who holds the engine port (8001): our orphan, a foreign program, or free. */
  engine_port?: {
    port: number;
    listening: boolean;
    owner: {
      pid: number;
      process_name: string | null;
      executable_path: string | null;
      command_line: string | null;
      ours: boolean;
    } | null;
  };
}

export interface ServiceStatus {
  running: boolean;
  pid: number | null;
  started_by_app: boolean;
  state: 'stopped' | 'starting' | 'running' | 'stopping' | 'error';
  message: string;
  /** Exit code when the service child died on its own. */
  exit_code?: number | null;
  port?: number;
}

export interface ActionResult {
  ok: boolean;
  message: string;
  log?: string;
}

export interface LogEntry {
  time: string;
  level: string;
  message: string;
}

export interface ModelDownloadItem {
  id: string;
  size_gb: number;
  source: 'huggingface' | 'modelscope';
  vram_min_gb: number;
  category: string;
}

export type AceCommandAction =
  | { kind: 'start_service' }
  | { kind: 'stop_service' }
  | { kind: 'restart_service' }
  | { kind: 'create_venv' }
  | { kind: 'download_model'; model: ModelDownloadItem }
  | { kind: 'download_models'; models: ModelDownloadItem[] }
  | { kind: 'remove_model'; model_id: string; category: string }
  | { kind: 'init_model'; model: string | null; slot: number; init_llm: boolean; lm_model_path: string | null }
  | { kind: 'test_download_source'; source: string }
  | { kind: 'test_port' };

const isTauri = (): boolean =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

let invokeFn: (<T>(cmd: string, args?: Record<string, unknown>) => Promise<T>) | null = null;

async function getInvoke() {
  if (!isTauri()) return null;
  if (!invokeFn) {
    const mod = await import('@tauri-apps/api/core');
    invokeFn = mod.invoke;
  }
  return invokeFn;
}

/** Read-only environment probe. Never mutates the system. */
export async function probeEnvironment(): Promise<EnvProbe | null> {
  const invoke = await getInvoke();
  if (!invoke) return null;
  return invoke<EnvProbe>('probe_environment');
}

/** Read-only service status. Never starts or stops anything. */
export async function getServiceStatus(): Promise<ServiceStatus | null> {
  const invoke = await getInvoke();
  if (!invoke) return null;
  return invoke<ServiceStatus>('ace_service_status');
}

/** Read structured action/service logs. */
export async function readAceLogs(limit = 200): Promise<LogEntry[]> {
  const invoke = await getInvoke();
  if (!invoke) return [];
  return invoke<LogEntry[]>('read_ace_logs', { limit });
}

/** Execute one backend action (user Prepare, or auto-start of a prepared install). */
export async function runAceCommand(action: AceCommandAction): Promise<ActionResult> {
  const invoke = await getInvoke();
  if (!invoke) {
    return {
      ok: false,
      message: 'Desktop runtime not detected. Run inside the PeDitX Music Studio desktop app.',
    };
  }
  return invoke<ActionResult>('ace_command', { action });
}

/** Cancel the currently running download / service start operation. */
export async function cancelActiveOperation(): Promise<ActionResult> {
  const invoke = await getInvoke();
  if (!invoke) return { ok: false, message: 'Desktop runtime not detected.' };
  return invoke<ActionResult>('cancel_active_operation');
}

/**
 * Proxy an HTTP request to the local ACE-Step API through Rust.
 * Avoids CORS entirely without patching upstream ACE-Step code.
 */
export async function aceRequest(
  method: string,
  path: string,
  body?: unknown,
  baseUrl?: string
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const invoke = await getInvoke();
  if (!invoke) {
    const url = `${(baseUrl || 'http://127.0.0.1:8001').replace(/\/+$/, '')}${path}`;
    try {
      const res = await fetch(url, {
        method,
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      let data: unknown = null;
      try {
        data = await res.json();
      } catch {
        data = await res.text();
      }
      return { ok: res.ok, status: res.status, data };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        data: { error: err instanceof Error ? err.message : String(err) },
      };
    }
  }
  return invoke<{ ok: boolean; status: number; data: unknown }>('ace_request', {
    method,
    path,
    body: body === undefined ? null : body,
    baseUrl: baseUrl || 'http://127.0.0.1:8001',
  });
}

/** Native save dialog for project snapshots. Falls back to null outside Tauri. */
export async function saveProjectFile(filename: string, content: string): Promise<string | null> {
  const invoke = await getInvoke();
  if (!invoke) return null;
  return invoke<string | null>('save_project_file', { filename, content });
}

/** Native open dialog for project snapshots. */
export async function openProjectFile(): Promise<string | null> {
  const invoke = await getInvoke();
  if (!invoke) return null;
  return invoke<string | null>('open_project_file');
}

/** Let the user choose where ACE-Step 1.5 is installed (critical on Windows installed app). */
export async function pickAceRoot(): Promise<string | null> {
  const invoke = await getInvoke();
  if (!invoke) return null;
  return invoke<string | null>('pick_ace_root');
}

/** Open a native folder picker so the user controls model storage location. */
export async function pickDirectory(): Promise<string | null> {
  const invoke = await getInvoke();
  if (!invoke) return null;
  return invoke<string | null>('pick_directory');
}

export function isDesktopRuntime(): boolean {
  return isTauri();
}

/** UI state persisted by Rust inside the install folder (not WebView2 localStorage on C:). */
export async function loadUiState(): Promise<string | null> {
  const invoke = await getInvoke();
  if (!invoke) return null;
  return invoke<string | null>('load_ui_state');
}

export async function saveUiState(content: string): Promise<boolean> {
  const invoke = await getInvoke();
  if (!invoke) return false;
  await invoke('save_ui_state', { content });
  return true;
}

async function fileToBase64(file: File): Promise<string> {
  const buf = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < buf.length; i += chunk) {
    binary += String.fromCharCode(...buf.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Multipart POST through Rust. Direct fetch from the Tauri WebView origin
 * (http://tauri.localhost on Windows) is rejected by ACE-Step CORS.
 * Returns null outside the desktop runtime so callers can fall back.
 */
export async function aceRequestMultipart(
  path: string,
  fields: Record<string, string>,
  files: { field: string; file: File }[],
  baseUrl?: string
): Promise<{ ok: boolean; status: number; data: unknown } | null> {
  const invoke = await getInvoke();
  if (!invoke) return null;
  const payloadFiles = await Promise.all(
    files.map(async ({ field, file }) => ({
      field,
      filename: file.name,
      content_type: file.type || 'application/octet-stream',
      data_base64: await fileToBase64(file),
    }))
  );
  return invoke('ace_request_multipart', {
    path,
    fields: Object.entries(fields),
    files: payloadFiles,
    baseUrl: baseUrl || 'http://127.0.0.1:8001',
  });
}

/**
 * Fetch generated-audio bytes through Rust (CORS-free). Playback, real
 * waveform peaks and export all need the actual bytes, not a bare URL the
 * WebView may refuse. Returns null outside desktop / on HTTP failure.
 */
export async function aceFetchBinary(
  path: string,
  baseUrl?: string,
  apiKey?: string
): Promise<{ bytes: ArrayBuffer; contentType: string } | null> {
  const invoke = await getInvoke();
  if (!invoke) return null;
  const res = await invoke<{
    ok: boolean;
    status: number;
    data_base64: string;
    content_type: string;
  }>('ace_fetch_binary', {
    path,
    baseUrl: baseUrl || 'http://127.0.0.1:8001',
    apiKey: apiKey || null,
  });
  if (!res.ok || !res.data_base64) return null;
  const binary = atob(res.data_base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return { bytes: bytes.buffer, contentType: res.content_type || 'audio/wav' };
}

/** Generic folder picker; does not persist checkpoints_dir. */
export async function pickFolder(): Promise<string | null> {
  const invoke = await getInvoke();
  if (!invoke) return null;
  return invoke<string | null>('pick_folder');
}

/**
 * Save binary export through the native dialog (defaults to
 * <install>/outputs). Returns the chosen path, null if cancelled or
 * outside desktop (caller may fall back to <a download> in browser dev).
 */
export async function saveBinaryFile(
  filename: string,
  bytes: ArrayBuffer
): Promise<string | null> {
  const invoke = await getInvoke();
  if (!invoke) return null;
  const buf = new Uint8Array(bytes);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < buf.length; i += chunk) {
    binary += String.fromCharCode(...buf.subarray(i, i + chunk));
  }
  return invoke<string | null>('save_binary_file', {
    filename,
    dataBase64: btoa(binary),
  });
}

/** Phase 1: named projects / autosave / import (install-folder contained). */
export interface ProjectFileInfo {
  name: string;
  path: string;
  modified_ms: number;
  size: number;
}

export async function writeProjectFile(
  path: string | null,
  filename: string,
  content: string
): Promise<string | null> {
  const invoke = await getInvoke();
  if (!invoke) return null;
  return invoke<string>('write_project_file', { path, filename, content });
}

export async function saveProjectAs(
  filename: string,
  content: string
): Promise<string | null> {
  const invoke = await getInvoke();
  if (!invoke) return null;
  return invoke<string | null>('save_project_as', { filename, content });
}

export async function pickProjectFile(): Promise<{ path: string; content: string } | null> {
  const invoke = await getInvoke();
  if (!invoke) return null;
  return invoke<{ path: string; content: string } | null>('pick_project_file');
}

export async function readProjectFile(path: string): Promise<string | null> {
  const invoke = await getInvoke();
  if (!invoke) return null;
  return invoke<string>('read_project_file', { path });
}

export async function listProjectFiles(): Promise<ProjectFileInfo[]> {
  const invoke = await getInvoke();
  if (!invoke) return [];
  return invoke<ProjectFileInfo[]>('list_project_files');
}

export async function saveAutosave(content: string, keep: number): Promise<string | null> {
  const invoke = await getInvoke();
  if (!invoke) return null;
  return invoke<string>('save_autosave', { content, keep });
}

export async function listAutosaves(): Promise<ProjectFileInfo[]> {
  const invoke = await getInvoke();
  if (!invoke) return [];
  return invoke<ProjectFileInfo[]>('list_autosaves');
}

export async function clearAutosaves(): Promise<void> {
  const invoke = await getInvoke();
  if (!invoke) return;
  await invoke('clear_autosaves');
}

export async function readSessionMarker(): Promise<string | null> {
  const invoke = await getInvoke();
  if (!invoke) return null;
  return invoke<string | null>('read_session_marker');
}

export async function writeSessionMarker(content: string): Promise<void> {
  const invoke = await getInvoke();
  if (!invoke) return;
  await invoke('write_session_marker', { content });
}

/** Copy an imported audio File into <install>/imports. Null outside desktop. */
export async function importAudioFile(
  file: File,
  storedName: string
): Promise<{ path: string; filename: string; size: number } | null> {
  const invoke = await getInvoke();
  if (!invoke) return null;
  return invoke<{ path: string; filename: string; size: number }>('import_audio_file', {
    filename: storedName,
    dataBase64: await fileToBase64(file),
  });
}

/** Bytes for a local-file: reference inside the install folder. */
export async function readLocalAudio(
  path: string
): Promise<{ bytes: ArrayBuffer; contentType: string } | null> {
  const invoke = await getInvoke();
  if (!invoke) return null;
  const res = await invoke<{
    ok: boolean;
    data_base64: string;
    content_type: string;
  }>('read_local_audio', { path });
  if (!res.ok || !res.data_base64) return null;
  const binary = atob(res.data_base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return { bytes: bytes.buffer, contentType: res.content_type || 'audio/wav' };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Phase 2: save a microphone take / comp WAV into
 * <install>/recordings. Null outside desktop (caller falls back to a
 * session blob: URL and says so honestly).
 */
export async function saveRecordingFile(
  filename: string,
  bytes: Uint8Array
): Promise<{ path: string; filename: string; size: number } | null> {
  const invoke = await getInvoke();
  if (!invoke) return null;
  return invoke<{ path: string; filename: string; size: number }>(
    'save_recording_file',
    { filename, dataBase64: bytesToBase64(bytes) }
  );
}

/**
 * Phase 2: export several files (all stems) into one folder picked
 * in the native dialog (defaults to <install>/outputs). Returns the
 * written paths, null when cancelled or outside desktop.
 */
export async function saveFilesToFolder(
  files: { filename: string; bytes: Uint8Array }[]
): Promise<string[] | null> {
  const invoke = await getInvoke();
  if (!invoke) return null;
  return invoke<string[] | null>('save_files_to_folder', {
    files: files.map((f) => ({
      filename: f.filename,
      data_base64: bytesToBase64(f.bytes),
    })),
  });
}

/** Optional local poster AI image (explicit user action only). */
export async function generatePosterImage(input: {
  prompt: string;
  negativePrompt: string;
  width: number;
  height: number;
  seed: number;
}): Promise<{ ok: boolean; message: string; path: string | null; bytes: ArrayBuffer | null }> {
  const invoke = await getInvoke();
  if (!invoke) {
    return { ok: false, message: 'Desktop runtime not detected. Poster AI runs in the desktop app.', path: null, bytes: null };
  }
  const res = await invoke<{ ok: boolean; message: string; path: string | null; data_base64: string | null }>(
    'generate_poster_image',
    {
      prompt: input.prompt,
      negativePrompt: input.negativePrompt,
      width: input.width,
      height: input.height,
      seed: input.seed,
    }
  );
  let bytes: ArrayBuffer | null = null;
  if (res.data_base64) {
    const binary = atob(res.data_base64);
    const arr = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) arr[i] = binary.charCodeAt(i);
    bytes = arr.buffer;
  }
  return { ok: res.ok, message: res.message, path: res.path, bytes };
}

/** Confined profile filesystem (install/profiles/<slug>) via Rust. */
export async function profileFs(action: string, payload: Record<string, unknown>): Promise<any> {
  const invoke = await getInvoke();
  if (!invoke) throw new Error('Training profiles run in the desktop app.');
  return invoke('profile_fs', { action, payload });
}

/** PeDitX RVC Studio isolated bridge (explicit user action only). */
export interface RvcDetectResult {
  found: boolean;
  ready: boolean;
  install_dir: string | null;
  exe_path: string | null;
  data_dir: string | null;
  setup_message: string | null;
  candidates_checked: string[];
  handoff_in: string;
  handoff_out: string;
  active: boolean;
  music_suspended: boolean;
}

export async function rvcDetect(savedDir?: string | null): Promise<RvcDetectResult | null> {
  const invoke = await getInvoke();
  if (!invoke) return null;
  return invoke<RvcDetectResult>('rvc_detect', { savedDir: savedDir || null });
}

/** Suspend Music Studio completely and start the isolated RVC backend. */
export async function rvcEnter(installDir: string): Promise<{ ok: boolean; message: string }> {
  const invoke = await getInvoke();
  if (!invoke) return { ok: false, message: 'Desktop runtime not detected. RVC runs in the desktop app.' };
  return invoke('rvc_enter', { installDir });
}

/** Kill the RVC process tree fully and resume the music backend. */
export async function rvcExit(): Promise<{ ok: boolean; message: string }> {
  const invoke = await getInvoke();
  if (!invoke) return { ok: false, message: 'Desktop runtime not detected.' };
  return invoke('rvc_exit');
}

/** Allowlisted proxy to the isolated RVC backend; token stays in Rust. */
export async function rvcRequest(
  method: string,
  path: string,
  body?: unknown
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const invoke = await getInvoke();
  if (!invoke) return { ok: false, status: 0, data: { error: 'Desktop runtime not detected.' } };
  return invoke('rvc_request', { method, path, body: body === undefined ? null : body });
}

/** Write lane audio into <install>/handoff/in before music suspends. */
export async function rvcHandoffPrepare(
  filename: string,
  bytes: ArrayBuffer
): Promise<{ path: string; handoff_out: string } | null> {
  const invoke = await getInvoke();
  if (!invoke) return null;
  return invoke('rvc_handoff_prepare', {
    filename,
    dataBase64: bytesToBase64(new Uint8Array(bytes)),
  });
}

/** Open the RVC download page or launch its setup exe (user pressed it). */
export async function rvcOpenSetup(installDir?: string | null): Promise<{ ok: boolean; message: string }> {
  const invoke = await getInvoke();
  if (!invoke) return { ok: false, message: 'Desktop runtime not detected.' };
  return invoke('rvc_open_setup', { installDir: installDir || null });
}

/** Optional NVIDIA NIM connector: key stays in Rust memory, never config. */
export async function nimSetApiKey(key: string): Promise<boolean> {
  const invoke = await getInvoke();
  if (!invoke) return false;
  const res = await invoke<{ ok: boolean; has_key: boolean }>('nim_set_api_key', { key });
  return res.has_key;
}

export async function nimHealth(endpoint: string): Promise<{ ok: boolean; message: string }> {
  const invoke = await getInvoke();
  if (!invoke) return { ok: false, message: 'Desktop runtime not detected.' };
  return invoke('nim_health', { endpoint });
}

export async function nimEnhance(
  endpoint: string,
  filename: string,
  bytes: ArrayBuffer
): Promise<{ ok: boolean; message: string; bytes: ArrayBuffer | null }> {
  const invoke = await getInvoke();
  if (!invoke) return { ok: false, message: 'Desktop runtime not detected.', bytes: null };
  const res = await invoke<{ ok: boolean; message: string; data_base64: string | null }>(
    'nim_enhance',
    { endpoint, filename, dataBase64: bytesToBase64(new Uint8Array(bytes)) }
  );
  let out: ArrayBuffer | null = null;
  if (res.data_base64) {
    const binary = atob(res.data_base64);
    const arr = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) arr[i] = binary.charCodeAt(i);
    out = arr.buffer;
  }
  return { ok: res.ok, message: res.message, bytes: out };
}

/** Peaks computed in Rust from the actual file/backend bytes (WAV).
 *  Returns null for non-WAV / non-desktop so the frontend decoder runs. */
export async function rustWaveformPeaks(
  url: string,
  bars = 512,
  apiKey?: string
): Promise<{ peaks: number[]; duration: number; diag: string } | null> {
  const invoke = await getInvoke();
  if (!invoke) return null;
  let path = '';
  let baseUrl = '';
  let localPath = '';
  if (url.startsWith('local-file:')) {
    localPath = url.slice('local-file:'.length);
  } else {
    try {
      const parsed = new URL(url);
      path = `${parsed.pathname}${parsed.search}`;
      baseUrl = parsed.origin;
    } catch {
      return null;
    }
  }
  const res = await invoke<{
    ok: boolean;
    peaks: number[];
    duration: number;
    diag: string;
  }>('waveform_peaks', { path, baseUrl, localPath, bars, apiKey: apiKey || '' });
  if (!res.ok || !res.peaks?.length) return null;
  return { peaks: res.peaks, duration: res.duration || 0, diag: res.diag || 'rust' };
}
