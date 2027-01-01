/**
 * Unified hardware caps + job preflight (pure decisions).
 * Rule (PeDram): a model must never end up unusable by the user — every
 * GPU job is checked against detected VRAM/RAM/free disk BEFORE it starts,
 * capped to what the card can hold, or blocked with a plain reason and a
 * smaller alternative. Never start a job that will OOM silently.
 */
import { gpuCapsForVram } from './gpuCaps.ts';

export type JobKind = 'music' | 'stem' | 'vocal' | 'poster' | 'training' | 'autotune' | 'download' | 'rvc';

export interface Hardware {
  vramGb: number; // 0 = no GPU detected / unknown
  ramGb?: number;
  freeDiskGb?: number | null; // install drive; null = unknown
}

export interface Caps {
  label: string;
  hasGpu: boolean;
  maxDurationSec: number;
  maxBatch: number;
  maxSteps: number;
  posterLongSide: number;
  trainingRank: number;
  trainingBatch: number;
  maxProfiles: number;
  maxTotalStrength: number;
  maxAdapterMb: number;
  autotuneMaxSec: number;
  diskReserveGb: number;
}

const TABLE: { maxVram: number; caps: Caps }[] = [
  { maxVram: 0, caps: { label: 'No GPU detected', hasGpu: false, maxDurationSec: 0, maxBatch: 0, maxSteps: 0, posterLongSide: 0, trainingRank: 0, trainingBatch: 0, maxProfiles: 0, maxTotalStrength: 0, maxAdapterMb: 0, autotuneMaxSec: 300, diskReserveGb: 2 } },
  { maxVram: 4, caps: { label: '4 GB GPU', hasGpu: true, maxDurationSec: 240, maxBatch: 1, maxSteps: 32, posterLongSide: 512, trainingRank: 8, trainingBatch: 1, maxProfiles: 1, maxTotalStrength: 0.8, maxAdapterMb: 60, autotuneMaxSec: 600, diskReserveGb: 3 } },
  { maxVram: 6, caps: { label: '6 GB GPU', hasGpu: true, maxDurationSec: 360, maxBatch: 1, maxSteps: 40, posterLongSide: 640, trainingRank: 16, trainingBatch: 1, maxProfiles: 1, maxTotalStrength: 1.0, maxAdapterMb: 120, autotuneMaxSec: 600, diskReserveGb: 3 } },
  { maxVram: 8, caps: { label: '8 GB GPU', hasGpu: true, maxDurationSec: 480, maxBatch: 2, maxSteps: 50, posterLongSide: 768, trainingRank: 16, trainingBatch: 1, maxProfiles: 2, maxTotalStrength: 1.2, maxAdapterMb: 160, autotuneMaxSec: 900, diskReserveGb: 4 } },
  { maxVram: 12, caps: { label: '10–12 GB GPU', hasGpu: true, maxDurationSec: 480, maxBatch: 2, maxSteps: 60, posterLongSide: 768, trainingRank: 32, trainingBatch: 1, maxProfiles: 2, maxTotalStrength: 1.6, maxAdapterMb: 320, autotuneMaxSec: 900, diskReserveGb: 5 } },
  { maxVram: 16, caps: { label: '16 GB GPU', hasGpu: true, maxDurationSec: 600, maxBatch: 4, maxSteps: 80, posterLongSide: 896, trainingRank: 48, trainingBatch: 2, maxProfiles: 3, maxTotalStrength: 2.0, maxAdapterMb: 480, autotuneMaxSec: 1200, diskReserveGb: 5 } },
  { maxVram: 24, caps: { label: '24 GB GPU', hasGpu: true, maxDurationSec: 600, maxBatch: 8, maxSteps: 100, posterLongSide: 1024, trainingRank: 64, trainingBatch: 2, maxProfiles: 4, maxTotalStrength: 2.4, maxAdapterMb: 640, autotuneMaxSec: 1800, diskReserveGb: 5 } },
  { maxVram: Infinity, caps: { label: '24 GB+ GPU', hasGpu: true, maxDurationSec: 600, maxBatch: 8, maxSteps: 120, posterLongSide: 1024, trainingRank: 64, trainingBatch: 4, maxProfiles: 4, maxTotalStrength: 2.4, maxAdapterMb: 640, autotuneMaxSec: 1800, diskReserveGb: 5 } },
];

export function capsForHardware(hw: Hardware): Caps {
  const v = Number.isFinite(hw.vramGb) && hw.vramGb > 0 ? hw.vramGb : 0;
  for (const row of TABLE) if (v <= row.maxVram) return row.caps;
  return TABLE[TABLE.length - 1].caps;
}

export interface JobRequest {
  durationSec?: number;
  batch?: number;
  steps?: number;
  modelVramMinGb?: number;
  posterLongSide?: number;
  trainingRank?: number;
  datasetGb?: number;
  downloadGb?: number;
  profileCount?: number;
  totalStrength?: number;
}

export interface Preflight {
  ok: boolean;
  caps: Caps;
  /** Estimated peak VRAM (GB), conservative; null for CPU/disk jobs. */
  estimatedPeakGb: number | null;
  applied: string[];
  blockedReason: string | null;
  alternative: string | null;
  effective: Required<Pick<JobRequest, 'durationSec' | 'batch' | 'steps' | 'posterLongSide' | 'trainingRank'>>;
}

const GPU_KINDS: JobKind[] = ['music', 'stem', 'vocal', 'poster', 'training', 'rvc'];

export function preflightJob(kind: JobKind, req: JobRequest, hw: Hardware): Preflight {
  const caps = capsForHardware(hw);
  const applied: string[] = [];
  const eff = {
    durationSec: req.durationSec ?? 0,
    batch: req.batch ?? 1,
    steps: req.steps ?? 0,
    posterLongSide: req.posterLongSide ?? caps.posterLongSide,
    trainingRank: req.trainingRank ?? caps.trainingRank,
  };
  const block = (reason: string, alternative: string, peak: number | null = null): Preflight => ({
    ok: false, caps, estimatedPeakGb: peak, applied, blockedReason: reason, alternative, effective: eff,
  });

  if (GPU_KINDS.includes(kind) && !caps.hasGpu) {
    return block(
      'No GPU detected, so this job cannot run here.',
      kind === 'poster' ? 'Use a template poster (no GPU needed).' : kind === 'rvc' ? 'RVC voice conversion needs the GPU here; template poster, editing, mix/FX and autotune still work on CPU.' : 'Template poster, editing, mix/FX and autotune still work on CPU. Connect/start the GPU backend in Setup.');
  }
  if (req.modelVramMinGb && hw.vramGb > 0 && hw.vramGb < req.modelVramMinGb) {
    return block(
      `This model needs at least ${req.modelVramMinGb} GB VRAM; this GPU has ${hw.vramGb.toFixed(1)} GB.`,
      'Pick a smaller model in Models — it will fit and run instead of crashing out of memory.');
  }

  // Cap, don't crash: shrink the request to the card and say what changed.
  if (eff.durationSec > caps.maxDurationSec && caps.maxDurationSec > 0) {
    applied.push(`duration ${Math.round(eff.durationSec)}s → ${caps.maxDurationSec}s (card cap)`);
    eff.durationSec = caps.maxDurationSec;
  }
  if (eff.batch > caps.maxBatch && caps.maxBatch > 0) {
    applied.push(`batch ${eff.batch} → ${caps.maxBatch} (card cap)`);
    eff.batch = caps.maxBatch;
  }
  if (eff.steps > caps.maxSteps && caps.maxSteps > 0) {
    applied.push(`steps ${eff.steps} → ${caps.maxSteps} (card cap)`);
    eff.steps = caps.maxSteps;
  }
  if (eff.posterLongSide > caps.posterLongSide && caps.posterLongSide > 0) {
    applied.push(`poster size ${eff.posterLongSide}px → ${caps.posterLongSide}px (card cap, upscaled in app)`);
    eff.posterLongSide = caps.posterLongSide;
  }
  if (eff.trainingRank > caps.trainingRank && caps.trainingRank > 0) {
    applied.push(`training rank ${eff.trainingRank} → ${caps.trainingRank} (so the trained profile always loads on this card)`);
    eff.trainingRank = caps.trainingRank;
  }

  if ((req.profileCount ?? 0) > caps.maxProfiles) {
    return block(
      `${req.profileCount} active profiles exceed this card's cap of ${caps.maxProfiles}.`,
      `Keep the ${caps.maxProfiles} strongest profile(s) and turn the rest off.`);
  }
  if ((req.totalStrength ?? 0) > caps.maxTotalStrength + 1e-9) {
    return block(
      `Total profile strength ${(req.totalStrength ?? 0).toFixed(2)} exceeds this card's cap of ${caps.maxTotalStrength}.`,
      'Lower a strength slider; combined strength past the cap risks out-of-memory and mush.');
  }
  if (kind === 'autotune' && eff.durationSec > caps.autotuneMaxSec) {
    return block(
      `Autotune render is capped at ${caps.autotuneMaxSec}s per pass on this machine (RAM).`,
      'Split the lane or render a selected range.');
  }

  // Disk: downloads/datasets/checkpoints must fit with reserve to spare.
  const needGb = (req.downloadGb ?? 0) + (req.datasetGb ?? 0);
  if (needGb > 0 && hw.freeDiskGb != null && Number.isFinite(hw.freeDiskGb)) {
    if (needGb + caps.diskReserveGb > hw.freeDiskGb) {
      return block(
        `Needs ${needGb.toFixed(1)} GB plus ${caps.diskReserveGb} GB reserve, but only ${hw.freeDiskGb.toFixed(1)} GB is free on the install drive.`,
        'Free space on the install drive or pick a smaller download/dataset. Nothing was started.');
    }
  }

  // Conservative peak estimate; if it still exceeds the card, block.
  let peak: number | null = null;
  if (kind === 'music' || kind === 'stem' || kind === 'vocal') {
    const tier = gpuCapsForVram(hw.vramGb);
    const base = req.modelVramMinGb ?? 6;
    peak = base + Math.max(0, eff.durationSec - 120) / 240 + Math.max(0, eff.batch - 1) * 1.2 + (req.profileCount ?? 0) * 0.4;
    if (tier?.offloadDefault) peak -= 1.5;
    peak = Math.round(Math.max(base * 0.7, peak) * 10) / 10;
  } else if (kind === 'poster') {
    peak = Math.round((1.6 + (eff.posterLongSide / 768) ** 2 * 1.2) * 10) / 10;
  } else if (kind === 'rvc') {
    // RVC inference peak with Music Studio fully suspended (VRAM freed).
    peak = 3.5;
  } else if (kind === 'training') {
    peak = Math.round((4.5 + eff.trainingRank / 16 + (caps.trainingBatch - 1) * 1.5) * 10) / 10;
  }
  if (peak != null && hw.vramGb > 0 && peak > hw.vramGb) {
    return block(
      `Estimated peak ${peak} GB exceeds this GPU's ${hw.vramGb.toFixed(1)} GB.`,
      'Shorten duration, lower batch/steps, or turn a profile off — then it fits.', peak);
  }
  return { ok: true, caps, estimatedPeakGb: peak, applied, blockedReason: null, alternative: null, effective: eff };
}

/** Validate an imported profile before enabling: base match + adapter size. */
export function validateProfileImport(
  profile: { baseModel: string; adapterMb: number },
  activeBaseModel: string,
  hw: Hardware
): { ok: boolean; reason: string | null } {
  const caps = capsForHardware(hw);
  if (!caps.hasGpu) return { ok: false, reason: 'No GPU detected; the profile cannot run here. It stays imported but disabled.' };
  if (profile.baseModel && activeBaseModel && profile.baseModel !== activeBaseModel) {
    return { ok: false, reason: `Profile was trained on ${profile.baseModel}, active model is ${activeBaseModel}. Switch the base model to use it; enabling it now would fail.` };
  }
  if (profile.adapterMb > caps.maxAdapterMb) {
    return { ok: false, reason: `Adapter is ${Math.round(profile.adapterMb)} MB, above this card's ${caps.maxAdapterMb} MB cap. It would not load reliably here.` };
  }
  return { ok: true, reason: null };
}

/** Turn a raw engine error into a recovery, never a dead end. */
export function oomRecovery(error: string): string | null {
  if (!/out of memory|oom|cuda.*memory|memory.*alloc/i.test(error)) return null;
  return 'The GPU ran out of memory. Nothing is lost: retry smaller — shorter duration, batch 1, fewer steps, or one profile off — and it will fit this card.';
}

export function capsSummaryLine(hw: Hardware): string {
  const c = capsForHardware(hw);
  if (!c.hasGpu) return 'No GPU detected · CPU tools only (template poster, editing, mix/FX, autotune)';
  return `${c.label} · max ${c.maxDurationSec}s · batch ${c.maxBatch} · steps ${c.maxSteps} · ${c.maxProfiles} profile(s), total strength ${c.maxTotalStrength} · training rank ${c.trainingRank}`;
}
