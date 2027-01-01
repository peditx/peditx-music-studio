import { FormEvent, useMemo, useState } from 'react';
import {
  Download,
  Play,
  Plus,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import {
  DatasetSample,
  DatasetSplit,
  LanguageMode,
  Project,
  SampleOrigin,
  SampleStatus,
} from './types';
import { downloadTextFile, formatDuration, makeSeededWaveform } from './util';
import { buildCsvExport, buildJsonlManifest } from './util';
import { t } from './i18n';
import { WaveformVisualizer } from './WaveformVisualizer';

interface DatasetViewProps {
  project: Project;
  language: LanguageMode;
  searchQuery: string;
  onUpdateSample: (sample: DatasetSample) => void;
  onDeleteSample: (id: string) => void;
  onAddSample: (sample: DatasetSample) => void;
  onPlaySample: (sample: DatasetSample) => void;
}

export function DatasetView({
  project,
  language,
  searchQuery,
  onUpdateSample,
  onDeleteSample,
  onAddSample,
  onPlaySample,
}: DatasetViewProps) {
  const copy = t(language);
  const isSpoken = project.track === 'spoken';
  const accentColor = isSpoken ? '#F4F4F5' : '#B4B8C0';

  const [selectedId, setSelectedId] = useState<string | null>(project.samples[0]?.id ?? null);
  const [statusFilter, setStatusFilter] = useState<'all' | SampleStatus>('all');
  const [splitFilter, setSplitFilter] = useState<'all' | DatasetSplit>('all');
  const [originFilter, setOriginFilter] = useState<'all' | SampleOrigin>('all');
  const [pairModalOpen, setPairModalOpen] = useState(false);

  // Add Dialogue Pair modal state (Spoken)
  const [pairTitle, setPairTitle] = useState('');
  const [pairColloquial, setPairColloquial] = useState('');
  const [pairFormal, setPairFormal] = useState('');
  const [pairDialect, setPairDialect] = useState('Tehrani');

  const filteredSamples = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return project.samples.filter((s) => {
      if (statusFilter !== 'all' && s.status !== statusFilter) return false;
      if (splitFilter !== 'all' && s.split !== splitFilter) return false;
      if (originFilter !== 'all' && s.origin !== originFilter) return false;
      if (q) {
        const hay = `${s.title} ${s.tags.join(' ')} ${s.spokenMeta?.transcript ?? ''} ${s.spokenMeta?.dialect ?? ''} ${s.musicMeta?.genre ?? ''} ${s.musicMeta?.musicalKey ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [project.samples, statusFilter, splitFilter, originFilter, searchQuery]);

  const selectedSample = useMemo(
    () => project.samples.find((s) => s.id === selectedId) ?? null,
    [project.samples, selectedId]
  );

  const handleAddPair = (e: FormEvent) => {
    e.preventDefault();
    if (!pairColloquial.trim()) return;
    const id = `smp-pair-${Date.now()}`;
    onAddSample({
      id,
      title: pairTitle.trim() || 'Colloquial dialogue pair',
      origin: 'text',
      durationSec: 0,
      sampleRate: 0,
      channels: 1,
      fileSizeBytes: pairColloquial.length + pairFormal.length,
      trimStartSec: 0,
      trimEndSec: 0,
      split: 'train',
      quality: 5,
      status: 'verified',
      tags: ['text-pair', pairDialect.toLowerCase()],
      createdAt: new Date().toISOString(),
      waveformPeaks: makeSeededWaveform(id),
      spokenMeta: {
        transcript: pairColloquial.trim(),
        formalEquivalent: pairFormal.trim(),
        dialect: pairDialect,
        speaker: 'Text Corpus',
        register: 'casual',
        emotion: 'neutral',
        languageCode: 'fa-IR',
      },
    });
    setSelectedId(id);
    setPairTitle('');
    setPairColloquial('');
    setPairFormal('');
    setPairModalOpen(false);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-[#F1F2F4]">
            {copy.nav.dataset}
          </h1>
          <p className="text-[14px] text-[#8E96A4] mt-1">
            {isSpoken
              ? 'Review, trim, transcribe, and split isolated video voices, recordings, and colloquial text pairs.'
              : 'Review, label, adjust BPM/key metadata, inspect detected styles, and manage train/val/test splits.'}
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {isSpoken ? (
            <button
              onClick={() => setPairModalOpen(true)}
              className="h-9 px-3.5 rounded-lg text-[12.5px] font-medium text-[#050506] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              style={{ backgroundColor: accentColor }}
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{copy.addTextPair}</span>
            </button>
          ) : null}

          <button
            onClick={() =>
              downloadTextFile(
                `${project.id}-manifest.jsonl`,
                buildJsonlManifest(project),
                'application/jsonl'
              )
            }
            className="h-9 px-3.5 rounded-lg text-[12.5px] font-medium border border-white/[0.12] text-[#DCE0E8] hover:bg-white/[0.06] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>JSONL</span>
          </button>

          <button
            onClick={() =>
              downloadTextFile(
                `${project.id}-dataset.csv`,
                buildCsvExport(project),
                'text/csv'
              )
            }
            className="h-9 px-3.5 rounded-lg text-[12.5px] font-medium border border-white/[0.12] text-[#DCE0E8] hover:bg-white/[0.06] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>CSV</span>
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1 p-1 rounded-lg bg-[#0D0D0F] border border-white/[0.08]">
          {(['all', 'verified', 'review', 'excluded'] as const).map((st) => (
            <button
              key={st}
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium capitalize transition-colors cursor-pointer ${
                statusFilter === st ? 'bg-white/[0.1] text-[#F1F2F4]' : 'text-[#8E96A4] hover:text-white'
              }`}
            >
              {st}
            </button>
          ))}
        </div>

        <select
          value={splitFilter}
          onChange={(e) => setSplitFilter(e.target.value as 'all' | DatasetSplit)}
          className="h-9 px-3 rounded-lg bg-[#0D0D0F] border border-white/[0.08] text-xs text-[#DCE0E8]"
        >
          <option value="all">All splits</option>
          <option value="train">Train</option>
          <option value="val">Validation</option>
          <option value="test">Test</option>
        </select>

        <select
          value={originFilter}
          onChange={(e) => setOriginFilter(e.target.value as 'all' | SampleOrigin)}
          className="h-9 px-3 rounded-lg bg-[#0D0D0F] border border-white/[0.08] text-xs text-[#DCE0E8]"
        >
          <option value="all">All sources</option>
          <option value="video_extracted">Video Extracted</option>
          <option value="recorded">Recorded</option>
          <option value="uploaded">Uploaded</option>
          <option value="linked">Linked</option>
          {isSpoken ? <option value="text">Text Pair</option> : null}
        </select>
      </div>

      {/* Table + Inspector Split */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className={`${selectedSample ? 'xl:col-span-7' : 'xl:col-span-12'} rounded-xl border border-white/[0.08] bg-[#0D0D0F] overflow-x-auto`}>
          {filteredSamples.length === 0 ? (
            <div className="py-16 px-6 text-center text-sm text-[#707785]">
              {copy.emptySamples}
            </div>
          ) : (
            <table className="w-full text-start border-collapse min-w-[660px]">
              <thead>
                <tr className="border-b border-white/[0.08] text-[12px] text-[#707785]">
                  <th className="py-3 px-4 w-10" />
                  <th className="py-3 px-3 text-start font-medium">Sample</th>
                  <th className="py-3 px-3 text-start font-medium">
                    {isSpoken ? 'Dialect / Origin' : 'Genre / BPM'}
                  </th>
                  <th className="py-3 px-3 text-start font-medium">Split</th>
                  <th className="py-3 px-3 text-end font-medium">Length</th>
                  <th className="py-3 px-4 text-start font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06] text-[13px]">
                {filteredSamples.map((sample) => {
                  const active = sample.id === selectedId;
                  return (
                    <tr
                      key={sample.id}
                      onClick={() => setSelectedId(sample.id)}
                      className={`cursor-pointer transition-colors ${
                        active ? 'bg-white/[0.055]' : 'hover:bg-white/[0.025]'
                      }`}
                    >
                      <td className="py-3 px-4">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onPlaySample(sample);
                          }}
                          className="h-7 w-7 rounded-full border border-white/[0.14] flex items-center justify-center text-[#DCE0E8] hover:border-white/[0.3] cursor-pointer"
                          aria-label={`Play ${sample.title}`}
                        >
                          <Play className="w-3 h-3 fill-current ml-0.5" />
                        </button>
                      </td>
                      <td className="py-3 px-3 max-w-[240px]">
                        <div className="font-medium text-[#F1F2F4] truncate">{sample.title}</div>
                        <div className="text-[11.5px] text-[#707785] truncate">
                          {isSpoken
                            ? sample.spokenMeta?.transcript || 'No transcript'
                            : `${sample.musicMeta?.musicalKey ?? ''} · ${sample.musicMeta?.mood ?? ''}`}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-[#A1A8B6] whitespace-nowrap">
                        {isSpoken ? (
                          <span>
                            {sample.spokenMeta?.dialect ?? 'Speech'} ·{' '}
                            <span className="capitalize">{sample.origin.replace('_', ' ')}</span>
                          </span>
                        ) : (
                          <span>
                            {sample.musicMeta?.genre ?? 'Music'} ·{' '}
                            <span className="font-mono-num">{sample.musicMeta?.bpm ?? 0} BPM</span>
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-[#C8CDD8] capitalize whitespace-nowrap">
                        {sample.split}
                      </td>
                      <td className="py-3 px-3 text-end font-mono-num text-[#A1A8B6] whitespace-nowrap">
                        {sample.durationSec > 0 ? formatDuration(sample.durationSec) : 'Text'}
                      </td>
                      <td className="py-3 px-4 capitalize whitespace-nowrap">
                        <span
                          className="text-xs font-medium"
                          style={{
                            color:
                              sample.status === 'verified'
                                ? '#E4E4E7'
                                : sample.status === 'excluded'
                                  ? '#707785'
                                  : accentColor,
                          }}
                        >
                          {sample.status}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Right Sample Inspector */}
        {selectedSample && (
          <div className="xl:col-span-5 rounded-xl border border-white/[0.08] bg-[#0D0D0F] p-6 space-y-5 sticky top-[78px]">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <input
                  type="text"
                  value={selectedSample.title}
                  onChange={(e) => onUpdateSample({ ...selectedSample, title: e.target.value })}
                  className="bg-transparent font-display text-[17px] font-semibold text-[#F1F2F4] focus:outline-none w-full"
                />
                <div className="text-[12px] text-[#8E96A4] mt-0.5 flex flex-wrap items-center gap-1.5">
                  <span className="capitalize">{selectedSample.origin.replace('_', ' ')}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-num">
                    {selectedSample.sampleRate > 0 ? `${selectedSample.sampleRate / 1000} kHz` : 'Text'}
                  </span>
                  {selectedSample.spokenMeta?.voiceIsolated ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span style={{ color: accentColor }}>Voice isolated</span>
                    </>
                  ) : null}
                </div>
              </div>
              <button
                onClick={() => setSelectedId(null)}
                className="h-7 w-7 rounded flex items-center justify-center text-[#707785] hover:text-white cursor-pointer"
                aria-label="Close inspector"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {selectedSample.durationSec > 0 && (
              <div className="space-y-2">
                <WaveformVisualizer
                  peaks={selectedSample.waveformPeaks}
                  accentColor={accentColor}
                  height={56}
                  trimStartPct={selectedSample.trimStartSec / Math.max(1, selectedSample.durationSec)}
                  trimEndPct={selectedSample.trimEndSec / Math.max(1, selectedSample.durationSec)}
                />
                <div className="flex justify-between font-mono-num text-[11px] text-[#707785]">
                  <span>In {formatDuration(selectedSample.trimStartSec)}</span>
                  <span>Out {formatDuration(selectedSample.trimEndSec)}</span>
                </div>
              </div>
            )}

            {/* Status / Split / Quality */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11.5px] text-[#8E96A4] mb-1">Status</label>
                <select
                  value={selectedSample.status}
                  onChange={(e) =>
                    onUpdateSample({ ...selectedSample, status: e.target.value as SampleStatus })
                  }
                  className="w-full h-9 px-2.5 rounded-lg bg-[#050506] border border-white/[0.1] text-xs text-[#F1F2F4]"
                >
                  <option value="verified">Verified</option>
                  <option value="review">Needs Review</option>
                  <option value="excluded">Excluded</option>
                </select>
              </div>
              <div>
                <label className="block text-[11.5px] text-[#8E96A4] mb-1">Split</label>
                <select
                  value={selectedSample.split}
                  onChange={(e) =>
                    onUpdateSample({ ...selectedSample, split: e.target.value as DatasetSplit })
                  }
                  className="w-full h-9 px-2.5 rounded-lg bg-[#050506] border border-white/[0.1] text-xs text-[#F1F2F4]"
                >
                  <option value="train">Train</option>
                  <option value="val">Validation</option>
                  <option value="test">Test</option>
                </select>
              </div>
            </div>

            <div className="flex items-center justify-between">
              <span className="text-[12px] text-[#8E96A4]">Quality score</span>
              <div className="flex items-center gap-1">
                {([1, 2, 3, 4, 5] as const).map((star) => (
                  <button
                    key={star}
                    onClick={() => onUpdateSample({ ...selectedSample, quality: star })}
                    className="p-0.5 cursor-pointer"
                    aria-label={`Rate ${star}`}
                  >
                    <Star
                      className="w-4 h-4"
                      style={{
                        color: star <= selectedSample.quality ? accentColor : '#3E4451',
                        fill: star <= selectedSample.quality ? accentColor : 'none',
                      }}
                    />
                  </button>
                ))}
              </div>
            </div>

            {isSpoken && selectedSample.spokenMeta ? (
              <div className="space-y-3 pt-3 border-t border-white/[0.07]">
                <div>
                  <label className="block text-[11.5px] text-[#8E96A4] mb-1">Colloquial transcript</label>
                  <textarea
                    rows={3}
                    value={selectedSample.spokenMeta.transcript}
                    onChange={(e) =>
                      onUpdateSample({
                        ...selectedSample,
                        spokenMeta: { ...selectedSample.spokenMeta!, transcript: e.target.value },
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg bg-[#050506] border border-white/[0.1] text-[13px] text-[#F1F2F4] resize-none"
                  />
                </div>
                <div>
                  <label className="block text-[11.5px] text-[#8E96A4] mb-1">Formal equivalent</label>
                  <textarea
                    rows={2}
                    value={selectedSample.spokenMeta.formalEquivalent}
                    onChange={(e) =>
                      onUpdateSample({
                        ...selectedSample,
                        spokenMeta: { ...selectedSample.spokenMeta!, formalEquivalent: e.target.value },
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg bg-[#050506] border border-white/[0.1] text-[13px] text-[#F1F2F4] resize-none"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3 text-xs text-[#A1A8B6]">
                  <div>Dialect: <span className="text-[#F1F2F4]">{selectedSample.spokenMeta.dialect}</span></div>
                  <div>Speaker: <span className="text-[#F1F2F4]">{selectedSample.spokenMeta.speaker}</span></div>
                </div>
              </div>
            ) : !isSpoken && selectedSample.musicMeta ? (
              <div className="space-y-3 pt-3 border-t border-white/[0.07]">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11.5px] text-[#8E96A4] mb-1">Genre</label>
                    <input
                      type="text"
                      value={selectedSample.musicMeta.genre}
                      onChange={(e) =>
                        onUpdateSample({
                          ...selectedSample,
                          musicMeta: { ...selectedSample.musicMeta!, genre: e.target.value },
                        })
                      }
                      className="w-full h-9 px-3 rounded-lg bg-[#050506] border border-white/[0.1] text-xs text-[#F1F2F4]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11.5px] text-[#8E96A4] mb-1">BPM</label>
                    <input
                      type="number"
                      value={selectedSample.musicMeta.bpm}
                      onChange={(e) =>
                        onUpdateSample({
                          ...selectedSample,
                          musicMeta: { ...selectedSample.musicMeta!, bpm: Number(e.target.value) },
                        })
                      }
                      className="w-full h-9 px-3 rounded-lg bg-[#050506] border border-white/[0.1] font-mono-num text-xs text-[#F1F2F4]"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11.5px] text-[#8E96A4] mb-1">Musical key</label>
                    <input
                      type="text"
                      value={selectedSample.musicMeta.musicalKey}
                      onChange={(e) =>
                        onUpdateSample({
                          ...selectedSample,
                          musicMeta: { ...selectedSample.musicMeta!, musicalKey: e.target.value },
                        })
                      }
                      className="w-full h-9 px-3 rounded-lg bg-[#050506] border border-white/[0.1] text-xs text-[#F1F2F4]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11.5px] text-[#8E96A4] mb-1">Mood</label>
                    <input
                      type="text"
                      value={selectedSample.musicMeta.mood}
                      onChange={(e) =>
                        onUpdateSample({
                          ...selectedSample,
                          musicMeta: { ...selectedSample.musicMeta!, mood: e.target.value },
                        })
                      }
                      className="w-full h-9 px-3 rounded-lg bg-[#050506] border border-white/[0.1] text-xs text-[#F1F2F4]"
                    />
                  </div>
                </div>
                {selectedSample.musicMeta.styleMatches?.length ? (
                  <div className="space-y-1.5 pt-1">
                    <div className="text-[11.5px] text-[#8E96A4]">Detected style matches</div>
                    {selectedSample.musicMeta.styleMatches.map((m) => (
                      <div key={m.label} className="flex items-center justify-between text-xs">
                        <span className="text-[#C8CDD8]">{m.label}</span>
                        <span className="font-mono-num text-[#8E96A4]">{m.confidence}%</span>
                      </div>
                    ))}
                  </div>
                ) : null}
                <div>
                  <label className="block text-[11.5px] text-[#8E96A4] mb-1">Arrangement notes</label>
                  <textarea
                    rows={2}
                    value={selectedSample.musicMeta.arrangementNotes}
                    onChange={(e) =>
                      onUpdateSample({
                        ...selectedSample,
                        musicMeta: { ...selectedSample.musicMeta!, arrangementNotes: e.target.value },
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg bg-[#050506] border border-white/[0.1] text-xs text-[#F1F2F4] resize-none"
                  />
                </div>
              </div>
            ) : null}

            <div className="pt-3 border-t border-white/[0.07] flex items-center justify-between">
              <button
                onClick={() => onPlaySample(selectedSample)}
                className="px-3.5 py-2 rounded-lg text-xs font-medium text-[#050506] inline-flex items-center gap-1.5 cursor-pointer"
                style={{ backgroundColor: accentColor }}
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>Preview</span>
              </button>
              <button
                onClick={() => {
                  onDeleteSample(selectedSample.id);
                  setSelectedId(null);
                }}
                className="px-3 py-2 rounded-lg text-xs font-medium text-[#A1A1AA] hover:text-white hover:bg-white/[0.08] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{copy.delete}</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Add Dialogue Pair Modal (Spoken) */}
      {pairModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm">
          <form
            onSubmit={handleAddPair}
            className="w-full max-w-lg rounded-xl border border-white/[0.1] bg-[#0D0D0F] p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-semibold text-[#F1F2F4]">
                {copy.addTextPair}
              </h2>
              <button
                type="button"
                onClick={() => setPairModalOpen(false)}
                className="h-8 w-8 rounded flex items-center justify-center text-[#8E96A4] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <input
                type="text"
                value={pairTitle}
                onChange={(e) => setPairTitle(e.target.value)}
                placeholder="Pair title"
                className="h-9 px-3 rounded-lg bg-[#050506] border border-white/[0.1] text-sm text-[#F1F2F4]"
              />
              <input
                type="text"
                value={pairDialect}
                onChange={(e) => setPairDialect(e.target.value)}
                placeholder="Dialect (e.g. Tehrani)"
                className="h-9 px-3 rounded-lg bg-[#050506] border border-white/[0.1] text-sm text-[#F1F2F4]"
              />
            </div>
            <textarea
              required
              rows={3}
              value={pairColloquial}
              onChange={(e) => setPairColloquial(e.target.value)}
              placeholder="Colloquial spoken sentence..."
              className="w-full px-3 py-2 rounded-lg bg-[#050506] border border-white/[0.1] text-sm text-[#F1F2F4]"
            />
            <textarea
              rows={3}
              value={pairFormal}
              onChange={(e) => setPairFormal(e.target.value)}
              placeholder="Formal written equivalent..."
              className="w-full px-3 py-2 rounded-lg bg-[#050506] border border-white/[0.1] text-sm text-[#F1F2F4]"
            />
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPairModalOpen(false)}
                className="px-4 py-2 text-xs text-[#A1A8B6] hover:text-white cursor-pointer"
              >
                {copy.cancel}
              </button>
              <button
                type="submit"
                className="px-5 py-2 rounded-lg text-xs font-medium text-[#050506] cursor-pointer"
                style={{ backgroundColor: accentColor }}
              >
                {copy.saveToDataset}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
