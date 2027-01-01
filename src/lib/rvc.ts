/**
 * PeDitX RVC Studio bridge decisions (pure logic, no DOM).
 *
 * Isolation contract: entering My Voice / RVC suspends Music Studio
 * completely (ACE backend stopped, GPU jobs locked) and RVC runs as its
 * own process with its own install/data folders. The only shared surface
 * is explicit audio handoff files under <music install>/handoff.
 */

export type RvcPhase =
  | 'idle'        // music running normally, RVC off (0 VRAM)
  | 'detecting'
  | 'setup'       // RVC not installed / not set up yet
  | 'entering'    // suspending music, starting RVC backend
  | 'active'      // music suspended, RVC isolated and answering
  | 'converting'
  | 'exiting'     // killing RVC tree, resuming music
  | 'error';

export type RvcEvent =
  | 'detect' | 'found' | 'not-found' | 'enter' | 'entered' | 'convert'
  | 'converted' | 'cancel-convert' | 'exit' | 'exited' | 'fail' | 'reset';

const TRANSITIONS: Record<RvcPhase, Partial<Record<RvcEvent, RvcPhase>>> = {
  idle: { detect: 'detecting', enter: 'entering' },
  detecting: { found: 'idle', 'not-found': 'setup', fail: 'error' },
  setup: { detect: 'detecting', enter: 'entering', reset: 'idle' },
  entering: { entered: 'active', fail: 'error', exit: 'exiting' },
  active: { convert: 'converting', exit: 'exiting', fail: 'error' },
  converting: { converted: 'active', 'cancel-convert': 'active', exit: 'exiting', fail: 'error' },
  exiting: { exited: 'idle', fail: 'error' },
  error: { reset: 'idle', detect: 'detecting', exit: 'exiting' },
};

/** Next phase, or the same phase when the event is not legal here. */
export function rvcTransition(phase: RvcPhase, event: RvcEvent): RvcPhase {
  return TRANSITIONS[phase][event] ?? phase;
}

/** Music GPU work is locked in every phase except idle/setup. */
export function musicSuspended(phase: RvcPhase): boolean {
  return phase === 'entering' || phase === 'active' || phase === 'converting' || phase === 'exiting';
}

export interface RvcInstallInfo {
  found: boolean;
  ready: boolean;
  installDir: string | null;
  exePath: string | null;
  dataDir: string | null;
  /** Plain-English next step when not ready. */
  setupMessage: string | null;
  candidatesChecked: string[];
}

export interface RvcModel {
  id: string;
  name: string;
  filePath: string;
  associatedIndexPath: string;
  speakers: { id: number; name: string }[];
}

/** Parse RVC /api/models/inventory envelope into clone models. */
export function parseRvcModels(payload: unknown): RvcModel[] {
  const data = (payload as { data?: { models?: unknown[] } })?.data;
  const models = Array.isArray(data?.models) ? data.models : [];
  return models
    .filter((m): m is Record<string, unknown> => Boolean(m) && typeof m === 'object')
    .filter((m) => typeof m.filePath === 'string' && m.filePath)
    .map((m) => ({
      id: String(m.id ?? m.filePath),
      name: String(m.name ?? m.fileName ?? 'Voice model'),
      filePath: String(m.filePath),
      associatedIndexPath: String(m.associatedIndexPath ?? ''),
      speakers: Array.isArray(m.speakerInfo)
        ? (m.speakerInfo as Record<string, unknown>[])
            .filter((s) => s && typeof s.id === 'number')
            .map((s) => ({ id: s.id as number, name: String(s.name ?? `Speaker ${s.id}`) }))
        : [],
    }));
}

export interface RvcConvertSettings {
  pitchSemitones: number; // -24..24
  indexRate: number;      // 0..1
  protect: number;        // 0..0.5
}

/** Clamp conversion settings to what RVC accepts; never send junk. */
export function clampRvcSettings(s: RvcConvertSettings): RvcConvertSettings {
  const clamp = (v: number, lo: number, hi: number, fallback: number) =>
    Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
  return {
    pitchSemitones: Math.round(clamp(s.pitchSemitones, -24, 24, 0)),
    indexRate: clamp(s.indexRate, 0, 1, 0.75),
    protect: clamp(s.protect, 0, 0.5, 0.33),
  };
}

/** Body for RVC POST /api/inference/convert (schema verified in rvc-studio). */
export function buildRvcConvertBody(input: {
  model: RvcModel;
  speakerId: number;
  inputAudioPath: string;
  outputDir: string;
  settings: RvcConvertSettings;
}): Record<string, unknown> {
  const s = clampRvcSettings(input.settings);
  return {
    modelPath: input.model.filePath,
    speakerId: input.speakerId,
    inputAudioPath: input.inputAudioPath,
    outputDir: input.outputDir,
    indexPath: input.model.associatedIndexPath || '',
    autoMatchIndex: true,
    f0UpKey: s.pitchSemitones,
    indexRate: s.indexRate,
    resampleSr: 0,
    rmsMixRate: 0.25,
    protect: s.protect,
    outputFormat: 'wav',
  };
}

export interface RvcTaskState {
  state: 'running' | 'done' | 'error' | 'cancelled' | 'unknown';
  percent: number | null;
  detail: string;
  outputPath: string | null;
  error: string | null;
}

/** Parse RVC GET /api/tasks envelope for the single-conversion task. */
export function parseRvcTask(payload: unknown): RvcTaskState {
  const data = (payload as { data?: { tasks?: Record<string, Record<string, unknown>> } })?.data;
  const task = data?.tasks?.['inference.single'];
  if (!task) return { state: 'unknown', percent: null, detail: '', outputPath: null, error: null };
  const rawState = String(task.state ?? '');
  const state: RvcTaskState['state'] =
    rawState === 'running' ? 'running'
    : rawState === 'completed' || rawState === 'done' || rawState === 'success' ? 'done'
    : rawState === 'cancelled' || rawState === 'canceled' ? 'cancelled'
    : rawState === 'failed' || rawState === 'error' ? 'error'
    : 'unknown';
  const progress = (task.progress ?? {}) as Record<string, unknown>;
  const result = (task.result ?? {}) as Record<string, unknown>;
  const percent = typeof progress.percent === 'number' ? progress.percent : null;
  return {
    state,
    percent,
    detail: String(progress.detail ?? ''),
    outputPath: typeof result.outputPath === 'string' ? result.outputPath : null,
    error: state === 'error'
      ? String(task.messageEn ?? task.error ?? 'RVC conversion failed. See the RVC backend log.')
      : null,
  };
}

/**
 * Handoff import decision: only audio files that RVC wrote into the
 * handoff output folder may become lanes. Anything else is refused so a
 * stray path can never pull arbitrary files into the project.
 */
export function handoffImportDecision(
  outputPath: string | null,
  handoffOutDir: string
): { ok: boolean; reason: string | null } {
  if (!outputPath) return { ok: false, reason: 'RVC finished without an output file.' };
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const out = norm(outputPath);
  const dir = norm(handoffOutDir);
  if (!dir || !(out === dir || out.startsWith(`${dir}/`))) {
    return { ok: false, reason: 'Converted file is outside the handoff folder; refusing to import it.' };
  }
  if (!/\.(wav|flac|mp3|m4a|ogg)$/.test(out)) {
    return { ok: false, reason: 'Converted file is not a supported audio format.' };
  }
  return { ok: true, reason: null };
}

/** Candidate install folders, most specific first (mirrors Rust detection). */
export function rvcCandidateDirs(env: {
  saved?: string | null;
  localAppData?: string | null;
  programFiles?: string | null;
  userProfile?: string | null;
  drives?: string[];
}): string[] {
  const out: string[] = [];
  const push = (p?: string | null) => {
    if (p && !out.some((x) => x.toLowerCase() === p.toLowerCase())) out.push(p);
  };
  push(env.saved);
  if (env.localAppData) push(`${env.localAppData}\\Programs\\PeDitX RVC Studio`);
  if (env.programFiles) push(`${env.programFiles}\\PeDitX RVC Studio`);
  if (env.userProfile) push(`${env.userProfile}\\PeDitX RVC Studio`);
  for (const d of env.drives ?? ['C', 'D', 'E', 'F']) {
    push(`${d}:\\AI\\PeDitX RVC Studio`);
    push(`${d}:\\PeDitX RVC Studio`);
  }
  return out;
}
