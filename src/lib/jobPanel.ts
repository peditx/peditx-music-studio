import type { ActiveJob } from '../types/studio';

export interface JobProgressView {
  mode: 'indeterminate' | 'determinate' | 'done' | 'failed' | 'cancelled';
  /** Only set when the backend reported real progress — never invented. */
  percent: number | null;
  stageLabel: string;
  elapsedSec: number;
  /** Estimate from backend average job time, labeled as estimate. */
  etaSec: number | null;
  honestNote: string;
}

const TASK_LABELS: Record<string, string> = {
  text2music: 'Generating your song',
  lego: 'Generating the new instrument lane',
  complete: 'Completing the arrangement',
  extract: 'Extracting the stem',
  repaint: 'Repainting that section',
  cover: 'Making the cover version',
  'cover-nofsq': 'Making the cover version',
};

export function jobHeadline(job: ActiveJob): string {
  return TASK_LABELS[job.taskType] || 'Generating audio';
}

export function jobStageLabel(job: ActiveJob): string {
  if (job.status === 'completed') return 'Done — your audio is ready';
  if (job.status === 'failed') return 'Generation failed';
  if (job.status === 'cancelled') return 'Cancelled — nothing was added';
  if (job.stage) return job.stage;
  if (job.status === 'queued') return 'Waiting in the queue';
  if (job.status === 'planning') return 'Preparing model and lyrics';
  return 'Generating audio on the GPU';
}

export function jobProgressView(job: ActiveJob, now: number): JobProgressView {
  const elapsedSec = Math.max(0, Math.floor((now - job.startedAt) / 1000));
  const stageLabel = jobStageLabel(job);
  if (job.status === 'completed') {
    return { mode: 'done', percent: 100, stageLabel, elapsedSec, etaSec: 0, honestNote: '' };
  }
  if (job.status === 'failed') {
    return { mode: 'failed', percent: null, stageLabel, elapsedSec, etaSec: null, honestNote: job.message };
  }
  if (job.status === 'cancelled') {
    return { mode: 'cancelled', percent: null, stageLabel, elapsedSec, etaSec: null, honestNote: job.message };
  }
  const real = typeof job.progressReal === 'number' && job.progressReal >= 0 && job.progressReal <= 100
    ? Math.round(job.progressReal)
    : null;
  if (real !== null) {
    return {
      mode: 'determinate',
      percent: real,
      stageLabel,
      elapsedSec,
      etaSec: job.etaSec ?? null,
      honestNote: 'Progress reported by the engine.',
    };
  }
  return {
    mode: 'indeterminate',
    percent: null,
    stageLabel,
    elapsedSec,
    etaSec: job.etaSec ?? null,
    honestNote:
      'The engine does not report a percentage for this job, so no fake % is shown — elapsed time is real.',
  };
}

export function formatElapsed(totalSec: number): string {
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return m > 0 ? `${m}:${String(s).padStart(2, '0')}` : `${s}s`;
}
