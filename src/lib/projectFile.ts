/**
 * Named project files for PeDitX Music Studio (Phase 1).
 *
 * A project is one versioned JSON document (`*.peditx.json`) holding the
 * whole studio state: tracks (with stems, clip edits, FX chains, mix),
 * Stem Chat history, master/FX-bus settings, lyrics + generation params
 * and UI settings. Audio itself is referenced, never embedded: generated
 * audio stays in <install>/outputs, imported audio in <install>/imports
 * (referenced as `local-file:<absolute path>`), so a project file stays
 * small and honest about what it points at.
 *
 * Migration guard: `parseProject` accepts
 *   - v2 project files (this format; Phase 3 added master automation,
 *     the Create chord progression and per-track chord progressions —
 *     stem automation rides inside each stem),
 *   - v1 project files (Phase 1/2; the Phase 3 fields simply absent),
 *   - the legacy "Save Project" snapshot ({title, params, activeTrack}),
 *   - the legacy single-file UI state (studio-ui-state.json shape),
 * and refuses anything newer than PROJECT_VERSION instead of guessing.
 * Unknown/malformed Phase 3 fields are sanitized away, never trusted.
 * Bundled tracks from earlier builds (no real audio) are dropped on
 * parse, so an old project file cannot bring them back; the app-level
 * migration in trackMigration.ts cleans the rest of the saved state.
 */
import type {
  AceModelSpec,
  AutomationEnvelope,
  ChordProgression,
  FxBusSettings,
  FxPreset,
  GenerationParams,
  LoraAdapter,
  MasterSettings,
  StudioTrack,
  SynthEffects,
} from '../types/studio';
import type { StemChatMessage } from './stemChat';
import { sanitizeEnvelope, sanitizeFxAutomation, sanitizeStemAutomation } from './automation';
import { sanitizeSidechain } from './sidechain';
import { sanitizeChordProgression } from './chords';
import { isLegacyBundledTrack } from './trackMigration';

export const PROJECT_FORMAT = 'peditx-music-studio-project';
export const PROJECT_VERSION = 2;
export const PROJECT_EXTENSION = '.peditx.json';
/** Rotating autosave backups kept under <install>/projects/.autosave. */
export const AUTOSAVE_KEEP = 5;
export const RECENT_PROJECTS_MAX = 10;

/** Generation params as stored: live File handles cannot be serialized. */
export type SerializedParams = Omit<
  GenerationParams,
  'sourceAudioFile' | 'referenceAudioFile'
>;

export interface ProjectState {
  tracks: StudioTrack[];
  activeTrackId?: string;
  songTitle: string;
  notes: string;
  params: SerializedParams;
  effects?: SynthEffects;
  models?: AceModelSpec[];
  loras?: LoraAdapter[];
  activeModelId?: string;
  activeLmId?: string;
  stemChats?: Record<string, StemChatMessage[]>;
  masterByTrack?: Record<string, MasterSettings>;
  fxBusByTrack?: Record<string, FxBusSettings>;
  fxUserPresets?: FxPreset[];
  /** Phase 3: master-gain breakpoint envelope per track id. */
  masterAutomationByTrack?: Record<string, AutomationEnvelope>;
  /** Phase 3: chord progression edited in Create (generation guidance). */
  chordProgression?: ChordProgression;
  /** Phase 3: chord progression per track id (Stems header / Lego). */
  chordByTrack?: Record<string, ChordProgression>;
  apiBaseUrl?: string;
  apiEnabled?: boolean;
}

export interface StudioProjectFile {
  format: typeof PROJECT_FORMAT;
  version: number;
  name: string;
  createdAt: string;
  updatedAt: string;
  state: ProjectState;
}

export interface RecentProject {
  name: string;
  path: string;
  openedAt: string;
}

export type ParseProjectResult =
  | { ok: true; project: StudioProjectFile; migratedFrom: string | null }
  | { ok: false; error: string };

/** Strip live-only handles (File objects, blob: URLs) before persisting. */
export function serializeParams(params: GenerationParams): SerializedParams {
  const { sourceAudioFile, referenceAudioFile, ...rest } = params;
  void sourceAudioFile;
  void referenceAudioFile;
  return {
    ...rest,
    sourceAudioUrl: rest.sourceAudioUrl?.startsWith('blob:')
      ? undefined
      : rest.sourceAudioUrl,
    referenceAudioUrl: rest.referenceAudioUrl?.startsWith('blob:')
      ? undefined
      : rest.referenceAudioUrl,
  };
}

/**
 * blob: URLs die with the session. A stem/track that only existed as a
 * blob keeps its metadata but loses the dead URL, so the UI can say the
 * audio is missing instead of pretending it will play.
 */
export function stripDeadBlobUrls(tracks: StudioTrack[]): StudioTrack[] {
  return tracks.map((t) => ({
    ...t,
    audioUrl: t.audioUrl?.startsWith('blob:') ? undefined : t.audioUrl,
    stems: (t.stems || []).map((s) => ({
      ...s,
      customAudioUrl: s.customAudioUrl?.startsWith('blob:')
        ? undefined
        : s.customAudioUrl,
    })),
  }));
}

export function serializeProject(
  name: string,
  state: ProjectState,
  existing?: { createdAt: string } | null,
  now: Date = new Date()
): StudioProjectFile {
  const iso = now.toISOString();
  return {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    name: name.trim() || 'Untitled Project',
    createdAt: existing?.createdAt || iso,
    updatedAt: iso,
    state: { ...state, tracks: stripDeadBlobUrls(state.tracks) },
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function sanitizeRecord<T>(
  raw: unknown,
  sanitize: (value: unknown) => T | undefined
): Record<string, T> | undefined {
  if (!isRecord(raw)) return undefined;
  const out: Record<string, T> = {};
  for (const [key, value] of Object.entries(raw)) {
    const clean = sanitize(value);
    if (clean !== undefined) out[key] = clean;
  }
  return Object.keys(out).length ? out : undefined;
}

function stateFromUnknown(raw: Record<string, unknown>): ProjectState | null {
  const rawTracks = Array.isArray(raw.tracks) ? (raw.tracks as StudioTrack[]) : null;
  if (!rawTracks) return null;
  // Phase 3 fields inside tracks are sanitized, not trusted as-is.
  // Bundled tracks from earlier builds are dropped, never resurrected.
  const tracks = rawTracks
    .filter((t) => t && !isLegacyBundledTrack(t))
    .map((t) => ({
      ...t,
      stems: (t.stems || []).map((stem) => ({
        ...stem,
        automation: sanitizeStemAutomation(stem.automation),
        sidechain: sanitizeSidechain(stem.sidechain),
        fxAutomation: sanitizeFxAutomation(stem.fxAutomation),
      })),
    }));
  return {
    tracks,
    activeTrackId:
      typeof raw.activeTrackId === 'string' &&
      tracks.some((t) => t.id === raw.activeTrackId)
        ? raw.activeTrackId
        : tracks[0]?.id,
    songTitle: typeof raw.songTitle === 'string' ? raw.songTitle : 'Untitled Project',
    notes: typeof raw.notes === 'string' ? raw.notes : '',
    params: (isRecord(raw.params) ? raw.params : {}) as SerializedParams,
    effects: raw.effects as SynthEffects | undefined,
    models: raw.models as AceModelSpec[] | undefined,
    loras: raw.loras as LoraAdapter[] | undefined,
    activeModelId: raw.activeModelId as string | undefined,
    activeLmId: raw.activeLmId as string | undefined,
    stemChats: raw.stemChats as ProjectState['stemChats'],
    masterByTrack: raw.masterByTrack as ProjectState['masterByTrack'],
    fxBusByTrack: raw.fxBusByTrack as ProjectState['fxBusByTrack'],
    fxUserPresets: raw.fxUserPresets as FxPreset[] | undefined,
    masterAutomationByTrack: sanitizeRecord(raw.masterAutomationByTrack, (v) =>
      sanitizeEnvelope(v, 'masterGain')
    ),
    chordProgression: sanitizeChordProgression(raw.chordProgression),
    chordByTrack: sanitizeRecord(raw.chordByTrack, sanitizeChordProgression),
    apiBaseUrl: raw.apiBaseUrl as string | undefined,
    apiEnabled: raw.apiEnabled as boolean | undefined,
  };
}

export function parseProject(rawText: string): ParseProjectResult {
  let raw: unknown;
  try {
    raw = JSON.parse(rawText);
  } catch {
    return { ok: false, error: 'Project file is not valid JSON.' };
  }
  if (!isRecord(raw)) return { ok: false, error: 'Project file is not a JSON object.' };

  if (raw.format === PROJECT_FORMAT) {
    const version = typeof raw.version === 'number' ? raw.version : NaN;
    if (!Number.isFinite(version)) {
      return { ok: false, error: 'Project file has no version number.' };
    }
    if (version > PROJECT_VERSION) {
      return {
        ok: false,
        error: `Project was saved by a newer version of PeDitX Music Studio (format v${version}, this app reads up to v${PROJECT_VERSION}). Update the app to open it — nothing was changed.`,
      };
    }
    if (version < 1) return { ok: false, error: `Unknown project format version ${version}.` };
    if (!isRecord(raw.state)) return { ok: false, error: 'Project file has no state.' };
    const state = stateFromUnknown(raw.state);
    if (!state) return { ok: false, error: 'Project state has no track list.' };
    return {
      ok: true,
      migratedFrom: version < PROJECT_VERSION ? `v${version}` : null,
      project: {
        format: PROJECT_FORMAT,
        version: PROJECT_VERSION,
        name: typeof raw.name === 'string' && raw.name ? raw.name : 'Untitled Project',
        createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date(0).toISOString(),
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date(0).toISOString(),
        state,
      },
    };
  }

  // Legacy "Save Project" snapshot: {title, model, lmModel, params, activeTrack}
  if (isRecord(raw.activeTrack) && isRecord(raw.params)) {
    const track = raw.activeTrack as unknown as StudioTrack;
    const name = typeof raw.title === 'string' && raw.title ? raw.title : track.title || 'Untitled Project';
    return {
      ok: true,
      migratedFrom: 'legacy snapshot',
      project: serializeProject(name, {
        tracks: isLegacyBundledTrack(track) ? [] : [track],
        activeTrackId: isLegacyBundledTrack(track) ? undefined : track.id,
        songTitle: name,
        notes: track.notes || '',
        params: raw.params as SerializedParams,
        activeModelId: typeof raw.model === 'string' ? raw.model : undefined,
        activeLmId: typeof raw.lmModel === 'string' ? raw.lmModel : undefined,
      }),
    };
  }

  // Legacy single-file UI state (studio-ui-state.json shape).
  if (Array.isArray(raw.tracks)) {
    const state = stateFromUnknown(raw);
    if (state) {
      return {
        ok: true,
        migratedFrom: 'studio-ui-state',
        project: serializeProject(state.songTitle || 'Untitled Project', state),
      };
    }
  }

  return { ok: false, error: 'This JSON file is not a PeDitX Music Studio project.' };
}

/** Filesystem-safe project filename; keeps Persian/unicode letters. */
export function projectFileName(name: string): string {
  const base = name
    .trim()
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 80)
    .trim();
  return `${base || 'Untitled Project'}${PROJECT_EXTENSION}`;
}

export function projectNameFromPath(path: string): string {
  const file = path.split(/[\\/]/).pop() || path;
  return file.replace(/\.peditx\.json$/i, '').replace(/\.json$/i, '');
}

/** Most-recent-first, de-duplicated by path, capped. */
export function upsertRecentProject(
  list: RecentProject[],
  entry: RecentProject,
  max: number = RECENT_PROJECTS_MAX
): RecentProject[] {
  return [entry, ...list.filter((r) => r.path !== entry.path)].slice(0, max);
}

/** Autosave files are named autosave-<epoch-ms>.peditx.json (sortable). */
export function autosaveFileName(now: Date = new Date()): string {
  return `autosave-${now.getTime()}${PROJECT_EXTENSION}`;
}

export function isAutosaveFileName(name: string): boolean {
  return /^autosave-\d+\.peditx\.json$/.test(name);
}

/** Given existing autosave names, which ones rotation should delete. */
export function autosavesToRotate(
  existingNames: string[],
  keep: number = AUTOSAVE_KEEP
): string[] {
  const sorted = existingNames.filter(isAutosaveFileName).sort();
  return sorted.slice(0, Math.max(0, sorted.length - keep));
}

/**
 * Crash recovery decision: prompt only when the previous session did not
 * exit cleanly AND an autosave exists that is newer than the last manual
 * save (otherwise the saved project already holds everything).
 */
export function shouldOfferRecovery(input: {
  previousCleanExit: boolean | null;
  latestAutosaveAtMs: number | null;
  lastManualSaveAtMs: number | null;
}): boolean {
  if (input.previousCleanExit !== false) return false;
  if (input.latestAutosaveAtMs == null) return false;
  if (input.lastManualSaveAtMs != null && input.latestAutosaveAtMs <= input.lastManualSaveAtMs) {
    return false;
  }
  return true;
}
