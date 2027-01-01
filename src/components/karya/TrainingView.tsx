import { useState } from 'react';
import {
  CheckCircle2,
  Circle,
  Download,
  Pause,
  Play,
  RotateCcw,
} from 'lucide-react';
import {
  Checkpoint,
  DatasetSample,
  LanguageMode,
  MusicHyperparams,
  Project,
  SpokenHyperparams,
} from './types';
import { downloadTextFile, formatDuration } from './util';
import { computeReadiness } from './util';
import { t } from './i18n';
import { LossAccuracyChart, ProgressRing } from './Charts';

interface TrainingViewProps {
  project: Project;
  language: LanguageMode;
  onStart: () => void;
  onPause: () => void;
  onReset: () => void;
  onSetSpeed: (speed: 1 | 3 | 10) => void;
  onUpdateSpokenParams: (params: SpokenHyperparams) => void;
  onUpdateMusicParams: (params: MusicHyperparams) => void;
  onSelectCheckpoint: (checkpointId: string) => void;
  onUpdateSampleEval: (sample: DatasetSample) => void;
}

export function TrainingView({
  project,
  language,
  onStart,
  onPause,
  onReset,
  onSetSpeed,
  onUpdateSpokenParams,
  onUpdateMusicParams,
  onSelectCheckpoint,
  onUpdateSampleEval,
}: TrainingViewProps) {
  const copy = t(language);
  const isSpoken = project.track === 'spoken';
  const accentColor = isSpoken ? '#F4F4F5' : '#B4B8C0';
  const readiness = computeReadiness(project);
  const [chartTab, setChartTab] = useState<'loss' | 'accuracy'>('loss');
  const tr = project.training;

  const valSamples = project.samples.filter((s) => s.split === 'val' || s.split === 'test');

  const exportCheckpoint = (cp: Checkpoint) => {
    downloadTextFile(
      `${project.id}-${cp.label}.json`,
      JSON.stringify(
        {
          project: project.name,
          track: project.track,
          checkpoint: cp,
          hyperparameters: isSpoken ? project.spokenParams : project.musicParams,
          datasetSummary: {
            totalSamples: project.samples.length,
            verifiedSamples: readiness.verifiedCount,
            totalDurationSec: readiness.totalDurationSec,
          },
        },
        null,
        2
      ),
      'application/json'
    );
  };

  return (
    <div className="space-y-6">
      {/* Header & Training Progress Banner */}
      <div className="rounded-xl border border-white/[0.08] bg-[#0D0D0F] p-6 lg:p-7 flex flex-col xl:flex-row xl:items-center justify-between gap-6">
        <div className="flex flex-col sm:flex-row sm:items-center gap-6">
          <ProgressRing
            value={tr.progressPct}
            size={124}
            strokeWidth={8}
            accentColor={accentColor}
            label={copy.stages[tr.stage]}
          />
          <div className="space-y-2">
            <div className="text-xs text-[#8E96A4] flex items-center gap-2">
              <span style={{ color: accentColor }} className="font-medium">
                {isSpoken ? copy.spokenTrack : copy.musicTrack}
              </span>
              <span aria-hidden="true">·</span>
              <span className="capitalize">{tr.status}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono-num">
                Epoch {tr.currentEpoch}/{tr.totalEpochs}
              </span>
            </div>
            <h1 className="font-display text-2xl font-semibold tracking-tight text-[#F1F2F4]">
              {tr.progressPct}% Training Complete
            </h1>
            <div className="flex flex-wrap items-center gap-4 text-[13px] text-[#A1A8B6] font-mono-num">
              <span>Train loss {tr.trainLoss.toFixed(3)}</span>
              <span>Val loss {tr.valLoss.toFixed(3)}</span>
              <span>
                {isSpoken ? 'Accuracy' : 'Style Fidelity'} {tr.accuracy.toFixed(1)}%
              </span>
              <span>ETA {formatDuration(tr.etaSec)}</span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <div className="flex items-center gap-1 p-1 rounded-lg bg-[#050506] border border-white/[0.08]">
            {([1, 3, 10] as const).map((spd) => (
              <button
                key={spd}
                onClick={() => onSetSpeed(spd)}
                className={`px-2.5 py-1 rounded text-xs font-mono-num cursor-pointer ${
                  tr.speedMultiplier === spd ? 'bg-white/[0.12] text-[#F1F2F4]' : 'text-[#8E96A4]'
                }`}
              >
                {spd}x
              </button>
            ))}
          </div>

          {tr.status === 'running' ? (
            <button
              onClick={onPause}
              className="h-10 px-5 rounded-lg text-[13px] font-medium bg-white/[0.1] text-[#F1F2F4] hover:bg-white/[0.15] inline-flex items-center gap-2 cursor-pointer"
            >
              <Pause className="w-4 h-4 fill-current" />
              <span>{copy.pauseTraining}</span>
            </button>
          ) : (
            <button
              onClick={onStart}
              disabled={tr.progressPct >= 100}
              className="h-10 px-5 rounded-lg text-[13px] font-medium text-[#050506] inline-flex items-center gap-2 cursor-pointer disabled:opacity-45"
              style={{ backgroundColor: accentColor }}
            >
              <Play className="w-4 h-4 fill-current" />
              <span>{tr.progressPct > 0 && tr.progressPct < 100 ? copy.resumeTraining : copy.startTraining}</span>
            </button>
          )}

          <button
            onClick={onReset}
            className="h-10 px-3.5 rounded-lg text-[13px] border border-white/[0.12] text-[#C8CDD8] hover:bg-white/[0.06] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset</span>
          </button>
        </div>
      </div>

      {/* Main Split: Charts + Readiness Audit */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <div className="xl:col-span-8 rounded-xl border border-white/[0.08] bg-[#0D0D0F] p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-display text-[16px] font-semibold text-[#F1F2F4]">
              Live Training Metrics
            </h2>
            <div className="flex items-center gap-1 p-1 rounded-lg bg-[#050506] border border-white/[0.08]">
              <button
                onClick={() => setChartTab('loss')}
                className={`px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer ${
                  chartTab === 'loss' ? 'bg-white/[0.1] text-[#F1F2F4]' : 'text-[#8E96A4]'
                }`}
              >
                Loss Curve
              </button>
              <button
                onClick={() => setChartTab('accuracy')}
                className={`px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer ${
                  chartTab === 'accuracy' ? 'bg-white/[0.1] text-[#F1F2F4]' : 'text-[#8E96A4]'
                }`}
              >
                {isSpoken ? 'Accuracy %' : 'Style Fidelity %'}
              </button>
            </div>
          </div>

          <LossAccuracyChart
            history={tr.history}
            mode={chartTab}
            accentColor={accentColor}
            height={255}
          />

          {/* Split Distribution Bar */}
          <div className="pt-4 border-t border-white/[0.07]">
            <div className="flex items-center justify-between text-xs text-[#8E96A4] mb-2">
              <span>Dataset Split Coverage</span>
              <span className="font-mono-num">
                Train {readiness.trainCount} · Val {readiness.valCount} · Test {readiness.testCount}
              </span>
            </div>
            <div className="h-2 rounded-full overflow-hidden flex bg-white/[0.06]">
              {readiness.verifiedCount > 0 ? (
                <>
                  <div
                    style={{
                      width: `${(readiness.trainCount / readiness.verifiedCount) * 100}%`,
                      backgroundColor: accentColor,
                    }}
                  />
                  <div
                    style={{
                      width: `${(readiness.valCount / readiness.verifiedCount) * 100}%`,
                      backgroundColor: `${accentColor}77`,
                    }}
                  />
                  <div
                    style={{
                      width: `${(readiness.testCount / readiness.verifiedCount) * 100}%`,
                      backgroundColor: 'rgba(255,255,255,0.28)',
                    }}
                  />
                </>
              ) : null}
            </div>
          </div>
        </div>

        {/* Dataset Readiness Audit */}
        <div className="xl:col-span-4 rounded-xl border border-white/[0.08] bg-[#0D0D0F] p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-[16px] font-semibold text-[#F1F2F4]">
              Dataset Readiness
            </h2>
            <span className="font-mono-num text-sm font-semibold" style={{ color: accentColor }}>
              {readiness.scorePct}%
            </span>
          </div>

          <div className="space-y-3.5">
            {readiness.items.map((item) => (
              <div key={item.id} className="flex items-start gap-3">
                {item.passed ? (
                  <CheckCircle2 className="w-4 h-4 text-[#E4E4E7] shrink-0 mt-0.5" />
                ) : (
                  <Circle className="w-4 h-4 text-[#5F6674] shrink-0 mt-0.5" />
                )}
                <div className="min-w-0">
                  <div className="text-[13px] text-[#F1F2F4]">{item.label}</div>
                  <div className="text-[11.5px] font-mono-num text-[#707785]">{item.detail}</div>
                </div>
              </div>
            ))}
          </div>

          <div className="pt-4 border-t border-white/[0.07]">
            <div className="text-xs text-[#8E96A4] mb-2">Recent Run Activity</div>
            <div className="space-y-1.5 max-h-[120px] overflow-y-auto text-[11.5px] font-mono-num text-[#8E96A4]">
              {tr.logMessages.slice(0, 5).map((log) => (
                <div key={log.id} className="truncate">
                  <span className="text-[#5F6674] me-2">{log.timestamp}</span>
                  <span>{log.text}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Hyperparameters (Track-Specific) */}
      <div className="rounded-xl border border-white/[0.08] bg-[#0D0D0F] p-6 space-y-5">
        <div>
          <h2 className="font-display text-[16px] font-semibold text-[#F1F2F4]">
            {isSpoken ? 'Spoken Language Hyperparameters' : 'Music Style Hyperparameters'}
          </h2>
          <p className="text-[12.5px] text-[#8E96A4] mt-0.5">
            Changes apply immediately to this project&apos;s isolated training pipeline.
          </p>
        </div>

        {isSpoken && project.spokenParams ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
            <div>
              <label className="block text-xs text-[#8E96A4] mb-1.5">Epochs</label>
              <input
                type="number"
                min={5}
                max={100}
                value={project.spokenParams.epochs}
                onChange={(e) =>
                  onUpdateSpokenParams({ ...project.spokenParams!, epochs: Math.max(5, Number(e.target.value)) })
                }
                className="w-full h-9 px-3 rounded-lg bg-[#050506] border border-white/[0.1] font-mono-num text-sm text-[#F1F2F4]"
              />
            </div>
            <div>
              <label className="block text-xs text-[#8E96A4] mb-1.5">Batch size</label>
              <select
                value={project.spokenParams.batchSize}
                onChange={(e) =>
                  onUpdateSpokenParams({ ...project.spokenParams!, batchSize: Number(e.target.value) })
                }
                className="w-full h-9 px-3 rounded-lg bg-[#050506] border border-white/[0.1] font-mono-num text-sm text-[#F1F2F4]"
              >
                <option value={8}>8</option>
                <option value={16}>16</option>
                <option value={32}>32</option>
                <option value={64}>64</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-[#8E96A4] mb-1.5">Learning rate</label>
              <input
                type="number"
                step={0.00005}
                min={0.00001}
                max={0.01}
                value={project.spokenParams.learningRate}
                onChange={(e) =>
                  onUpdateSpokenParams({ ...project.spokenParams!, learningRate: Number(e.target.value) })
                }
                className="w-full h-9 px-3 rounded-lg bg-[#050506] border border-white/[0.1] font-mono-num text-sm text-[#F1F2F4]"
              />
            </div>
            <div>
              <label className="block text-xs text-[#8E96A4] mb-1.5">Dialect focus</label>
              <input
                type="text"
                value={project.spokenParams.languageTarget}
                onChange={(e) =>
                  onUpdateSpokenParams({ ...project.spokenParams!, languageTarget: e.target.value })
                }
                className="w-full h-9 px-3 rounded-lg bg-[#050506] border border-white/[0.1] text-sm text-[#F1F2F4]"
              />
            </div>
            <div className="md:col-span-2">
              <div className="flex justify-between text-xs mb-2">
                <span className="text-[#8E96A4]">Colloquial phrasing emphasis</span>
                <span className="font-mono-num text-[#F1F2F4]">{project.spokenParams.colloquialFocus}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={project.spokenParams.colloquialFocus}
                onChange={(e) =>
                  onUpdateSpokenParams({ ...project.spokenParams!, colloquialFocus: Number(e.target.value) })
                }
                className="studio-range w-full"
                style={{ ['--range-accent' as string]: accentColor }}
              />
            </div>
            <div className="md:col-span-2">
              <div className="flex justify-between text-xs mb-2">
                <span className="text-[#8E96A4]">Prosody & cadence weight</span>
                <span className="font-mono-num text-[#F1F2F4]">{project.spokenParams.prosodyWeight.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min={0.5}
                max={2}
                step={0.05}
                value={project.spokenParams.prosodyWeight}
                onChange={(e) =>
                  onUpdateSpokenParams({ ...project.spokenParams!, prosodyWeight: Number(e.target.value) })
                }
                className="studio-range w-full"
                style={{ ['--range-accent' as string]: accentColor }}
              />
            </div>
          </div>
        ) : !isSpoken && project.musicParams ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
            <div>
              <label className="block text-xs text-[#8E96A4] mb-1.5">Epochs</label>
              <input
                type="number"
                min={5}
                max={100}
                value={project.musicParams.epochs}
                onChange={(e) =>
                  onUpdateMusicParams({ ...project.musicParams!, epochs: Math.max(5, Number(e.target.value)) })
                }
                className="w-full h-9 px-3 rounded-lg bg-[#050506] border border-white/[0.1] font-mono-num text-sm text-[#F1F2F4]"
              />
            </div>
            <div>
              <label className="block text-xs text-[#8E96A4] mb-1.5">Batch size</label>
              <select
                value={project.musicParams.batchSize}
                onChange={(e) =>
                  onUpdateMusicParams({ ...project.musicParams!, batchSize: Number(e.target.value) })
                }
                className="w-full h-9 px-3 rounded-lg bg-[#050506] border border-white/[0.1] font-mono-num text-sm text-[#F1F2F4]"
              >
                <option value={4}>4</option>
                <option value={8}>8</option>
                <option value={16}>16</option>
                <option value={32}>32</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-[#8E96A4] mb-1.5">Segment window (sec)</label>
              <input
                type="number"
                min={4}
                max={30}
                value={project.musicParams.segmentWindowSec}
                onChange={(e) =>
                  onUpdateMusicParams({ ...project.musicParams!, segmentWindowSec: Number(e.target.value) })
                }
                className="w-full h-9 px-3 rounded-lg bg-[#050506] border border-white/[0.1] font-mono-num text-sm text-[#F1F2F4]"
              />
            </div>
            <div className="flex flex-col justify-end gap-2 text-xs text-[#C8CDD8]">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={project.musicParams.tempoConditioning}
                  onChange={(e) =>
                    onUpdateMusicParams({ ...project.musicParams!, tempoConditioning: e.target.checked })
                  }
                  className="accent-[#B4B8C0]"
                />
                <span>BPM tempo conditioning</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={project.musicParams.keyConditioning}
                  onChange={(e) =>
                    onUpdateMusicParams({ ...project.musicParams!, keyConditioning: e.target.checked })
                  }
                  className="accent-[#B4B8C0]"
                />
                <span>Musical key conditioning</span>
              </label>
            </div>
            <div className="md:col-span-2">
              <div className="flex justify-between text-xs mb-2">
                <span className="text-[#8E96A4]">Stem isolation weight</span>
                <span className="font-mono-num text-[#F1F2F4]">{project.musicParams.stemIsolationWeight.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min={0.5}
                max={2}
                step={0.05}
                value={project.musicParams.stemIsolationWeight}
                onChange={(e) =>
                  onUpdateMusicParams({ ...project.musicParams!, stemIsolationWeight: Number(e.target.value) })
                }
                className="studio-range w-full"
                style={{ ['--range-accent' as string]: accentColor }}
              />
            </div>
            <div className="md:col-span-2">
              <div className="flex justify-between text-xs mb-2">
                <span className="text-[#8E96A4]">Spectral loss balance</span>
                <span className="font-mono-num text-[#F1F2F4]">{project.musicParams.spectralBalance}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={project.musicParams.spectralBalance}
                onChange={(e) =>
                  onUpdateMusicParams({ ...project.musicParams!, spectralBalance: Number(e.target.value) })
                }
                className="studio-range w-full"
                style={{ ['--range-accent' as string]: accentColor }}
              />
            </div>
          </div>
        ) : null}
      </div>

      {/* Checkpoints + Validation Review */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <div className="xl:col-span-7 rounded-xl border border-white/[0.08] bg-[#0D0D0F] overflow-x-auto">
          <div className="px-6 py-4 border-b border-white/[0.07]">
            <h2 className="font-display text-[15px] font-semibold text-[#F1F2F4]">
              Saved Checkpoints
            </h2>
          </div>
          {tr.checkpoints.length === 0 ? (
            <div className="py-10 px-6 text-center text-sm text-[#707785]">
              Checkpoints are saved automatically at 35%, 70%, and 100% progress.
            </div>
          ) : (
            <table className="w-full text-start border-collapse min-w-[520px]">
              <thead>
                <tr className="border-b border-white/[0.07] text-[12px] text-[#707785]">
                  <th className="py-2.5 px-5 text-start font-medium">Checkpoint</th>
                  <th className="py-2.5 px-3 text-end font-medium">Epoch</th>
                  <th className="py-2.5 px-3 text-end font-medium">Val Loss</th>
                  <th className="py-2.5 px-3 text-end font-medium">Score</th>
                  <th className="py-2.5 px-5 text-end font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06] text-[13px]">
                {tr.checkpoints.map((cp) => (
                  <tr key={cp.id}>
                    <td className="py-3 px-5">
                      <span className="font-mono-num text-[#F1F2F4] font-medium">{cp.label}</span>
                      {cp.isActive ? (
                        <span className="ms-2 text-[11px]" style={{ color: accentColor }}>Active</span>
                      ) : null}
                    </td>
                    <td className="py-3 px-3 text-end font-mono-num text-[#A1A8B6]">{cp.epoch}</td>
                    <td className="py-3 px-3 text-end font-mono-num text-[#A1A8B6]">{cp.valLoss.toFixed(3)}</td>
                    <td className="py-3 px-3 text-end font-mono-num text-[#F1F2F4]">{cp.accuracy.toFixed(1)}%</td>
                    <td className="py-3 px-5 text-end whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        {!cp.isActive && (
                          <button
                            onClick={() => onSelectCheckpoint(cp.id)}
                            className="text-xs text-[#A1A8B6] hover:text-white cursor-pointer"
                          >
                            Use
                          </button>
                        )}
                        <button
                          onClick={() => exportCheckpoint(cp)}
                          className="text-xs text-[#DCE0E8] hover:text-white inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>JSON</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {/* Held-out Validation QA */}
        <div className="xl:col-span-5 rounded-xl border border-white/[0.08] bg-[#0D0D0F] overflow-hidden">
          <div className="px-6 py-4 border-b border-white/[0.07]">
            <h2 className="font-display text-[15px] font-semibold text-[#F1F2F4]">
              Validation Set QA
            </h2>
          </div>
          <div className="divide-y divide-white/[0.06]">
            {valSamples.length === 0 ? (
              <div className="py-10 px-6 text-center text-sm text-[#707785]">
                Assign samples to the Val or Test split in Dataset Library to score them here.
              </div>
            ) : (
              valSamples.slice(0, 4).map((sample) => (
                <div key={sample.id} className="p-5 space-y-2.5">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[13px] font-medium text-[#F1F2F4] truncate">{sample.title}</span>
                    <select
                      value={sample.evalScore ?? 0}
                      onChange={(e) =>
                        onUpdateSampleEval({ ...sample, evalScore: Number(e.target.value) })
                      }
                      className="h-7 px-2 rounded bg-[#050506] border border-white/[0.1] font-mono-num text-xs text-[#DCE0E8]"
                    >
                      <option value={0}>Unscored</option>
                      <option value={1}>1 / 5</option>
                      <option value={2}>2 / 5</option>
                      <option value={3}>3 / 5</option>
                      <option value={4}>4 / 5</option>
                      <option value={5}>5 / 5</option>
                    </select>
                  </div>
                  <input
                    type="text"
                    value={sample.evalNotes ?? ''}
                    onChange={(e) => onUpdateSampleEval({ ...sample, evalNotes: e.target.value })}
                    placeholder={isSpoken ? 'Notes on pronunciation or natural flow...' : 'Notes on genre fidelity or rhythm...'}
                    className="w-full h-8 px-2.5 rounded bg-[#050506] border border-white/[0.08] text-xs text-[#C8CDD8] placeholder:text-[#5F6674]"
                  />
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
