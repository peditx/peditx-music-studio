/**
 * Hours-scale training-data ingestion: URL (YouTube/video) sources,
 * auto-slicing, loudness normalization, dedupe, subtitle-aligned lyrics,
 * replace/continue/blend training modes, nuance coverage and the
 * evaluation gate. Pure decisions only — download/filesystem live in Rust
 * (profile_fs url_* / archive_version actions), training in the engine.
 *
 * PeDram's rule: a profile is NOT limited by what came before. Switching
 * language/style defaults to Replace: previous data is set aside (archived,
 * versioned, rollback-able) and the new language/style is learned entirely
 * from the new data, however many hours keep being added.
 */
import type { ProfileDatasetItem, ProfileType } from './profiles';

// ─── URL parsing / queue ───────────────────────────────────────────────────

export interface ParsedSourceUrl {
  ok: boolean;
  url: string;
  kind: 'youtube' | 'video' | 'audio' | 'unknown';
  videoId?: string;
  isPlaylist: boolean;
  reason?: string;
}

export function parseSourceUrl(raw: string): ParsedSourceUrl {
  const url = (raw || '').trim();
  if (!url) return { ok: false, url, kind: 'unknown', isPlaylist: false, reason: 'Paste a video/audio URL first.' };
  let u: URL;
  try { u = new URL(url); } catch { return { ok: false, url, kind: 'unknown', isPlaylist: false, reason: 'That is not a valid URL.' }; }
  if (!/^https?:$/.test(u.protocol)) return { ok: false, url, kind: 'unknown', isPlaylist: false, reason: 'Only http(s) URLs are supported.' };
  const host = u.hostname.replace(/^www\.|^m\./, '');
  const isPlaylist = u.searchParams.has('list') || /\/playlist/.test(u.pathname);
  if (host === 'youtube.com' || host === 'youtu.be' || host === 'music.youtube.com') {
    const videoId = host === 'youtu.be'
      ? u.pathname.slice(1).split('/')[0]
      : u.searchParams.get('v') || u.pathname.match(/\/(?:shorts|live|embed)\/([\w-]{6,})/)?.[1] || undefined;
    if (!videoId && !isPlaylist) return { ok: false, url, kind: 'youtube', isPlaylist, reason: 'YouTube link without a video or playlist id.' };
    return { ok: true, url, kind: 'youtube', videoId, isPlaylist };
  }
  if (/\.(mp3|wav|flac|ogg|m4a|opus)(\?|$)/i.test(u.pathname)) return { ok: true, url, kind: 'audio', isPlaylist: false };
  // Any other http(s) page yt-dlp understands (Vimeo, SoundCloud, …).
  return { ok: true, url, kind: 'video', isPlaylist };
}

export type IngestJobStatus = 'queued' | 'downloading' | 'slicing' | 'done' | 'failed' | 'cancelled';
export interface IngestJob {
  id: string; url: string; kind: ParsedSourceUrl['kind'];
  status: IngestJobStatus; slicesAdded: number; minutesAdded: number;
  error?: string; title?: string; startedAt?: string; finishedAt?: string;
}

/** Hours-scale queue decisions: dedupe by URL, cap the batch, resumable. */
export function enqueueUrls(existing: IngestJob[], rawUrls: string[], maxJobs = 50): { jobs: IngestJob[]; rejected: string[] } {
  const jobs = [...existing];
  const rejected: string[] = [];
  const seen = new Set(jobs.filter((j) => j.status !== 'failed' && j.status !== 'cancelled').map((j) => j.url));
  for (const raw of rawUrls.map((r) => r.trim()).filter(Boolean)) {
    const parsed = parseSourceUrl(raw);
    if (!parsed.ok) { rejected.push(`${raw}: ${parsed.reason}`); continue; }
    if (seen.has(parsed.url)) { rejected.push(`${raw}: already in the queue/dataset.`); continue; }
    if (jobs.filter((j) => j.status === 'queued').length >= maxJobs) { rejected.push(`${raw}: queue full (${maxJobs}).`); continue; }
    seen.add(parsed.url);
    jobs.push({ id: `job-${Date.now()}-${jobs.length}`, url: parsed.url, kind: parsed.kind, status: 'queued', slicesAdded: 0, minutesAdded: 0 });
  }
  return { jobs, rejected };
}

/** Disk preflight for ingestion: ~1 MB/min sliced WAV at 22.05k mono-ish
 *  training copies plus source; keep the 5 GB reserve from caps. */
export function ingestDiskCheck(estimatedMinutes: number, freeGb: number | null): { ok: boolean; needGb: number; message: string } {
  const needGb = Math.max(0.2, estimatedMinutes * 0.012);
  if (freeGb == null) return { ok: true, needGb, message: `Needs roughly ${needGb.toFixed(1)} GB inside the install folder (free space unknown).` };
  const ok = freeGb - needGb >= 5;
  return { ok, needGb, message: ok
    ? `Needs roughly ${needGb.toFixed(1)} GB; ${freeGb.toFixed(1)} GB free — fits with the 5 GB reserve.`
    : `Needs roughly ${needGb.toFixed(1)} GB but only ${freeGb.toFixed(1)} GB free (5 GB reserve must stay). Free space or add fewer hours at once.` };
}

// ─── Slicing / normalize / dedupe (pure DSP decisions) ────────────────────

export interface SlicePlan { startSec: number; endSec: number; rmsDb: number; silenceRatio: number }

function frameRmsDb(ch: Float32Array, from: number, to: number): number {
  let sum = 0; const n = Math.max(1, to - from);
  for (let i = from; i < to; i += 4) sum += ch[i] * ch[i];
  const rms = Math.sqrt(sum / Math.ceil(n / 4));
  return rms > 0 ? 20 * Math.log10(rms) : -120;
}

/**
 * Silence/section-aware slicing of long audio into training segments
 * (target 30–90 s, hard max 120 s). Cut points prefer the quietest frame
 * near each target boundary so phrases are not chopped mid-note.
 */
export function planSlices(channel: Float32Array, sampleRate: number, opts: { targetSec?: number; maxSec?: number; minSec?: number } = {}): SlicePlan[] {
  const target = opts.targetSec ?? 60;
  const max = opts.maxSec ?? 120;
  const min = opts.minSec ?? 15;
  const duration = channel.length / sampleRate;
  if (duration <= max) {
    return [{ startSec: 0, endSec: duration, rmsDb: frameRmsDb(channel, 0, channel.length), silenceRatio: silenceRatio(channel, 0, channel.length) }];
  }
  const cuts: number[] = [0];
  let pos = 0;
  while (duration - pos > max) {
    // Search ±40% around the target for the quietest 0.25 s window.
    const lo = pos + Math.max(min, target * 0.6);
    const hi = Math.min(pos + max, pos + target * 1.4);
    let best = pos + target; let bestDb = Infinity;
    for (let t = lo; t <= hi; t += 0.25) {
      const db = frameRmsDb(channel, Math.floor(t * sampleRate), Math.floor((t + 0.25) * sampleRate));
      if (db < bestDb) { bestDb = db; best = t; }
    }
    cuts.push(best);
    pos = best;
  }
  cuts.push(duration);
  const slices: SlicePlan[] = [];
  for (let i = 0; i < cuts.length - 1; i += 1) {
    const from = Math.floor(cuts[i] * sampleRate);
    const to = Math.floor(cuts[i + 1] * sampleRate);
    slices.push({ startSec: cuts[i], endSec: cuts[i + 1], rmsDb: frameRmsDb(channel, from, to), silenceRatio: silenceRatio(channel, from, to) });
  }
  return slices;
}

export function silenceRatio(ch: Float32Array, from: number, to: number): number {
  let silent = 0; let n = 0;
  for (let i = from; i < to; i += 16) { if (Math.abs(ch[i]) < 0.001) silent += 1; n += 1; }
  return n ? silent / n : 1;
}

/** Loudness-normalize gain toward a target RMS, peak-capped (no clipping). */
export function normalizeGain(channel: Float32Array, targetRmsDb = -18, peakCeiling = 0.89): number {
  let sum = 0; let peak = 0;
  for (let i = 0; i < channel.length; i += 4) {
    sum += channel[i] * channel[i];
    const a = Math.abs(channel[i]); if (a > peak) peak = a;
  }
  const rms = Math.sqrt(sum / Math.max(1, Math.ceil(channel.length / 4)));
  if (rms <= 0 || peak <= 0) return 1;
  const wanted = Math.pow(10, targetRmsDb / 20) / rms;
  return Math.min(wanted, peakCeiling / peak, 8);
}

export function applyGain(channels: Float32Array[], gain: number): Float32Array[] {
  return channels.map((ch) => {
    const out = new Float32Array(ch.length);
    for (let i = 0; i < ch.length; i += 1) out[i] = Math.max(-1, Math.min(1, ch[i] * gain));
    return out;
  });
}

/** Content fingerprint for dedupe: coarse energy contour, shift-tolerant
 *  enough to catch the same song uploaded twice at different loudness. */
export function audioFingerprint(channel: Float32Array, sampleRate: number): string {
  const buckets = 32;
  const per = Math.max(1, Math.floor(channel.length / buckets));
  const vals: number[] = [];
  for (let b = 0; b < buckets; b += 1) {
    vals.push(Math.round(Math.max(0, Math.min(60, frameRmsDb(channel, b * per, Math.min(channel.length, (b + 1) * per)) + 60)) / 6));
  }
  const max = Math.max(...vals, 1);
  return `${Math.round(channel.length / sampleRate)}s:` + vals.map((v) => Math.round((v / max) * 9)).join('');
}

export interface SliceQuality { keep: boolean; reason?: string }
export function sliceQuality(slice: SlicePlan): SliceQuality {
  if (slice.endSec - slice.startSec < 8) return { keep: false, reason: 'shorter than 8 s' };
  if (slice.silenceRatio > 0.6) return { keep: false, reason: 'mostly silence' };
  if (slice.rmsDb < -45) return { keep: false, reason: 'too quiet (below -45 dB RMS)' };
  return { keep: true };
}

// ─── Subtitles → aligned lyrics per slice ──────────────────────────────────

export interface SubtitleCue { startSec: number; endSec: number; text: string }

function parseTimestamp(ts: string): number {
  const m = ts.trim().match(/(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/);
  if (!m) return 0;
  return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000;
}

/** Parse WebVTT or SRT captions (yt-dlp --write-subs output). */
export function parseSubtitles(raw: string): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  const blocks = (raw || '').replace(/\r/g, '').split(/\n\n+/);
  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l.trim() && !/^WEBVTT/.test(l) && !/^\d+$/.test(l.trim()));
    const timeIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeIdx < 0) continue;
    const [start, end] = lines[timeIdx].split('-->').map((s) => parseTimestamp(s));
    const text = lines.slice(timeIdx + 1).join(' ')
      .replace(/<[^>]+>/g, '').replace(/\[[^\]]*\]/g, '').trim();
    if (text && end > start) cues.push({ startSec: start, endSec: end, text });
  }
  // Auto-captions repeat rolling lines; collapse consecutive duplicates.
  return cues.filter((c, i) => i === 0 || c.text !== cues[i - 1].text);
}

/** Lyrics for one slice = cues overlapping it, one line per cue. */
export function lyricsForSlice(cues: SubtitleCue[], slice: SlicePlan): string {
  const lines: string[] = [];
  for (const cue of cues) {
    if (cue.endSec > slice.startSec && cue.startSec < slice.endSec && !lines.includes(cue.text)) lines.push(cue.text);
  }
  return lines.join('\n');
}

// ─── Replace / Continue / Blend ────────────────────────────────────────────

export type TrainingMode = 'replace' | 'continue' | 'blend';

export interface ProfileVersion {
  version: number;
  archivedAt: string;
  mode: TrainingMode;
  label: string; // e.g. "Persian pop (2.1 h)" — what was set aside
  minutes: number;
  samples: number;
  evalScore?: number;
}

export interface ModeDecision {
  mode: TrainingMode;
  archivePrevious: boolean;
  freshFromBase: boolean;   // train from base model, not resume
  datasetScope: 'new-only' | 'all' | 'weighted';
  recomputeDna: boolean;
  explanation: string;
}

/**
 * The mode rule. Switching language/style defaults to Replace: the previous
 * language/style is set aside entirely (archived + rollback-able), training
 * starts fresh from the base model on the new dataset only, DNA recomputed
 * from new data only. Continue keeps adding hours. Blend weights both.
 */
export function decideTrainingMode(input: {
  requested?: TrainingMode;
  profileType: ProfileType;
  previousLabel?: string;
  newLabel?: string;
  hasPreviousTraining: boolean;
}): ModeDecision {
  const switched = !!(input.previousLabel && input.newLabel
    && input.previousLabel.trim().toLowerCase() !== input.newLabel.trim().toLowerCase());
  const mode = input.requested || (switched && (input.profileType === 'language' || input.profileType === 'style')
    ? 'replace' : input.hasPreviousTraining ? 'continue' : 'replace');
  if (mode === 'replace') {
    return {
      mode, archivePrevious: input.hasPreviousTraining, freshFromBase: true,
      datasetScope: 'new-only', recomputeDna: true,
      explanation: switched
        ? `Replace: "${input.previousLabel}" is set aside (archived, rollback available) and "${input.newLabel}" is learned entirely from the new data, fresh from the base model. Previous data does not limit it.`
        : 'Replace: train fresh from the base model on the current dataset only; any previous version is archived for rollback.',
    };
  }
  if (mode === 'blend') {
    return {
      mode, archivePrevious: input.hasPreviousTraining, freshFromBase: true,
      datasetScope: 'weighted', recomputeDna: true,
      explanation: 'Blend: previous and new data train together with weights; DNA covers both. Use Replace when the new language/style must stand alone.',
    };
  }
  return {
    mode, archivePrevious: false, freshFromBase: false,
    datasetScope: 'all', recomputeDna: true,
    explanation: 'Continue: hours keep being added to the same profile and training resumes from the last checkpoint.',
  };
}

/** Blend weights normalized; new data defaults heavier. */
export function blendWeights(newMinutes: number, oldMinutes: number, newWeight = 0.7): { newShare: number; oldShare: number } {
  if (newMinutes <= 0) return { newShare: 0, oldShare: 1 };
  if (oldMinutes <= 0) return { newShare: 1, oldShare: 0 };
  const w = Math.min(0.95, Math.max(0.05, newWeight));
  return { newShare: w, oldShare: 1 - w };
}

// ─── Nuance tags, curriculum, coverage ─────────────────────────────────────

export interface NuanceTags {
  section: string; instrumentation: string[]; rhythm: string;
  vocalTechnique: string; language: string;
}

export function nuanceTagsFor(item: ProfileDatasetItem): NuanceTags {
  const text = `${item.tags} ${item.caption} ${item.instrument}`.toLowerCase();
  const instruments = ['santur', 'tar', 'setar', 'daf', 'tonbak', 'kamancheh', 'ney', 'oud', 'guitar',
    'bass', 'drums', 'keyboard', 'piano', 'strings', 'synth', 'brass', 'woodwinds', 'percussion',
    'distorted guitar', 'double kick', 'blast beat']
    .filter((i) => text.includes(i));
  const section = /chorus/.test(text) ? 'chorus' : /verse/.test(text) ? 'verse'
    : /intro/.test(text) ? 'intro' : /bridge/.test(text) ? 'bridge' : /outro/.test(text) ? 'outro' : 'full';
  const bpm = item.dna?.bpm || item.bpm || 0;
  const rhythm = bpm >= 160 ? 'fast' : bpm >= 110 ? 'driving' : bpm >= 80 ? 'mid' : bpm > 0 ? 'slow' : 'unknown';
  const melisma = item.dna?.melisma ?? 0;
  const vocalTechnique = /growl|scream|metal/.test(text) ? 'harsh'
    : melisma >= 3 ? 'melismatic' : melisma >= 1.5 ? 'ornamented' : 'straight';
  return { section, instrumentation: instruments, rhythm, vocalTechnique, language: item.language || 'unknown' };
}

/** Curriculum: clean/simple first, complex last (stable, explainable). */
export function curriculumOrder(items: ProfileDatasetItem[]): ProfileDatasetItem[] {
  const score = (i: ProfileDatasetItem) => {
    const tags = nuanceTagsFor(i);
    return (i.silenceRatio || 0) * 2
      + Math.min(1, (i.dna?.onsetPerBeat ?? 1) / 4)
      + (tags.vocalTechnique === 'melismatic' || tags.vocalTechnique === 'harsh' ? 0.5 : 0)
      + (i.lyrics && i.lyrics !== '[Instrumental]' ? 0 : 0.3);
  };
  return [...items].sort((a, b) => score(a) - score(b));
}

const SCRIPT_RANGES: Record<string, [number, number][]> = {
  fa: [[0x0600, 0x06ff], [0xfb50, 0xfdff]], ar: [[0x0600, 0x06ff]],
  uz: [[0x0041, 0x007a], [0x02bb, 0x02bc]], en: [[0x0041, 0x007a]],
  ru: [[0x0400, 0x04ff]], tr: [[0x0041, 0x007a], [0x00c0, 0x017f]],
};

export interface CoverageReport {
  minutes: number; samples: number;
  scriptCoverage: number;       // 0..1 distinct letters seen vs alphabet size
  distinctLetters: number;
  instrumentation: Record<string, number>; // minutes per instrument
  rhythmBuckets: Record<string, number>;
  sections: Record<string, number>;
  vocalTechniques: Record<string, number>;
  gaps: string[];               // what hours to add next
}

export function coverageReport(items: ProfileDatasetItem[], type: ProfileType, language: string): CoverageReport {
  const minutes = items.reduce((s, i) => s + i.durationSec, 0) / 60;
  const letters = new Set<string>();
  for (const i of items) for (const ch of (i.lyrics || '').toLowerCase()) if (/\p{L}/u.test(ch)) letters.add(ch);
  const alphabetSize = language === 'fa' || language === 'ar' ? 32 : language === 'ru' ? 33 : 26;
  const inScript = [...letters].filter((ch) => {
    const ranges = SCRIPT_RANGES[language];
    if (!ranges) return true;
    const code = ch.codePointAt(0) || 0;
    return ranges.some(([lo, hi]) => code >= lo && code <= hi);
  }).length;
  const instrumentation: Record<string, number> = {};
  const rhythmBuckets: Record<string, number> = {};
  const sections: Record<string, number> = {};
  const vocalTechniques: Record<string, number> = {};
  for (const i of items) {
    const t = nuanceTagsFor(i);
    const m = i.durationSec / 60;
    for (const inst of t.instrumentation) instrumentation[inst] = (instrumentation[inst] || 0) + m;
    rhythmBuckets[t.rhythm] = (rhythmBuckets[t.rhythm] || 0) + m;
    sections[t.section] = (sections[t.section] || 0) + m;
    vocalTechniques[t.vocalTechnique] = (vocalTechniques[t.vocalTechnique] || 0) + m;
  }
  const gaps: string[] = [];
  if (type === 'language' || type === 'voice') {
    const cov = Math.min(1, inScript / alphabetSize);
    if (cov < 0.8) gaps.push(`Script coverage ${Math.round(cov * 100)}% (${inScript}/${alphabetSize} letters) — add songs whose lyrics use the missing letters/sounds.`);
    const aligned = items.filter((i) => i.lyrics && i.lyrics !== '[Instrumental]').length;
    if (aligned < items.length * 0.7) gaps.push('Many slices have no aligned lyrics — add subtitled/lyric-matched hours; unaligned audio teaches mush.');
    if (minutes < 120) gaps.push(`Language depth: ${minutes.toFixed(0)} min so far — toward 2+ hours of clean aligned singing every nuance lands better.`);
  }
  if (type === 'style') {
    if (Object.keys(instrumentation).length < 3) gaps.push('Instrumentation fingerprint is thin — label instruments/tags or add tracks where the full band plays.');
    if (!rhythmBuckets.fast && !rhythmBuckets.driving) gaps.push('No driving/fast rhythm coverage — add up-tempo hours if the style has them.');
    if (!sections.chorus) gaps.push('No chorus-labeled sections — tag sections so structure (verse→chorus energy) is learned, not averaged.');
    if (minutes < 60) gaps.push(`Style depth: ${minutes.toFixed(0)} min — toward 1+ hour of ONE style; mixed styles dilute.`);
  }
  if (!gaps.length) gaps.push('Coverage looks balanced. More clean hours of the same language/style still deepen every nuance.');
  return {
    minutes, samples: items.length,
    scriptCoverage: Math.min(1, inScript / alphabetSize), distinctLetters: inScript,
    instrumentation, rhythmBuckets, sections, vocalTechniques, gaps,
  };
}

// ─── Evaluation gate ───────────────────────────────────────────────────────

export interface EvalResult {
  checkpoint: string; seed: number; score: number; // 0..100 checklist average
  checklist: { label: string; pass: boolean }[];
  evaluatedAt: string;
}

export interface GateDecision { promote: boolean; reason: string }

/** Promote a new checkpoint/version only if it beats the previous fixed-seed
 *  evaluation; the user can always override. */
export function evaluationGate(previous: EvalResult | null, candidate: EvalResult, userOverride = false): GateDecision {
  if (userOverride) return { promote: true, reason: 'Promoted by your override.' };
  if (!previous) return { promote: true, reason: 'First evaluated version — promoted as the baseline.' };
  if (candidate.seed !== previous.seed) {
    return { promote: false, reason: `Different eval seed (${candidate.seed} vs ${previous.seed}) — re-run the fixed-seed sample before comparing.` };
  }
  if (candidate.score > previous.score) {
    return { promote: true, reason: `Better on the fixed-seed sample: ${candidate.score}/100 vs previous ${previous.score}/100.` };
  }
  return { promote: false, reason: `Not better yet: ${candidate.score}/100 vs previous ${previous.score}/100. Keep the previous version, add cleaner hours, or override.` };
}

export function checklistScore(checklist: { label: string; pass: boolean }[]): number {
  if (!checklist.length) return 0;
  return Math.round((checklist.filter((c) => c.pass).length / checklist.length) * 100);
}
