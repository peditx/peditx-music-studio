import React, { useRef, useState } from 'react';
import {
  Download,
  Heart,
  Layers,
  Loader2,
  Mic,
  MicOff,
  Pause,
  Play,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import {
  GENRE_OPTIONS,
  KEY_OPTIONS,
  LANGUAGE_OPTIONS,
  MOOD_OPTIONS,
  THEME_OPTIONS,
  TRACK_CLASSES,
  formatTime,
} from '../data/aceCatalog';
import type {
  AceModelSpec,
  AceTaskType,
  ActiveJob,
  ChordProgression,
  GenerationParams,
  StudioTrack,
} from '../types/studio';
import { ChordTrackEditor } from './ChordTrackEditor';
import { WaveformBar } from './WaveformBar';
import { gpuCapsForVram, maxBatch, maxDuration } from '../lib/gpuCaps';

interface CreateViewProps {
  songTitle: string;
  onSongTitleChange: (val: string) => void;
  params: GenerationParams;
  onParamsChange: (patch: Partial<GenerationParams>) => void;
  activeTrack: StudioTrack;
  variations: StudioTrack[];
  isPlaying: boolean;
  currentTime: number;
  activeJob: ActiveJob | null;
  activeModel: AceModelSpec;
  activeLmModel: AceModelSpec;
  models: AceModelSpec[];
  apiConnected: boolean;
  vramGb: number;
  onLoadModel: (model: AceModelSpec) => void;
  onOpenModels: (section?: 'all' | 'api' | 'hardware') => void;
  onPlayTrack: (track: StudioTrack) => void;
  onTogglePlay: () => void;
  onSeek: (seconds: number) => void;
  onToggleLike: (trackId: string) => void;
  onGenerate: () => void;
  onCancelJob?: () => void;
  waveformStatus?: { state: 'loading' | 'error'; message?: string };
  onRetryWaveform?: () => void;
  onFormatLyrics: () => Promise<void>;
  onRandomSample: () => Promise<void>;
  onDownloadWav: (track: StudioTrack) => Promise<void>;
  onOpenInStems: (track: StudioTrack) => void;
  onOpenLyricsLab: () => void;
  onImportAudioFile: (file: File) => void;
  onImportRefAudioFile: (file: File) => void;
  onNotify: (msg: string) => void;
  /** Chord progression guidance for generation (Phase 3). */
  chordProgression?: ChordProgression;
  onChordProgressionChange: (progression: ChordProgression | undefined) => void;
}

const TASKS: { id: AceTaskType; label: string; hint: string }[] = [
  { id: 'text2music', label: 'Text to Music', hint: 'Generate a full stereo song from lyrics and tags' },
  { id: 'cover', label: 'Cover', hint: 'Re-style melody and harmony from source audio' },
  { id: 'repaint', label: 'Repaint', hint: 'Regenerate a specific time range seamlessly' },
  { id: 'extract', label: 'Extract Stem', hint: 'Isolate one instrument class using Base model' },
  { id: 'lego', label: 'Lego Layer', hint: 'Add a new instrument track onto existing audio' },
  { id: 'complete', label: 'Complete', hint: 'Build full accompaniment around a single stem' },
];

const DURATIONS = [
  { label: '0:45', seconds: 45 },
  { label: '1:30', seconds: 90 },
  { label: '2:30', seconds: 150 },
  { label: '3:30', seconds: 210 },
  { label: '5:00', seconds: 300 },
  { label: '8:00', seconds: 480 },
];

export const CreateView: React.FC<CreateViewProps> = ({
  songTitle,
  onSongTitleChange,
  params,
  onParamsChange,
  activeTrack,
  variations,
  isPlaying,
  currentTime,
  activeJob,
  activeModel,
  activeLmModel,
  models,
  apiConnected,
  vramGb,
  onLoadModel,
  onOpenModels,
  onPlayTrack,
  onTogglePlay,
  onSeek,
  onToggleLike,
  onGenerate,
  onCancelJob,
  waveformStatus,
  onRetryWaveform,
  onFormatLyrics,
  onRandomSample,
  onDownloadWav,
  onOpenInStems,
  onOpenLyricsLab,
  onImportAudioFile,
  onImportRefAudioFile,
  onNotify,
  chordProgression,
  onChordProgressionChange,
}) => {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [formatting, setFormatting] = useState(false);
  const [randomizing, setRandomizing] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const refInputRef = useRef<HTMLInputElement | null>(null);

  const toggleSelection = (list: string[], item: string, limit = 4): string[] => {
    if (list.includes(item)) return list.filter((x) => x !== item);
    if (list.length >= limit) return [...list.slice(1), item];
    return [...list, item];
  };

  const handleFormat = async () => {
    setFormatting(true);
    try {
      await onFormatLyrics();
    } finally {
      setFormatting(false);
    }
  };

  const handleRandom = async () => {
    setRandomizing(true);
    try {
      await onRandomSample();
    } finally {
      setRandomizing(false);
    }
  };

  const insertSection = (tag: string) => {
    const next = params.lyrics.trimEnd()
      ? `${params.lyrics.trimEnd()}\n\n${tag}\n`
      : `${tag}\n`;
    onParamsChange({ lyrics: next });
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    onImportAudioFile(file);
    e.target.value = '';
  };

  const activeProgress =
    activeTrack.duration > 0 ? Math.min(1, currentTime / activeTrack.duration) : 0;

  const isBusy =
    activeJob !== null &&
    (activeJob.status === 'queued' ||
      activeJob.status === 'planning' ||
      activeJob.status === 'generating');

  const needsSource = params.taskType !== 'text2music';
  const needsTrackClass =
    params.taskType === 'extract' || params.taskType === 'lego' || params.taskType === 'complete';
  const caps = gpuCapsForVram(vramGb);
  const withLm = params.thinking || params.creationMode === 'simple';
  const durationCap = caps ? maxDuration(caps, withLm) : 600;
  const batchCap = caps ? maxBatch(caps, withLm) : 8;

  return (
    <div className="flex flex-col gap-5 px-5 lg:px-7 py-5 pb-10 max-w-[1600px] mx-auto w-full">
      {/* Top Workspace Header + 3-Step Flow matching Reference 1 */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <input
            type="text"
            value={songTitle}
            onChange={(e) => onSongTitleChange(e.target.value)}
            placeholder="Untitled Track"
            aria-label="Song title"
            className="bg-[#09090A]/70 text-xl font-display font-semibold tracking-tight text-white border border-white/[0.1] hover:border-white/25 focus:border-white/45 focus:outline-none rounded-md px-2.5 py-1 min-w-[200px] max-w-[320px]"
          />
          <span className="text-xs text-[#7E7E87] hidden sm:inline whitespace-nowrap">
            {activeModel.name} · {activeLmModel.name.replace('5Hz LM Planner ', 'LM ')}
          </span>
        </div>

        {/* Center 3-Step Bar */}
        <div className="flex items-center gap-2 sm:gap-4 text-xs">
          {/* ACE-Step 1.5 Simple / Custom Mode Toggle */}
          <div className="flex items-center p-0.5 rounded-lg bg-[#141416] border border-white/[0.08]">
            <button
              type="button"
              onClick={() => onParamsChange({ creationMode: 'simple' })}
              className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                params.creationMode === 'simple'
                  ? 'bg-[#F4F4F5] text-[#09090B] font-semibold'
                  : 'text-[#7E7E87] hover:text-white'
              }`}
            >
              Simple
            </button>
            <button
              type="button"
              onClick={() => onParamsChange({ creationMode: 'custom' })}
              className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                params.creationMode === 'custom'
                  ? 'bg-[#F4F4F5] text-[#09090B] font-semibold'
                  : 'text-[#7E7E87] hover:text-white'
              }`}
            >
              Custom
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              void handleRandom();
            }}
            disabled={randomizing}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[#1B1B1E] hover:bg-[#29292E] border border-white/[0.08] text-[#E4E4E7] transition-colors whitespace-nowrap disabled:opacity-50"
            title="Load random sample (POST /create_random_sample)"
          >
            {randomizing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Shuffle className="w-3.5 h-3.5" />
            )}
            Random
          </button>

          <div className="hidden 2xl:flex items-center gap-3 ml-2">
            {[
              { num: 1 as const, label: 'Create' },
              { num: 2 as const, label: 'Customize' },
              { num: 3 as const, label: 'Preview' },
            ].map((s, idx) => {
              const active = step === s.num;
              const passed = step > s.num;
              return (
                <React.Fragment key={s.num}>
                  <button
                    type="button"
                    onClick={() => {
                      setStep(s.num);
                      if (s.num === 2) setShowAdvanced(true);
                      if (s.num === 3) {
                        document.getElementById('waveform-preview')?.scrollIntoView({ behavior: 'smooth' });
                      }
                    }}
                    className="flex items-center gap-2 group whitespace-nowrap shrink-0"
                  >
                    <span
                      className={`w-6 h-6 rounded-full flex items-center justify-center font-mono text-[11px] font-semibold transition-colors ${
                        active
                          ? 'bg-[#F4F4F5] text-[#09090B]'
                          : passed
                          ? 'bg-white/[0.14] text-[#E4E4E7] border border-white/25'
                          : 'bg-white/[0.06] text-[#7E7E87] border border-white/10 group-hover:text-white'
                      }`}
                    >
                      {s.num}
                    </span>
                    <span className={active ? 'text-white font-medium' : 'text-[#7E7E87] group-hover:text-white'}>
                      {s.label}
                    </span>
                  </button>
                  {idx < 2 && (
                    <span
                      className={`w-8 h-[1px] ${
                        step > s.num ? 'bg-[#F4F4F5]/70' : 'bg-white/10'
                      }`}
                      aria-hidden="true"
                    />
                  )}
                </React.Fragment>
              );
            })}
          </div>
        </div>
      </div>

      {/* Prominent Full-Width Describe Music Prompt Card (Simple & Custom Mode) */}
      {params.creationMode === 'simple' ? (
        <section className="bg-[#141416] border border-white/20 rounded-lg p-5 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <Sparkles className="w-4 h-4 text-[#F4F4F5]" />
              <h2 className="text-[15px] font-display font-semibold text-white">
                Describe Your Music
              </h2>
              <span className="text-[11px] font-mono text-[#A1A1AA]">Simple Mode</span>
            </div>
            <div className="flex items-center gap-3 text-xs text-[#94949D]">
              <span>Auto-expands into caption, lyrics, BPM &amp; key via 5Hz LM</span>
              {params.simpleDescription && (
                <button
                  type="button"
                  onClick={() => onParamsChange({ simpleDescription: '' })}
                  className="text-[#A1A1AA] hover:text-white transition-colors"
                >
                  Clear
                </button>
              )}
            </div>
          </div>
          <textarea
            id="simple-describe-music-input"
            value={params.simpleDescription}
            onChange={(e) => onParamsChange({ simpleDescription: e.target.value.slice(0, 1000) })}
            rows={4}
            placeholder="Describe the song you want in plain English — genre, mood, instruments, vocal style, tempo feel, and mix era..."
            className="w-full min-h-[128px] bg-[#09090A] border border-white/[0.14] hover:border-white/25 focus:border-white/55 rounded-lg px-4 py-3.5 text-[14px] leading-relaxed text-white placeholder-[#63636C] resize-y"
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1.5">
              {[
                {
                  label: 'Uplifting Pop',
                  text: 'Uplifting modern pop track, crisp 808 drums, glowing analog synths, bright female vocal, radio-ready wide stereo mix.',
                },
                {
                  label: 'Chill Lo-Fi',
                  text: 'Chill lo-fi hip-hop beat, rainy vinyl crackle, dusty Rhodes piano chords, warm mellow bass, brushed snare, instrumental.',
                },
                {
                  label: 'Cinematic Rock',
                  text: 'Dark cinematic alt-rock, heavy reverb guitars, anthemic male vocal, booming acoustic drums, dynamic chorus drop.',
                },
                {
                  label: 'Analog Synthwave',
                  text: 'Energetic synthwave track, nostalgic midnight mood, pulsing sub bass, gated snare drums, shimmering analog lead, instrumental.',
                },
              ].map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => onParamsChange({ simpleDescription: preset.text })}
                  className="px-2.5 py-1.5 rounded-md text-[11px] font-medium bg-[#1C1C20] hover:bg-white/[0.14] text-[#D4D4D8] hover:text-white border border-white/[0.08] transition-colors"
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <span className="text-[11px] font-mono tabular-nums text-[#71717A]">
              {params.simpleDescription.length} / 1000
            </span>
          </div>
        </section>
      ) : (
        <section className="bg-[#141416] border border-white/[0.14] rounded-lg p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <Sparkles className="w-4 h-4 text-[#F4F4F5]" />
              <label
                htmlFor="describe-music-input"
                className="text-[15px] font-display font-semibold text-white"
              >
                Describe Music
              </label>
              <span className="text-xs text-[#94949D]">Style &amp; Sound Prompt</span>
            </div>
            <div className="flex items-center gap-3 text-xs">
              <span className="hidden md:inline text-[#7E7E87]">
                Include: instruments · vocal timbre · drum groove · mix &amp; era
              </span>
              {params.prompt && (
                <button
                  type="button"
                  onClick={() => onParamsChange({ prompt: '' })}
                  className="text-[#A1A1AA] hover:text-white transition-colors"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          <textarea
            id="describe-music-input"
            rows={4}
            value={params.prompt}
            onChange={(e) => onParamsChange({ prompt: e.target.value.slice(0, 1000) })}
            placeholder="Example: analog synth pads, punchy 808 kick, tight hi-hats, clean reverb electric guitar, airy female vocal, wide 48kHz stereo studio mix..."
            className="w-full min-h-[120px] bg-[#09090A] border border-white/[0.14] hover:border-white/25 focus:border-white/55 rounded-lg px-4 py-3.5 text-[14px] leading-relaxed text-[#F4F4F5] placeholder-[#63636C] resize-y"
          />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1.5">
              {[
                'analog synth pads',
                'punchy 808 kick',
                'warm Rhodes piano',
                'airy female vocal',
                'deep male baritone',
                'clean reverb guitar',
                'wide stereo master',
                'crisp acoustic drums',
              ].map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => {
                    const current = params.prompt.trim();
                    const next = current
                      ? current.toLowerCase().includes(tag.toLowerCase())
                        ? current
                        : `${current.replace(/,\s*$/, '')}, ${tag}`
                      : tag;
                    onParamsChange({ prompt: next.slice(0, 1000) });
                  }}
                  className="px-2.5 py-1 rounded-md text-[11px] bg-[#1C1C20] hover:bg-white/[0.14] text-[#D4D4D8] hover:text-white border border-white/[0.08] transition-colors whitespace-nowrap"
                >
                  + {tag}
                </button>
              ))}
            </div>
            <span className="text-[11px] font-mono tabular-nums text-[#71717A]">
              {params.prompt.length} / 1000
            </span>
          </div>
        </section>
      )}

      {/* Prominent Active Model Selection & Settings Bar */}
      <section className="bg-[#141416] border border-white/[0.09] rounded-lg p-4 grid grid-cols-1 md:grid-cols-12 gap-3.5 items-end">
        <div className="md:col-span-4 space-y-1.5">
          <label htmlFor="create-dit-select" className="text-xs font-medium text-[#B8B8C0] block">
            DiT Model
          </label>
          <select
            id="create-dit-select"
            value={activeModel.id}
            onChange={(e) => {
              const found = models.find((m) => m.id === e.target.value);
              if (found) onLoadModel(found);
            }}
            className="w-full bg-[#09090A] border border-white/[0.12] rounded-xl px-3.5 py-2.5 text-[13px] font-medium text-white focus:border-white/45"
          >
            {models
              .filter((m) => m.category === 'dit' || m.category === 'dit-xl')
              .map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} {m.downloaded ? '' : '(Not downloaded)'}
                </option>
              ))}
          </select>
        </div>

        <div className="md:col-span-4 space-y-1.5">
          <label htmlFor="create-lm-select" className="text-xs font-medium text-[#B8B8C0] block">
            5Hz LM Planner
          </label>
          <select
            id="create-lm-select"
            value={activeLmModel.id}
            onChange={(e) => {
              const found = models.find((m) => m.id === e.target.value);
              if (found) onLoadModel(found);
            }}
            className="w-full bg-[#09090A] border border-white/[0.12] rounded-xl px-3.5 py-2.5 text-[13px] font-medium text-white focus:border-white/45"
          >
            {models
              .filter((m) => m.category === 'lm')
              .map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} {m.downloaded ? '' : '(Not downloaded)'}
                </option>
              ))}
          </select>
        </div>

        <div className="md:col-span-4 flex flex-wrap items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={() => onOpenModels('all')}
            className="flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold bg-[#242428] hover:bg-[#323238] border border-white/[0.1] text-white transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Models & Downloads
          </button>
          <button
            type="button"
            onClick={() => onOpenModels('api')}
            className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold border transition-colors whitespace-nowrap ${
              apiConnected
                ? 'bg-[#30A46C]/15 border-[#30A46C]/35 text-[#67CE9A]'
                : 'bg-white/[0.1] hover:bg-white/[0.16] border-white/20 text-[#F4F4F5]'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            {apiConnected ? 'API Connected' : 'API & Settings'}
          </button>
        </div>
      </section>

      {/* Main 3-Column Creation Grid with balanced sizing */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
        {/* Column 1: Lyrics Editor */}
        <section className="xl:col-span-4 flex flex-col bg-[#141416] border border-white/[0.09] rounded-lg p-5 min-h-[500px] min-w-0">
          <div className="flex items-center justify-between gap-2 mb-2.5">
            <h2 className="text-sm font-semibold text-white">Lyrics Commands</h2>
            <button
              type="button"
              onClick={onOpenLyricsLab}
              className="text-xs text-[#E4E4E7] hover:text-white transition-colors whitespace-nowrap"
            >
              Open Lyrics Lab
            </button>
          </div>

          {/* Complete inline guide directly above Lyrics */}
          <div className="mb-3 rounded-xl bg-[#09090A] border border-white/[0.07] p-3 text-[11px] leading-relaxed text-[#A1A1AA] space-y-1">
            <p>
              <strong className="text-white">Section tags:</strong> put cues in brackets on their own line —{' '}
              <code className="font-mono text-[#E4E4E7]">[Intro]</code>,{' '}
              <code className="font-mono text-[#E4E4E7]">[Verse 1]</code>,{' '}
              <code className="font-mono text-[#E4E4E7]">[Pre-Chorus]</code>,{' '}
              <code className="font-mono text-[#E4E4E7]">[Chorus]</code>,{' '}
              <code className="font-mono text-[#E4E4E7]">[Bridge]</code>,{' '}
              <code className="font-mono text-[#E4E4E7]">[Outro]</code>.
            </p>
            <p>
              <strong className="text-white">Vocal cues:</strong> add delivery tags below a section —{' '}
              <code className="font-mono text-[#E4E4E7]">[Intimate, Soft]</code>,{' '}
              <code className="font-mono text-[#E4E4E7]">[Powerful Belt]</code>, or use{' '}
              <code className="font-mono text-[#FCD34D]">[Instrumental]</code> for no vocals.
            </p>
          </div>

          {/* Quick section structure buttons */}
          <div className="flex flex-wrap gap-1.5 mb-2">
            {['[Intro]', '[Verse 1]', '[Pre-Chorus]', '[Chorus]', '[Bridge]', '[Drop]', '[Outro]'].map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => insertSection(tag)}
                className="px-2 py-1 rounded-md text-[11px] font-mono bg-[#222226] hover:bg-white/[0.14] text-[#D4D4D8] hover:text-white border border-white/[0.07] transition-colors whitespace-nowrap"
              >
                {tag}
              </button>
            ))}
          </div>

          {/* Quick vocal cue buttons */}
          <div className="flex flex-wrap gap-1.5 mb-3">
            {['[Intimate, Breathless]', '[Powerful Belt]', '[Whispered]', '[Layered Harmonies]'].map((cue) => (
              <button
                key={cue}
                type="button"
                onClick={() => insertSection(cue)}
                className="px-2 py-1 rounded-md text-[11px] font-mono bg-[#222226] hover:bg-white/[0.14] text-[#E4E4E7] hover:text-white border border-white/[0.07] transition-colors whitespace-nowrap"
              >
                {cue}
              </button>
            ))}
          </div>

          <textarea
            value={params.instrumental ? '[Instrumental]' : params.lyrics}
            disabled={params.instrumental}
            onChange={(e) => onParamsChange({ lyrics: e.target.value.slice(0, 3000) })}
            placeholder="[Verse 1]&#10;Write your verse lines here...&#10;&#10;[Chorus]&#10;[Powerful Belt]&#10;Write your chorus hook here..."
            className="flex-1 w-full bg-[#09090A] border border-white/[0.08] rounded-xl p-3.5 text-[13px] leading-relaxed text-[#ECECEF] placeholder-[#52525B] resize-none focus:border-white/45 font-sans disabled:opacity-50 min-h-[220px]"
          />

          <div className="flex items-center justify-between gap-3 mt-3 pt-1">
            <button
              type="button"
              onClick={handleFormat}
              disabled={formatting || params.instrumental}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium bg-white/[0.08] hover:bg-white/[0.14] text-[#F4F4F5] border border-white/18 transition-colors disabled:opacity-45 whitespace-nowrap"
            >
              {formatting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Wand2 className="w-3.5 h-3.5" />
              )}
              Format Lyrics
            </button>
            <span className="text-[11px] font-mono tabular-nums text-[#71717A]">
              {params.instrumental ? 14 : params.lyrics.length} / 3000
            </span>
          </div>
        </section>

        {/* Column 2: Style & Mood Matrix + Upload Audio */}
        <section className="xl:col-span-4 flex flex-col bg-[#141416] border border-white/[0.09] rounded-lg p-5 gap-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-white">Style & Mood</h2>
            <button
              type="button"
              onClick={() =>
                onParamsChange({ genres: [], moods: [], themes: [], prompt: '' })
              }
              className="text-xs text-[#7E7E87] hover:text-white transition-colors whitespace-nowrap"
            >
              Clear All
            </button>
          </div>

          {/* Genre */}
          <div className="space-y-2">
            <p className="text-xs font-medium text-[#A1A1AA]">Genre</p>
            <div className="flex flex-wrap gap-1.5">
              {GENRE_OPTIONS.slice(0, 12).map((genre) => {
                const selected = params.genres.includes(genre);
                return (
                  <button
                    key={genre}
                    type="button"
                    onClick={() =>
                      onParamsChange({ genres: toggleSelection(params.genres, genre, 3) })
                    }
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap border ${
                      selected
                        ? 'bg-white/[0.14] text-white border-white/35'
                        : 'bg-[#1C1C20] text-[#AFAFB7] border-white/[0.06] hover:border-white/20 hover:text-white'
                    }`}
                  >
                    {genre}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Mood */}
          <div className="space-y-2">
            <p className="text-xs font-medium text-[#A1A1AA]">Mood</p>
            <div className="flex flex-wrap gap-1.5">
              {MOOD_OPTIONS.slice(0, 9).map((mood) => {
                const selected = params.moods.includes(mood);
                return (
                  <button
                    key={mood}
                    type="button"
                    onClick={() =>
                      onParamsChange({ moods: toggleSelection(params.moods, mood, 3) })
                    }
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap border ${
                      selected
                        ? 'bg-white/[0.14] text-white border-white/35'
                        : 'bg-[#1C1C20] text-[#AFAFB7] border-white/[0.06] hover:border-white/20 hover:text-white'
                    }`}
                  >
                    {mood}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Theme */}
          <div className="space-y-2">
            <p className="text-xs font-medium text-[#A1A1AA]">Theme</p>
            <div className="flex flex-wrap gap-1.5">
              {THEME_OPTIONS.slice(0, 9).map((theme) => {
                const selected = params.themes.includes(theme);
                return (
                  <button
                    key={theme}
                    type="button"
                    onClick={() =>
                      onParamsChange({ themes: toggleSelection(params.themes, theme, 3) })
                    }
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap border ${
                      selected
                        ? 'bg-white/[0.14] text-white border-white/35'
                        : 'bg-[#1C1C20] text-[#AFAFB7] border-white/[0.06] hover:border-white/20 hover:text-white'
                    }`}
                  >
                    {theme}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Upload Audio Zone matching Reference 1 */}
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const f = e.dataTransfer.files?.[0];
              if (f) onImportAudioFile(f);
            }}
            className={`mt-auto rounded-xl border border-dashed p-4 text-center transition-colors ${
              needsSource && !params.sourceAudioFile
                ? 'border-[#F59E0B]/60 bg-[#F59E0B]/[0.05]'
                : 'border-white/18 bg-[#F4F4F5]/[0.04]'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".wav,.mp3,.flac,.ogg,.m4a"
              onChange={handleFileChange}
              className="hidden"
            />
            {params.sourceAudioFile ? (
              <div className="flex items-center justify-between gap-3">
                <div className="text-left min-w-0">
                  <p className="text-xs font-medium text-white truncate">{params.sourceAudioName}</p>
                  <p className="text-[11px] text-[#7E7E87]">
                    Source audio ready for {params.taskType}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onParamsChange({ sourceAudioName: undefined, sourceAudioUrl: undefined, sourceAudioFile: undefined })
                  }
                  className="p-1.5 rounded-lg bg-white/[0.06] hover:bg-white/15 text-[#A1A1AA]"
                  aria-label="Remove source audio"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-1.5">
                <Upload className="w-4 h-4 text-[#F4F4F5]" />
                <p className="text-xs font-medium text-[#F4F4F5]">
                  {needsSource ? 'Upload Source Audio (Required for task)' : 'Upload Audio (Optional)'}
                </p>
                <p className="text-[11px] text-[#7E7E87]">
                  Add a melody, stem, or reference track for cover, repaint, extract, or lego
                </p>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="mt-1 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-white/[0.08] hover:bg-white/[0.14] text-white transition-colors"
                >
                  Upload Source Audio
                </button>
              </div>
            )}
          </div>

          {/* Reference Audio for Style Matching (ref_audio) */}
          <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#09090A] border border-white/[0.06]">
            <input
              ref={refInputRef}
              type="file"
              accept=".wav,.mp3,.flac,.ogg,.m4a"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onImportRefAudioFile(f);
                e.target.value = '';
              }}
            />
            <div className="min-w-0">
              <p className="text-[11px] font-medium text-[#CFCFD4] truncate">
                {params.referenceAudioName ? params.referenceAudioName : 'Reference Audio (Style Timbre)'}
              </p>
              <p className="text-[10px] text-[#63636C] truncate">
                Optional ref_audio for acoustic timbre matching
              </p>
            </div>
            {params.referenceAudioName ? (
              <button
                type="button"
                onClick={() =>
                  onParamsChange({
                    referenceAudioName: undefined,
                    referenceAudioUrl: undefined,
                    referenceAudioFile: undefined,
                  })
                }
                className="p-1 text-[#7E7E87] hover:text-white"
                aria-label="Clear reference audio"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => refInputRef.current?.click()}
                className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-white/[0.07] hover:bg-white/[0.14] text-white whitespace-nowrap shrink-0"
              >
                Select
              </button>
            )}
          </div>
        </section>

        {/* Column 3: Song Settings Panel */}
        <section className="xl:col-span-4 flex flex-col bg-[#141416] border border-white/[0.09] rounded-lg p-5 gap-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-white">Song Settings</h2>
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-1 rounded-md transition-colors ${
                showAdvanced
                  ? 'bg-white/[0.14] text-white'
                  : 'text-[#7E7E87] hover:text-white'
              }`}
            >
              <SlidersHorizontal className="w-3 h-3" />
              {showAdvanced ? 'Basic' : 'Advanced'}
            </button>
          </div>

          {/* Task selector for ACE-Step 1.5 */}
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-[#A1A1AA]" htmlFor="task-select">
              ACE-Step Task
            </label>
            <select
              id="task-select"
              value={params.taskType}
              onChange={(e) => onParamsChange({ taskType: e.target.value as AceTaskType })}
              className="w-full bg-[#09090A] border border-white/[0.08] rounded-lg px-3 py-2 text-xs text-white focus:border-white/45"
            >
              {TASKS.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-[#71717A]">
              {TASKS.find((t) => t.id === params.taskType)?.hint}
            </p>
          </div>

          {needsTrackClass && (
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-[#A1A1AA]" htmlFor="stem-class-select">
                Target Stem Class
              </label>
              <select
                id="stem-class-select"
                value={params.targetTrackClass}
                onChange={(e) =>
                  onParamsChange({ targetTrackClass: e.target.value as typeof params.targetTrackClass })
                }
                className="w-full bg-[#09090A] border border-white/[0.08] rounded-lg px-3 py-2 text-xs text-white"
              >
                {TRACK_CLASSES.map((tc) => (
                  <option key={tc.id} value={tc.id}>
                    {tc.label} ({tc.id})
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Tempo BPM Slider */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#A1A1AA]">Tempo</span>
              <span className="font-mono tabular-nums text-white">{params.bpm} BPM</span>
            </div>
            <input
              type="range"
              min={30}
              max={240}
              value={params.bpm}
              onChange={(e) => onParamsChange({ bpm: Number(e.target.value) })}
              className="w-full studio-slider"
              aria-label="Tempo BPM"
            />
          </div>

          {/* Key & Duration */}
          <div className="grid grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-[#A1A1AA]" htmlFor="key-select">
                Key
              </label>
              <select
                id="key-select"
                value={params.keyScale}
                onChange={(e) => onParamsChange({ keyScale: e.target.value })}
                className="w-full bg-[#09090A] border border-white/[0.08] rounded-lg px-2.5 py-2 text-xs text-white"
              >
                {KEY_OPTIONS.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-[#A1A1AA]" htmlFor="length-select">
                Length
              </label>
              <select
                id="length-select"
                value={params.duration}
                onChange={(e) => onParamsChange({ duration: Number(e.target.value) })}
                className="w-full bg-[#09090A] border border-white/[0.08] rounded-lg px-2.5 py-2 text-xs text-white font-mono"
              >
                {DURATIONS.map((d) => (
                  <option key={d.seconds} value={d.seconds} disabled={d.seconds > durationCap}>
                    {d.label}
                    {d.seconds > durationCap ? ' (over GPU cap)' : ''}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Chord Track (Phase 3): prompt guidance, honestly labeled */}
          <ChordTrackEditor
            progression={chordProgression}
            onChange={onChordProgressionChange}
            keyScale={params.keyScale}
            bpm={params.bpm}
            appliesTo="the generation prompt and caption"
          />

          {/* Vocal Toggle */}
          <div className="space-y-1.5">
            <span className="text-[11px] font-medium text-[#A1A1AA] block">Vocal</span>
            <div className="grid grid-cols-2 gap-1.5 p-1 bg-[#09090A] rounded-lg border border-white/[0.06]">
              <button
                type="button"
                onClick={() => onParamsChange({ instrumental: true })}
                className={`flex items-center justify-center gap-1.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  params.instrumental
                    ? 'bg-white/[0.14] text-white border border-white/25'
                    : 'text-[#7E7E87] hover:text-white border border-transparent'
                }`}
              >
                <MicOff className="w-3.5 h-3.5" />
                No Vocals
              </button>
              <button
                type="button"
                onClick={() => onParamsChange({ instrumental: false })}
                className={`flex items-center justify-center gap-1.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  !params.instrumental
                    ? 'bg-white/[0.14] text-white border border-white/25'
                    : 'text-[#7E7E87] hover:text-white border border-transparent'
                }`}
              >
                <Mic className="w-3.5 h-3.5" />
                With Vocals
              </button>
            </div>
          </div>

          {/* Language & Batch Variations */}
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-[#A1A1AA]" htmlFor="lang-select">
              Language
            </label>
            <select
              id="lang-select"
              value={params.language}
              onChange={(e) => onParamsChange({ language: e.target.value })}
              className="w-full bg-[#09090A] border border-white/[0.08] rounded-lg px-2.5 py-2 text-xs text-white"
            >
              {LANGUAGE_OPTIONS.map((lang) => (
                <option key={lang} value={lang}>
                  {lang}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <span className="text-[11px] font-medium text-[#A1A1AA] block">
              Number of Variations
            </span>
            <div className="grid grid-cols-3 gap-1.5">
              {[1, 2, 3].map((n) => (
                <button
                  key={n}
                  type="button"
                  disabled={n > batchCap}
                  title={n > batchCap ? `GPU cap: max ${batchCap} takes on this card` : undefined}
                  onClick={() => onParamsChange({ batchSize: n })}
                  className={`py-1.5 rounded-lg text-xs font-mono font-medium border transition-colors ${
                    n > batchCap
                      ? 'bg-[#09090A] text-[#4B4B52] border-white/[0.04] cursor-not-allowed'
                      : params.batchSize === n
                        ? 'bg-white/[0.14] text-white border-white/35'
                        : 'bg-[#09090A] text-[#7E7E87] border-white/[0.06] hover:text-white'
                  }`}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>

          {caps && (
            <p className="text-[11px] text-[#7E7E87]">
              GPU {caps.tier} · {vramGb.toFixed(0)} GB VRAM · max {durationCap}s · max {batchCap}{' '}
              take{batchCap > 1 ? 's' : ''}
              {withLm ? ' with LM' : ' without LM'}
              {caps.availableLmModels.length
                ? ` · LM allowed: ${caps.availableLmModels.map((m) => m.replace('acestep-5Hz-lm-', '')).join(', ')}`
                : ' · no LM on this tier'}
            </p>
          )}

          {/* Optional Advanced ACE-Step Parameters */}
          {showAdvanced && (
            <div className="space-y-2.5 pt-2 border-t border-white/[0.08]">
              <div className="flex items-center justify-between text-xs">
                <span className="text-[#A1A1AA]">Inference Steps</span>
                <span className="font-mono tabular-nums text-white">{params.inferenceSteps}</span>
              </div>
              <input
                type="range"
                min={4}
                max={100}
                value={params.inferenceSteps}
                onChange={(e) => onParamsChange({ inferenceSteps: Number(e.target.value) })}
                className="w-full studio-slider"
              />
              <div className="flex items-center justify-between text-xs">
                <span className="text-[#A1A1AA]">Guidance Scale (CFG)</span>
                <span className="font-mono tabular-nums text-white">
                  {params.guidanceScale.toFixed(1)}
                </span>
              </div>
              <input
                type="range"
                min={1}
                max={15}
                step={0.5}
                value={params.guidanceScale}
                onChange={(e) => onParamsChange({ guidanceScale: Number(e.target.value) })}
                className="w-full studio-slider"
              />
              <label className="flex items-center justify-between gap-2 text-xs text-[#CFCFD4] pt-1">
                <span>5Hz LM Thinking (CoT)</span>
                <input
                  type="checkbox"
                  checked={params.thinking}
                  onChange={(e) => onParamsChange({ thinking: e.target.checked })}
                  className="accent-[#F4F4F5] w-4 h-4 rounded"
                />
              </label>
            </div>
          )}

          {/* Primary Matte Hardware Render Button */}
          <div className="mt-auto pt-2 space-y-1.5">
            <button
              type="button"
              disabled={isBusy}
              onClick={onGenerate}
              className="w-full py-3 rounded-md text-sm font-semibold text-[#09090B] bg-[#F4F4F5] hover:bg-white flex items-center justify-center gap-2 transition-colors duration-150 active:scale-[0.99] disabled:opacity-60 border border-[#E4E4E7]/40"
            >
              {isBusy ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{activeJob?.message || 'Generating...'}</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" />
                  <span>Generate Song</span>
                </>
              )}
            </button>
            {isBusy && onCancelJob && (
              <button
                type="button"
                onClick={onCancelJob}
                className="w-full py-2 rounded-md text-xs font-semibold bg-[#E5484D]/15 hover:bg-[#E5484D]/25 border border-[#E5484D]/40 text-[#FFD7D9] transition-colors"
              >
                Cancel — I changed my mind
              </button>
            )}
            <p className="text-center text-[11px] text-[#7E7E87]">
              {apiConnected
                ? `Live API · ${params.inferenceSteps} steps · ${params.batchSize} take${params.batchSize > 1 ? 's' : ''}`
                : `Engine not connected · start it in Setup & Control`}
            </p>
          </div>
        </section>
      </div>

      {/* Featured Waveform Card matching Reference 1 */}
      <section
        id="waveform-preview"
        className="bg-[#141416] border border-white/[0.09] rounded-lg p-5 space-y-4 overflow-hidden min-w-0 w-full"
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <button
              type="button"
              onClick={onTogglePlay}
              aria-label={isPlaying ? 'Pause active song' : 'Play active song'}
              className="w-11 h-11 rounded-md bg-white/[0.08] hover:bg-[#F4F4F5] text-white hover:text-[#09090B] flex items-center justify-center transition-colors shrink-0 border border-white/15"
            >
              {isPlaying ? (
                <Pause className="w-4 h-4 fill-current" />
              ) : (
                <Play className="w-4 h-4 fill-current ml-0.5" />
              )}
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="text-base font-display font-semibold text-white truncate">
                  {activeTrack.title}
                </h3>
                {activeTrack.variationLabel && (
                  <span className="text-[11px] font-mono text-[#E4E4E7]">
                    {activeTrack.variationLabel}
                  </span>
                )}
              </div>
              <p className="text-xs text-[#7E7E87] truncate">
                {activeTrack.id === 'empty'
                  ? 'Create a song above, or import an audio file to get started.'
                  : `${activeTrack.genre} · ${activeTrack.mood} · ${activeTrack.bpm} BPM · ${activeTrack.keyScale} · ${
                      !activeTrack.audioUrl
                        ? 'No audio yet'
                        : activeTrack.source === 'api'
                          ? 'ACE-Step Audio'
                          : 'Imported Audio'
                    }`}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onOpenInStems(activeTrack)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white/[0.1] hover:bg-white/[0.16] text-[#F4F4F5] border border-white/18 transition-colors whitespace-nowrap"
            >
              <Layers className="w-3.5 h-3.5" />
              Open in Studio
            </button>
            <button
              type="button"
              onClick={() => onToggleLike(activeTrack.id)}
              aria-label="Toggle favorite"
              className={`p-2 rounded-lg border transition-colors ${
                activeTrack.liked
                  ? 'text-[#F4F4F5] border-white/22 bg-white/[0.07]'
                  : 'text-[#7E7E87] border-white/[0.08] hover:text-white'
              }`}
            >
              <Heart className={`w-4 h-4 ${activeTrack.liked ? 'fill-current' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => {
                void onDownloadWav(activeTrack);
              }}
              aria-label="Download WAV"
              className="p-2 rounded-lg border border-white/[0.08] text-[#A1A1AA] hover:text-white transition-colors"
              title="Export stereo WAV"
            >
              <Download className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="w-full min-w-0 overflow-hidden rounded-lg bg-[#09090A]/60 px-2 py-2 border border-white/[0.05]">
          {waveformStatus?.state === 'loading' && !activeTrack.waveform.length && (
            <div className="text-xs text-[#A1A1AA] pb-1">Decoding waveform from the real audio…</div>
          )}
          {waveformStatus?.state === 'error' && !activeTrack.waveform.length && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#FFD7D9] pb-1" role="alert">
              <span>Waveform failed: {waveformStatus.message}</span>
              {onRetryWaveform && (
                <button type="button" onClick={onRetryWaveform}
                  className="px-2.5 py-1 rounded-md bg-white/[0.1] border border-white/25 text-white font-semibold">
                  Retry waveform
                </button>
              )}
            </div>
          )}
          <WaveformBar
            peaks={activeTrack.waveform}
            progress={activeProgress}
            height={80}
            barCount={112}
            variant="hero"
            onSeek={(ratio) => onSeek(ratio * activeTrack.duration)}
          />
        </div>

        <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-[#7E7E87]">
          <span>{formatTime(currentTime)}</span>
          <span>{formatTime(activeTrack.duration)}</span>
        </div>
      </section>

      {/* Generated Variations List matching Reference 1 */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-white">Generated Variations</h3>
          <span className="text-xs text-[#7E7E87]">
            {variations.length} take{variations.length === 1 ? '' : 's'}
          </span>
        </div>

        <div className="divide-y divide-white/[0.06] bg-[#141416] border border-white/[0.08] rounded-xl overflow-hidden">
          {variations.length === 0 && (
            <p className="px-4 py-6 text-center text-xs text-[#7E7E87]">
              No takes yet. Generate a song above, or import audio, and it will appear here.
            </p>
          )}
          {variations.map((track) => {
            const isCurrent = track.id === activeTrack.id;
            return (
              <div
                key={track.id}
                className={`flex flex-wrap md:flex-nowrap items-center gap-3.5 px-4 py-3 transition-colors ${
                  isCurrent ? 'bg-[#F4F4F5]/[0.08]' : 'hover:bg-white/[0.025]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onPlayTrack(track)}
                  aria-label={`Play ${track.title} ${track.variationLabel || ''}`}
                  className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 transition-colors ${
                    isCurrent && isPlaying
                      ? 'bg-[#F4F4F5] text-[#09090B]'
                      : 'bg-white/[0.07] hover:bg-[#F4F4F5] text-white hover:text-[#09090B]'
                  }`}
                >
                  {isCurrent && isPlaying ? (
                    <Pause className="w-3.5 h-3.5 fill-current" />
                  ) : (
                    <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                  )}
                </button>

                <img
                  src={track.coverUrl}
                  alt={track.title}
                  referrerPolicy="no-referrer"
                  className="w-9 h-9 rounded-md object-cover shrink-0 bg-[#222226]"
                />

                <div className="min-w-[170px] max-w-[230px]">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-white truncate">{track.title}</span>
                    {track.variationLabel && (
                      <span className="text-[10px] font-mono text-[#E4E4E7]">
                        {track.variationLabel}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-[#7E7E87] truncate tabular-nums">
                    {track.genre} · {track.bpm} BPM · {track.keyScale} · {formatTime(track.duration)}
                  </p>
                </div>

                <div className="hidden lg:block flex-1 px-2 min-w-0 overflow-hidden">
                  <WaveformBar
                    peaks={track.waveform}
                    progress={isCurrent ? activeProgress : 0}
                    height={30}
                    barCount={64}
                    variant="mini"
                    onSeek={(ratio) => {
                      if (!isCurrent) onPlayTrack(track);
                      onSeek(ratio * track.duration);
                    }}
                  />
                </div>

                <div className="flex items-center gap-1.5 ml-auto">
                  <button
                    type="button"
                    onClick={() => onOpenInStems(track)}
                    className="px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-white/[0.05] hover:bg-white/[0.14] text-[#CFCFD4] hover:text-white transition-colors whitespace-nowrap"
                  >
                    Stems
                  </button>
                  <button
                    type="button"
                    onClick={() => onToggleLike(track.id)}
                    aria-label="Toggle like"
                    className={`p-1.5 rounded-lg transition-colors ${
                      track.liked ? 'text-[#F4F4F5]' : 'text-[#7E7E87] hover:text-white'
                    }`}
                  >
                    <Heart className={`w-4 h-4 ${track.liked ? 'fill-current' : ''}`} />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void onDownloadWav(track);
                    }}
                    aria-label="Download WAV"
                    className="p-1.5 rounded-lg text-[#7E7E87] hover:text-white transition-colors"
                  >
                    <Download className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(track.prompt).catch(() => {});
                      onNotify('Style prompt copied to clipboard.');
                    }}
                    aria-label="Copy prompt"
                    className="p-1.5 rounded-lg text-[#7E7E87] hover:text-white transition-colors text-xs"
                    title="Copy style prompt"
                  >
                    Copy
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
};
