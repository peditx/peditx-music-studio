/**
 * Tauri 2 IPC bridge for PeDitX Music Studio.
 *
 * All operations are strictly user-initiated. This module never starts a process,
 * downloads a model, or modifies the machine on import or at app boot.
 */

export interface EnvProbe {
  python: { found: boolean; version: string | null; path: string | null };
  uv: { found: boolean; version: string | null; path: string | null };
  git: { found: boolean; version: string | null };
  venv: { exists: boolean; python: string | null; version: string | null };
  hardware: {
    platform: string;
    device: string;
    vram_gb: number | null;
    tier: string;
    cuda_available: boolean;
    mps_available: boolean;
    rocm_available: boolean;
  };
  disk_free_gb: number | null;
  ace_project_dir: string;
  api_default_url: string;
  install_dir: string;
  data_dir: string;
  checkpoints_dir: string;
}

export interface ServiceStatus {
  running: boolean;
  pid: number | null;
  started_by_app: boolean;
  state: 'stopped' | 'starting' | 'running' | 'stopping' | 'error';
  message: string;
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

/** Execute one explicit, user-triggered action. */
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
