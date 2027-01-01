/**
 * User training profiles: named LoRA adapters trained on the existing
 * ACE-Step base model from the user's own samples (language / style /
 * instrument / voice-style). Pure decisions only — filesystem lives in Rust
 * (install/profiles/<slug>), training runs in the bundled engine
 * (/v1/dataset/* + /v1/training/*), recall loads adapters via /v1/lora/*.
 */

import type { SampleDna, StyleDna, StyleMakeupPreset } from './styleDna';
import type { EvalResult, IngestJob, ProfileVersion, TrainingMode } from './ingestion';

export type ProfileType = 'language' | 'style' | 'instrument' | 'voice';

export interface ProfileDatasetItem {
  file: string;
  caption: string;
  lyrics: string;
  tags: string;
  language: string;
  instrument: string;
  durationSec: number;
  bpm?: number;
  keyScale?: string;
  vocalLowHz?: number;
  vocalHighHz?: number;
  peak: number; // 0..1 linear
  silenceRatio: number; // 0..1
  hash: string;
  dna?: SampleDna;
  sourceUrl?: string;
  fingerprint?: string;
  startSec?: number;
  transcript?: string;
  transcriptConfidence?: number;
  transcriptSource?: string;
}

export interface TrainingProfile {
  id: string; // slug = folder name
  name: string;
  type: ProfileType;
  trigger: string;
  description: string;
  baseModel: string;
  createdAt: string;
  items: ProfileDatasetItem[];
  trained: boolean;
  adapterPath: string; // absolute, filled by Rust listing
  checkpoints: string[];
  lastTrainedAt?: string;
  epochs?: number;
  styleDna?: StyleDna;
  makeup?: StyleMakeupPreset;
  /** What this profile currently is, e.g. "Persian" / "Metal" — switching
   *  it defaults training to Replace (previous set aside, archived). */
  identityLabel?: string;
  trainingMode?: TrainingMode;
  versions?: ProfileVersion[];
  ingestJobs?: IngestJob[];
  evals?: EvalResult[];
}

export const PROFILE_TYPES: { id: ProfileType; label: string; hint: string }[] = [
  { id: 'language', label: 'Language', hint: 'Teach sung language/pronunciation (e.g. Persian) from songs with exact lyrics.' },
  { id: 'style', label: 'Style / Genre', hint: 'Your sound: genre, arrangement and production feel from your tracks.' },
  { id: 'instrument', label: 'Instrument', hint: 'One instrument (santur, tar, your guitar…) from clean recordings of it.' },
  { id: 'voice', label: 'Voice style', hint: 'Singing character from your own vocal recordings with lyrics.' },
];

/** Honest dataset guidance per type: minutes of clean audio. */
export const DATASET_GUIDANCE: Record<ProfileType, { minMinutes: number; goodMinutes: number; note: string }> = {
  language: { minMinutes: 20, goodMinutes: 120, note: 'Hours help, but clean aligned lyrics matter most: exact line-matched lyrics per sample beat raw hours. Several hours of one language (even Uzbek) can bring it in cleanly if lyrics are aligned; unaligned audio teaches mush.' },
  style: { minMinutes: 15, goodMinutes: 60, note: 'Finished tracks in ONE style. Several hours teach vocal-line/melody phrasing AND production approach; mixed artists/styles dilute the profile into an average. Keep one artist/sound per profile.' },
  instrument: { minMinutes: 5, goodMinutes: 30, note: 'Clean solo recordings of the instrument across its range and articulations. No other instruments bleeding in.' },
  voice: { minMinutes: 10, goodMinutes: 45, note: 'Dry singing with exact lyrics, varied pitch/emotion. This teaches character, not a perfect clone.' },
};

export function profileSlug(name: string): string {
  const slug = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || `profile-${Date.now()}`;
}

export function triggerPhrase(name: string, type: ProfileType): string {
  const base = profileSlug(name).replace(/-/g, ' ');
  return type === 'instrument' ? `${base} instrument` : `${base} style`;
}

export interface ItemQuality { ok: boolean; warnings: string[] }

export function itemQuality(item: ProfileDatasetItem, all: ProfileDatasetItem[]): ItemQuality {
  const warnings: string[] = [];
  if (item.durationSec < 5) warnings.push('Very short (<5s) — slice longer takes.');
  if (item.durationSec > 240) warnings.push('Longer than 4 min — auto-slice recommended.');
  if (item.peak >= 0.999) warnings.push('Clipping detected (peak at full scale).');
  if (item.peak > 0 && item.peak < 0.05) warnings.push('Very quiet — normalize before training.');
  if (item.silenceRatio > 0.4) warnings.push('Mostly silence — trim or remove.');
  if (item.hash && all.filter((i) => i.hash === item.hash).length > 1) warnings.push('Duplicate of another item.');
  return { ok: warnings.length === 0, warnings };
}

export interface Readiness { minutes: number; percent: number; level: 'empty' | 'low' | 'ready' | 'strong'; message: string }

export function datasetReadiness(type: ProfileType, items: ProfileDatasetItem[]): Readiness {
  const minutes = items.reduce((s, i) => s + i.durationSec, 0) / 60;
  const g = DATASET_GUIDANCE[type];
  const percent = Math.min(100, Math.round((minutes / g.goodMinutes) * 100));
  if (items.length === 0) return { minutes: 0, percent: 0, level: 'empty', message: `No samples yet. ${g.note}` };
  if (minutes < g.minMinutes) return { minutes, percent, level: 'low', message: `${minutes.toFixed(1)} min — below the ~${g.minMinutes} min minimum. Training now will mostly memorize; add more clean audio. ${g.note}` };
  if (minutes < g.goodMinutes) return { minutes, percent, level: 'ready', message: `${minutes.toFixed(1)} min — trainable. Toward ~${g.goodMinutes} min gets noticeably better. ${g.note}` };
  return { minutes, percent: 100, level: 'strong', message: `${minutes.toFixed(1)} min — strong dataset for this type. ${g.note}` };
}

export interface TrainingPlan {
  rank: number; alpha: number; batch: number; gradAccum: number;
  gradientCheckpointing: boolean; useFp8: boolean; epochs: number;
  learningRate: number; saveEvery: number; note: string;
}

/** VRAM-aware LoRA config. 10 GB tier: rank 32, batch 1, checkpointing on. */
export function trainingPlan(vramGb: number, type: ProfileType, minutes: number): TrainingPlan {
  const epochs = minutes >= 60 ? 8 : minutes >= 20 ? 12 : 20;
  if (vramGb > 0 && vramGb < 8) {
    return { rank: 16, alpha: 32, batch: 1, gradAccum: 8, gradientCheckpointing: true, useFp8: true, epochs, learningRate: 1e-4, saveEvery: 4, note: 'Small-VRAM plan: rank 16 + fp8 + gradient checkpointing. Slow but fits.' };
  }
  if (vramGb === 0 || vramGb <= 12) {
    return { rank: 32, alpha: 64, batch: 1, gradAccum: 4, gradientCheckpointing: true, useFp8: false, epochs, learningRate: 1e-4, saveEvery: 4, note: '10 GB tier plan: rank 32, batch 1, gradient checkpointing. Music/poster jobs are locked out while training.' };
  }
  return { rank: 64, alpha: 128, batch: 2, gradAccum: 2, gradientCheckpointing: false, useFp8: false, epochs, learningRate: 1e-4, saveEvery: 4, note: 'Large-VRAM plan: rank 64, batch 2.' };
}

export interface SelectedProfile { id: string; name: string; trigger: string; adapterPath: string; strength: number; guidance?: string }

/** Inject trigger phrases into the generation prompt, once each. */
export function injectTriggers(prompt: string, selected: SelectedProfile[]): string {
  const missing = selected.flatMap((s) => [s.trigger, s.guidance || ''])
    .filter((t) => t && !prompt.toLowerCase().includes(t.toLowerCase()));
  if (!missing.length) return prompt;
  return [prompt.trim(), ...missing].filter(Boolean).join(', ');
}

/** Find a profile mentioned by name in chat (FA/EN/Finglish), e.g.
 *  «با پروفایل سنتور من بساز», "use my santur profile". */
export function matchProfileInText(text: string, profiles: { id: string; name: string }[]): { id: string; name: string } | null {
  const t = text.toLowerCase();
  const mentionsProfile = /پروفایل|profile|مدل من|my model/.test(t);
  if (!mentionsProfile) return null;
  for (const p of profiles) {
    if (p.name && t.includes(p.name.toLowerCase())) return p;
    const slugWords = p.id.replace(/-/g, ' ');
    if (slugWords && t.includes(slugWords)) return p;
  }
  return null;
}

export function isProfileChatRequest(text: string): boolean {
  return /پروفایل|profile/.test(text.toLowerCase());
}

/** ETA from real step timing; null until enough steps measured. */
export function trainingEta(step: number, totalSteps: number, elapsedSec: number): number | null {
  if (step < 2 || totalSteps <= step || elapsedSec <= 0) return null;
  return Math.round((elapsedSec / step) * (totalSteps - step));
}


export const LANGUAGE_CODES = ['fa', 'en', 'uz', 'ar', 'tr', 'az', 'ur', 'hi', 'es', 'fr', 'de', 'ru', 'unknown'] as const;

export type TrainingPresetId = 'pilot' | 'style' | 'deep';
export interface TrainingPreset {
  id: TrainingPresetId; label: string; targetMinutes: number;
  epochs: number; rankBoost: number; estimate10Gb: string; note: string;
}
export const TRAINING_PRESETS: TrainingPreset[] = [
  { id: 'pilot', label: 'Pilot (~10 min dataset)', targetMinutes: 10, epochs: 20, rankBoost: 0,
    estimate10Gb: 'roughly 20–60 min on a 10 GB card (estimate, varies with sample length)',
    note: 'Prove the pipeline and hear direction. Memorizes easily; not the final profile.' },
  { id: 'style', label: 'Style (~1 hour dataset)', targetMinutes: 60, epochs: 10, rankBoost: 0,
    estimate10Gb: 'roughly 2–5 hours on a 10 GB card (estimate)',
    note: 'Learns vocal phrasing + production of one style, or a language with aligned lyrics.' },
  { id: 'deep', label: 'Deep (several hours dataset)', targetMinutes: 240, epochs: 6, rankBoost: 32,
    estimate10Gb: 'roughly 6–14 hours on a 10 GB card (estimate); run overnight, checkpoints let you stop early and judge',
    note: 'Several hours of ONE style/language. Highest rank; checkpoint samples show when vocal-line learning lands — more epochs past that overfit.' },
];

export function presetForMinutes(minutes: number): TrainingPreset {
  if (minutes >= 120) return TRAINING_PRESETS[2];
  if (minutes >= 30) return TRAINING_PRESETS[1];
  return TRAINING_PRESETS[0];
}

export interface StyleSummary {
  samples: number; minutes: number; bpmMedian: number | null;
  keys: string[]; instruments: string[]; languages: string[];
  vocalRangeHz: [number, number] | null; labeledLyrics: number;
}

export function styleSummary(items: ProfileDatasetItem[]): StyleSummary {
  const bpms = items.map((i) => i.bpm || 0).filter((b) => b > 0).sort((a, b) => a - b);
  const uniq = (vals: (string | undefined)[]) => [...new Set(vals.map((v) => (v || '').trim()).filter(Boolean))];
  const lows = items.map((i) => i.vocalLowHz || 0).filter((v) => v > 0);
  const highs = items.map((i) => i.vocalHighHz || 0).filter((v) => v > 0);
  return {
    samples: items.length,
    minutes: items.reduce((s, i) => s + i.durationSec, 0) / 60,
    bpmMedian: bpms.length ? bpms[Math.floor(bpms.length / 2)] : null,
    keys: uniq(items.map((i) => i.keyScale)),
    instruments: uniq(items.map((i) => i.instrument)),
    languages: uniq(items.map((i) => i.language)),
    vocalRangeHz: lows.length && highs.length ? [Math.min(...lows), Math.max(...highs)] : null,
    labeledLyrics: items.filter((i) => i.lyrics && i.lyrics !== '[Instrumental]').length,
  };
}
