import React, { useEffect, useState } from 'react';
import { CheckCircle2, Loader2, Play, X, XCircle } from 'lucide-react';
import type { ActiveJob } from '../types/studio';
import { formatElapsed, jobHeadline, jobProgressView } from '../lib/jobPanel';

interface GenerationPanelProps {
  job: ActiveJob;
  onCancel?: () => void;
  onPlayResult?: () => void;
  onDismiss?: () => void;
}

/**
 * The generation panel: song generation is the product, so while any job
 * runs this sits large in the main view — never buried in a tab. Honest
 * progress only: indeterminate bar + real elapsed time when the engine
 * reports no percentage.
 */
export const GenerationPanel: React.FC<GenerationPanelProps> = ({
  job,
  onCancel,
  onPlayResult,
  onDismiss,
}) => {
  const [now, setNow] = useState(Date.now());
  const running = job.status !== 'completed' && job.status !== 'failed' && job.status !== 'cancelled';
  useEffect(() => {
    if (!running) return;
    const t = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(t);
  }, [running]);
  const view = jobProgressView(job, now);
  return (
    <section
      aria-live="polite"
      className={`mx-3 mt-3 shrink-0 rounded-2xl border p-4 ${
        view.mode === 'done'
          ? 'border-[#30A46C]/50 bg-[#30A46C]/[0.10]'
          : view.mode === 'failed'
            ? 'border-[#E5484D]/50 bg-[#E5484D]/[0.10]'
            : 'border-[#67CE9A]/40 bg-[#101613]'
      }`}
    >
      <div className="flex flex-wrap items-start gap-3">
        <div className="shrink-0 pt-0.5">
          {running ? (
            <Loader2 className="w-6 h-6 animate-spin text-[#67CE9A]" />
          ) : view.mode === 'done' ? (
            <CheckCircle2 className="w-6 h-6 text-[#67CE9A]" />
          ) : (
            <XCircle className="w-6 h-6 text-[#FF8A8E]" />
          )}
        </div>
        <div className="flex-1 min-w-[220px]">
          <div className="text-base font-bold text-white">{jobHeadline(job)}</div>
          <div className="text-sm text-[#E4E4E7] mt-0.5">
            {job.title}
            {job.modelId ? <span className="text-[#A1A1AA]"> · {job.modelId}</span> : null}
          </div>
          {job.promptSummary && (
            <div className="text-xs text-[#A1A1AA] mt-0.5 line-clamp-2">{job.promptSummary}</div>
          )}
          <div className="text-sm font-medium text-[#CFF5DF] mt-2">{view.stageLabel}</div>
          <div
            className="mt-2 h-3.5 rounded-full bg-white/[0.08] overflow-hidden"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={view.percent ?? undefined}
            aria-label={view.stageLabel}
          >
            {view.mode === 'determinate' || view.mode === 'done' ? (
              <div
                className="h-full rounded-full bg-[#30A46C] transition-all duration-500"
                style={{ width: `${view.percent ?? 0}%` }}
              />
            ) : running ? (
              <div className="h-full w-1/3 rounded-full bg-[#30A46C] animate-[genSlide_1.4s_ease-in-out_infinite]" />
            ) : null}
          </div>
          <style>{'@keyframes genSlide{0%{transform:translateX(-110%)}100%{transform:translateX(320%)}}'}</style>
          <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-[#A1A1AA] tabular-nums">
            {view.percent !== null && <span className="text-white font-semibold">{view.percent}%</span>}
            <span>Elapsed {formatElapsed(view.elapsedSec)}</span>
            {running && view.etaSec !== null && view.etaSec > 0 && (
              <span>About {formatElapsed(view.etaSec)} left (estimate from engine average)</span>
            )}
          </div>
          {view.honestNote && <div className="text-[11px] text-[#8B8B93] mt-1">{view.honestNote}</div>}
          {job.message && running && <div className="text-[11px] text-[#8B8B93] mt-0.5">{job.message}</div>}
        </div>
        <div className="flex flex-col gap-2 shrink-0">
          {running && onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="px-4 py-2 rounded-xl text-sm font-bold bg-[#E5484D] text-white hover:bg-[#D63A3F]"
            >
              Cancel — I changed my mind
            </button>
          )}
          {view.mode === 'done' && onPlayResult && (
            <button
              type="button"
              onClick={onPlayResult}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-bold bg-[#30A46C] text-white hover:bg-[#278A5A]"
            >
              <Play className="w-4 h-4 fill-current" /> Play result
            </button>
          )}
          {!running && onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss generation panel"
              className="inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-lg text-xs bg-white/[0.07] border border-white/15 text-[#D4D4D8]"
            >
              <X className="w-3.5 h-3.5" /> Dismiss
            </button>
          )}
        </div>
      </div>
    </section>
  );
};
