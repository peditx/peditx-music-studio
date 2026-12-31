import type { AudioAnalysis } from './dsp';
import type { AceTrackClass, MasterSettings, StemMixSettings, StemTrack } from '../types/studio';

/**
 * Auto mix / auto master planning (pure logic).
 * ACE-Step has no mix/master capability: this is app-side DSP planning from
 * measured loudness/spectrum, presented honestly as such. Taste decisions
 * remain the user's; every change is reported and undoable.
 */

export interface LaneAnalysis {
  stemId: string;
  analysis: AudioAnalysis;
}

export interface AutoMixChange {
  stemId: string;
  name: string;
  gainDb: number;
  volumeBefore: number;
  volumeAfter: number;
  panBefore: number;
  panAfter: number;
  panKeptManual: boolean;
  mix: StemMixSettings;
  notes: string[];
}

const ROLE_TARGET_LUFS: Record<AceTrackClass, number> = {
  vocals: -15,
  drums: -16,
  bass: -17,
  backing_vocals: -19,
  guitar: -19,
  keyboard: -19,
  synth: -19,
  strings: -19,
  brass: -19,
  woodwinds: -19,
  percussion: -20,
  fx: -24,
};

const ROLE_HIGHPASS_HZ: Record<AceTrackClass, number> = {
  vocals: 70,
  backing_vocals: 90,
  drums: 0,
  bass: 0,
  guitar: 90,
  keyboard: 80,
  synth: 70,
  strings: 80,
  brass: 80,
  woodwinds: 80,
  percussion: 60,
  fx: 120,
};

const SPREAD_CLASSES: AceTrackClass[] = ['guitar', 'keyboard', 'synth', 'strings', 'brass', 'woodwinds'];

export function planAutoMix(
  stems: StemTrack[],
  analyses: LaneAnalysis[],
  options: { vocalFrontDb?: number } = {}
): AutoMixChange[] {
  const byId = new Map(analyses.map((a) => [a.stemId, a.analysis]));
  const spreadIndex = new Map<AceTrackClass, number>();
  const changes: AutoMixChange[] = [];

  for (const stem of stems) {
    const analysis = byId.get(stem.id);
    if (!analysis || !Number.isFinite(analysis.lufs)) continue;
    const notes: string[] = [];
    let target = ROLE_TARGET_LUFS[stem.trackClass];
    if (stem.trackClass === 'vocals' && options.vocalFrontDb) {
      target += options.vocalFrontDb;
      notes.push(`vocals +${options.vocalFrontDb} dB front`);
    }
    const currentGainDb = stem.volume > 0 ? 20 * Math.log10(stem.volume) : -60;
    // analysis.lufs was measured on the raw stem file (before lane volume),
    // so the needed lane gain is target - raw loudness.
    const neededGainDb = Math.max(-18, Math.min(6, target - analysis.lufs));
    const volumeAfter = Math.max(0, Math.min(1, Math.pow(10, neededGainDb / 20)));
    const gainDb = Math.round((20 * Math.log10(volumeAfter || 1e-6) - currentGainDb) * 10) / 10;
    if (volumeAfter >= 1 && neededGainDb > 0) {
      notes.push('lane gain capped at 100%; master loudness will make up the rest');
    }

    let panAfter = stem.pan;
    let panKeptManual = false;
    if (Math.abs(stem.pan) > 0.05) {
      panKeptManual = true;
      notes.push('manual pan kept');
    } else if (SPREAD_CLASSES.includes(stem.trackClass)) {
      const idx = spreadIndex.get(stem.trackClass) || 0;
      spreadIndex.set(stem.trackClass, idx + 1);
      panAfter = idx % 2 === 0 ? -0.35 : 0.35;
    } else if (stem.trackClass === 'backing_vocals') {
      panAfter = 0.18;
    } else {
      panAfter = 0;
    }

    const muddy =
      analysis.bands.low > analysis.bands.mid - 3 &&
      stem.trackClass !== 'bass' &&
      stem.trackClass !== 'drums';
    const dull = analysis.bands.high < -18 && stem.trackClass === 'vocals';
    const mix: StemMixSettings = {
      highPassHz: ROLE_HIGHPASS_HZ[stem.trackClass],
      deMudDb: muddy ? -2.5 : 0,
      presenceDb: dull ? 1.5 : 0,
      compThresholdDb: stem.trackClass === 'vocals' ? -16 : analysis.crestDb > 14 ? -18 : -12,
      compRatio: stem.trackClass === 'vocals' || stem.trackClass === 'drums' ? 3 : 2,
      duckDb:
        stem.trackClass === 'vocals' || stem.trackClass === 'backing_vocals' ? 0 : 2.5,
    };
    if (mix.highPassHz) notes.push(`high-pass ${mix.highPassHz} Hz`);
    if (mix.deMudDb) notes.push(`de-mud ${mix.deMudDb} dB @300 Hz (measured low build-up)`);
    if (mix.presenceDb) notes.push(`presence +${mix.presenceDb} dB (measured dull top)`);
    notes.push(`comp ${mix.compRatio}:1 @ ${mix.compThresholdDb} dB`);
    if (mix.duckDb) notes.push(`vocal ducking up to ${mix.duckDb} dB`);

    changes.push({
      stemId: stem.id,
      name: stem.name,
      gainDb,
      volumeBefore: stem.volume,
      volumeAfter: Math.round(volumeAfter * 1000) / 1000,
      panBefore: stem.pan,
      panAfter,
      panKeptManual,
      mix,
      notes,
    });
  }
  return changes;
}

export function applyAutoMix(stems: StemTrack[], changes: AutoMixChange[]): StemTrack[] {
  const byId = new Map(changes.map((c) => [c.stemId, c]));
  return stems.map((stem) => {
    const change = byId.get(stem.id);
    if (!change) return stem;
    return {
      ...stem,
      volume: change.volumeAfter,
      pan: change.panAfter,
      muted: false,
      mix: change.mix,
    };
  });
}

export const MASTER_TARGETS = [
  { id: 'streaming', label: 'Streaming -14 LUFS', targetLufs: -14 },
  { id: 'loud', label: 'Loud -9 LUFS', targetLufs: -9 },
  { id: 'dynamic', label: 'Dynamic -16 LUFS', targetLufs: -16 },
] as const;

export function defaultMasterSettings(): MasterSettings {
  return {
    enabled: false,
    targetLufs: -14,
    ceilingDbTp: -1,
    warmthDb: 0,
    glueThresholdDb: -14,
    glueRatio: 2,
    bypass: false,
  };
}

/**
 * Normalization gain for a measured render: reach the LUFS target without
 * pushing true peak past the ceiling (the limiter then catches the rest).
 */
export function masterNormalizationGainDb(
  measuredLufs: number,
  measuredTruePeakDb: number,
  targetLufs: number,
  ceilingDbTp: number
): number {
  if (!Number.isFinite(measuredLufs)) return 0;
  const wanted = targetLufs - measuredLufs;
  const headroom = ceilingDbTp - measuredTruePeakDb;
  // Allow up to 3 dB into the limiter; beyond that it would pump audibly.
  return Math.round(Math.max(-12, Math.min(wanted, headroom + 3)) * 10) / 10;
}
