/**
 * Vocal Studio core: song-map analysis + fit-to-music math/render.
 * Pure TypeScript DSP, offline. Analysis is estimation (editable in UI):
 * tempo from onset-envelope autocorrelation, key/chords from chroma,
 * sections from energy/novelty. Fit renders new audio; originals untouched.
 */
import {
  mixToMono, trackPitch, renderAutoTuneChannels, NOTE_NAMES,
  type PitchFrame,
} from './autoTune';
import { timeStretchChannels, pitchShiftChannels } from './dsp';
import { rootPitchClass, chordName } from './chords';
import type { ChordBar, ChordQuality, SongMap, SongSection } from '../types/studio';

export type { SongMap, SongSection };

// ---------- FFT / chroma ----------
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cwr = 1, cwi = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k];
        const vr = re[i + k + len / 2] * cwr - im[i + k + len / 2] * cwi;
        const vi = re[i + k + len / 2] * cwi + im[i + k + len / 2] * cwr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const nwr = cwr * wr - cwi * wi; cwi = cwr * wi + cwi * wr; cwr = nwr;
      }
    }
  }
}

/** Chroma (12 pitch classes) averaged over [startSec,endSec). */
export function chromaOf(mono: Float32Array, sr: number, startSec = 0, endSec?: number): number[] {
  const size = 4096, hop = 2048;
  const start = Math.max(0, Math.floor(startSec * sr));
  const end = Math.min(mono.length, Math.floor((endSec ?? mono.length / sr) * sr));
  const chroma = new Array(12).fill(0);
  let frames = 0;
  for (let pos = start; pos + size <= end; pos += hop) {
    const re = new Float64Array(size), im = new Float64Array(size);
    for (let i = 0; i < size; i++) re[i] = mono[pos + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1)));
    fft(re, im);
    for (let bin = 2; bin < size / 2; bin++) {
      const freq = (bin * sr) / size;
      if (freq < 55 || freq > 4000) continue;
      const mag = Math.hypot(re[bin], im[bin]);
      const midi = Math.round(69 + 12 * Math.log2(freq / 440));
      chroma[((midi % 12) + 12) % 12] += mag;
    }
    frames++;
  }
  const max = Math.max(...chroma, 1e-9);
  return chroma.map((v) => (frames ? v / max : 0));
}

const MAJOR_PROFILE = [6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88];
const MINOR_PROFILE = [6.33,2.68,3.52,5.38,2.60,3.53,2.54,4.75,3.98,2.69,3.34,3.17];
export function estimateKeyFromChroma(chroma: number[]): { rootPc: number; scale: 'major' | 'minor'; confidence: number } {
  let best = { rootPc: 0, scale: 'major' as 'major' | 'minor', score: -Infinity };
  let second = -Infinity;
  for (const [scale, profile] of [['major', MAJOR_PROFILE], ['minor', MINOR_PROFILE]] as const) {
    for (let root = 0; root < 12; root++) {
      let score = 0;
      for (let pc = 0; pc < 12; pc++) score += chroma[pc] * profile[(pc - root + 12) % 12];
      if (score > best.score) { second = best.score; best = { rootPc: root, scale, score }; }
      else if (score > second) second = score;
    }
  }
  const confidence = Math.max(0, Math.min(1, (best.score - second) / Math.max(1e-9, best.score) * 3));
  return { rootPc: best.rootPc, scale: best.scale, confidence };
}

export const CHORD_INTERVALS: Partial<Record<ChordQuality, number[]>> = {
  maj: [0, 4, 7], min: [0, 3, 7], '7': [0, 4, 7, 10], maj7: [0, 4, 7, 11],
  min7: [0, 3, 7, 10], dim: [0, 3, 6], aug: [0, 4, 8], sus2: [0, 2, 7], sus4: [0, 5, 7],
};
export function chordPitchClasses(chord: { root: string; quality: ChordQuality }): number[] {
  const root = rootPitchClass(chord.root) ?? 0;
  return (CHORD_INTERVALS[chord.quality] ?? [0, 4, 7]).map((i) => (root + i) % 12);
}
export function estimateChordFromChroma(chroma: number[]): ChordBar {
  let best: ChordBar = { bar: 1, root: 'C', quality: 'maj' };
  let bestScore = -Infinity;
  for (let root = 0; root < 12; root++) {
    for (const quality of ['maj', 'min', '7', 'maj7', 'min7'] as ChordQuality[]) {
      const pcs = (CHORD_INTERVALS[quality] ?? []).map((i) => (root + i) % 12);
      let score = 0;
      for (let pc = 0; pc < 12; pc++) score += pcs.includes(pc) ? chroma[pc] * 1.6 : -chroma[pc] * 0.55;
      score += chroma[root] * 0.8;
      if (score > bestScore) { bestScore = score; best = { bar: 1, root: NOTE_NAMES[root], quality }; }
    }
  }
  return best;
}

// ---------- tempo / beats ----------
export function onsetEnvelope(mono: Float32Array, sr: number, hopSec = 0.01): number[] {
  const hop = Math.max(64, Math.round(sr * hopSec));
  const env: number[] = [];
  let prev = 0;
  for (let pos = 0; pos + hop <= mono.length; pos += hop) {
    // High-frequency emphasis (sample difference) so drum transients
    // dominate sustained chord tones in the onset envelope.
    let e = 0;
    for (let i = pos + 1; i < pos + hop; i += 2) { const d = mono[i] - mono[i - 1]; e += d * d; }
    e = Math.sqrt(e / (hop / 2));
    env.push(Math.max(0, e - prev));
    prev = e * 0.85 + prev * 0.15;
  }
  return env;
}
export function estimateTempo(mono: Float32Array, sr: number): { bpm: number; confidence: number } {
  const hopSec = 0.01;
  const env = onsetEnvelope(mono, sr, hopSec);
  if (env.length < 200) return { bpm: 120, confidence: 0 };
  // Smooth 50 ms: kills chord-beating ripple, keeps beat transients.
  const smooth = env.map((_, i) => {
    let sum = 0, n = 0;
    for (let k = -2; k <= 2; k++) { const v = env[i + k]; if (v !== undefined) { sum += v; n++; } }
    return sum / n;
  });
  const mean = smooth.reduce((a, b) => a + b, 0) / smooth.length;
  const x = smooth.map((v) => v - mean);
  const autocorr = (lag: number) => {
    let score = 0;
    for (let i = 0; i + lag < x.length; i++) score += x[i] * x[i + lag];
    return score / Math.max(1, x.length - lag);
  };
  let best = { bpm: 120, score: -Infinity };
  const scores: { bpm: number; score: number }[] = [];
  for (let bpm = 60; bpm <= 180; bpm += 0.5) {
    const lag = Math.round(60 / bpm / hopSec);
    // Harmonic sum: true tempo also correlates at 2x lag; subharmonics
    // (half tempo) get no such bonus at their own lag.
    let score = autocorr(lag) + 0.3 * autocorr(lag * 2);
    score *= 1 - Math.abs(bpm - 115) / 260;
    scores.push({ bpm, score });
    if (score > best.score) best = { bpm, score };
  }
  const sorted = [...scores].sort((a, b) => b.score - a.score);
  const confidence = sorted[0].score > 0 ? Math.max(0, Math.min(1, 1 - (sorted[5]?.score ?? 0) / sorted[0].score)) : 0;
  return { bpm: Math.round(best.bpm * 2) / 2, confidence };
}
export function beatGrid(bpm: number, durationSec: number, firstBeatSec = 0): number[] {
  const spb = 60 / Math.max(30, bpm);
  const beats: number[] = [];
  for (let t = firstBeatSec; t <= durationSec + 0.001; t += spb) beats.push(Math.round(t * 1000) / 1000);
  return beats;
}
function estimateFirstBeat(mono: Float32Array, sr: number, bpm: number): number {
  const env = onsetEnvelope(mono, sr, 0.01);
  const spb = 60 / bpm;
  let best = { phase: 0, score: -Infinity };
  for (let phase = 0; phase < spb; phase += 0.01) {
    let score = 0;
    for (let t = phase; t < Math.min(30, mono.length / sr); t += spb) {
      score += env[Math.floor(t / 0.01)] ?? 0;
    }
    if (score > best.score) best = { phase, score };
  }
  return Math.round(best.phase * 100) / 100;
}

// ---------- sections ----------
export function sectionEnergy(mono: Float32Array, sr: number, start: number, end: number): number {
  const a = Math.max(0, Math.floor(start * sr)), b = Math.min(mono.length, Math.floor(end * sr));
  if (b <= a) return 0;
  let sum = 0;
  for (let i = a; i < b; i += 8) sum += mono[i] * mono[i];
  return Math.min(1, Math.sqrt(sum / Math.max(1, (b - a) / 8)) * 3.2);
}
export function segmentSections(mono: Float32Array, sr: number, bpm: number, firstBeat: number): SongSection[] {
  const duration = mono.length / sr;
  const barSec = (60 / bpm) * 4;
  const bars = Math.max(1, Math.floor((duration - firstBeat) / barSec));
  const energies = Array.from({ length: bars }, (_, i) =>
    sectionEnergy(mono, sr, firstBeat + i * barSec, firstBeat + (i + 1) * barSec));
  // Boundaries where 2-bar mean energy jumps; min section 4 bars (or whole song).
  const bounds = [0];
  for (let i = 4; i < bars - 3; i += 2) {
    const before = (energies[i - 2] + energies[i - 1]) / 2;
    const after = (energies[i] + energies[i + 1]) / 2;
    if (Math.abs(after - before) > 0.16 && i - bounds[bounds.length - 1] >= 4) bounds.push(i);
  }
  bounds.push(bars);
  const raw = bounds.slice(0, -1).map((startBar, idx) => {
    const endBar = bounds[idx + 1];
    const energy = energies.slice(startBar, endBar).reduce((a, b) => a + b, 0) / Math.max(1, endBar - startBar);
    return { startBar, endBar, energy };
  });
  const maxE = Math.max(...raw.map((s) => s.energy), 0.01);
  return raw.map((s, idx) => {
    const rel = s.energy / maxE;
    const label = idx === 0 && raw.length > 1 && rel < 0.75 ? 'Intro'
      : idx === raw.length - 1 && raw.length > 2 && rel < 0.7 ? 'Outro'
      : rel > 0.82 ? 'Chorus' : rel < 0.45 && idx > 0 ? 'Bridge' : 'Verse';
    return {
      id: `section-${idx + 1}`, label,
      startSec: Math.round((firstBeat + s.startBar * barSec) * 100) / 100,
      endSec: Math.round(Math.min(duration, firstBeat + s.endBar * barSec) * 100) / 100,
      energy: Math.round(rel * 100) / 100,
    };
  });
}

export function analyzeSongMap(
  channels: Float32Array[], sr: number,
  opts: { existingChords?: ChordBar[] | null; knownBpm?: number; knownKey?: string } = {}
): SongMap {
  const mono = mixToMono(channels);
  const duration = mono.length / sr;
  const tempo = opts.knownBpm && opts.knownBpm > 40
    ? { bpm: opts.knownBpm, confidence: 0.6 } : estimateTempo(mono, sr);
  const firstBeat = estimateFirstBeat(mono, sr, tempo.bpm);
  const barSec = (60 / tempo.bpm) * 4;
  const bars = Math.max(1, Math.ceil((duration - firstBeat) / barSec));
  const key = estimateKeyFromChroma(chromaOf(mono, sr));
  const chords: ChordBar[] = [];
  for (let bar = 0; bar < bars; bar++) {
    const existing = opts.existingChords?.find((c) => c.bar === bar + 1)
      ?? (opts.existingChords?.length ? opts.existingChords[bar % opts.existingChords.length] : undefined);
    if (existing && opts.existingChords?.length) { chords.push({ ...existing, bar: bar + 1 }); continue; }
    const c = estimateChordFromChroma(chromaOf(mono, sr, firstBeat + bar * barSec, firstBeat + (bar + 1) * barSec));
    chords.push({ ...c, bar: bar + 1 });
  }
  return {
    bpm: tempo.bpm, tempoConfidence: tempo.confidence, firstBeatSec: firstBeat,
    beatsPerBar: 4, keyRootPc: key.rootPc, keyScale: key.scale, keyConfidence: key.confidence,
    chords, sections: segmentSections(mono, sr, tempo.bpm, firstBeat),
    durationSec: Math.round(duration * 100) / 100, analyzedAt: new Date().toISOString(),
    source: 'analysis',
  };
}
export function songMapKeyLabel(map: SongMap): string {
  return `${NOTE_NAMES[map.keyRootPc]} ${map.keyScale === 'major' ? 'Major' : 'Minor'}`;
}
export function chordAtTime(map: SongMap, timeSec: number): ChordBar | null {
  if (!map.chords.length) return null;
  const barSec = (60 / map.bpm) * map.beatsPerBar;
  const idx = Math.max(0, Math.floor((timeSec - map.firstBeatSec) / barSec));
  return map.chords[Math.min(idx, map.chords.length - 1)] ?? null;
}
export function sectionAtTime(map: SongMap, timeSec: number): SongSection | null {
  return map.sections.find((s) => timeSec >= s.startSec && timeSec < s.endSec) ?? map.sections[map.sections.length - 1] ?? null;
}

// ---------- phrases / timing fit ----------
export interface VocalPhrase { startSec: number; endSec: number; peakDb: number }
export function segmentPhrases(mono: Float32Array, sr: number, thresholdDb = -42): VocalPhrase[] {
  const hop = Math.round(sr * 0.02);
  const thresh = Math.pow(10, thresholdDb / 20);
  const active: boolean[] = [];
  const peaks: number[] = [];
  for (let pos = 0; pos + hop <= mono.length; pos += hop) {
    let peak = 0, sum = 0;
    for (let i = pos; i < pos + hop; i += 2) { peak = Math.max(peak, Math.abs(mono[i])); sum += mono[i] * mono[i]; }
    peaks.push(peak);
    active.push(Math.sqrt(sum / (hop / 2)) > thresh);
  }
  const phrases: VocalPhrase[] = [];
  let start = -1, gap = 0;
  for (let i = 0; i < active.length; i++) {
    if (active[i]) { if (start < 0) start = i; gap = 0; }
    else if (start >= 0) {
      gap++;
      if (gap > 18) { // >360ms silence ends a phrase
        const end = i - gap;
        if ((end - start) * 0.02 >= 0.18) phrases.push({ startSec: start * 0.02, endSec: end * 0.02, peakDb: 20 * Math.log10(Math.max(...peaks.slice(start, end), 1e-6)) });
        start = -1; gap = 0;
      }
    }
  }
  if (start >= 0 && (active.length - start) * 0.02 >= 0.18) {
    phrases.push({ startSec: start * 0.02, endSec: active.length * 0.02, peakDb: 20 * Math.log10(Math.max(...peaks.slice(start), 1e-6)) });
  }
  return phrases;
}
export interface PhraseMove { phrase: VocalPhrase; targetStartSec: number; shiftMs: number; stretch: number }
export function planPhraseAlignment(phrases: VocalPhrase[], map: SongMap, strength = 0.8): PhraseMove[] {
  const spb = 60 / map.bpm;
  const grid = spb / 2; // eighth-note grid: musical, not robotic
  return phrases.map((phrase) => {
    const rel = phrase.startSec - map.firstBeatSec;
    const snapped = map.firstBeatSec + Math.round(rel / grid) * grid;
    const shift = (snapped - phrase.startSec) * Math.max(0, Math.min(1, strength));
    // Gentle stretch so phrase end also lands nearer the grid (max ±6%).
    const dur = Math.max(0.1, phrase.endSec - phrase.startSec);
    const endRel = phrase.endSec + shift - map.firstBeatSec;
    const snappedEnd = map.firstBeatSec + Math.round(endRel / grid) * grid;
    const stretch = Math.max(0.94, Math.min(1.06, 1 + ((snappedEnd - (phrase.endSec + shift)) / dur) * strength * 0.5));
    return { phrase, targetStartSec: Math.max(0, phrase.startSec + shift), shiftMs: shift * 1000, stretch };
  });
}
export function timingErrorMs(phrases: VocalPhrase[], map: SongMap): number {
  if (!phrases.length) return 0;
  const grid = 60 / map.bpm / 2;
  const errs = phrases.map((p) => {
    const rel = p.startSec - map.firstBeatSec;
    return Math.abs(rel - Math.round(rel / grid) * grid) * 1000;
  });
  return errs.reduce((a, b) => a + b, 0) / errs.length;
}

// ---------- chord-aware pitch ----------
export function snapToChordTones(midi: number, chord: ChordBar): number {
  const pcs = chordPitchClasses(chord);
  let best = Math.round(midi), bestDist = Infinity;
  for (let cand = Math.floor(midi) - 6; cand <= Math.ceil(midi) + 6; cand++) {
    if (!pcs.includes(((cand % 12) + 12) % 12)) continue;
    const d = Math.abs(cand - midi);
    if (d < bestDist) { bestDist = d; best = cand; }
  }
  return best;
}
export function chordToneShiftCurve(frames: PitchFrame[], map: SongMap, strength = 0.9): { shiftCents: number[]; percentInChordBefore: number; percentInChordAfter: number } {
  let voiced = 0, inBefore = 0, inAfter = 0;
  const shiftCents = frames.map((f) => {
    if (!f.voiced) return 0;
    voiced++;
    const chord = chordAtTime(map, f.timeSec);
    if (!chord) return 0;
    const pcs = chordPitchClasses(chord);
    const pc = ((Math.round(f.midi) % 12) + 12) % 12;
    if (pcs.includes(pc)) inBefore++;
    const target = snapToChordTones(f.midi, chord);
    const shift = Math.max(-300, Math.min(300, (target - f.midi) * 100 * strength));
    const afterPc = ((Math.round(f.midi + shift / 100) % 12) + 12) % 12;
    if (pcs.includes(afterPc)) inAfter++;
    return shift;
  });
  return {
    shiftCents,
    percentInChordBefore: voiced ? (inBefore / voiced) * 100 : 0,
    percentInChordAfter: voiced ? (inAfter / voiced) * 100 : 0,
  };
}
export function harmonyTargetMidi(midi: number, chord: ChordBar, direction: 'up' | 'down'): number {
  const pcs = chordPitchClasses(chord);
  const step = direction === 'up' ? 1 : -1;
  // Nearest chord tone a third-ish away (2..7 semitones), following contour.
  for (let dist = 2; dist <= 7; dist++) {
    const cand = Math.round(midi) + step * dist;
    if (pcs.includes(((cand % 12) + 12) % 12)) return cand;
  }
  return Math.round(midi) + step * 4;
}

// ---------- cleanup / energy / ducking ----------
export function cleanupGate(channels: Float32Array[], sr: number, thresholdDb = -44): Float32Array[] {
  const thresh = Math.pow(10, thresholdDb / 20);
  const mono = mixToMono(channels);
  const win = Math.round(sr * 0.02);
  const gain = new Float32Array(mono.length).fill(1);
  for (let pos = 0; pos < mono.length; pos += win) {
    let sum = 0; const end = Math.min(mono.length, pos + win);
    for (let i = pos; i < end; i += 2) sum += mono[i] * mono[i];
    const rms = Math.sqrt(sum / Math.max(1, (end - pos) / 2));
    const g = rms < thresh ? 0.08 : rms < thresh * 2 ? 0.45 : 1;
    for (let i = pos; i < end; i++) gain[i] = g;
  }
  // Smooth gain to avoid clicks.
  const smooth = Math.round(sr * 0.01);
  let state = gain[0] ?? 1;
  for (let i = 0; i < gain.length; i++) { state += (gain[i] - state) / Math.max(1, smooth / 8); gain[i] = state; }
  return channels.map((ch) => { const o = new Float32Array(ch.length); for (let i=0;i<ch.length;i++) o[i]=ch[i]*gain[i]; return o; });
}
export function sectionGainDb(section: SongSection | null): number {
  if (!section) return 0;
  if (section.label === 'Chorus') return 1.5;
  if (section.label === 'Verse') return 0;
  if (section.label === 'Bridge') return -1;
  if (section.label === 'Intro' || section.label === 'Outro') return -2;
  return (section.energy - 0.6) * 3;
}
export function applySectionEnergy(channels: Float32Array[], sr: number, map: SongMap): Float32Array[] {
  return channels.map((ch) => {
    const out = new Float32Array(ch);
    for (const section of map.sections) {
      const g = Math.pow(10, sectionGainDb(section) / 20);
      const a = Math.max(0, Math.floor(section.startSec * sr));
      const b = Math.min(out.length, Math.floor(section.endSec * sr));
      const fade = Math.min(Math.round(sr * 0.25), Math.max(1, (b - a) >> 2));
      for (let i = a; i < b; i++) {
        const t = Math.min(1, (i - a) / fade, (b - i) / fade);
        out[i] = out[i] * (1 + (g - 1) * Math.max(0, t));
      }
    }
    return out;
  });
}
/** Sidechain ducking gain envelope (linear) from a vocal signal. */
export function duckingEnvelope(vocalMono: Float32Array, sr: number, depthDb = 4, hopSec = 0.01): number[] {
  const hop = Math.max(32, Math.round(sr * hopSec));
  const env: number[] = [];
  let state = 1;
  const attack = 1 - Math.exp(-hopSec / 0.008);
  const release = 1 - Math.exp(-hopSec / 0.18);
  for (let pos = 0; pos + hop <= vocalMono.length; pos += hop) {
    let sum = 0;
    for (let i = pos; i < pos + hop; i += 2) sum += vocalMono[i] * vocalMono[i];
    const rms = Math.sqrt(sum / (hop / 2));
    const target = rms > 0.02 ? Math.pow(10, -depthDb / 20) : 1;
    state += (target - state) * (target < state ? attack : release);
    env.push(state);
  }
  return env;
}

// ---------- fit render ----------
export interface FitReport {
  phrases: number; avgShiftMs: number; timingBeforeMs: number; timingAfterMs: number;
  percentInChordBefore: number; percentInChordAfter: number;
  sectionLoudness: { label: string; rmsDb: number }[];
  lines: string[];
}
export interface FitOptions { timingStrength: number; chordStrength: number; cleanup: boolean; sectionEnergy: boolean }
export function renderFittedVocal(
  channels: Float32Array[], sr: number, map: SongMap, opts: FitOptions
): { channels: Float32Array[]; report: FitReport } {
  const mono = mixToMono(channels);
  const phrases = segmentPhrases(mono, sr);
  const moves = planPhraseAlignment(phrases, map, opts.timingStrength);
  const timingBefore = timingErrorMs(phrases, map);
  // Reassemble phrases at aligned positions (stretch via WSOLA), silence between.
  const length = channels[0]?.length ?? 0;
  let out: Float32Array[] = channels.map(() => new Float32Array(length));
  if (phrases.length) {
    for (const move of moves) {
      const a = Math.floor(move.phrase.startSec * sr);
      const b = Math.min(length, Math.ceil(move.phrase.endSec * sr));
      const slice = channels.map((ch) => ch.slice(a, b));
      const stretched = Math.abs(move.stretch - 1) > 0.005 ? timeStretchChannels(slice, move.stretch, sr) : slice;
      const dest = Math.max(0, Math.floor(move.targetStartSec * sr));
      const fade = Math.min(Math.round(sr * 0.012), 512);
      stretched.forEach((ch, ci) => {
        for (let i = 0; i < ch.length && dest + i < length; i++) {
          const edge = Math.min(1, i / fade, (ch.length - i) / fade);
          out[ci][dest + i] += ch[i] * Math.max(0, edge);
        }
      });
    }
  } else {
    out = channels.map((ch) => new Float32Array(ch));
  }
  if (opts.cleanup) out = cleanupGate(out, sr);
  // Chord-aware pitch correction on the aligned vocal.
  const frames = trackPitch(mixToMono(out), sr);
  const curve = chordToneShiftCurve(frames, map, opts.chordStrength);
  if (frames.some((f) => f.voiced)) out = renderAutoTuneChannels(out, frames, curve.shiftCents, sr);
  if (opts.sectionEnergy) out = applySectionEnergy(out, sr, map);
  const afterPhrases = segmentPhrases(mixToMono(out), sr);
  const sectionLoudness = map.sections.map((s) => {
    const a = Math.floor(s.startSec * sr), b = Math.min(length, Math.floor(s.endSec * sr));
    let sum = 0; const m = mixToMono(out);
    for (let i = a; i < b; i += 8) sum += m[i] * m[i];
    const rms = Math.sqrt(sum / Math.max(1, (b - a) / 8));
    return { label: s.label, rmsDb: Math.round(20 * Math.log10(Math.max(rms, 1e-6)) * 10) / 10 };
  });
  const avgShift = moves.length ? moves.reduce((a, m) => a + Math.abs(m.shiftMs), 0) / moves.length : 0;
  const report: FitReport = {
    phrases: phrases.length, avgShiftMs: Math.round(avgShift),
    timingBeforeMs: Math.round(timingBefore), timingAfterMs: Math.round(timingErrorMs(afterPhrases, map)),
    percentInChordBefore: Math.round(curve.percentInChordBefore),
    percentInChordAfter: Math.round(curve.percentInChordAfter),
    sectionLoudness,
    lines: [],
  };
  report.lines = [
    `${report.phrases} vocal phrases aligned to the ${map.bpm} BPM grid (avg move ${report.avgShiftMs} ms).`,
    `Timing error ${report.timingBeforeMs} ms -> ${report.timingAfterMs} ms.`,
    `Notes on chord tones ${report.percentInChordBefore}% -> ${report.percentInChordAfter}%.`,
    `Section loudness: ${sectionLoudness.map((s) => `${s.label} ${s.rmsDb} dB`).join(' · ') || 'n/a'}.`,
  ];
  return { channels: out, report };
}

export function renderHarmony(channels: Float32Array[], sr: number, map: SongMap, direction: 'up' | 'down'): Float32Array[] {
  const frames = trackPitch(mixToMono(channels), sr);
  const shiftCents = frames.map((f) => {
    if (!f.voiced) return 0;
    const chord = chordAtTime(map, f.timeSec);
    if (!chord) return direction === 'up' ? 400 : -300;
    return (harmonyTargetMidi(f.midi, chord, direction) - f.midi) * 100;
  });
  return renderAutoTuneChannels(channels, frames, shiftCents, sr);
}
export function renderDouble(channels: Float32Array[], sr: number): Float32Array[] {
  const detuned = pitchShiftChannels(channels, 0, 9, sr);
  const delay = Math.round(sr * 0.018);
  return detuned.map((ch) => {
    const out = new Float32Array(ch.length);
    for (let i = 0; i < ch.length; i++) out[i] = (ch[i - delay] ?? 0) * 0.8;
    return out;
  });
}
export interface AdlibSuggestion { startSec: number; endSec: number; label: string }
export function adlibSuggestions(phrases: VocalPhrase[], map: SongMap): AdlibSuggestion[] {
  const out: AdlibSuggestion[] = [];
  const sorted = [...phrases].sort((a, b) => a.startSec - b.startSec);
  for (let i = 0; i < sorted.length - 1; i++) {
    const gapStart = sorted[i].endSec, gapEnd = sorted[i + 1].startSec;
    if (gapEnd - gapStart >= 0.9) {
      const section = sectionAtTime(map, gapStart);
      out.push({ startSec: Math.round(gapStart * 100) / 100, endSec: Math.round(gapEnd * 100) / 100, label: `Adlib gap in ${section?.label ?? 'song'} (${(gapEnd - gapStart).toFixed(1)}s)` });
    }
  }
  return out.slice(0, 12);
}
export function renderAdlibs(channels: Float32Array[], sr: number, map: SongMap): { channels: Float32Array[]; suggestions: AdlibSuggestion[] } {
  const mono = mixToMono(channels);
  const phrases = segmentPhrases(mono, sr);
  const suggestions = adlibSuggestions(phrases, map);
  const length = channels[0]?.length ?? 0;
  const out = channels.map(() => new Float32Array(length));
  if (!phrases.length || !suggestions.length) return { channels: out, suggestions };
  // Echo the tail of the phrase before each gap into the gap, quieter + pitched up a touch.
  suggestions.forEach((gap, idx) => {
    const source = phrases[Math.min(idx, phrases.length - 1)];
    const tailSec = Math.min(0.7, source.endSec - source.startSec);
    const a = Math.floor((source.endSec - tailSec) * sr);
    const slice = channels.map((ch) => ch.slice(a, Math.floor(source.endSec * sr)));
    const shifted = pitchShiftChannels(slice, 0, 35, sr);
    const dest = Math.floor(gap.startSec * sr);
    shifted.forEach((ch, ci) => {
      for (let i = 0; i < ch.length && dest + i < length; i++) out[ci][dest + i] += ch[i] * 0.45;
    });
  });
  return { channels: out, suggestions };
}

export function buildVocalGenerationPrompt(map: SongMap, style: string, sectionLabel?: string): string {
  const chordText = [...new Set(map.chords.slice(0, 8).map((c) => chordName(c)))].join(' - ');
  return [
    `lead vocal that fits the existing track exactly`,
    `${map.bpm} BPM`, `key ${songMapKeyLabel(map)}`,
    chordText ? `chords ${chordText}` : '',
    sectionLabel ? `${sectionLabel} section` : '',
    style || 'modern pop vocal',
    'phrasing locked to the beat, melody on chord tones, clean studio vocal',
  ].filter(Boolean).join(', ');
}
