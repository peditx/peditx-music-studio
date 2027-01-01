/**
 * Migration for persisted tracks (UI state file, localStorage fallback and
 * project files).
 *
 * Earlier builds seeded the library with bundled tracks that had no real
 * audio (source 'demo', originally 'preview') plus illustrative stem lanes
 * and decorative waveforms. Those are gone: the library now starts empty
 * and only holds tracks the user generated or imported. This pass makes
 * sure saved state from those builds cannot bring the bundled tracks back:
 *
 * - a track is dropped when it is one of the bundled tracks (known id) or
 *   carries a legacy bundled source ('demo' / 'preview') without audio;
 * - a real track that pointed at a dropped track as its parent loses the
 *   dangling parent link;
 * - stem lanes without real stem audio (illustrative lanes, dead blob:
 *   URLs from a previous session) are dropped, as is the legacy
 *   bar/value lane decoration field;
 * - decorative waveforms are cleared until real peaks are decoded from
 *   the audio (waveformReal).
 */
import type { StemTrack, StudioTrack } from '../types/studio';

/** Ids of the tracks earlier builds bundled into every fresh library. */
export const LEGACY_BUNDLED_TRACK_IDS: ReadonlySet<string> = new Set([
  'track-chasing-light',
  'track-chasing-light-v2',
  'track-midnight-drive',
  'track-room-402',
  'track-glass-horizon',
]);

/** Titles of those bundled tracks, for clearing seeded form defaults. */
const LEGACY_BUNDLED_TRACK_TITLES: ReadonlySet<string> = new Set([
  'Chasing the Light',
  'Midnight Drive',
  'Room 402',
  'Glass Horizon',
]);

type PersistedTrack = Omit<StudioTrack, 'source'> & { source?: string };

export function isLegacyBundledTrack(track: {
  id?: string;
  source?: string;
  audioUrl?: string;
}): boolean {
  if (track.id && LEGACY_BUNDLED_TRACK_IDS.has(track.id)) return true;
  return !track.audioUrl && (track.source === 'demo' || track.source === 'preview');
}

export function isLegacyBundledTitle(title: string | undefined): boolean {
  return Boolean(title && LEGACY_BUNDLED_TRACK_TITLES.has(title.trim()));
}

function sanitizeStem(stem: StemTrack): StemTrack {
  const { automationPoints, ...rest } = stem as StemTrack & {
    automationPoints?: unknown;
  };
  void automationPoints;
  return rest;
}

/**
 * Clean a persisted track list. Always returns an array (empty when the
 * saved library held only bundled tracks), so callers can start from an
 * empty library instead of reseeding anything.
 */
export function sanitizeSavedTracks(
  tracks?: readonly PersistedTrack[] | null
): StudioTrack[] {
  if (!tracks?.length) return [];
  const kept = tracks.filter((t) => t && !isLegacyBundledTrack(t));
  const keptIds = new Set(kept.map((t) => t.id));
  return kept.map((t) => ({
    ...t,
    source: t.source === 'imported' ? ('imported' as const) : ('api' as const),
    parentId: t.parentId && keptIds.has(t.parentId) ? t.parentId : undefined,
    stems: (t.stems || [])
      .filter((s) => s.customAudioUrl && !s.customAudioUrl.startsWith('blob:'))
      .map(sanitizeStem),
    // All-zero "real" peaks from older builds are invalid: clear them so
    // the track re-decodes instead of showing a flat line forever.
    waveform:
      t.waveformReal && (t.waveform || []).some((p) => p > 0.001) ? t.waveform || [] : [],
    waveformReal: !!(t.waveformReal && (t.waveform || []).some((p) => p > 0.001)),
  }));
}

/** Drop per-track records (chats, master/FX settings, ...) for removed tracks. */
export function pruneTrackRecords<T>(
  record: Record<string, T> | undefined,
  tracks: readonly StudioTrack[]
): Record<string, T> {
  if (!record) return {};
  const ids = new Set(tracks.map((t) => t.id));
  return Object.fromEntries(Object.entries(record).filter(([id]) => ids.has(id)));
}
