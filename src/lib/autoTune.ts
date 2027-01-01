/**
 * Free, fully automatic Auto-Tune (Voloco-style), app-side DSP only.
 * No paid/proprietary dependency, no cloud: pure TypeScript.
 *
 * Pipeline: YIN F0 tracking (voicing confidence, octave guard, median
 * smoothing) -> key/scale estimation (track key, chord track, or vocal
 * pitch-class histogram) -> per-frame correction curve (strength, retune
 * speed, humanize/vibrato preserve) -> granular time-varying pitch shift
 * rendered into a NEW lane; the original is never modified.
 *
 * Honest limits: monophonic vocal only. A polyphonic/full-mix lane will
 * artifact because there is no single F0 to follow. Quality depends on a
 * clean vocal; the WSOLA shifter is good for cents-to-2-semitone
 * correction, not a formant-preserving studio tuner.
 */

import { pitchShiftChannel } from './dsp';

export type ScaleType = 'major' | 'minor' | 'chromatic';

export interface MusicalKey {
  /** Pitch class 0=C .. 11=B. */
  rootPc: number;
  scale: ScaleType;
}

export interface AutoTuneSettings {
  /** 0..1 correction strength. */
  strength: number;
  /** Retune time constant, ms. 0 = instant hard tune. */
  retuneMs: number;
  /** 0..1 how much natural vibrato/deviation is preserved. */
  humanize: number;
  /** Key override; null = automatic. */
  keyOverride: MusicalKey | null;
}

export interface AutoTunePreset {
  id: string;
  name: string;
  description: string;
  settings: Omit<AutoTuneSettings, 'keyOverride'>;
}

export const AUTOTUNE_PRESETS: AutoTunePreset[] = [
  {
    id: 'natural',
    name: 'Natural',
    description: 'Gentle correction, vibrato kept. Invisible fix.',
    settings: { strength: 0.65, retuneMs: 90, humanize: 0.85 },
  },
  {
    id: 'studio',
    name: 'Studio',
    description: 'Firm correction, still human. Default pop vocal.',
    settings: { strength: 0.9, retuneMs: 35, humanize: 0.5 },
  },
  {
    id: 'hard',
    name: 'Hard Tune',
    description: 'Voloco/T-Pain effect: instant snap to the scale.',
    settings: { strength: 1, retuneMs: 0, humanize: 0.1 },
  },
  {
    id: 'robot',
    name: 'Robot / Chromatic',
    description: 'Every note snapped to the nearest semitone, robotic.',
    settings: { strength: 1, retuneMs: 0, humanize: 0 },
  },
];

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function keyLabel(key: MusicalKey): string {
  const scale = key.scale === 'major' ? 'Major' : key.scale === 'minor' ? 'Minor' : 'Chromatic';
  return key.scale === 'chromatic' ? 'Chromatic' : `${NOTE_NAMES[key.rootPc]} ${scale}`;
}

export function freqToMidi(freq: number): number {
  return 69 + 12 * Math.log2(freq / 440);
}

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

// ---------------------------------------------------------------------------
// F0 tracking (YIN)
// ---------------------------------------------------------------------------

export interface PitchFrame {
  /** Frame center time, seconds. */
  timeSec: number;
  /** Detected F0 in Hz, 0 when unvoiced. */
  freq: number;
  /** Detected pitch as fractional MIDI, NaN when unvoiced. */
  midi: number;
  /** Voicing confidence 0..1. */
  confidence: number;
  voiced: boolean;
}

const F0_MIN_HZ = 60;
const F0_MAX_HZ = 1100;

function decimate2(input: Float32Array): Float32Array {
  const out = new Float32Array(Math.floor(input.length / 2));
  let prev = 0;
  for (let i = 0; i < out.length; i += 1) {
    // Two-tap average low-pass before dropping every other sample.
    const a = input[i * 2];
    const b = input[i * 2 + 1];
    out[i] = 0.25 * prev + 0.5 * a + 0.25 * b;
    prev = b;
  }
  return out;
}

/** YIN on one frame; returns {freq, confidence} or null when unvoiced. */
function yinFrame(
  frame: Float32Array,
  sampleRate: number
): { freq: number; confidence: number } | null {
  const tauMin = Math.max(2, Math.floor(sampleRate / F0_MAX_HZ));
  const tauMax = Math.min(frame.length - 2, Math.ceil(sampleRate / F0_MIN_HZ));
  const window = frame.length - tauMax;
  if (window < 64 || tauMax <= tauMin) return null;

  let rms = 0;
  for (let i = 0; i < frame.length; i += 1) rms += frame[i] * frame[i];
  rms = Math.sqrt(rms / frame.length);
  if (rms < 0.0025) return null; // below about -52 dBFS: silence/breath

  // Difference function.
  const diff = new Float32Array(tauMax + 1);
  for (let tau = tauMin; tau <= tauMax; tau += 1) {
    let sum = 0;
    for (let j = 0; j < window; j += 1) {
      const d = frame[j] - frame[j + tau];
      sum += d * d;
    }
    diff[tau] = sum;
  }
  // Cumulative mean normalized difference.
  const cmnd = new Float32Array(tauMax + 1);
  cmnd[0] = 1;
  let running = 0;
  for (let tau = 1; tau <= tauMax; tau += 1) {
    running += diff[tau];
    cmnd[tau] = running > 0 ? (diff[tau] * tau) / running : 1;
  }

  // First dip below threshold, then walk to its local minimum.
  const threshold = 0.12;
  let tau = -1;
  for (let t = tauMin; t <= tauMax; t += 1) {
    if (cmnd[t] < threshold) {
      let best = t;
      while (best + 1 <= tauMax && cmnd[best + 1] < cmnd[best]) best += 1;
      tau = best;
      break;
    }
  }
  if (tau < 0) {
    // No clear period: take the global minimum only if it is convincing.
    let best = tauMin;
    for (let t = tauMin; t <= tauMax; t += 1) if (cmnd[t] < cmnd[best]) best = t;
    if (cmnd[best] > 0.3) return null;
    tau = best;
  }
  const confidence = Math.max(0, Math.min(1, 1 - cmnd[tau]));
  if (confidence < 0.65) return null;

  // Parabolic interpolation for sub-sample period.
  let shift = 0;
  if (tau > tauMin && tau < tauMax) {
    const a = cmnd[tau - 1];
    const b = cmnd[tau];
    const c = cmnd[tau + 1];
    const denom = a - 2 * b + c;
    if (Math.abs(denom) > 1e-12) shift = (0.5 * (a - c)) / denom;
    shift = Math.max(-1, Math.min(1, shift));
  }
  const freq = sampleRate / (tau + shift);
  if (freq < F0_MIN_HZ || freq > F0_MAX_HZ) return null;
  return { freq, confidence };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * Track F0 over mono audio. Frames every ~11.6 ms. Octave errors are
 * folded toward the previous voiced pitch and the curve is median
 * smoothed, so single-frame jumps do not become correction glitches.
 */
export function trackPitch(mono: Float32Array, sampleRate: number): PitchFrame[] {
  const decimate = sampleRate >= 32000;
  const signal = decimate ? decimate2(mono) : mono;
  const sr = decimate ? sampleRate / 2 : sampleRate;
  const frameSize = 1024;
  const hop = 256;
  const frames: PitchFrame[] = [];
  if (signal.length < frameSize) return frames;

  for (let start = 0; start + frameSize <= signal.length; start += hop) {
    const frame = signal.subarray(start, start + frameSize);
    const result = yinFrame(frame, sr);
    const timeSec = (start + frameSize / 2) / sr;
    if (result) {
      frames.push({
        timeSec,
        freq: result.freq,
        midi: freqToMidi(result.freq),
        confidence: result.confidence,
        voiced: true,
      });
    } else {
      frames.push({ timeSec, freq: 0, midi: NaN, confidence: 0, voiced: false });
    }
  }

  // Octave guard: a jump of ~12 semitones with weaker confidence than the
  // previous voiced frame is folded back an octave.
  let prev: PitchFrame | null = null;
  for (const frame of frames) {
    if (!frame.voiced) continue;
    if (prev) {
      const jump = frame.midi - prev.midi;
      if (Math.abs(Math.abs(jump) - 12) < 1.5 && frame.confidence <= prev.confidence + 0.05) {
        frame.midi -= Math.sign(jump) * 12;
        frame.freq = midiToFreq(frame.midi);
      }
    }
    prev = frame;
  }

  // Median smoothing (window 5) over voiced midi values.
  const smoothed = frames.map((frame, i) => {
    if (!frame.voiced) return frame;
    const window: number[] = [];
    for (let j = Math.max(0, i - 2); j <= Math.min(frames.length - 1, i + 2); j += 1) {
      if (frames[j].voiced) window.push(frames[j].midi);
    }
    const midi = window.length >= 3 ? median(window) : frame.midi;
    return { ...frame, midi, freq: midiToFreq(midi) };
  });
  return smoothed;
}

export function mixToMono(channels: Float32Array[]): Float32Array {
  if (!channels.length) return new Float32Array(0);
  if (channels.length === 1) return channels[0];
  const length = channels[0].length;
  const mono = new Float32Array(length);
  for (const ch of channels) {
    for (let i = 0; i < length; i += 1) mono[i] += ch[i] / channels.length;
  }
  return mono;
}

// ---------------------------------------------------------------------------
// Key / scale
// ---------------------------------------------------------------------------

const MAJOR_PCS = [0, 2, 4, 5, 7, 9, 11];
const MINOR_PCS = [0, 2, 3, 5, 7, 8, 10]; // natural minor

export function scalePitchClasses(key: MusicalKey): number[] {
  if (key.scale === 'chromatic') return [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const base = key.scale === 'major' ? MAJOR_PCS : MINOR_PCS;
  return base.map((pc) => (pc + key.rootPc) % 12);
}

/** Nearest in-scale note (integer MIDI) for a fractional pitch. */
export function snapToScale(midi: number, key: MusicalKey): number {
  const pcs = new Set(scalePitchClasses(key));
  let best = Math.round(midi);
  let bestDist = Infinity;
  for (let candidate = Math.floor(midi) - 6; candidate <= Math.ceil(midi) + 6; candidate += 1) {
    const pc = ((candidate % 12) + 12) % 12;
    if (!pcs.has(pc)) continue;
    const dist = Math.abs(candidate - midi);
    if (dist < bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best;
}

const ROOT_PC: Record<string, number> = {
  C: 0, 'B#': 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, Fb: 4,
  'E#': 5, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10,
  Bb: 10, B: 11, Cb: 11,
};

/** Parse "C Major" / "F# minor" / "Eb" style key strings; null if unknown. */
export function parseKeyScale(text: string | undefined | null): MusicalKey | null {
  if (!text) return null;
  const match = text.trim().match(/^([A-G](?:#|b)?)\s*(major|minor|min|maj|m)?/i);
  if (!match) return null;
  const rootRaw = match[1];
  const root = rootRaw[0].toUpperCase() + (rootRaw[1] || '');
  const rootPc = ROOT_PC[root];
  if (rootPc === undefined) return null;
  const mode = (match[2] || '').toLowerCase();
  const scale: ScaleType = mode.startsWith('min') || mode === 'm' ? 'minor' : 'major';
  return { rootPc, scale };
}

// Krumhansl-Schmuckler key profiles.
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function correlate(histogram: number[], profile: number[], rootPc: number): number {
  const n = 12;
  const meanH = histogram.reduce((a, b) => a + b, 0) / n;
  const meanP = profile.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let denH = 0;
  let denP = 0;
  for (let pc = 0; pc < n; pc += 1) {
    const h = histogram[pc] - meanH;
    const p = profile[(pc - rootPc + 12) % 12] - meanP;
    num += h * p;
    denH += h * h;
    denP += p * p;
  }
  return denH > 0 && denP > 0 ? num / Math.sqrt(denH * denP) : 0;
}

/** Estimate key from a weighted pitch-class histogram (12 bins). */
export function estimateKeyFromHistogram(histogram: number[]): MusicalKey {
  let best: MusicalKey = { rootPc: 0, scale: 'major' };
  let bestScore = -Infinity;
  for (let rootPc = 0; rootPc < 12; rootPc += 1) {
    const major = correlate(histogram, MAJOR_PROFILE, rootPc);
    if (major > bestScore) {
      bestScore = major;
      best = { rootPc, scale: 'major' };
    }
    const minor = correlate(histogram, MINOR_PROFILE, rootPc);
    if (minor > bestScore) {
      bestScore = minor;
      best = { rootPc, scale: 'minor' };
    }
  }
  return best;
}

/** Estimate key from the vocal pitch curve itself. */
export function estimateKeyFromPitch(frames: PitchFrame[]): MusicalKey {
  const histogram = new Array(12).fill(0);
  for (const frame of frames) {
    if (!frame.voiced) continue;
    const pc = ((Math.round(frame.midi) % 12) + 12) % 12;
    histogram[pc] += frame.confidence;
    // Neighboring pitch classes get a little weight for cents-off notes.
    histogram[(pc + 1) % 12] += frame.confidence * 0.15;
    histogram[(pc + 11) % 12] += frame.confidence * 0.15;
  }
  return estimateKeyFromHistogram(histogram);
}

/** Estimate key from chord-track bars ({root, quality}). */
export function estimateKeyFromChords(
  bars: { root: string; quality: string }[] | undefined | null
): MusicalKey | null {
  if (!bars?.length) return null;
  const histogram = new Array(12).fill(0);
  let used = 0;
  for (const bar of bars) {
    const pc = ROOT_PC[bar.root];
    if (pc === undefined) continue;
    histogram[pc] += 2;
    const minor = bar.quality.startsWith('min') || bar.quality === 'dim' || bar.quality === 'm7b5';
    histogram[(pc + (minor ? 3 : 4)) % 12] += 1;
    histogram[(pc + 7) % 12] += 1;
    used += 1;
  }
  return used ? estimateKeyFromHistogram(histogram) : null;
}

export type KeySource = 'override' | 'track' | 'chords' | 'vocal' | 'chromatic';

/**
 * Automatic key: user override > track keyScale > chord track > vocal
 * pitch histogram. Robot preset forces chromatic via override.
 */
export function resolveKey(
  frames: PitchFrame[],
  settings: AutoTuneSettings,
  trackKeyScale?: string,
  chordBars?: { root: string; quality: string }[] | null
): { key: MusicalKey; source: KeySource } {
  if (settings.keyOverride) return { key: settings.keyOverride, source: 'override' };
  const fromTrack = parseKeyScale(trackKeyScale);
  if (fromTrack) return { key: fromTrack, source: 'track' };
  const fromChords = estimateKeyFromChords(chordBars);
  if (fromChords) return { key: fromChords, source: 'chords' };
  return { key: estimateKeyFromPitch(frames), source: 'vocal' };
}

// ---------------------------------------------------------------------------
// Correction curve
// ---------------------------------------------------------------------------

export interface CorrectionResult {
  /** Pitch shift per frame, in cents (aligned with frames). */
  shiftCents: number[];
  /** Snapped target note per frame (integer MIDI, NaN when unvoiced). */
  targetMidi: number[];
  stats: {
    voicedFrames: number;
    /** % of voiced frames whose correction exceeds 10 cents. */
    percentCorrected: number;
    /** Mean absolute cents error vs scale before correction. */
    avgCentsBefore: number;
    /** Mean absolute cents error after correction (from the curve). */
    avgCentsAfter: number;
  };
}

const MAX_SHIFT_CENTS = 250;

/**
 * Build the per-frame correction curve. The target note is chosen from a
 * ~90 ms smoothed pitch so vibrato does not flip targets; humanize keeps
 * a share of the natural deviation; retune speed one-pole smooths the
 * shift itself (0 ms = instant Voloco snap, larger = natural glide).
 */
export function computeCorrection(
  frames: PitchFrame[],
  settings: AutoTuneSettings,
  key: MusicalKey
): CorrectionResult {
  const hopSec =
    frames.length > 1 ? Math.max(0.001, frames[1].timeSec - frames[0].timeSec) : 0.0116;
  const strength = Math.max(0, Math.min(1, settings.strength));
  const humanize = Math.max(0, Math.min(1, settings.humanize));

  // Smoothed pitch (one-pole, ~90 ms) over voiced frames.
  const smoothAlpha = 1 - Math.exp(-hopSec / 0.09);
  const smoothedMidi: number[] = new Array(frames.length).fill(NaN);
  let smoothState: number | null = null;
  frames.forEach((frame, i) => {
    if (frame.voiced) {
      smoothState =
        smoothState === null ? frame.midi : smoothState + smoothAlpha * (frame.midi - smoothState);
      smoothedMidi[i] = smoothState;
    } else if (smoothState !== null) {
      smoothedMidi[i] = smoothState;
    }
  });

  const targetMidi: number[] = new Array(frames.length).fill(NaN);
  const rawShift: number[] = new Array(frames.length).fill(0);
  let voicedFrames = 0;
  let correctedFrames = 0;
  let centsBeforeSum = 0;
  let centsAfterSum = 0;

  frames.forEach((frame, i) => {
    if (!frame.voiced || Number.isNaN(smoothedMidi[i])) return;
    voicedFrames += 1;
    const target = snapToScale(smoothedMidi[i], key);
    targetMidi[i] = target;
    const deviationCents = (frame.midi - smoothedMidi[i]) * 100;
    const centerShiftCents = (target - smoothedMidi[i]) * 100;
    // Humanize 1 keeps vibrato/deviation untouched; 0 flattens it too.
    const shift =
      strength * (centerShiftCents - (1 - humanize) * deviationCents);
    rawShift[i] = Math.max(-MAX_SHIFT_CENTS, Math.min(MAX_SHIFT_CENTS, shift));
    const errorBefore = Math.abs((frame.midi - target) * 100);
    centsBeforeSum += errorBefore;
    if (Math.abs(rawShift[i]) > 10) correctedFrames += 1;
  });
  // After-error directly: corrected pitch vs target.
  frames.forEach((frame, i) => {
    if (!frame.voiced || Number.isNaN(targetMidi[i])) return;
    centsAfterSum += Math.abs((frame.midi + rawShift[i] / 100 - targetMidi[i]) * 100);
  });

  // Fill unvoiced gaps: hold the shift across short gaps (consonants),
  // decay to 0 across long silence so breaths are not pitch-shifted.
  const shiftCents = [...rawShift];
  let lastVoiced = -1;
  for (let i = 0; i < frames.length; i += 1) {
    if (frames[i].voiced) {
      lastVoiced = i;
    } else if (lastVoiced >= 0) {
      const gapSec = (i - lastVoiced) * hopSec;
      shiftCents[i] = gapSec <= 0.25 ? rawShift[lastVoiced] : rawShift[lastVoiced] * Math.exp(-(gapSec - 0.25) / 0.1);
    }
  }

  // Retune speed: one-pole smoothing of the shift curve.
  if (settings.retuneMs > 0) {
    const alpha = 1 - Math.exp(-hopSec / (settings.retuneMs / 1000));
    let state = shiftCents[0] || 0;
    for (let i = 0; i < shiftCents.length; i += 1) {
      state += alpha * (shiftCents[i] - state);
      shiftCents[i] = state;
    }
  }

  return {
    shiftCents,
    targetMidi,
    stats: {
      voicedFrames,
      percentCorrected: voicedFrames ? (correctedFrames / voicedFrames) * 100 : 0,
      avgCentsBefore: voicedFrames ? centsBeforeSum / voicedFrames : 0,
      avgCentsAfter: voicedFrames ? centsAfterSum / voicedFrames : 0,
    },
  };
}

// ---------------------------------------------------------------------------
// Render: chunked WSOLA pitch shift following the correction curve
// ---------------------------------------------------------------------------

/**
 * Pitch-shift channels by a time-varying cents curve (one value per pitch
 * frame). Duration is preserved exactly. The audio is processed in
 * overlapping ~140 ms chunks, each shifted by the curve value at its
 * center with the existing WSOLA shifter (dsp.ts) and crossfaded, so the
 * shift can follow note changes without segment-boundary clicks.
 */
export function renderAutoTuneChannels(
  channels: Float32Array[],
  frames: PitchFrame[],
  shiftCents: number[],
  sampleRate: number
): Float32Array[] {
  const length = channels[0]?.length || 0;
  if (!length || !frames.length) return channels.map((ch) => new Float32Array(ch));

  const shiftAtTime = (timeSec: number): number => {
    if (timeSec <= frames[0].timeSec) return shiftCents[0] || 0;
    const last = frames[frames.length - 1];
    if (timeSec >= last.timeSec) return shiftCents[shiftCents.length - 1] || 0;
    let lo = 0;
    let hi = frames.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (frames[mid].timeSec <= timeSec) lo = mid;
      else hi = mid;
    }
    const span = frames[hi].timeSec - frames[lo].timeSec || 1;
    const t = (timeSec - frames[lo].timeSec) / span;
    return (shiftCents[lo] || 0) * (1 - t) + (shiftCents[hi] || 0) * t;
  };

  const chunkSize = sampleRate >= 32000 ? 6144 : 3072;
  const hop = chunkSize / 2;
  const win = new Float32Array(chunkSize);
  for (let i = 0; i < chunkSize; i += 1) {
    win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (chunkSize - 1));
  }

  return channels.map((input) => {
    const out = new Float32Array(length);
    const norm = new Float32Array(length);
    for (let start = -hop; start < length; start += hop) {
      const cents = shiftAtTime((start + chunkSize / 2) / sampleRate);
      const segment = new Float32Array(chunkSize);
      for (let i = 0; i < chunkSize; i += 1) {
        const pos = start + i;
        segment[i] = pos >= 0 && pos < length ? input[pos] : 0;
      }
      const shifted =
        Math.abs(cents) < 0.5 ? segment : pitchShiftChannel(segment, 0, cents, sampleRate);
      for (let i = 0; i < chunkSize; i += 1) {
        const pos = start + i;
        if (pos < 0 || pos >= length) continue;
        out[pos] += shifted[i] * win[i];
        norm[pos] += win[i];
      }
    }
    for (let i = 0; i < length; i += 1) {
      out[i] = norm[i] > 1e-6 ? out[i] / norm[i] : input[i];
    }
    return out;
  });
}

export interface AutoTuneAnalysis {
  frames: PitchFrame[];
  key: MusicalKey;
  keySource: KeySource;
  correction: CorrectionResult;
}

/** Full automatic analysis: track pitch, resolve key, build the curve. */
export function analyzeAutoTune(
  channels: Float32Array[],
  sampleRate: number,
  settings: AutoTuneSettings,
  trackKeyScale?: string,
  chordBars?: { root: string; quality: string }[] | null
): AutoTuneAnalysis {
  const frames = trackPitch(mixToMono(channels), sampleRate);
  const { key, source } = resolveKey(frames, settings, trackKeyScale, chordBars);
  const correction = computeCorrection(frames, settings, key);
  return { frames, key, keySource: source, correction };
}

export interface DetectedNote {
  midi: number;
  name: string;
  startSec: number;
  endSec: number;
  confidence: number;
}

export function midiNoteName(midi: number): string {
  const rounded = Math.round(midi);
  return `${NOTE_NAMES[((rounded % 12) + 12) % 12]}${Math.floor(rounded / 12) - 1}`;
}

/** Segment voiced pitch frames into named notes with confidence. */
export function segmentNotes(frames: PitchFrame[], minDurationSec = 0.09): DetectedNote[] {
  const notes: DetectedNote[] = [];
  let current: { midi: number; start: number; end: number; conf: number; count: number } | null = null;
  const flush = () => {
    if (current && current.end - current.start >= minDurationSec) {
      notes.push({
        midi: current.midi,
        name: midiNoteName(current.midi),
        startSec: current.start,
        endSec: current.end,
        confidence: current.conf / Math.max(1, current.count),
      });
    }
    current = null;
  };
  for (const frame of frames) {
    if (!frame.voiced || Number.isNaN(frame.midi)) { flush(); continue; }
    const midi = Math.round(frame.midi);
    if (current && current.midi === midi && frame.timeSec - current.end < 0.08) {
      current.end = frame.timeSec;
      current.conf += frame.confidence;
      current.count += 1;
    } else {
      flush();
      current = { midi, start: frame.timeSec, end: frame.timeSec, conf: frame.confidence, count: 1 };
    }
  }
  flush();
  return notes;
}
