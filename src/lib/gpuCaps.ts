/**
 * GPU tier caps mirroring the bundled ACE-Step engine
 * (src-tauri/resources/ace-step/acestep/gpu_config.py GPU_TIER_CONFIGS).
 * The UI must not offer combinations the engine tier cannot hold:
 * e.g. an RTX 3080 10 GiB is tier4 — LM limited to 0.6B, batch <= 2 with
 * LM (<= 4 without), duration <= 480s with LM (<= 600s without).
 */

export interface GpuCaps {
  tier: string;
  maxDurationWithLm: number;
  maxDurationWithoutLm: number;
  maxBatchWithLm: number;
  maxBatchWithoutLm: number;
  availableLmModels: string[];
  recommendedLmModel: string;
  offloadDefault: boolean;
  quantizationDefault: boolean;
}

const TIERS: { maxVramGb: number; caps: GpuCaps }[] = [
  {
    maxVramGb: 4,
    caps: {
      tier: 'tier1',
      maxDurationWithLm: 240,
      maxDurationWithoutLm: 360,
      maxBatchWithLm: 1,
      maxBatchWithoutLm: 1,
      availableLmModels: [],
      recommendedLmModel: '',
      offloadDefault: true,
      quantizationDefault: true,
    },
  },
  {
    maxVramGb: 6,
    caps: {
      tier: 'tier2',
      maxDurationWithLm: 480,
      maxDurationWithoutLm: 600,
      maxBatchWithLm: 1,
      maxBatchWithoutLm: 1,
      availableLmModels: [],
      recommendedLmModel: '',
      offloadDefault: true,
      quantizationDefault: true,
    },
  },
  {
    maxVramGb: 8,
    caps: {
      tier: 'tier3',
      maxDurationWithLm: 480,
      maxDurationWithoutLm: 600,
      maxBatchWithLm: 2,
      maxBatchWithoutLm: 2,
      availableLmModels: ['acestep-5Hz-lm-0.6B'],
      recommendedLmModel: 'acestep-5Hz-lm-0.6B',
      offloadDefault: true,
      quantizationDefault: true,
    },
  },
  {
    maxVramGb: 12,
    caps: {
      tier: 'tier4',
      maxDurationWithLm: 480,
      maxDurationWithoutLm: 600,
      maxBatchWithLm: 2,
      maxBatchWithoutLm: 4,
      availableLmModels: ['acestep-5Hz-lm-0.6B'],
      recommendedLmModel: 'acestep-5Hz-lm-0.6B',
      offloadDefault: true,
      quantizationDefault: true,
    },
  },
  {
    // Engine treats >=15.5 GB as the 16 GB class (tier6a).
    maxVramGb: 15.49,
    caps: {
      tier: 'tier5',
      maxDurationWithLm: 480,
      maxDurationWithoutLm: 600,
      maxBatchWithLm: 4,
      maxBatchWithoutLm: 4,
      availableLmModels: ['acestep-5Hz-lm-0.6B', 'acestep-5Hz-lm-1.7B'],
      recommendedLmModel: 'acestep-5Hz-lm-1.7B',
      offloadDefault: true,
      quantizationDefault: true,
    },
  },
  {
    maxVramGb: 20,
    caps: {
      tier: 'tier6a',
      maxDurationWithLm: 480,
      maxDurationWithoutLm: 600,
      maxBatchWithLm: 4,
      maxBatchWithoutLm: 8,
      availableLmModels: ['acestep-5Hz-lm-0.6B', 'acestep-5Hz-lm-1.7B'],
      recommendedLmModel: 'acestep-5Hz-lm-1.7B',
      offloadDefault: true,
      quantizationDefault: true,
    },
  },
  {
    maxVramGb: 24,
    caps: {
      tier: 'tier6b',
      maxDurationWithLm: 480,
      maxDurationWithoutLm: 480,
      maxBatchWithLm: 8,
      maxBatchWithoutLm: 8,
      availableLmModels: [
        'acestep-5Hz-lm-0.6B',
        'acestep-5Hz-lm-1.7B',
        'acestep-5Hz-lm-4B',
      ],
      recommendedLmModel: 'acestep-5Hz-lm-1.7B',
      offloadDefault: false,
      quantizationDefault: false,
    },
  },
];

const UNLIMITED: GpuCaps = {
  tier: 'unlimited',
  maxDurationWithLm: 600,
  maxDurationWithoutLm: 600,
  maxBatchWithLm: 8,
  maxBatchWithoutLm: 8,
  availableLmModels: ['acestep-5Hz-lm-0.6B', 'acestep-5Hz-lm-1.7B', 'acestep-5Hz-lm-4B'],
  recommendedLmModel: 'acestep-5Hz-lm-1.7B',
  offloadDefault: false,
  quantizationDefault: false,
};

/** Caps for a detected VRAM amount; null when VRAM is unknown (never guess). */
export function gpuCapsForVram(vramGb: number): GpuCaps | null {
  if (!Number.isFinite(vramGb) || vramGb <= 0) return null;
  for (const entry of TIERS) {
    if (vramGb <= entry.maxVramGb) return entry.caps;
  }
  return UNLIMITED;
}

export function maxBatch(caps: GpuCaps, withLm: boolean): number {
  return withLm ? caps.maxBatchWithLm : caps.maxBatchWithoutLm;
}

export function maxDuration(caps: GpuCaps, withLm: boolean): number {
  return withLm ? caps.maxDurationWithLm : caps.maxDurationWithoutLm;
}

/** Clamp duration/batch to the tier; returns what changed for user messaging. */
export function clampToCaps(
  caps: GpuCaps,
  withLm: boolean,
  duration: number,
  batchSize: number
): { duration: number; batchSize: number; clamped: string[] } {
  const clamped: string[] = [];
  const dMax = maxDuration(caps, withLm);
  const bMax = maxBatch(caps, withLm);
  let d = duration;
  let b = batchSize;
  if (d > dMax) {
    clamped.push(`duration ${d}s → ${dMax}s`);
    d = dMax;
  }
  if (b > bMax) {
    clamped.push(`batch ${b} → ${bMax}`);
    b = bMax;
  }
  return { duration: d, batchSize: b, clamped };
}
