/**
 * Style DNA: what a training profile teaches beyond the LoRA weights.
 *
 * PeDram's rule: the singer's voice comes from RVC, but the MAKEUP like
 * the style comes from training. So a style/language profile is analyzed
 * into a measurable fingerprint — instrumentation, rhythm/groove,
 * song structure, vocal line, production — and that fingerprint drives
 * (1) the makeup preset applied to the dry RVC clone vocal + mix and
 * (2) generation guidance (arrangement/instrumentation/rhythm prompt)
 * injected alongside the LoRA trigger. Pure DSP, no cloud, honest
 * estimates labeled as estimates.
 */
import { analyzeChannels } from './dsp';
import { mixToMono, segmentNotes, trackPitch } from './autoTune';
import { estimateTempo, onsetEnvelope, segmentPhrases, segmentSections } from './vocalStudio';
import { newFxInsert } from './fx';
import type { FxInsert } from '../types/studio';
import type { ProfileDatasetItem } from './profiles';

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const r2 = (v: number) => Math.round(v * 100) / 100;

/** Per-sample measured fingerprint, stored on the dataset item. */
export interface SampleDna {
  bpm: number; tempoConfidence: number;
  onsetPerBeat: number; swing: number; // 0 straight .. 1 heavy swing
  drumDensity: number; // 0..1
  sidechainPumping: number; // 0..1 estimate
  sections: { label: string; bars: number; energy: number }[];
  lufs: number; crestDb: number;
  bands: { sub: number; low: number; mid: number; high: number; air: number };
  stereoWidth: number; // side/mid RMS, 0 mono .. ~1 wide
  brightnessDb: number; // high+air relative to mid
  reverbAmount: number; // 0..1 estimate from gap energy
  vocalLowMidi: number | null; vocalHighMidi: number | null;
  phrasesPerMin: number; melisma: number; // notes per phrase
}

export interface StyleDna {
  samplesAnalyzed: number; minutesAnalyzed: number; confidence: number; // 0..1
  instrumentation: { name: string; presence: number }[]; // 0..1 of dataset duration
  spectralRoles: { sub: number; low: number; mid: number; high: number; air: number };
  rhythm: { bpmMedian: number; bpmSpread: number; onsetPerBeat: number; swing: number; drumDensity: number; sidechainPumping: number };
  structure: { order: string[]; avgBars: Record<string, number>; energyCurve: number[] };
  vocal: { lowMidi: number | null; highMidi: number | null; phrasesPerMin: number; melisma: number };
  production: { lufs: number; crestDb: number; stereoWidth: number; brightnessDb: number; reverbAmount: number; vocalVsMusicDb: number };
  analyzedAt: string;
}

export interface StyleMakeupPreset {
  name: string;
  eq: { hpfHz: number; lowDb: number; midDb: number; midHz: number; highDb: number };
  comp: { thresholdDb: number; ratio: number; attackMs: number; releaseMs: number; makeupDb: number };
  deessDb: number; saturationDrive: number; saturationMix: number;
  reverbSend: number; delaySend: number; reverbSizeSec: number;
  delayDivision: '1/4' | '1/8' | '1/8d' | '1/16';
  autotune: { strength: number; retuneMs: number; humanize: number };
  doubleAmount: number; harmonyAmount: number; backingAmount: number;
  sidechainAmount: number; // vocal->music duck depth driver 0..1
  targetLufs: number; width: number;
}

function onsetTimes(mono: Float32Array, sr: number): number[] {
  const env = onsetEnvelope(mono, sr, 0.01);
  const mean = env.reduce((a, b) => a + b, 0) / Math.max(1, env.length);
  const sd = Math.sqrt(env.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, env.length));
  const threshold = mean + sd * 0.8;
  const times: number[] = [];
  for (let i = 2; i < env.length - 2; i += 1) {
    if (env[i] > threshold && env[i] >= env[i - 1] && env[i] >= env[i + 1]
      && (times.length === 0 || i * 0.01 - times[times.length - 1] > 0.09)) {
      times.push(i * 0.01);
    }
  }
  return times;
}

/** Analyze one dataset sample (cap analysis window for speed). */
export function analyzeSampleDna(channels: Float32Array[], sr: number): SampleDna {
  const maxSamples = Math.floor(sr * 120);
  const chans = channels.map((c) => (c.length > maxSamples ? c.slice(0, maxSamples) : c));
  const mono = mixToMono(chans);
  const durationSec = mono.length / sr;
  const analysis = analyzeChannels(chans, sr);
  const tempo = estimateTempo(mono, sr);
  const spb = 60 / Math.max(40, tempo.bpm);
  const beats = Math.max(1, durationSec / spb);
  const onsets = onsetTimes(mono, sr);
  // Swing: offbeat onsets drift from 0.5 (straight) toward 0.667 (triplet).
  const offbeatPhases = onsets
    .map((t) => (t / spb) % 1)
    .filter((p) => p > 0.32 && p < 0.85)
    .sort((a, b) => a - b);
  const medianPhase = offbeatPhases.length
    ? offbeatPhases[Math.floor(offbeatPhases.length / 2)] : 0.5;
  const swing = clamp((medianPhase - 0.5) / 0.167, 0, 1);
  // Pumping estimate: RMS just after each beat vs mid-beat dip.
  const hop = Math.max(64, Math.round(sr * 0.01));
  const env: number[] = [];
  for (let pos = 0; pos + hop <= mono.length; pos += hop) {
    let sum = 0;
    for (let i = pos; i < pos + hop; i += 4) sum += mono[i] * mono[i];
    env.push(Math.sqrt(sum / Math.max(1, hop / 4)));
  }
  let afterSum = 0; let midSum = 0; let beatCount = 0;
  for (let beat = 0; beat * spb + spb < durationSec; beat += 1) {
    const at = (frac: number) => env[Math.floor(((beat + frac) * spb) / 0.01)] || 0;
    afterSum += (at(0.02) + at(0.08)) / 2;
    midSum += (at(0.45) + at(0.6)) / 2;
    beatCount += 1;
  }
  const pumping = beatCount && afterSum > 0
    ? clamp(1 - (midSum / beatCount) / (afterSum / beatCount), 0, 1) : 0;
  // Reverb estimate: energy living in the gaps between phrases.
  const phrases = segmentPhrases(mono, sr);
  let gapEnergy = 0; let gapTime = 0; let phraseEnergy = 0; let phraseTime = 0;
  const inPhrase = (t: number) => phrases.some((p) => t >= p.startSec && t <= p.endSec);
  for (let i = 0; i < env.length; i += 1) {
    if (inPhrase(i * 0.01)) { phraseEnergy += env[i]; phraseTime += 0.01; }
    else { gapEnergy += env[i]; gapTime += 0.01; }
  }
  const reverbAmount = phraseTime > 0 && gapTime > 0.5
    ? clamp((gapEnergy / gapTime) / Math.max(1e-6, phraseEnergy / phraseTime), 0, 1) : 0;
  // Stereo width: side vs mid RMS.
  let width = 0;
  if (chans.length >= 2) {
    let midE = 0; let sideE = 0; let n = 0;
    for (let i = 0; i < chans[0].length; i += 8) {
      const l = chans[0][i]; const r = chans[1][i] || 0;
      midE += ((l + r) / 2) ** 2; sideE += ((l - r) / 2) ** 2; n += 1;
    }
    width = n && midE > 0 ? clamp(Math.sqrt(sideE / midE), 0, 1.5) : 0;
  }
  // Vocal line: F0 range + notes per phrase (melisma).
  const frames = trackPitch(mono, sr);
  const voiced = frames.filter((f) => f.voiced && f.midi > 0);
  const notes = segmentNotes(frames);
  const sections = segmentSections(mono, sr, tempo.bpm, 0).map((s) => ({
    label: s.label,
    bars: Math.max(1, Math.round((s.endSec - s.startSec) / (spb * 4))),
    energy: s.energy,
  }));
  const onsetPerBeat = onsets.length / beats;
  return {
    bpm: tempo.bpm, tempoConfidence: r2(tempo.confidence),
    onsetPerBeat: r2(onsetPerBeat), swing: r2(swing),
    drumDensity: r2(clamp(onsetPerBeat / 4, 0, 1)),
    sidechainPumping: r2(pumping),
    sections,
    lufs: r2(Number.isFinite(analysis.lufs) ? analysis.lufs : -23),
    crestDb: r2(analysis.crestDb),
    bands: analysis.bands,
    stereoWidth: r2(width),
    brightnessDb: r2((analysis.bands.high + analysis.bands.air) / 2 - analysis.bands.mid),
    reverbAmount: r2(reverbAmount),
    vocalLowMidi: voiced.length ? Math.round(Math.min(...voiced.map((f) => f.midi))) : null,
    vocalHighMidi: voiced.length ? Math.round(Math.max(...voiced.map((f) => f.midi))) : null,
    phrasesPerMin: r2(durationSec > 0 ? phrases.length / (durationSec / 60) : 0),
    melisma: r2(phrases.length ? notes.length / phrases.length : 0),
  };
}

const INSTRUMENT_KEYWORDS = [
  'santur', 'tar', 'setar', 'daf', 'tonbak', 'kamancheh', 'ney', 'oud',
  'piano', 'guitar', 'bass', 'drums', '808', 'strings', 'synth', 'pad',
  'brass', 'woodwind', 'percussion', 'keyboard', 'vocals', 'backing vocals',
];

/** Aggregate the dataset into one Style DNA (duration-weighted). */
export function aggregateStyleDna(items: ProfileDatasetItem[]): StyleDna | null {
  const withDna = items.filter((i) => i.dna && i.durationSec > 0);
  if (!withDna.length) return null;
  const totalSec = withDna.reduce((s, i) => s + i.durationSec, 0);
  const wavg = (fn: (d: SampleDna) => number) =>
    withDna.reduce((s, i) => s + fn(i.dna as SampleDna) * i.durationSec, 0) / totalSec;
  const bpms = withDna.map((i) => (i.dna as SampleDna).bpm).sort((a, b) => a - b);
  const bpmMedian = bpms[Math.floor(bpms.length / 2)];
  const bpmSpread = bpms.length > 1 ? bpms[bpms.length - 1] - bpms[0] : 0;
  // Instrumentation presence from labels/tags/captions, duration-weighted.
  const presence = new Map<string, number>();
  for (const item of items) {
    const text = `${item.instrument} ${item.tags} ${item.caption}`.toLowerCase();
    for (const kw of INSTRUMENT_KEYWORDS) {
      if (text.includes(kw)) presence.set(kw, (presence.get(kw) || 0) + Math.max(item.durationSec, 1));
    }
  }
  const labelSec = Math.max(1, items.reduce((s, i) => s + Math.max(i.durationSec, 1), 0));
  const instrumentation = [...presence.entries()]
    .map(([name, sec]) => ({ name, presence: r2(clamp(sec / labelSec, 0, 1)) }))
    .sort((a, b) => b.presence - a.presence);
  // Structure: most common section order + average bars + 8-point energy curve.
  const orderCounts = new Map<string, number>();
  const barsByLabel = new Map<string, number[]>();
  const curve = new Array(8).fill(0); const curveN = new Array(8).fill(0);
  for (const item of withDna) {
    const secs = (item.dna as SampleDna).sections;
    const order = secs.map((s) => s.label).join('>');
    orderCounts.set(order, (orderCounts.get(order) || 0) + item.durationSec);
    for (const s of secs) {
      const arr = barsByLabel.get(s.label) || [];
      arr.push(s.bars); barsByLabel.set(s.label, arr);
    }
    secs.forEach((s, idx) => {
      const slot = Math.min(7, Math.floor((idx / Math.max(1, secs.length)) * 8));
      curve[slot] += s.energy * item.durationSec; curveN[slot] += item.durationSec;
    });
  }
  const bestOrder = [...orderCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
  const avgBars: Record<string, number> = {};
  for (const [label, arr] of barsByLabel) {
    avgBars[label] = Math.round(arr.reduce((a, b) => a + b, 0) / arr.length);
  }
  const lows = withDna.map((i) => i.dna?.vocalLowMidi).filter((v): v is number => v != null);
  const highs = withDna.map((i) => i.dna?.vocalHighMidi).filter((v): v is number => v != null);
  const minutes = totalSec / 60;
  return {
    samplesAnalyzed: withDna.length,
    minutesAnalyzed: r2(minutes),
    confidence: r2(clamp(Math.min(1, minutes / 60) * 0.7 + Math.min(1, withDna.length / 10) * 0.3, 0, 1)),
    instrumentation,
    spectralRoles: {
      sub: r2(wavg((d) => d.bands.sub)), low: r2(wavg((d) => d.bands.low)),
      mid: r2(wavg((d) => d.bands.mid)), high: r2(wavg((d) => d.bands.high)),
      air: r2(wavg((d) => d.bands.air)),
    },
    rhythm: {
      bpmMedian, bpmSpread,
      onsetPerBeat: r2(wavg((d) => d.onsetPerBeat)),
      swing: r2(wavg((d) => d.swing)),
      drumDensity: r2(wavg((d) => d.drumDensity)),
      sidechainPumping: r2(wavg((d) => d.sidechainPumping)),
    },
    structure: {
      order: bestOrder ? bestOrder.split('>') : [],
      avgBars,
      energyCurve: curve.map((v, i) => r2(curveN[i] ? v / curveN[i] : 0)),
    },
    vocal: {
      lowMidi: lows.length ? Math.min(...lows) : null,
      highMidi: highs.length ? Math.max(...highs) : null,
      phrasesPerMin: r2(wavg((d) => d.phrasesPerMin)),
      melisma: r2(wavg((d) => d.melisma)),
    },
    production: {
      lufs: r2(wavg((d) => d.lufs)),
      crestDb: r2(wavg((d) => d.crestDb)),
      stereoWidth: r2(wavg((d) => d.stereoWidth)),
      brightnessDb: r2(wavg((d) => d.brightnessDb)),
      reverbAmount: r2(wavg((d) => d.reverbAmount)),
      // Proxy: mid-band dominance ≈ vocal sitting forward in the mix.
      vocalVsMusicDb: r2(wavg((d) => d.bands.mid - (d.bands.low + d.bands.high) / 2)),
    },
    analyzedAt: new Date().toISOString(),
  };
}

/** Derive the vocal makeup preset from Style DNA. Editable afterwards. */
export function makeupFromDna(dna: StyleDna, profileName: string): StyleMakeupPreset {
  const p = dna.production; const v = dna.vocal; const r = dna.rhythm;
  const bright = clamp(p.brightnessDb / 3, -3, 4);
  const wet = clamp(p.reverbAmount, 0, 1);
  const melisma = clamp(v.melisma, 0, 12);
  return {
    name: `${profileName} style makeup`,
    eq: { hpfHz: 80, lowDb: r2(clamp(-bright * 0.4, -3, 2)), midDb: r2(clamp(p.vocalVsMusicDb / 4, -2, 3)), midHz: 3000, highDb: r2(1 + bright) },
    comp: {
      thresholdDb: Math.round(clamp(-12 - p.crestDb * 0.5, -24, -10)),
      ratio: r2(clamp(2 + (14 - p.crestDb) * 0.25, 2, 6)),
      attackMs: 8, releaseMs: Math.round(clamp(60000 / Math.max(60, r.bpmMedian) / 4, 80, 300)),
      makeupDb: 3,
    },
    deessDb: r2(clamp(3 + bright, 1, 7)),
    saturationDrive: r2(clamp(0.12 + (12 - p.crestDb) * 0.02, 0.05, 0.45)),
    saturationMix: 0.3,
    reverbSend: r2(clamp(0.12 + wet * 0.5, 0.05, 0.65)),
    delaySend: r2(clamp(0.08 + wet * 0.3 + r.swing * 0.08, 0.03, 0.5)),
    reverbSizeSec: r2(clamp(1.2 + wet * 2.4, 0.8, 3.6)),
    delayDivision: r.swing > 0.35 ? '1/8d' : r.drumDensity > 0.6 ? '1/8' : '1/4',
    autotune: {
      // Melismatic styles keep human movement; straight styles tune harder.
      strength: r2(clamp(0.95 - melisma * 0.045, 0.45, 0.95)),
      retuneMs: Math.round(clamp(15 + melisma * 14, 10, 140)),
      humanize: r2(clamp(0.15 + melisma * 0.06, 0.1, 0.8)),
    },
    doubleAmount: r2(clamp(0.25 + p.stereoWidth * 0.45, 0.1, 0.8)),
    harmonyAmount: r2(clamp(0.2 + wet * 0.35, 0.05, 0.7)),
    backingAmount: r2(clamp(0.18 + wet * 0.3, 0.05, 0.65)),
    sidechainAmount: r2(clamp(0.25 + r.sidechainPumping * 0.75, 0.1, 1)),
    targetLufs: r2(clamp(p.lufs, -16, -8)),
    width: r2(clamp(0.9 + p.stereoWidth * 0.6, 0.8, 1.6)),
  };
}

/** FX-rack chain for the makeup preset (live playback + export graph). */
export function makeupFxChain(preset: StyleMakeupPreset): FxInsert[] {
  return [
    newFxInsert('gate', { thresholdDb: -44, releaseMs: 180 }),
    newFxInsert('deesser', { freqHz: 6500, amountDb: preset.deessDb }),
    newFxInsert('eq4', { ...preset.eq }),
    newFxInsert('compressor', { ...preset.comp }),
    newFxInsert('saturation', { drive: preset.saturationDrive, mix: preset.saturationMix }),
    newFxInsert('widener', { width: preset.width }),
  ];
}

/**
 * Offline makeup render (EQ split + saturation + compression envelope +
 * width + delay/reverb taps) so the preset's effect is measurable and
 * A/B-able without the live graph.
 */
export function renderStyleMakeupChannels(
  channels: Float32Array[], sr: number, preset: StyleMakeupPreset,
): Float32Array[] {
  const length = channels[0]?.length || 0;
  const lowGain = Math.pow(10, preset.eq.lowDb / 20);
  const highGain = Math.pow(10, preset.eq.highDb / 20);
  const processed = channels.map((ch) => {
    const out = new Float32Array(length);
    let lp = 0; let env = 0;
    const lpCoef = 1 - Math.exp((-2 * Math.PI * 250) / sr);
    const attack = Math.exp(-1 / (sr * (preset.comp.attackMs / 1000)));
    const release = Math.exp(-1 / (sr * (preset.comp.releaseMs / 1000)));
    const threshold = Math.pow(10, preset.comp.thresholdDb / 20);
    const makeup = Math.pow(10, preset.comp.makeupDb / 20);
    for (let i = 0; i < length; i += 1) {
      lp += lpCoef * (ch[i] - lp);
      let v = lp * lowGain + (ch[i] - lp) * highGain;
      const driven = Math.tanh(v * (1 + preset.saturationDrive * 4));
      v = v * (1 - preset.saturationMix) + driven * preset.saturationMix;
      const level = Math.abs(v);
      env = level > env ? attack * env + (1 - attack) * level : release * env + (1 - release) * level;
      const over = env > threshold ? Math.pow(env / threshold, 1 / preset.comp.ratio - 1) : 1;
      out[i] = v * over * makeup;
    }
    return out;
  });
  // Width via mid/side.
  if (processed.length >= 2) {
    const [l, r] = processed;
    for (let i = 0; i < length; i += 1) {
      const mid = (l[i] + r[i]) / 2; const side = ((l[i] - r[i]) / 2) * preset.width;
      l[i] = mid + side; r[i] = mid - side;
    }
  }
  // Delay + reverb taps (decaying multi-tap, tempo-ish spacing).
  const taps = [
    { sec: preset.reverbSizeSec * 0.11, gain: preset.reverbSend * 0.5 },
    { sec: preset.reverbSizeSec * 0.23, gain: preset.reverbSend * 0.34 },
    { sec: preset.reverbSizeSec * 0.41, gain: preset.reverbSend * 0.22 },
    { sec: 0.375, gain: preset.delaySend * 0.45 },
    { sec: 0.75, gain: preset.delaySend * 0.25 },
  ];
  return processed.map((ch) => {
    const out = new Float32Array(ch);
    for (const tap of taps) {
      const delay = Math.floor(tap.sec * sr);
      for (let i = delay; i < length; i += 1) out[i] += ch[i - delay] * tap.gain;
    }
    return out;
  });
}

/** Generation guidance text injected with the LoRA trigger. */
export function dnaGuidancePrompt(dna: StyleDna, profileName: string): string {
  const parts: string[] = [];
  const instruments = dna.instrumentation.filter((i) => i.presence >= 0.25).map((i) => i.name);
  if (instruments.length) parts.push(`instrumentation: ${instruments.join(', ')}`);
  const r = dna.rhythm;
  parts.push(`around ${Math.round(r.bpmMedian)} BPM`);
  if (r.swing > 0.35) parts.push('swung groove');
  else if (r.swing < 0.12) parts.push('straight tight groove');
  if (r.drumDensity > 0.55) parts.push('dense driving drums');
  else if (r.drumDensity < 0.25) parts.push('sparse minimal drums');
  if (r.sidechainPumping > 0.45) parts.push('pumping sidechain');
  if (dna.structure.order.length > 1) {
    const order = dna.structure.order
      .map((label) => `${label}${dna.structure.avgBars[label] ? ` ${dna.structure.avgBars[label]} bars` : ''}`)
      .join(' -> ');
    parts.push(`structure: ${order}`);
  }
  if (dna.vocal.melisma > 4) parts.push('melismatic vocal phrasing');
  else if (dna.vocal.melisma > 0 && dna.vocal.melisma < 1.6) parts.push('simple direct vocal line');
  if (dna.production.reverbAmount > 0.45) parts.push('wet spacious production');
  else if (dna.production.reverbAmount < 0.15) parts.push('dry close production');
  if (dna.production.brightnessDb > 3) parts.push('bright modern mix');
  else if (dna.production.brightnessDb < -4) parts.push('dark warm mix');
  return `${profileName} DNA (${parts.join('; ')})`;
}

export function dnaSummaryLine(dna: StyleDna): string {
  const inst = dna.instrumentation.slice(0, 4).map((i) => i.name).join(', ') || 'no labels yet';
  return `${Math.round(dna.rhythm.bpmMedian)} BPM · swing ${Math.round(dna.rhythm.swing * 100)}% · `
    + `drums ${Math.round(dna.rhythm.drumDensity * 100)}% · ${inst} · `
    + `${dna.production.lufs.toFixed(1)} LUFS · reverb ${Math.round(dna.production.reverbAmount * 100)}% · `
    + `confidence ${Math.round(dna.confidence * 100)}%`;
}

// ---------------------------------------------------------------------------
// Language training seriousness
// ---------------------------------------------------------------------------

export interface AlignmentScore { score: number; warnings: string[] }

const SCRIPT_RANGES: Record<string, RegExp> = {
  fa: /[\u0600-\u06FF]/g, ar: /[\u0600-\u06FF]/g, ur: /[\u0600-\u06FF]/g,
  uz: /[a-zA-Z\u02BB\u02BC']/g, en: /[a-zA-Z]/g, tr: /[a-zA-ZçğışöüÇĞİŞÖÜ]/g,
  az: /[a-zA-ZəƏçğışöü]/g, ru: /[\u0400-\u04FF]/g,
};

export function languageGuidance(code: string): string {
  switch (code) {
    case 'fa': return 'Persian: lyrics in Persian script, exact ezafe and short vowels as sung; keep one singer/register per profile; mark melisma lines — alignment beats hours.';
    case 'uz': return 'Uzbek: Latin script with oʻ/gʻ exactly as sung; long vowels and q/x/gʻ consonants need clean aligned examples; avoid mixing Russian loanword pronunciation styles.';
    case 'ar': return 'Arabic: keep dialect consistent (do not mix dialects); write lyrics as pronounced, including shadda/long vowels.';
    case 'tr': return 'Turkish: dotted/dotless i and vowel harmony must be exact in lyrics; one dialect per profile.';
    case 'en': return 'English: exact words as sung including slang/elisions; consistent accent per profile.';
    default: return `Language "${code}": one consistent dialect/script, lyrics exactly as sung, line-matched per sample; alignment quality matters more than raw hours.`;
  }
}

/** Score how well a sample's lyrics can teach the language (0..100). */
export function lyricsAlignmentScore(item: ProfileDatasetItem): AlignmentScore {
  const warnings: string[] = [];
  const lyrics = (item.lyrics || '').trim();
  if (!lyrics || lyrics === '[Instrumental]') {
    return { score: 0, warnings: ['No lyrics — this sample teaches sound, not language.'] };
  }
  let score = 100;
  const words = lyrics.split(/\s+/).filter(Boolean).length;
  const lines = lyrics.split('\n').map((l) => l.trim()).filter(Boolean);
  const minutes = Math.max(0.1, item.durationSec / 60);
  const wpm = words / minutes;
  if (item.durationSec > 0 && (wpm < 25 || wpm > 220)) {
    score -= 30;
    warnings.push(`Lyrics density ${Math.round(wpm)} words/min looks unaligned for sung audio (expect roughly 40–160).`);
  }
  if (lines.length < 2 && words > 12) {
    score -= 15;
    warnings.push('Lyrics are one block — split into sung lines for alignment.');
  }
  const range = SCRIPT_RANGES[item.language];
  if (range) {
    const matched = (lyrics.match(range) || []).length;
    const letters = (lyrics.match(/\p{L}/gu) || []).length;
    if (letters > 10 && matched / letters < 0.6) {
      score -= 30;
      warnings.push(`Lyrics script does not match language "${item.language}" — write them in the sung script.`);
    }
  }
  if (item.silenceRatio > 0.35) { score -= 15; warnings.push('Much silence — alignment will drift; trim intros/outros.'); }
  if (item.peak >= 0.999) { score -= 10; warnings.push('Clipping hurts pronunciation learning.'); }
  const unique = new Set(lines.map((l) => l.toLowerCase())).size;
  if (lines.length >= 6 && unique / lines.length < 0.35) {
    score -= 10;
    warnings.push('Mostly repeated lines — phoneme coverage is thin; add varied verses.');
  }
  return { score: clamp(Math.round(score), 0, 100), warnings };
}

export interface DatasetBalance { warnings: string[]; languageShare: Record<string, number>; avgAlignment: number }

export function datasetBalance(items: ProfileDatasetItem[]): DatasetBalance {
  const warnings: string[] = [];
  const totalSec = items.reduce((s, i) => s + i.durationSec, 0) || 1;
  const languageShare: Record<string, number> = {};
  for (const item of items) {
    languageShare[item.language || 'unknown'] =
      (languageShare[item.language || 'unknown'] || 0) + item.durationSec / totalSec;
  }
  const shares = Object.entries(languageShare).sort((a, b) => b[1] - a[1]);
  if (shares.length > 1 && shares[1][1] > 0.25) {
    warnings.push(`Mixed languages (${shares.map(([l, s]) => `${l} ${Math.round(s * 100)}%`).join(', ')}) — one language per profile teaches cleanly.`);
  }
  const biggest = items.reduce((m, i) => Math.max(m, i.durationSec), 0);
  if (items.length > 3 && biggest / totalSec > 0.5) {
    warnings.push('One sample is over half the dataset — the profile will memorize that song; add more varied samples.');
  }
  const bpms = items.map((i) => i.dna?.bpm || i.bpm || 0).filter((b) => b > 0);
  if (bpms.length > 2 && Math.max(...bpms) - Math.min(...bpms) > 50) {
    warnings.push(`Tempo spread ${Math.min(...bpms)}–${Math.max(...bpms)} BPM is wide for one style profile.`);
  }
  const scored = items.filter((i) => i.lyrics && i.lyrics !== '[Instrumental]');
  const avgAlignment = scored.length
    ? Math.round(scored.reduce((s, i) => s + lyricsAlignmentScore(i).score, 0) / scored.length) : 0;
  if (scored.length && avgAlignment < 60) {
    warnings.push(`Average lyrics alignment ${avgAlignment}/100 — fix lyrics before long training; hours with bad alignment teach mush.`);
  }
  return { warnings, languageShare, avgAlignment };
}

const EVAL_PHRASES: Record<string, string> = {
  fa: 'امشب دلم هوای تو را دارد، برگرد که شهر بی تو خاموش است',
  uz: 'Bu kecha yuragim seni sogʻindi, qaytib kel, shahar sensiz jim',
  en: 'Tonight my heart is calling your name, come back before the city sleeps',
  ar: 'الليلة قلبي ينادي اسمك، ارجع قبل أن تنام المدينة',
  tr: 'Bu gece kalbim adını çağırıyor, şehir uyumadan geri dön',
};

export interface CheckpointEval {
  prompt: string; lyrics: string; seed: number; checklist: string[];
}

/** Fixed evaluation generation per checkpoint: same seed/lyrics every time. */
export function checkpointEvalPlan(
  profileName: string, language: string, dna?: StyleDna | null,
): CheckpointEval {
  return {
    prompt: dna ? dnaGuidancePrompt(dna, profileName) : `${profileName} style, clear lead vocal`,
    lyrics: EVAL_PHRASES[language] || EVAL_PHRASES.en,
    seed: 42,
    checklist: [
      'Intelligibility: can a native speaker write down the words without seeing them?',
      'Pronunciation: vowels/consonants of the language, not the base model accent',
      'Vocal line: phrasing/melisma matches the style, not generic pop',
      'Instrumentation + rhythm: arrangement and groove match the profile DNA',
      'Artifacts: no mush, doubling or robotic repeats; compare same seed across checkpoints',
    ],
  };
}
