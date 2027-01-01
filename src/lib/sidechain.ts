import type { SidechainSettings } from '../types/studio';
import { mixToMono } from './autoTune';

/**
 * Sidechain ducking/compression — pure envelope math shared by live
 * playback, offline export, the gain-reduction meter and tests, so the
 * ducking he hears is exactly the ducking that renders.
 *
 * The detector runs on the source lane (pre-fader tap: muting the kick
 * in the mix does not kill the ducking, like a real sidechain send).
 * Frequency-selective options: detector band (what triggers) and
 * targetBelowHz (only the low band of the target ducks; highs pass).
 */

export const SIDECHAIN_PRESETS: {
  id: string;
  label: string;
  sourceHint: string;
  targetHint: string;
  settings: Omit<SidechainSettings, 'sourceStemId' | 'presetName'>;
}[] = [
  {
    id: 'kick-bass',
    label: 'Kick → Bass',
    sourceHint: 'drums',
    targetHint: 'bass',
    settings: {
      enabled: true, thresholdDb: -18, ratio: 4, attackMs: 2, releaseMs: 140,
      amount: 0.8, detectorBand: 'low', targetBelowHz: 180,
    },
  },
  {
    id: 'vocal-music',
    label: 'Vocal → Music',
    sourceHint: 'vocals',
    targetHint: 'music',
    settings: {
      enabled: true, thresholdDb: -28, ratio: 3, attackMs: 8, releaseMs: 220,
      amount: 0.55, detectorBand: 'vocal', targetBelowHz: 0,
    },
  },
  {
    id: 'kick-pad',
    label: 'Kick → Pad (pump)',
    sourceHint: 'drums',
    targetHint: 'synth',
    settings: {
      enabled: true, thresholdDb: -26, ratio: 8, attackMs: 1, releaseMs: 260,
      amount: 1, detectorBand: 'low', targetBelowHz: 0,
    },
  },
  {
    id: 'gentle-glue',
    label: 'Gentle glue',
    sourceHint: 'drums',
    targetHint: 'music',
    settings: {
      enabled: true, thresholdDb: -20, ratio: 2, attackMs: 15, releaseMs: 300,
      amount: 0.4, detectorBand: 'full', targetBelowHz: 0,
    },
  },
];

export function clampSidechain(s: SidechainSettings): SidechainSettings {
  return {
    ...s,
    thresholdDb: Math.max(-60, Math.min(0, s.thresholdDb)),
    ratio: Math.max(1, Math.min(20, s.ratio)),
    attackMs: Math.max(0.1, Math.min(200, s.attackMs)),
    releaseMs: Math.max(10, Math.min(1500, s.releaseMs)),
    amount: Math.max(0, Math.min(1, s.amount)),
    targetBelowHz: Math.max(0, Math.min(2000, s.targetBelowHz || 0)),
  };
}

/** One-pole band shaping for the detector (approximation, stated in UI). */
export function detectorSignal(
  mono: Float32Array,
  sampleRate: number,
  band: SidechainSettings['detectorBand']
): Float32Array {
  if (band === 'full') return mono;
  const out = new Float32Array(mono.length);
  const lpCoef = (hz: number) => 1 - Math.exp((-2 * Math.PI * hz) / sampleRate);
  if (band === 'low') {
    const a = lpCoef(160);
    let y = 0;
    for (let i = 0; i < mono.length; i += 1) {
      y += a * (mono[i] - y);
      out[i] = y * 1.6;
    }
    return out;
  }
  if (band === 'high') {
    const a = lpCoef(5000);
    let y = 0;
    for (let i = 0; i < mono.length; i += 1) {
      y += a * (mono[i] - y);
      out[i] = (mono[i] - y) * 1.4;
    }
    return out;
  }
  // vocal presence ~300 Hz..3.4 kHz: highpass then lowpass
  const aHp = lpCoef(300);
  const aLp = lpCoef(3400);
  let lpState = 0;
  let bpState = 0;
  for (let i = 0; i < mono.length; i += 1) {
    lpState += aHp * (mono[i] - lpState);
    const hp = mono[i] - lpState;
    bpState += aLp * (hp - bpState);
    out[i] = bpState * 1.5;
  }
  return out;
}

export interface SidechainCurve {
  /** Gain multiplier per hop (1 = no ducking). */
  gains: Float32Array;
  /** Gain reduction in dB per hop (positive = ducking). */
  reductionDb: Float32Array;
  hopSec: number;
  maxReductionDb: number;
}

/**
 * Compute the ducking gain curve from source audio. `amountAt` lets
 * sidechain-amount automation scale the depth over time.
 */
export function sidechainCurve(
  sourceChannels: Float32Array[],
  sampleRate: number,
  settings: SidechainSettings,
  options: { hopSec?: number; amountAt?: (timeSec: number) => number } = {}
): SidechainCurve {
  const s = clampSidechain(settings);
  const hopSec = options.hopSec || 0.005;
  const mono = mixToMono(sourceChannels);
  const signal = detectorSignal(mono, sampleRate, s.detectorBand);
  const hop = Math.max(1, Math.floor(hopSec * sampleRate));
  const count = Math.max(1, Math.ceil(signal.length / hop));
  const gains = new Float32Array(count).fill(1);
  const reductionDb = new Float32Array(count);
  if (!s.enabled || s.amount <= 0) {
    return { gains, reductionDb, hopSec, maxReductionDb: 0 };
  }
  const attackCoef = 1 - Math.exp(-hopSec / (s.attackMs / 1000));
  const releaseCoef = 1 - Math.exp(-hopSec / (s.releaseMs / 1000));
  let envelopeDb = -90;
  let smoothedReduction = 0;
  let maxReductionDb = 0;
  for (let i = 0; i < count; i += 1) {
    let peak = 0;
    const start = i * hop;
    const end = Math.min(signal.length, start + hop);
    for (let j = start; j < end; j += 1) peak = Math.max(peak, Math.abs(signal[j]));
    const levelDb = peak > 1e-6 ? 20 * Math.log10(peak) : -90;
    // Detector envelope: fast attack toward level, release decay.
    if (levelDb > envelopeDb) envelopeDb += (levelDb - envelopeDb) * Math.max(attackCoef, 0.65);
    else envelopeDb += (levelDb - envelopeDb) * releaseCoef;
    const over = envelopeDb - s.thresholdDb;
    const targetReduction = over > 0 ? over * (1 - 1 / s.ratio) : 0;
    const coef = targetReduction > smoothedReduction ? attackCoef : releaseCoef;
    smoothedReduction += (targetReduction - smoothedReduction) * Math.max(coef, 0.02);
    const amount = Math.max(
      0,
      Math.min(1, options.amountAt ? options.amountAt(i * hopSec) : s.amount)
    );
    const reduction = smoothedReduction * amount;
    reductionDb[i] = reduction;
    gains[i] = Math.pow(10, -reduction / 20);
    maxReductionDb = Math.max(maxReductionDb, reduction);
  }
  return { gains, reductionDb, hopSec, maxReductionDb };
}

/** Gain-reduction (dB) at a timeline second, for the meter. */
export function sidechainReductionAt(curve: SidechainCurve, timeSec: number): number {
  if (!curve.reductionDb.length) return 0;
  const idx = Math.max(
    0,
    Math.min(curve.reductionDb.length - 1, Math.floor(timeSec / curve.hopSec))
  );
  return curve.reductionDb[idx];
}

export function sanitizeSidechain(raw: unknown): SidechainSettings | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.sourceStemId !== 'string' || !r.sourceStemId) return undefined;
  const num = (v: unknown, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  const band = ['full', 'low', 'vocal', 'high'].includes(String(r.detectorBand))
    ? (r.detectorBand as SidechainSettings['detectorBand'])
    : 'full';
  return clampSidechain({
    enabled: r.enabled !== false,
    sourceStemId: r.sourceStemId,
    thresholdDb: num(r.thresholdDb, -24),
    ratio: num(r.ratio, 4),
    attackMs: num(r.attackMs, 5),
    releaseMs: num(r.releaseMs, 180),
    amount: num(r.amount, 0.8),
    detectorBand: band,
    targetBelowHz: num(r.targetBelowHz, 0),
    presetName: typeof r.presetName === 'string' ? r.presetName : undefined,
  });
}
