import type {
  DelayDivision,
  FxBusSettings,
  FxInsert,
  FxPreset,
  FxType,
  ReverbType,
  StemSends,
} from '../types/studio';

/**
 * Per-lane FX rack model + shared send buses (pure logic where possible).
 * Native WebAudio nodes only; generated IRs are honest approximations,
 * not Lexicon-grade spaces, and there is no VST hosting.
 */

export interface FxParamDef {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  unit?: string;
}

export const FX_DEFS: Record<FxType, { label: string; params: FxParamDef[]; defaults: Record<string, number> }> = {
  eq4: {
    label: '4-Band EQ',
    params: [
      { key: 'hpfHz', label: 'HPF', min: 0, max: 400, step: 5, unit: 'Hz' },
      { key: 'lowDb', label: 'Low', min: -15, max: 15, step: 0.5, unit: 'dB' },
      { key: 'midDb', label: 'Mid', min: -15, max: 15, step: 0.5, unit: 'dB' },
      { key: 'midHz', label: 'Mid Freq', min: 200, max: 6000, step: 50, unit: 'Hz' },
      { key: 'highDb', label: 'High', min: -15, max: 15, step: 0.5, unit: 'dB' },
    ],
    defaults: { hpfHz: 40, lowDb: 0, midDb: 0, midHz: 1000, highDb: 0 },
  },
  compressor: {
    label: 'Compressor',
    params: [
      { key: 'thresholdDb', label: 'Threshold', min: -48, max: 0, step: 1, unit: 'dB' },
      { key: 'ratio', label: 'Ratio', min: 1, max: 20, step: 0.5 },
      { key: 'attackMs', label: 'Attack', min: 0.1, max: 100, step: 0.5, unit: 'ms' },
      { key: 'releaseMs', label: 'Release', min: 20, max: 1000, step: 10, unit: 'ms' },
      { key: 'makeupDb', label: 'Makeup', min: 0, max: 18, step: 0.5, unit: 'dB' },
    ],
    defaults: { thresholdDb: -18, ratio: 3, attackMs: 8, releaseMs: 160, makeupDb: 0 },
  },
  gate: {
    label: 'Gate (approx.)',
    params: [
      { key: 'thresholdDb', label: 'Threshold', min: -70, max: -10, step: 1, unit: 'dB' },
      { key: 'releaseMs', label: 'Release', min: 20, max: 800, step: 10, unit: 'ms' },
    ],
    defaults: { thresholdDb: -42, releaseMs: 180 },
  },
  deesser: {
    label: 'De-Esser (approx.)',
    params: [
      { key: 'freqHz', label: 'Freq', min: 3000, max: 10000, step: 100, unit: 'Hz' },
      { key: 'amountDb', label: 'Amount', min: 0, max: 12, step: 0.5, unit: 'dB' },
    ],
    defaults: { freqHz: 6500, amountDb: 4 },
  },
  saturation: {
    label: 'Saturation',
    params: [
      { key: 'drive', label: 'Drive', min: 0, max: 100, step: 1 },
      { key: 'mix', label: 'Mix', min: 0, max: 1, step: 0.05 },
    ],
    defaults: { drive: 28, mix: 0.65 },
  },
  chorus: {
    label: 'Chorus',
    params: [
      { key: 'rateHz', label: 'Rate', min: 0.05, max: 5, step: 0.05, unit: 'Hz' },
      { key: 'depthMs', label: 'Depth', min: 0.5, max: 12, step: 0.5, unit: 'ms' },
      { key: 'mix', label: 'Mix', min: 0, max: 1, step: 0.05 },
    ],
    defaults: { rateHz: 0.7, depthMs: 4, mix: 0.35 },
  },
  flanger: {
    label: 'Flanger',
    params: [
      { key: 'rateHz', label: 'Rate', min: 0.05, max: 5, step: 0.05, unit: 'Hz' },
      { key: 'depthMs', label: 'Depth', min: 0.2, max: 6, step: 0.2, unit: 'ms' },
      { key: 'feedback', label: 'Feedback', min: 0, max: 0.85, step: 0.05 },
      { key: 'mix', label: 'Mix', min: 0, max: 1, step: 0.05 },
    ],
    defaults: { rateHz: 0.35, depthMs: 2, feedback: 0.45, mix: 0.4 },
  },
  phaser: {
    label: 'Phaser',
    params: [
      { key: 'rateHz', label: 'Rate', min: 0.05, max: 5, step: 0.05, unit: 'Hz' },
      { key: 'depth', label: 'Depth', min: 0, max: 1, step: 0.05 },
      { key: 'mix', label: 'Mix', min: 0, max: 1, step: 0.05 },
    ],
    defaults: { rateHz: 0.5, depth: 0.65, mix: 0.45 },
  },
  tremolo: {
    label: 'Tremolo',
    params: [
      { key: 'rateHz', label: 'Rate', min: 0.1, max: 12, step: 0.1, unit: 'Hz' },
      { key: 'depth', label: 'Depth', min: 0, max: 1, step: 0.05 },
    ],
    defaults: { rateHz: 4, depth: 0.45 },
  },
  widener: {
    label: 'Stereo Widener',
    params: [{ key: 'width', label: 'Width', min: 0, max: 2, step: 0.05 }],
    defaults: { width: 1.35 },
  },
  telephone: {
    label: 'Telephone / Lo-Fi',
    params: [
      { key: 'amount', label: 'Amount', min: 0, max: 1, step: 0.05 },
      { key: 'drive', label: 'Drive', min: 0, max: 100, step: 1 },
    ],
    defaults: { amount: 1, drive: 18 },
  },
};

let fxSeq = 0;
export function newFxInsert(type: FxType, params: Record<string, number> = {}): FxInsert {
  fxSeq += 1;
  return {
    id: `fx-${Date.now()}-${fxSeq}`,
    type,
    bypass: false,
    params: { ...FX_DEFS[type].defaults, ...params },
  };
}

export function moveFxInsert(chain: FxInsert[], id: string, dir: -1 | 1): FxInsert[] {
  const idx = chain.findIndex((f) => f.id === id);
  const next = idx + dir;
  if (idx < 0 || next < 0 || next >= chain.length) return chain;
  const out = [...chain];
  [out[idx], out[next]] = [out[next], out[idx]];
  return out;
}

export function toggleFxBypass(chain: FxInsert[], id: string): FxInsert[] {
  return chain.map((f) => (f.id === id ? { ...f, bypass: !f.bypass } : f));
}

export function defaultFxBusSettings(): FxBusSettings {
  return {
    reverbType: 'hall',
    reverbSizeSec: 2.4,
    reverbDecay: 2.6,
    reverbPreDelayMs: 18,
    reverbDamping: 0.45,
    reverbReturn: 0.9,
    delayDivision: '1/8d',
    delayFeedback: 0.34,
    delayPingPong: true,
    delayFilterHz: 4200,
    delayReturn: 0.8,
  };
}

export const REVERB_PRESETS: Record<ReverbType, Partial<FxBusSettings>> = {
  room: { reverbSizeSec: 1.1, reverbDecay: 3.2, reverbPreDelayMs: 6, reverbDamping: 0.55 },
  hall: { reverbSizeSec: 2.6, reverbDecay: 2.4, reverbPreDelayMs: 22, reverbDamping: 0.42 },
  plate: { reverbSizeSec: 1.8, reverbDecay: 2.1, reverbPreDelayMs: 10, reverbDamping: 0.25 },
  cathedral: { reverbSizeSec: 4.8, reverbDecay: 1.7, reverbPreDelayMs: 45, reverbDamping: 0.5 },
};

/** Tempo-synced delay time in seconds for a division at a BPM. */
export function delayTimeSec(bpm: number, division: DelayDivision): number {
  const beat = 60 / Math.max(20, bpm || 120);
  switch (division) {
    case '1/4':
      return beat;
    case '1/8':
      return beat / 2;
    case '1/8d':
      return beat * 0.75;
    case '1/16':
      return beat / 4;
  }
}

/**
 * Generated stereo impulse response: exponentially decaying noise with
 * one-pole damping. Deterministic seed so tests can assert decay shape.
 */
export function generateImpulseResponseChannels(
  sampleRate: number,
  sizeSec: number,
  decay: number,
  damping: number,
  preDelayMs: number,
  seed = 1234567
): Float32Array[] {
  const preDelay = Math.round((preDelayMs / 1000) * sampleRate);
  const length = Math.max(1, Math.round(sizeSec * sampleRate));
  let state = seed >>> 0;
  const random = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0xffffffff * 2 - 1;
  };
  const makeChannel = () => {
    const out = new Float32Array(preDelay + length);
    let low = 0;
    const dampCoeff = Math.max(0, Math.min(0.95, damping));
    for (let i = 0; i < length; i += 1) {
      const t = i / length;
      const envelope = Math.pow(1 - t, Math.max(0.5, decay));
      const noise = random();
      low = low * dampCoeff + noise * (1 - dampCoeff);
      const sample = damping > 0.02 ? low : noise;
      out[preDelay + i] = sample * envelope;
    }
    // Normalize peak to a sane level.
    let peak = 0;
    for (const v of out) peak = Math.max(peak, Math.abs(v));
    if (peak > 0) {
      const scale = 0.7 / peak;
      for (let i = 0; i < out.length; i += 1) out[i] *= scale;
    }
    return out;
  };
  return [makeChannel(), makeChannel()];
}

function preset(
  id: string,
  name: string,
  chain: FxInsert[],
  sends: StemSends
): FxPreset {
  return { id, name, chain, sends };
}

export const BUILTIN_FX_PRESETS: FxPreset[] = [
  preset(
    'pop-vocal',
    'Pop Vocal',
    [
      newFxInsert('eq4', { hpfHz: 80, lowDb: -1, midDb: 1, midHz: 3200, highDb: 2 }),
      newFxInsert('deesser', { freqHz: 6800, amountDb: 4 }),
      newFxInsert('compressor', { thresholdDb: -17, ratio: 3.5, attackMs: 6, releaseMs: 140, makeupDb: 2 }),
    ],
    { reverb: 0.32, delay: 0.18 }
  ),
  preset(
    'rock-guitar',
    'Rock Guitar',
    [
      newFxInsert('eq4', { hpfHz: 90, lowDb: 1, midDb: 2, midHz: 900, highDb: 1 }),
      newFxInsert('saturation', { drive: 42, mix: 0.7 }),
      newFxInsert('widener', { width: 1.25 }),
    ],
    { reverb: 0.16, delay: 0.12 }
  ),
  preset(
    'warm-piano',
    'Warm Piano',
    [
      newFxInsert('eq4', { hpfHz: 55, lowDb: 1.5, midDb: -1, midHz: 450, highDb: -1 }),
      newFxInsert('compressor', { thresholdDb: -15, ratio: 2, attackMs: 18, releaseMs: 240 }),
    ],
    { reverb: 0.3, delay: 0.05 }
  ),
  preset(
    'punchy-drums',
    'Punchy Drums',
    [
      newFxInsert('eq4', { hpfHz: 35, lowDb: 2, midDb: -2, midHz: 420, highDb: 2.5 }),
      newFxInsert('compressor', { thresholdDb: -16, ratio: 4, attackMs: 3, releaseMs: 110, makeupDb: 2 }),
      newFxInsert('saturation', { drive: 18, mix: 0.45 }),
    ],
    { reverb: 0.12, delay: 0 }
  ),
  preset(
    'deep-bass',
    'Deep Bass',
    [
      newFxInsert('eq4', { hpfHz: 28, lowDb: 2.5, midDb: 1, midHz: 700, highDb: -3 }),
      newFxInsert('compressor', { thresholdDb: -18, ratio: 4, attackMs: 12, releaseMs: 200 }),
      newFxInsert('saturation', { drive: 22, mix: 0.5 }),
    ],
    { reverb: 0.03, delay: 0 }
  ),
  preset(
    'airy-strings',
    'Airy Strings',
    [
      newFxInsert('eq4', { hpfHz: 90, lowDb: -2, midDb: 0, midHz: 2400, highDb: 3 }),
      newFxInsert('chorus', { rateHz: 0.45, depthMs: 5, mix: 0.28 }),
      newFxInsert('widener', { width: 1.45 }),
    ],
    { reverb: 0.42, delay: 0.08 }
  ),
  preset(
    'telephone-vocal',
    'Telephone Vocal',
    [newFxInsert('telephone', { amount: 1, drive: 16 })],
    { reverb: 0.05, delay: 0 }
  ),
];

/** Deep-copy a preset chain with fresh ids so lanes never share state. */
export function instantiatePreset(presetDef: FxPreset): { chain: FxInsert[]; sends: StemSends } {
  return {
    chain: presetDef.chain.map((f) => newFxInsert(f.type, { ...f.params })),
    sends: { ...presetDef.sends },
  };
}

export function defaultSendsForClass(trackClass: string): StemSends {
  switch (trackClass) {
    case 'vocals':
      return { reverb: 0.3, delay: 0.16 };
    case 'backing_vocals':
      return { reverb: 0.38, delay: 0.1 };
    case 'drums':
      return { reverb: 0.12, delay: 0 };
    case 'bass':
      return { reverb: 0.03, delay: 0 };
    case 'guitar':
      return { reverb: 0.18, delay: 0.14 };
    case 'strings':
      return { reverb: 0.4, delay: 0.06 };
    case 'keyboard':
    case 'synth':
      return { reverb: 0.28, delay: 0.18 };
    default:
      return { reverb: 0.2, delay: 0.08 };
  }
}
