import type { ApiConnectionConfig, GenerationParams } from '../types/studio';
import { aceRequest, aceRequestMultipart } from './tauriBridge';
import { injectChordGuidance } from './chords';

export interface AceReleaseTaskPayload {
  prompt: string;
  global_caption?: string;
  lyrics: string;
  thinking: boolean;
  bpm: number;
  key_scale: string;
  time_signature: string;
  audio_duration: number;
  batch_size: number;
  inference_steps: number;
  guidance_scale: number;
  shift: number;
  infer_method: 'ode' | 'sde';
  use_adg: boolean;
  cfg_interval_start: number;
  cfg_interval_end: number;
  lm_temperature: number;
  lm_top_k: number;
  lm_top_p: number;
  lm_cfg_scale: number;
  audio_format: string;
  instrumental: boolean;
  vocal_language: string;
  task_type: string;
  sample_mode?: boolean;
  sample_query?: string;
  track_name?: string;
  track_classes?: string[];
  seed?: number;
  audio_cover_strength?: number;
  repainting_start?: number;
  repainting_end?: number;
  model?: string;
}

export interface AceQueryItem {
  task_id: string;
  status: 0 | 1 | 2; // 0 = pending/running, 1 = success, 2 = failed
  result?: string | Array<{ file?: string; path?: string; audio_path?: string; prompt?: string }>;
  error?: string;
}

export interface AceRandomSample {
  caption?: string;
  prompt?: string;
  lyrics?: string;
  bpm?: number;
  key_scale?: string;
  time_signature?: '4/4' | '3/4' | '6/8';
  duration?: number;
  vocal_language?: string;
  instrumental?: boolean;
}

// Server VALID_LANGUAGES are codes ('fa', 'en', ...), not display names.
// Sending 'persian' silently fell back / misled the LM.
const LANGUAGE_CODES: Record<string, string> = {
  english: 'en', persian: 'fa', farsi: 'fa', japanese: 'ja', korean: 'ko',
  spanish: 'es', french: 'fr', german: 'de', mandarin: 'zh', chinese: 'zh',
  italian: 'it', portuguese: 'pt', arabic: 'ar', turkish: 'tr', russian: 'ru',
};

export function vocalLanguageCode(language: string): string {
  const key = language.trim().toLowerCase();
  if (key === 'instrumental' || key === '') return 'unknown';
  return LANGUAGE_CODES[key] || (key.length <= 3 ? key : 'unknown');
}

function normalizeUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

function buildHeaders(apiKey?: string, includeJson = true): Record<string, string> {
  const headers: Record<string, string> = {};
  if (includeJson) {
    headers['Content-Type'] = 'application/json';
  }
  if (apiKey && apiKey.trim().length > 0) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }
  return headers;
}

export function buildReleaseTaskPayload(
  params: GenerationParams,
  modelId: string
): AceReleaseTaskPayload {
  const styleParts = [
    ...params.genres,
    ...params.moods,
    ...params.themes,
    params.prompt.trim(),
  ].filter(Boolean);

  const isSimple = params.creationMode === 'simple' && params.taskType === 'text2music';
  // Lyrics present => vocal MUST be generated. A stale instrumental flag
  // (preset/sample/old state) must never silently kill the singer.
  const hasLyrics = Boolean(params.lyrics?.trim()) && params.lyrics.trim() !== '[Instrumental]';
  const instrumental = hasLyrics ? false : params.instrumental;

  // Chord progression = text guidance in prompt/caption. ACE-Step has
  // no chord-conditioning input, so this steers harmony, never guarantees it.
  const chordMeta = { keyScale: params.keyScale, bpm: params.bpm };
  const payload: AceReleaseTaskPayload = {
    prompt: injectChordGuidance(
      (isSimple ? params.simpleDescription.trim() : styleParts.join(', ')) +
        (hasLyrics ? ', lead vocal singing the lyrics clearly, expressive singer' : ''),
      params.chordProgression,
      chordMeta
    ),
    lyrics: instrumental ? '[Instrumental]' : params.lyrics,
    thinking: params.thinking,
    bpm: params.bpm,
    key_scale: params.keyScale.replace(/\b(Major|Minor)\b/, (m) => m.toLowerCase()),
    time_signature: params.timeSignature,
    audio_duration: params.duration,
    batch_size: params.batchSize,
    inference_steps: params.inferenceSteps,
    guidance_scale: params.guidanceScale,
    shift: params.shift,
    infer_method: params.inferMethod,
    use_adg: params.adg,
    cfg_interval_start: params.cfgIntervalStart,
    cfg_interval_end: params.cfgIntervalEnd,
    lm_temperature: params.lmTemperature,
    lm_top_k: params.lmTopK,
    lm_top_p: params.lmTopP,
    lm_cfg_scale: params.lmCfgScale,
    audio_format: params.audioFormat,
    instrumental,
    vocal_language: vocalLanguageCode(params.language),
    task_type: params.taskType,
    model: modelId,
  };

  if (isSimple) {
    payload.sample_mode = true;
    payload.sample_query = params.simpleDescription.trim();
  }
  if (!params.useRandomSeed) {
    payload.seed = params.seed;
  }
  if (params.taskType === 'extract' || params.taskType === 'lego') {
    payload.track_name = params.targetTrackClass;
  }
  if (params.taskType === 'complete') {
    // Server reads track_classes for complete; track_name is ignored there,
    // so the user's chosen class never reached the engine before.
    payload.track_classes =
      params.targetTrackClasses?.length ? params.targetTrackClasses : [params.targetTrackClass];
  }
  if (params.globalCaption?.trim()) {
    payload.global_caption = injectChordGuidance(
      params.globalCaption.trim(),
      params.chordProgression,
      chordMeta
    );
  }
  if (params.taskType === 'cover') {
    payload.audio_cover_strength = params.audioCoverStrength;
  }
  if (params.taskType === 'repaint') {
    payload.repainting_start = params.repaintStart;
    payload.repainting_end = params.repaintEnd;
  }

  return payload;
}

/** Send an API request via Rust proxy (no CORS) and unwrap the ACE-Step {data,...} wrapper. */
async function aceFetch(
  config: Pick<ApiConnectionConfig, 'baseUrl' | 'apiKey'>,
  method: string,
  path: string,
  body?: unknown,
  extraHeaders?: Record<string, string>
): Promise<{ ok: boolean; status: number; json: any }> {
  const base = normalizeUrl(config.baseUrl);
  const headers = { ...buildHeaders(config.apiKey), ...extraHeaders };
  const isForm = body instanceof FormData;

  if (isForm) {
    // Desktop: route through Rust — the Tauri WebView origin
    // (http://tauri.localhost) is not in the ACE-Step CORS allowlist.
    const fields: Record<string, string> = {};
    const files: { field: string; file: File }[] = [];
    body.forEach((value, key) => {
      if (value instanceof File) files.push({ field: key, file: value });
      else fields[key] = String(value);
    });
    const viaRust = await aceRequestMultipart(path, fields, files, base).catch(() => null);
    if (viaRust) return { ok: viaRust.ok, status: viaRust.status, json: viaRust.data };
    // Browser-dev fallback only.

    const res = await fetch(`${base}${path}`, {
      method,
      headers: buildHeaders(config.apiKey, false),
      body,
    });
    const json = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, json };
  }

  const result = await aceRequest(method, path, body, base);
  return { ok: result.ok, status: result.status, json: result.data };
}

export async function checkAceHealth(
  config: Pick<ApiConnectionConfig, 'baseUrl' | 'apiKey'>
): Promise<{ ok: boolean; message: string; models: string[]; llmInitialized: boolean }> {
  const base = normalizeUrl(config.baseUrl);
  if (!base) {
    return { ok: false, message: 'Enter an ACE-Step API server URL.', models: [], llmInitialized: false };
  }

  try {
    const res = await aceFetch(config, 'GET', '/health');
    if (!res.ok) {
      return {
        ok: false,
        message: `Server responded with HTTP ${res.status}.`,
        models: [],
        llmInitialized: false,
      };
    }

    const llmInitialized = Boolean(res.json?.data?.llm_initialized);
    let models: string[] = [];
    try {
      const mRes = await aceFetch(config, 'GET', '/v1/models');
      const data = mRes.json?.data || mRes.json || {};
      if (Array.isArray(data.models)) {
        models = data.models.map((m: { name?: string; id?: string } | string) =>
          typeof m === 'string' ? m : m.name || m.id || 'unknown'
        );
      }
    } catch {
      // Optional /v1/models lookup
    }

    return {
      ok: true,
      message: models.length
        ? `Connected (${models.length} model${models.length === 1 ? '' : 's'} detected)`
        : 'Connected to ACE-Step 1.5 API',
      models,
      llmInitialized,
    };
  } catch (err) {
    const msg =
      err instanceof Error && err.name === 'AbortError'
        ? 'Connection timed out. Ensure acestep-api is running.'
        : 'Could not reach server. Start the service from the Setup panel.';
    return { ok: false, message: msg, models: [], llmInitialized: false };
  }
}

function serverErrorDetail(json: any): string {
  const detail =
    json?.error || json?.detail || json?.data?.error || json?.message || json?.data?.message;
  if (typeof detail === 'string' && detail.trim()) return `: ${detail.trim()}`;
  if (detail) {
    try {
      return `: ${JSON.stringify(detail)}`;
    } catch {
      return '';
    }
  }
  return '';
}

export async function submitAceReleaseTask(
  config: Pick<ApiConnectionConfig, 'baseUrl' | 'apiKey'>,
  payload: AceReleaseTaskPayload,
  files?: { srcAudio?: File; refAudio?: File }
): Promise<{ taskId: string }> {
  const base = normalizeUrl(config.baseUrl);
  const useMultipart = Boolean(files?.srcAudio || files?.refAudio);

  if (useMultipart) {
    const form = new FormData();
    const paramObj: Record<string, unknown> = {};
    Object.entries(payload).forEach(([k, v]) => {
      if (v === undefined || v === null) return;
      if (Array.isArray(v)) {
        // The engine's form parser wraps a raw string track_classes value
        // into a one-element list ("drums,bass" stays one bogus class).
        // Arrays must ride inside param_obj JSON to arrive as real lists.
        paramObj[k] = v;
      } else {
        form.append(k, String(v));
      }
    });
    if (Object.keys(paramObj).length) form.append('param_obj', JSON.stringify(paramObj));
    if (files?.srcAudio) form.append('src_audio', files.srcAudio);
    if (files?.refAudio) form.append('ref_audio', files.refAudio);
    const res = await aceFetch(config, 'POST', '/release_task', form);
    if (!res.ok) {
      throw new Error(`POST /release_task failed (${res.status})${serverErrorDetail(res.json)}`);
    }
    const taskId = res.json?.data?.task_id || res.json?.task_id;
    if (!taskId) throw new Error('ACE-Step server did not return a task_id.');
    return { taskId };
  }

  const res = await aceFetch(config, 'POST', '/release_task', payload);
  if (!res.ok) {
    throw new Error(`POST /release_task failed (${res.status})${serverErrorDetail(res.json)}`);
  }
  const taskId = res.json?.data?.task_id || res.json?.task_id;
  if (!taskId) throw new Error('ACE-Step server did not return a task_id.');
  return { taskId };
}

export async function queryAceTaskResult(
  config: Pick<ApiConnectionConfig, 'baseUrl' | 'apiKey'>,
  taskIds: string[]
): Promise<AceQueryItem[]> {
  const res = await aceFetch(config, 'POST', '/query_result', { task_id_list: taskIds });
  if (!res.ok) {
    throw new Error(`POST /query_result failed (${res.status})${serverErrorDetail(res.json)}`);
  }
  const data = res.json?.data ?? res.json;
  if (Array.isArray(data)) return data as AceQueryItem[];
  return [];
}

export function buildAceAudioUrl(baseUrl: string, audioPath: string): string {
  const base = normalizeUrl(baseUrl);
  if (audioPath.startsWith('http://') || audioPath.startsWith('https://')) {
    return audioPath;
  }
  // The server's result `file` field is ALREADY "/v1/audio?path=<encoded>".
  // Wrapping it again produced /v1/audio?path=%2Fv1%2Faudio... -> 403,
  // which is why generated-track playback never worked.
  if (audioPath.startsWith('/v1/audio')) {
    return `${base}${audioPath}`;
  }
  return `${base}/v1/audio?path=${encodeURIComponent(audioPath)}`;
}

// Official ACE-Step 1.5 endpoint: POST /format_input
export async function formatInputViaApi(
  config: Pick<ApiConnectionConfig, 'baseUrl' | 'apiKey'>,
  input: { prompt: string; lyrics: string }
): Promise<{ prompt?: string; lyrics?: string; bpm?: number; key_scale?: string; duration?: number }> {
  const res = await aceFetch(config, 'POST', '/format_input', {
    prompt: input.prompt,
    lyrics: input.lyrics,
  });
  if (!res.ok) {
    throw new Error(`POST /format_input failed (${res.status})`);
  }
  const d = res.json?.data || res.json || {};
  return {
    prompt: d.caption || d.prompt,
    lyrics: d.lyrics,
    bpm: typeof d.bpm === 'number' ? d.bpm : undefined,
    key_scale: d.key_scale || d.keyscale,
    duration: typeof d.duration === 'number' ? d.duration : undefined,
  };
}

// Official ACE-Step 1.5 endpoint: POST /create_random_sample
export async function createRandomSampleViaApi(
  config: Pick<ApiConnectionConfig, 'baseUrl' | 'apiKey'>,
  sampleType: 'simple_mode' | 'custom_mode' = 'simple_mode'
): Promise<AceRandomSample> {
  const res = await aceFetch(config, 'POST', '/create_random_sample', {
    sample_type: sampleType,
  });
  if (!res.ok) {
    throw new Error(`POST /create_random_sample failed (${res.status})`);
  }
  return (res.json?.data || res.json || {}) as AceRandomSample;
}

// Official ACE-Step 1.5 dataset scan endpoint: POST /v1/dataset/scan
export async function scanLoraDatasetViaApi(
  config: Pick<ApiConnectionConfig, 'baseUrl' | 'apiKey'>,
  datasetDir: string
): Promise<{ count: number; samples: string[] }> {
  const res = await aceFetch(config, 'POST', '/v1/dataset/scan', {
    dataset_dir: datasetDir,
  });
  if (!res.ok) {
    throw new Error(`POST /v1/dataset/scan failed (${res.status})`);
  }
  const d = res.json?.data || res.json || {};
  const list = Array.isArray(d.samples) ? d.samples : Array.isArray(d.files) ? d.files : [];
  return { count: d.count ?? list.length, samples: list.map(String) };
}

/** LoRA inference control via official endpoints. */
export async function loraControl(
  config: Pick<ApiConnectionConfig, 'baseUrl' | 'apiKey'>,
  action: 'load' | 'unload' | 'toggle' | 'scale',
  payload: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  const res = await aceFetch(config, 'POST', `/v1/lora/${action}`, payload);
  if (!res.ok) throw new Error(`/v1/lora/${action} failed (${res.status})`);
  return (res.json?.data || res.json || {}) as Record<string, unknown>;
}

export async function getLoraStatus(
  config: Pick<ApiConnectionConfig, 'baseUrl' | 'apiKey'>
): Promise<Record<string, unknown> | null> {
  try {
    const res = await aceFetch(config, 'GET', '/v1/lora/status');
    return (res.json?.data || res.json || null) as Record<string, unknown> | null;
  } catch {
    return null;
  }
}

/** Fetch /v1/stats for live queue monitoring. */
export async function getAceStats(
  config: Pick<ApiConnectionConfig, 'baseUrl' | 'apiKey'>
): Promise<{ queue_size: number; queue_maxsize: number; avg_job_seconds: number } | null> {
  try {
    const res = await aceFetch(config, 'GET', '/v1/stats');
    const d = res.json?.data || res.json || {};
    return {
      queue_size: Number(d.queue_size ?? 0),
      queue_maxsize: Number(d.queue_maxsize ?? 200),
      avg_job_seconds: Number(d.avg_job_seconds ?? 5),
    };
  } catch {
    return null;
  }
}

export function localFormatLyrics(raw: string): string {
  const lines = raw
    .split('\n')
    .map((l) => l.trim())
    .filter((l, i, arr) => !(l === '' && (i === 0 || arr[i - 1] === '')));

  if (!lines.length) {
    return `[Intro]\n[Soft pad swell]\n\n[Verse 1]\nWrite your opening lines here\nLet the melody carry the scene\n\n[Chorus]\nLift the energy up high\nKeep the hook simple and bright`;
  }

  const hasSection = lines.some((l) => /^\[.+\]$/.test(l));
  if (hasSection) {
    return lines
      .map((l) =>
        /^\[.+\]$/.test(l)
          ? l.replace(/^\[(.+)\]$/, (_, inner: string) => `[${inner.trim()}]`)
          : l
      )
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .replace(/([^\n])\n(\[(?:Intro|Verse|Pre-Chorus|Chorus|Bridge|Outro|Drop|Hook))/gi, '$1\n\n$2');
  }

  const chunks: string[] = [];
  for (let i = 0; i < lines.length; i += 4) {
    const label = i === 0 ? '[Verse 1]' : i === 4 ? '[Chorus]' : `[Verse ${Math.floor(i / 4)}]`;
    chunks.push(`${label}\n${lines.slice(i, i + 4).join('\n')}`);
  }
  return chunks.join('\n\n');
}

/** Vocal decision for UI/tests: lyrics always win over instrumental flag. */
export function vocalDecision(params: Pick<GenerationParams,'lyrics'|'instrumental'|'language'>) {
  const hasLyrics = Boolean(params.lyrics?.trim()) && params.lyrics.trim() !== '[Instrumental]';
  return { hasLyrics, instrumental: hasLyrics ? false : params.instrumental,
    status: hasLyrics ? `Vocal ON — singing lyrics (${params.language})` : params.instrumental ? 'Instrumental only (no lyrics)' : 'No lyrics — model may improvise vocal' };
}
