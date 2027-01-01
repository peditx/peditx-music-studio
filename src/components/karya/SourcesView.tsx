import { FormEvent, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  Link2,
  Plus,
  Scissors,
  Trash2,
} from 'lucide-react';
import {
  DatasetSample,
  LanguageMode,
  Project,
  SourceLink,
  SourcePlatform,
  SourceStatus,
} from './types';
import { formatDuration, makeSeededWaveform } from './util';
import { detectPlatform, parseTimeToSec } from './util';
import { t } from './i18n';

interface SourcesViewProps {
  project: Project;
  language: LanguageMode;
  searchQuery: string;
  onAddSources: (links: SourceLink[]) => void;
  onUpdateSourceStatus: (id: string, status: SourceStatus) => void;
  onDeleteSource: (id: string) => void;
  onConvertToSample: (source: SourceLink, sample: DatasetSample) => void;
  onSendToStudio: (source: SourceLink) => void;
}

export function SourcesView({
  project,
  language,
  searchQuery,
  onAddSources,
  onUpdateSourceStatus,
  onDeleteSource,
  onConvertToSample,
  onSendToStudio,
}: SourcesViewProps) {
  const copy = t(language);
  const isSpoken = project.track === 'spoken';
  const accentColor = isSpoken ? '#F4F4F5' : '#B4B8C0';

  const [entryMode, setEntryMode] = useState<'single' | 'batch'>('single');
  const [url, setUrl] = useState('');
  const [batchUrls, setBatchUrls] = useState('');
  const [title, setTitle] = useState('');
  const [clipStart, setClipStart] = useState('00:00');
  const [clipEnd, setClipEnd] = useState('01:30');
  const [targetLabel, setTargetLabel] = useState('');
  const [notes, setNotes] = useState('');

  const [statusFilter, setStatusFilter] = useState<'all' | SourceStatus>('all');
  const [platformFilter, setPlatformFilter] = useState<'all' | SourcePlatform>('all');
  const [processingId, setProcessingId] = useState<string | null>(null);

  const filteredSources = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return project.sources.filter((src) => {
      if (statusFilter !== 'all' && src.status !== statusFilter) return false;
      if (platformFilter !== 'all' && src.platform !== platformFilter) return false;
      if (q) {
        const hay = `${src.title} ${src.url} ${src.targetLabel} ${src.notes}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [project.sources, statusFilter, platformFilter, searchQuery]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (entryMode === 'single') {
      const cleanUrl = url.trim();
      if (!cleanUrl) return;
      const startSec = parseTimeToSec(clipStart);
      const endSec = parseTimeToSec(clipEnd);
      const durationSec = Math.max(0, endSec - startSec);
      const platform = detectPlatform(cleanUrl);

      let autoTitle = title.trim();
      if (!autoTitle) {
        try {
          const parsed = new URL(cleanUrl.startsWith('http') ? cleanUrl : `https://${cleanUrl}`);
          autoTitle = `${copy.platforms[platform]} · ${parsed.hostname.replace(/^www\./, '')}`;
        } catch {
          autoTitle = cleanUrl.slice(0, 48);
        }
      }

      const newSource: SourceLink = {
        id: `src-${Date.now()}`,
        url: cleanUrl.startsWith('http') ? cleanUrl : `https://${cleanUrl}`,
        title: autoTitle,
        platform,
        status: 'queued',
        clipStart,
        clipEnd,
        durationSec,
        targetLabel: targetLabel.trim() || (isSpoken ? 'Video speech' : 'Style reference'),
        notes: notes.trim(),
        addedAt: new Date().toISOString(),
      };
      onAddSources([newSource]);
      setUrl('');
      setTitle('');
      setTargetLabel('');
      setNotes('');
    } else {
      const lines = batchUrls
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      if (!lines.length) return;
      const newLinks: SourceLink[] = lines.map((line, i) => {
        const normalized = line.startsWith('http') ? line : `https://${line}`;
        const platform = detectPlatform(normalized);
        let autoTitle = `Queued link ${i + 1}`;
        try {
          const parsed = new URL(normalized);
          autoTitle = `${copy.platforms[platform]} · ${parsed.hostname.replace(/^www\./, '')}`;
        } catch {
          autoTitle = line.slice(0, 44);
        }
        return {
          id: `src-${Date.now()}-${i}`,
          url: normalized,
          title: autoTitle,
          platform,
          status: 'queued',
          clipStart: '00:00',
          clipEnd: '01:00',
          durationSec: 60,
          targetLabel: targetLabel.trim() || (isSpoken ? 'Batch video voice' : 'Batch music ref'),
          notes: '',
          addedAt: new Date().toISOString(),
        };
      });
      onAddSources(newLinks);
      setBatchUrls('');
      setTargetLabel('');
    }
  };

  const handlePrepareLink = (src: SourceLink) => {
    setProcessingId(src.id);
    onUpdateSourceStatus(src.id, 'processing');
    window.setTimeout(() => {
      onUpdateSourceStatus(src.id, 'ready');
      setProcessingId((curr) => (curr === src.id ? null : curr));
    }, 900);
  };

  const handlePromoteToDataset = (src: SourceLink) => {
    const sampleId = `smp-link-${Date.now()}`;
    const sample: DatasetSample = {
      id: sampleId,
      title: src.title,
      origin: isSpoken && src.platform === 'youtube' ? 'video_extracted' : 'linked',
      durationSec: Math.max(15, src.durationSec || 45),
      sampleRate: isSpoken ? 24000 : 48000,
      channels: isSpoken ? 1 : 2,
      fileSizeBytes: 0,
      trimStartSec: 0,
      trimEndSec: Math.max(15, src.durationSec || 45),
      split: 'train',
      quality: 4,
      status: 'review',
      tags: [src.platform, isSpoken ? 'voice-link' : 'style-ref'],
      createdAt: new Date().toISOString(),
      sourceUrl: src.url,
      waveformPeaks: makeSeededWaveform(sampleId),
      spokenMeta: isSpoken
        ? {
            transcript: src.notes || 'Pending transcript after voice separation review.',
            formalEquivalent: '',
            dialect: project.targetLabel.split('·')[0]?.trim() || 'Conversational',
            speaker: 'Extracted Speaker',
            register: 'conversational',
            emotion: 'neutral',
            languageCode: project.spokenParams?.languageTarget.split(' ')[0] || 'fa-IR',
            voiceIsolated: src.platform === 'youtube',
            noiseReductionPct: 75,
            musicSuppressionPct: 80,
          }
        : undefined,
      musicMeta: !isSpoken
        ? {
            genre: src.targetLabel || 'Custom Style',
            subgenre: '',
            bpm: 112,
            musicalKey: 'A Minor',
            mood: 'Balanced',
            energy: 65,
            instruments: ['Synth', 'Drums', 'Bass'],
            arrangementNotes: src.notes,
            vocalPresence: 'mixed',
            styleMatches: [
              { label: src.targetLabel || 'Primary Style', confidence: 78 },
              { label: 'Electronic Fusion', confidence: 14 },
              { label: 'Ambient', confidence: 8 },
            ],
            stemsIsolated: ['Drums', 'Bass', 'Melody'],
          }
        : undefined,
    };
    onConvertToSample(src, sample);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-[#F1F2F4]">
            {copy.nav.sources}
          </h1>
          <p className="text-[14px] text-[#8E96A4] mt-1">
            {isSpoken
              ? 'Queue video, podcast, interview, or direct audio URLs for voice separation and transcript review.'
              : 'Queue reference tracks, YouTube/SoundCloud/Spotify links, and audio stems for style analysis.'}
          </p>
        </div>

        <div className="text-[12.5px] text-[#8E96A4] flex items-center gap-3 font-mono-num shrink-0">
          <span>{project.sources.length} total</span>
          <span aria-hidden="true">·</span>
          <span>
            {project.sources.filter((s) => s.status === 'verified' || s.status === 'ready').length} ready
          </span>
        </div>
      </div>

      {/* Add URL Form */}
      <form
        onSubmit={handleSubmit}
        className="rounded-xl border border-white/[0.08] bg-[#0D0D0F] p-6 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-[14px] font-medium text-[#F1F2F4] flex items-center gap-2">
            <Link2 className="w-4 h-4" style={{ color: accentColor }} />
            <span>{entryMode === 'single' ? 'Add Source URL' : 'Batch Paste URLs'}</span>
          </div>
          <div className="flex items-center gap-1 p-1 rounded-lg bg-[#050506] border border-white/[0.07]">
            <button
              type="button"
              onClick={() => setEntryMode('single')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                entryMode === 'single'
                  ? 'bg-white/[0.1] text-[#F1F2F4]'
                  : 'text-[#8E96A4] hover:text-[#F1F2F4]'
              }`}
            >
              Single link
            </button>
            <button
              type="button"
              onClick={() => setEntryMode('batch')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                entryMode === 'batch'
                  ? 'bg-white/[0.1] text-[#F1F2F4]'
                  : 'text-[#8E96A4] hover:text-[#F1F2F4]'
              }`}
            >
              Batch URLs
            </button>
          </div>
        </div>

        {entryMode === 'single' ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-6">
              <label className="block text-xs text-[#8E96A4] mb-1.5">
                {isSpoken ? 'Video, Podcast, or Audio URL' : 'Track, Stem, or Video URL'}
              </label>
              <input
                type="text"
                required
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder={
                  isSpoken
                    ? 'https://youtube.com/watch?v=... or .mp3/.wav URL'
                    : 'https://soundcloud.com/... or Spotify / YouTube URL'
                }
                className="w-full h-10 px-3.5 rounded-lg bg-[#050506] border border-white/[0.1] text-[13.5px] text-[#F1F2F4] placeholder:text-[#5F6674] focus:outline-none focus:border-white/[0.25]"
              />
            </div>

            <div className="lg:col-span-3">
              <label className="block text-xs text-[#8E96A4] mb-1.5">Title (optional)</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Episode or clip name"
                className="w-full h-10 px-3.5 rounded-lg bg-[#050506] border border-white/[0.1] text-[13.5px] text-[#F1F2F4] placeholder:text-[#5F6674] focus:outline-none focus:border-white/[0.25]"
              />
            </div>

            <div className="lg:col-span-3">
              <label className="block text-xs text-[#8E96A4] mb-1.5">
                {isSpoken ? 'Dialect / Speaker Label' : 'Genre / BPM Label'}
              </label>
              <input
                type="text"
                value={targetLabel}
                onChange={(e) => setTargetLabel(e.target.value)}
                placeholder={isSpoken ? 'e.g. Casual talk' : 'e.g. 110 BPM · House'}
                className="w-full h-10 px-3.5 rounded-lg bg-[#050506] border border-white/[0.1] text-[13.5px] text-[#F1F2F4] placeholder:text-[#5F6674] focus:outline-none focus:border-white/[0.25]"
              />
            </div>

            <div className="lg:col-span-2">
              <label className="block text-xs text-[#8E96A4] mb-1.5">Clip start</label>
              <input
                type="text"
                value={clipStart}
                onChange={(e) => setClipStart(e.target.value)}
                className="w-full h-10 px-3 rounded-lg bg-[#050506] border border-white/[0.1] font-mono-num text-[13px] text-[#F1F2F4] focus:outline-none focus:border-white/[0.25]"
              />
            </div>

            <div className="lg:col-span-2">
              <label className="block text-xs text-[#8E96A4] mb-1.5">Clip end</label>
              <input
                type="text"
                value={clipEnd}
                onChange={(e) => setClipEnd(e.target.value)}
                className="w-full h-10 px-3 rounded-lg bg-[#050506] border border-white/[0.1] font-mono-num text-[13px] text-[#F1F2F4] focus:outline-none focus:border-white/[0.25]"
              />
            </div>

            <div className="lg:col-span-6">
              <label className="block text-xs text-[#8E96A4] mb-1.5">
                {isSpoken ? 'Separation & transcript notes' : 'Instrumentation & mix notes'}
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={
                  isSpoken
                    ? 'Background music present? Number of speakers?'
                    : 'Highlight drums, bass, synth pads, mood...'
                }
                className="w-full h-10 px-3.5 rounded-lg bg-[#050506] border border-white/[0.1] text-[13.5px] text-[#F1F2F4] placeholder:text-[#5F6674] focus:outline-none focus:border-white/[0.25]"
              />
            </div>

            <div className="lg:col-span-2 flex items-end">
              <button
                type="submit"
                className="w-full h-10 px-4 rounded-lg text-[13px] font-medium text-[#050506] flex items-center justify-center gap-2 transition-opacity hover:opacity-90 whitespace-nowrap cursor-pointer"
                style={{ backgroundColor: accentColor }}
              >
                <Plus className="w-4 h-4" />
                <span>{copy.addLink}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <textarea
              rows={4}
              required
              value={batchUrls}
              onChange={(e) => setBatchUrls(e.target.value)}
              placeholder="Paste one URL per line (YouTube, Podcast RSS, SoundCloud, Spotify, or direct audio)..."
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#050506] border border-white/[0.1] text-[13px] text-[#F1F2F4] placeholder:text-[#5F6674] focus:outline-none focus:border-white/[0.25] font-mono-num resize-y"
            />
            <div className="flex flex-wrap items-center justify-between gap-4">
              <input
                type="text"
                value={targetLabel}
                onChange={(e) => setTargetLabel(e.target.value)}
                placeholder={isSpoken ? 'Default label (e.g. Video interview)' : 'Default label (e.g. Synthwave ref)'}
                className="h-10 px-3.5 rounded-lg bg-[#050506] border border-white/[0.1] text-[13px] text-[#F1F2F4] placeholder:text-[#5F6674] focus:outline-none focus:border-white/[0.25] w-72"
              />
              <button
                type="submit"
                className="h-10 px-5 rounded-lg text-[13px] font-medium text-[#050506] flex items-center gap-2 cursor-pointer"
                style={{ backgroundColor: accentColor }}
              >
                <Plus className="w-4 h-4" />
                <span>Queue All Links</span>
              </button>
            </div>
          </div>
        )}
      </form>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 rounded-lg bg-[#0D0D0F] border border-white/[0.08]">
          {(['all', 'queued', 'processing', 'ready', 'verified'] as const).map((st) => (
            <button
              key={st}
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                statusFilter === st
                  ? 'bg-white/[0.1] text-[#F1F2F4]'
                  : 'text-[#8E96A4] hover:text-[#F1F2F4]'
              }`}
            >
              {st === 'all' ? 'All' : copy.sourceStatus[st]}
            </button>
          ))}
        </div>

        <select
          value={platformFilter}
          onChange={(e) => setPlatformFilter(e.target.value as 'all' | SourcePlatform)}
          className="h-9 px-3 rounded-lg bg-[#0D0D0F] border border-white/[0.08] text-xs text-[#DCE0E8] focus:outline-none focus:border-white/[0.2]"
        >
          <option value="all">All platforms</option>
          <option value="youtube">YouTube Video</option>
          <option value="podcast">Podcast RSS</option>
          <option value="soundcloud">SoundCloud</option>
          <option value="spotify">Spotify</option>
          <option value="direct_audio">Audio URL</option>
          <option value="web_article">Web Text</option>
        </select>
      </div>

      {/* Sources Data Table */}
      <div className="rounded-xl border border-white/[0.08] bg-[#0D0D0F] overflow-x-auto">
        {filteredSources.length === 0 ? (
          <div className="py-16 px-6 text-center text-sm text-[#707785]">
            {copy.emptySources}
          </div>
        ) : (
          <table className="w-full text-start border-collapse min-w-[820px]">
            <thead>
              <tr className="border-b border-white/[0.08] text-[12px] text-[#707785] font-medium">
                <th className="py-3 px-5 text-start font-medium">Source & URL</th>
                <th className="py-3 px-4 text-start font-medium">Platform</th>
                <th className="py-3 px-4 text-start font-medium">Clip Window</th>
                <th className="py-3 px-4 text-start font-medium">Target Label</th>
                <th className="py-3 px-4 text-start font-medium">Status</th>
                <th className="py-3 px-5 text-end font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06] text-[13px]">
              {filteredSources.map((src) => (
                <tr key={src.id} className="hover:bg-white/[0.02] transition-colors">
                  <td className="py-3.5 px-5 max-w-[320px]">
                    <div className="font-medium text-[#F1F2F4] truncate">{src.title}</div>
                    <a
                      href={src.url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[12px] text-[#707785] hover:text-[#B5BBC8] inline-flex items-center gap-1 max-w-full truncate mt-0.5"
                    >
                      <span className="truncate">{src.url}</span>
                      <ArrowUpRight className="w-3 h-3 shrink-0" />
                    </a>
                  </td>
                  <td className="py-3.5 px-4 text-[#A1A8B6] whitespace-nowrap">
                    {copy.platforms[src.platform]}
                  </td>
                  <td className="py-3.5 px-4 font-mono-num text-[#A1A8B6] whitespace-nowrap">
                    {src.durationSec > 0
                      ? `${src.clipStart} – ${src.clipEnd} (${formatDuration(src.durationSec)})`
                      : 'Full text'}
                  </td>
                  <td className="py-3.5 px-4 text-[#C8CDD8] whitespace-nowrap">
                    {src.targetLabel}
                  </td>
                  <td className="py-3.5 px-4 whitespace-nowrap">
                    <span
                      className="text-[12px] font-medium"
                      style={{
                        color:
                          src.status === 'verified'
                            ? '#E4E4E7'
                            : src.status === 'ready'
                              ? accentColor
                              : src.status === 'processing'
                                ? '#A1A1AA'
                                : '#8E96A4',
                      }}
                    >
                      {copy.sourceStatus[src.status]}
                    </span>
                  </td>
                  <td className="py-3.5 px-5 text-end whitespace-nowrap">
                    <div className="inline-flex items-center gap-1.5">
                      {src.status === 'queued' && (
                        <button
                          onClick={() => handlePrepareLink(src)}
                          disabled={processingId === src.id}
                          className="px-2.5 py-1.5 rounded-md text-xs font-medium border border-white/[0.12] text-[#DCE0E8] hover:bg-white/[0.06] cursor-pointer"
                        >
                          {processingId === src.id ? 'Checking...' : 'Prepare'}
                        </button>
                      )}
                      <button
                        onClick={() => onSendToStudio(src)}
                        className="px-2.5 py-1.5 rounded-md text-xs font-medium border border-white/[0.12] text-[#DCE0E8] hover:bg-white/[0.06] inline-flex items-center gap-1 cursor-pointer"
                        title={isSpoken ? 'Open in Video Voice Extractor' : 'Open in Style Analyzer'}
                      >
                        <Scissors className="w-3 h-3" />
                        <span>{isSpoken ? 'Isolate' : 'Analyze'}</span>
                      </button>
                      {!src.convertedSampleId ? (
                        <button
                          onClick={() => handlePromoteToDataset(src)}
                          className="px-2.5 py-1.5 rounded-md text-xs font-medium text-[#050506] inline-flex items-center gap-1 cursor-pointer"
                          style={{ backgroundColor: accentColor }}
                        >
                          <Check className="w-3 h-3" />
                          <span>Add</span>
                        </button>
                      ) : (
                        <span className="text-[11.5px] text-[#707785] px-2">Added</span>
                      )}
                      <button
                        onClick={() => onDeleteSource(src.id)}
                        className="h-7 w-7 rounded-md inline-flex items-center justify-center text-[#707785] hover:text-white hover:bg-white/[0.06] cursor-pointer"
                        aria-label="Delete link"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
