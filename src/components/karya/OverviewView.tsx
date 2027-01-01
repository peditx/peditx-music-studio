import {
  ArrowRight,
  AudioLines,
  Link2,
  Mic,
  Music2,
  Play,
  Scissors,
  SlidersHorizontal,
} from 'lucide-react';
import {
  DatasetSample,
  LanguageMode,
  Project,
  TrackType,
  ViewKey,
} from './types';

import { formatDuration } from './util';
import { computeReadiness } from './util';
import { t } from './i18n';
import { LossAccuracyChart, ProgressRing } from './Charts';

interface OverviewViewProps {
  project: Project;
  allProjects: Project[];
  language: LanguageMode;
  onNavigate: (view: ViewKey) => void;
  onSwitchTrack: (track: TrackType) => void;
  onPlaySample: (sample: DatasetSample) => void;
}

export function OverviewView({
  project,
  allProjects,
  language,
  onNavigate,
  onSwitchTrack,
  onPlaySample,
}: OverviewViewProps) {
  const copy = t(language);
  const isSpoken = project.track === 'spoken';
  const accentColor = isSpoken ? '#F4F4F5' : '#B4B8C0';
  const readiness = computeReadiness(project);

  const spokenProjects = allProjects.filter((p) => p.track === 'spoken');
  const musicProjects = allProjects.filter((p) => p.track === 'music');
  const spokenAvg = Math.round(
    spokenProjects.reduce((a, p) => a + p.training.progressPct, 0) / Math.max(1, spokenProjects.length)
  );
  const musicAvg = Math.round(
    musicProjects.reduce((a, p) => a + p.training.progressPct, 0) / Math.max(1, musicProjects.length)
  );
  const spokenSampleCount = spokenProjects.reduce((a, p) => a + p.samples.length, 0);
  const musicSampleCount = musicProjects.reduce((a, p) => a + p.samples.length, 0);

  const stages: { key: Project['training']['stage']; pctMin: number }[] = [
    { key: 'collection', pctMin: 0 },
    { key: 'preprocessing', pctMin: 12 },
    { key: 'training', pctMin: 28 },
    { key: 'validation', pctMin: 82 },
    { key: 'export', pctMin: 100 },
  ];

  const videoExtractedCount = project.samples.filter((s) => s.origin === 'video_extracted').length;

  return (
    <div className="space-y-8">
      {/* Studio Hero Banner */}
      <section className="relative rounded-xl border border-white/[0.08] overflow-hidden min-h-[236px] flex items-stretch bg-[#0D0D0F]">
        <div aria-hidden="true" className="absolute inset-0 opacity-60" style={{background: isSpoken ? "radial-gradient(ellipse 70% 90% at 85% 20%, rgba(244,244,245,0.20), transparent 60%), repeating-linear-gradient(90deg, rgba(255,255,255,0.05) 0 2px, transparent 2px 26px), linear-gradient(135deg,#141417,#08080A)" : "radial-gradient(ellipse 70% 90% at 85% 20%, rgba(180,184,192,0.22), transparent 60%), repeating-linear-gradient(0deg, rgba(255,255,255,0.05) 0 2px, transparent 2px 22px), linear-gradient(135deg,#141417,#08080A)"}} />
        <div className="absolute inset-0 bg-gradient-to-r from-[#08080A] via-[#08080A]/90 to-[#08080A]/35" />

        <div className="relative z-10 w-full p-7 lg:p-8 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="max-w-2xl space-y-3">
            <div className="text-[12.5px] text-[#A1A8B6] flex items-center gap-2">
              <span style={{ color: accentColor }} className="font-medium">
                {isSpoken ? copy.spokenTrack : copy.musicTrack}
              </span>
              <span aria-hidden="true">·</span>
              <span>{project.targetLabel}</span>
              <span aria-hidden="true">·</span>
              <span className="capitalize">{project.training.status}</span>
            </div>

            <h1 className="font-display text-[clamp(1.65rem,2.6vw,2.35rem)] font-semibold tracking-tight text-[#F1F2F4] leading-[1.15] text-balance">
              {project.name}
            </h1>

            <p className="text-[14.5px] text-[#A9B0BE] leading-relaxed max-w-[60ch]">
              {project.description}
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                onClick={() => onNavigate('record')}
                className="px-4 py-2 rounded-lg text-[13px] font-medium flex items-center gap-2 text-[#050506] transition-opacity hover:opacity-90 whitespace-nowrap cursor-pointer"
                style={{ backgroundColor: accentColor }}
              >
                {isSpoken ? <Scissors className="w-3.5 h-3.5" /> : <SlidersHorizontal className="w-3.5 h-3.5" />}
                <span>
                  {isSpoken
                    ? language === 'fa'
                      ? 'جداسازی صدا از ویدیو و ضبط'
                      : 'Extract Video Voice & Record'
                    : language === 'fa'
                      ? 'تشخیص سبک موزیک و استم'
                      : 'Analyze Style & Stems'}
                </span>
              </button>

              <button
                onClick={() => onNavigate('sources')}
                className="px-4 py-2 rounded-lg text-[13px] font-medium border border-white/[0.14] text-[#E6E8EC] hover:bg-white/[0.06] flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
              >
                <Link2 className="w-3.5 h-3.5" />
                <span>{copy.addLink}</span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-6 shrink-0 bg-[#050506]/70 backdrop-blur-sm border border-white/[0.08] rounded-xl px-6 py-5">
            <ProgressRing
              value={project.training.progressPct}
              accentColor={accentColor}
              size={108}
              strokeWidth={7}
              label={language === 'fa' ? 'پیشرفت' : 'Trained'}
            />
            <div className="space-y-1.5 min-w-[132px]">
              <div className="text-[12px] text-[#8E96A4]">{copy.stages[project.training.stage]}</div>
              <div className="font-mono-num text-[14px] text-[#F1F2F4] font-medium">
                Epoch {project.training.currentEpoch} / {project.training.totalEpochs}
              </div>
              <div className="font-mono-num text-[12px] text-[#8E96A4]">
                ETA {formatDuration(project.training.etaSec)}
              </div>
              <button
                onClick={() => onNavigate('training')}
                className="pt-1 text-[12.5px] font-medium inline-flex items-center gap-1 hover:underline cursor-pointer"
                style={{ color: accentColor }}
              >
                <span>{language === 'fa' ? 'مدیریت آموزش' : 'Open pipeline'}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 4-Column Flat KPI Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 border-y border-white/[0.08] divide-y lg:divide-y-0 lg:divide-x divide-white/[0.08]">
        <div className="py-5 px-4 lg:ps-0">
          <div className="text-[12px] text-[#8E96A4] mb-1.5">{copy.trainingProgress}</div>
          <div className="font-mono-num text-2xl font-semibold text-[#F1F2F4]">
            {project.training.progressPct}%
          </div>
          <div className="text-[12px] text-[#707785] mt-1">
            Readiness {readiness.scorePct}%
          </div>
        </div>

        <div className="py-5 px-4 lg:px-6">
          <div className="text-[12px] text-[#8E96A4] mb-1.5">{copy.verifiedSamples}</div>
          <div className="font-mono-num text-2xl font-semibold text-[#F1F2F4]">
            {readiness.verifiedCount}
            <span className="text-sm font-normal text-[#707785]"> / {project.samples.length}</span>
          </div>
          <div className="text-[12px] text-[#707785] mt-1">
            {isSpoken ? `${videoExtractedCount} from video` : `${formatDuration(readiness.totalDurationSec)} audio`}
          </div>
        </div>

        <div className="py-5 px-4 lg:px-6">
          <div className="text-[12px] text-[#8E96A4] mb-1.5">
            {isSpoken ? copy.validationAccuracy : copy.styleFidelity}
          </div>
          <div className="font-mono-num text-2xl font-semibold text-[#F1F2F4]">
            {project.training.accuracy.toFixed(1)}%
          </div>
          <div className="text-[12px] text-[#707785] mt-1">
            Best {project.training.bestAccuracy.toFixed(1)}%
          </div>
        </div>

        <div className="py-5 px-4 lg:px-6 lg:pe-0">
          <div className="text-[12px] text-[#8E96A4] mb-1.5">{copy.currentLoss}</div>
          <div className="font-mono-num text-2xl font-semibold text-[#F1F2F4]">
            {project.training.valLoss.toFixed(3)}
          </div>
          <div className="text-[12px] text-[#707785] mt-1">
            Train {project.training.trainLoss.toFixed(3)}
          </div>
        </div>
      </section>

      {/* Main Split: Training Chart + Stage & Separation Summary */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
        <div className="xl:col-span-8 rounded-xl border border-white/[0.08] bg-[#0D0D0F] p-6">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="font-display text-[16px] font-semibold text-[#F1F2F4]">
                {language === 'fa' ? 'نمودار همگرایی و خطای آموزش' : 'Training & Validation Curve'}
              </h2>
              <p className="text-[12.5px] text-[#8E96A4] mt-0.5">
                {project.spokenParams?.baseModel ?? project.musicParams?.baseModel}
              </p>
            </div>
            <button
              onClick={() => onNavigate('training')}
              className="text-[12.5px] text-[#A1A8B6] hover:text-white transition-colors whitespace-nowrap cursor-pointer"
            >
              {copy.viewAll}
            </button>
          </div>

          <LossAccuracyChart
            history={project.training.history}
            mode="loss"
            accentColor={accentColor}
            height={235}
          />
        </div>

        <div className="xl:col-span-4 rounded-xl border border-white/[0.08] bg-[#0D0D0F] p-6 flex flex-col justify-between gap-6">
          <div>
            <h2 className="font-display text-[16px] font-semibold text-[#F1F2F4] mb-4">
              {language === 'fa' ? 'مراحل خط لوله آموزش' : 'Pipeline Stages'}
            </h2>
            <div className="space-y-3.5">
              {stages.map((st, idx) => {
                const done = project.training.progressPct >= (stages[idx + 1]?.pctMin ?? 100);
                const active = project.training.stage === st.key;
                return (
                  <div key={st.key} className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className="font-mono-num text-[11px] w-5 text-[#707785]"
                        style={active || done ? { color: accentColor } : undefined}
                      >
                        0{idx + 1}
                      </span>
                      <span
                        className={`text-[13px] truncate ${
                          active
                            ? 'text-[#F1F2F4] font-medium'
                            : done
                              ? 'text-[#B5BBC8]'
                              : 'text-[#707785]'
                        }`}
                      >
                        {copy.stages[st.key]}
                      </span>
                    </div>
                    <span className="text-[11.5px] text-[#8E96A4] shrink-0">
                      {done ? 'Done' : active ? `${project.training.progressPct}%` : 'Pending'}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="pt-4 border-t border-white/[0.07]">
            <div className="text-[12px] text-[#8E96A4] mb-2">
              {isSpoken
                ? 'Active Voice Isolation Defaults'
                : 'Active Style Recognition Scope'}
            </div>
            <div className="text-[13px] text-[#DCE0E8] space-y-1">
              {isSpoken ? (
                <>
                  <div>Video-to-voice separation ready</div>
                  <div className="text-[#8E96A4] text-[12px]">
                    Noise suppression · Music bed removal · Speaker tags
                  </div>
                </>
              ) : (
                <>
                  <div>Genre, BPM, key & 4-stem isolation ready</div>
                  <div className="text-[#8E96A4] text-[12px]">
                    Vocals · Drums · Bass · Melody / Synth stems
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Dual Category Side-by-Side Comparison */}
      <section className="rounded-xl border border-white/[0.08] bg-[#0D0D0F] p-6">
        <div className="flex items-center justify-between mb-5">
          <h2 className="font-display text-[16px] font-semibold text-[#F1F2F4]">
            {copy.trackComparison}
          </h2>
          <span className="text-[12px] text-[#707785]">
            {language === 'fa'
              ? 'دیتاست، تنظیمات و درصد آموزش کاملاً جداگانه'
              : 'Isolated datasets, pipelines & checkpoints'}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <button
            onClick={() => onSwitchTrack('spoken')}
            className={`text-start p-5 rounded-lg border transition-colors cursor-pointer ${
              activeCompare(project.track, 'spoken')
            }`}
          >
            <div className="flex items-center justify-between mb-3">
              <span className="inline-flex items-center gap-2 text-[14px] font-medium text-[#F1F2F4]">
                <AudioLines className="w-4 h-4 text-[#F4F4F5]" />
                <span>{copy.spokenTrack}</span>
              </span>
              <span className="font-mono-num text-[14px] font-semibold text-[#F4F4F5]">
                {spokenAvg}%
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-white/[0.08] overflow-hidden mb-3">
              <div className="h-full bg-[#F4F4F5] rounded-full" style={{ width: `${spokenAvg}%` }} />
            </div>
            <div className="text-[12px] text-[#8E96A4] flex items-center gap-2">
              <span>{spokenProjects.length} projects</span>
              <span aria-hidden="true">·</span>
              <span>{spokenSampleCount} samples</span>
              <span aria-hidden="true">·</span>
              <span>Video → Voice isolation</span>
            </div>
          </button>

          <button
            onClick={() => onSwitchTrack('music')}
            className={`text-start p-5 rounded-lg border transition-colors cursor-pointer ${
              activeCompare(project.track, 'music')
            }`}
          >
            <div className="flex items-center justify-between mb-3">
              <span className="inline-flex items-center gap-2 text-[14px] font-medium text-[#F1F2F4]">
                <Music2 className="w-4 h-4 text-[#B4B8C0]" />
                <span>{copy.musicTrack}</span>
              </span>
              <span className="font-mono-num text-[14px] font-semibold text-[#B4B8C0]">
                {musicAvg}%
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-white/[0.08] overflow-hidden mb-3">
              <div className="h-full bg-[#B4B8C0] rounded-full" style={{ width: `${musicAvg}%` }} />
            </div>
            <div className="text-[12px] text-[#8E96A4] flex items-center gap-2">
              <span>{musicProjects.length} projects</span>
              <span aria-hidden="true">·</span>
              <span>{musicSampleCount} samples</span>
              <span aria-hidden="true">·</span>
              <span>Genre & 4-stem analysis</span>
            </div>
          </button>
        </div>
      </section>

      {/* Recent Samples & Sources */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <div className="xl:col-span-7 rounded-xl border border-white/[0.08] bg-[#0D0D0F] overflow-hidden">
          <div className="px-6 py-4 border-b border-white/[0.07] flex items-center justify-between">
            <h2 className="font-display text-[15px] font-semibold text-[#F1F2F4]">
              {copy.recentSamples}
            </h2>
            <button
              onClick={() => onNavigate('dataset')}
              className="text-[12.5px] text-[#A1A8B6] hover:text-white cursor-pointer"
            >
              {copy.viewAll}
            </button>
          </div>
          <div className="divide-y divide-white/[0.06]">
            {project.samples.slice(0, 5).map((sample) => (
              <div
                key={sample.id}
                className="px-6 py-3.5 flex items-center justify-between gap-4 hover:bg-white/[0.02] transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <button
                    onClick={() => onPlaySample(sample)}
                    className="h-8 w-8 rounded-full border border-white/[0.12] flex items-center justify-center text-[#DCE0E8] hover:border-white/[0.3] shrink-0 cursor-pointer"
                    aria-label={`Play ${sample.title}`}
                  >
                    <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                  </button>
                  <div className="min-w-0">
                    <div className="text-[13.5px] font-medium text-[#F1F2F4] truncate">
                      {sample.title}
                    </div>
                    <div className="text-[12px] text-[#8E96A4] truncate">
                      <span className="capitalize">{sample.origin.replace('_', ' ')}</span>
                      <span className="mx-1.5" aria-hidden="true">·</span>
                      <span className="capitalize">{sample.split}</span>
                      <span className="mx-1.5" aria-hidden="true">·</span>
                      <span>
                        {isSpoken
                          ? sample.spokenMeta?.dialect ?? 'Speech'
                          : `${sample.musicMeta?.genre ?? 'Music'} · ${sample.musicMeta?.bpm ?? 0} BPM`}
                      </span>
                    </div>
                  </div>
                </div>
                <div className="font-mono-num text-[12px] text-[#9AA2B1] shrink-0">
                  {sample.durationSec > 0 ? formatDuration(sample.durationSec) : 'Text'}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="xl:col-span-5 rounded-xl border border-white/[0.08] bg-[#0D0D0F] overflow-hidden">
          <div className="px-6 py-4 border-b border-white/[0.07] flex items-center justify-between">
            <h2 className="font-display text-[15px] font-semibold text-[#F1F2F4]">
              {copy.recentSources}
            </h2>
            <button
              onClick={() => onNavigate('sources')}
              className="text-[12.5px] text-[#A1A8B6] hover:text-white cursor-pointer"
            >
              {copy.viewAll}
            </button>
          </div>
          <div className="divide-y divide-white/[0.06]">
            {project.sources.slice(0, 5).map((src) => (
              <div
                key={src.id}
                className="px-6 py-3.5 flex items-start justify-between gap-4 hover:bg-white/[0.02] transition-colors"
              >
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium text-[#F1F2F4] truncate">
                    {src.title}
                  </div>
                  <div className="text-[12px] text-[#8E96A4] truncate mt-0.5">
                    {copy.platforms[src.platform]}
                    <span className="mx-1.5" aria-hidden="true">·</span>
                    <span>{src.targetLabel}</span>
                    {src.durationSec > 0 ? (
                      <>
                        <span className="mx-1.5" aria-hidden="true">·</span>
                        <span className="font-mono-num">{src.clipStart}–{src.clipEnd}</span>
                      </>
                    ) : null}
                  </div>
                </div>
                <span className="text-[12px] text-[#A1A8B6] shrink-0">
                  {copy.sourceStatus[src.status]}
                </span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Quick shortcut footer row for mobile/compact screens */}
      <div className="flex items-center gap-3 text-[12px] text-[#707785] pt-1">
        <Mic className="w-3.5 h-3.5" />
        <span>{copy.localNotice}</span>
      </div>
    </div>
  );
}

function activeCompare(current: TrackType, target: TrackType): string {
  if (current === target) {
    return target === 'spoken'
      ? 'border-[#F4F4F5]/45 bg-[#F4F4F5]/[0.05]'
      : 'border-[#B4B8C0]/45 bg-[#B4B8C0]/[0.05]';
  }
  return 'border-white/[0.08] bg-white/[0.015] hover:border-white/[0.18]';
}
