import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight, Check, ChevronDown, Download, Heart, Image as ImageIcon, Layers,
  Loader2, Mic, MicOff, Music2, Pause, Play, Shuffle, SlidersHorizontal,
  Sparkles, Upload, Wand2, X,
} from 'lucide-react';
import {
  GENRE_OPTIONS, KEY_OPTIONS, LANGUAGE_OPTIONS, MOOD_OPTIONS, THEME_OPTIONS,
  TRACK_CLASSES, formatTime,
} from '../data/aceCatalog';
import type {
  AceModelSpec, AceTaskType, ActiveJob, ChordProgression, GenerationParams, StudioTrack,
} from '../types/studio';
import { ChordTrackEditor } from './ChordTrackEditor';
import { WaveformBar } from './WaveformBar';
import { gpuCapsForVram, maxBatch, maxDuration } from '../lib/gpuCaps';
import { capsForHardware } from '../lib/caps';
import { hasUsablePeaks } from '../lib/waveform';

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
  chordProgression?: ChordProgression;
  onChordProgressionChange: (progression: ChordProgression | undefined) => void;
  /** Auto-poster after generation (real App state). */
  autoPoster?: boolean;
  onAutoPosterChange?: (v: boolean) => void;
}

const TASKS: { id: AceTaskType; label: string; hint: string }[] = [
  { id: 'text2music', label: 'Text to Music', hint: 'Generate a full stereo song from lyrics and tags' },
  { id: 'cover', label: 'Cover', hint: 'Re-style melody and harmony from source audio' },
  { id: 'repaint', label: 'Repaint', hint: 'Regenerate a specific time range seamlessly' },
  { id: 'extract', label: 'Extract Stem', hint: 'Isolate one instrument class using Base model' },
  { id: 'lego', label: 'Lego Layer', hint: 'Add a new instrument track onto existing audio' },
  { id: 'complete', label: 'Complete', hint: 'Build full accompaniment around a single stem' },
];
const DURATIONS = [45, 90, 150, 210, 300, 480];
const SECTIONS = ['[Intro]', '[Verse 1]', '[Pre-Chorus]', '[Chorus]', '[Bridge]', '[Drop]', '[Outro]'];
const CUES = ['[Intimate, Breathless]', '[Powerful Belt]', '[Whispered]', '[Layered Harmonies]'];
const INSTRUMENTS = ['santur', 'tar', 'setar', 'daf', 'tombak', 'kamancheh', 'oud', 'piano', 'electric guitar', '808 drums', 'analog synth', 'strings', 'ney'];
const ERAS = ['modern radio', '90s', '80s analog', '70s warm', 'cinematic', 'lo-fi'];
const LANGUAGES = [...LANGUAGE_OPTIONS.filter((l) => l !== 'Instrumental'), 'Uzbek', 'Turkish', 'Kurdish', 'Azerbaijani', 'Custom'];
const PRESETS = [
  { label: 'Persian Pop', text: 'Modern Persian pop, santur and tar over punchy electronic drums, emotional male vocal, wide radio mix.' },
  { label: 'Uplifting Pop', text: 'Uplifting modern pop track, crisp 808 drums, glowing analog synths, bright female vocal, radio-ready wide stereo mix.' },
  { label: 'Chill Lo-Fi', text: 'Chill lo-fi hip-hop beat, rainy vinyl crackle, dusty Rhodes piano chords, warm mellow bass, brushed snare, instrumental.' },
  { label: 'Cinematic Rock', text: 'Dark cinematic alt-rock, heavy reverb guitars, anthemic male vocal, booming acoustic drums, dynamic chorus drop.' },
];

const chip = (on: boolean) =>
  `px-3 py-1.5 rounded-full text-xs font-medium border transition-all whitespace-nowrap ${
    on ? 'bg-white text-black border-white shadow-[0_0_18px_rgba(255,255,255,0.25)]'
       : 'bg-white/[0.04] text-[#B8B8C0] border-white/[0.08] hover:border-white/30 hover:text-white'}`;
const card = 'rounded-2xl border border-white/[0.08] bg-[#121214]/90 backdrop-blur p-5';
const label = 'text-[11px] font-semibold uppercase tracking-[0.14em] text-[#8E8E98]';
const input = 'w-full bg-black/50 border border-white/[0.1] rounded-xl px-3 py-2.5 text-sm text-white focus:border-white/50 focus:outline-none';

function Toggle({ on, onClick, title, hint }: { on: boolean; onClick: () => void; title: string; hint: string }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on}
      className={`flex-1 min-w-[130px] text-left rounded-xl border p-3 transition-all ${on ? 'border-white/50 bg-white/[0.09]' : 'border-white/[0.08] bg-black/30 opacity-60 hover:opacity-90'}`}>
      <span className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-white">{title}</span>
        <span className={`w-8 h-[18px] rounded-full p-[2px] transition-colors ${on ? 'bg-emerald-400' : 'bg-white/15'}`}>
          <span className={`block w-[14px] h-[14px] rounded-full bg-white transition-transform ${on ? 'translate-x-[14px]' : ''}`} />
        </span>
      </span>
      <span className="block mt-1 text-[11px] leading-snug text-[#9A9AA4]">{hint}</span>
    </button>
  );
}

export const CreateView: React.FC<CreateViewProps> = (p) => {
  const { params, onParamsChange } = p;
  const [formatting, setFormatting] = useState(false);
  const [randomizing, setRandomizing] = useState(false);
  const [advanced, setAdvanced] = useState(() => {
    try { return localStorage.getItem('create-advanced') === '1'; } catch { return false; }
  });
  const [finish, setFinish] = useState(() => {
    try { return JSON.parse(localStorage.getItem('create-finish') || '{"rvc":true,"makeup":true}'); }
    catch { return { rvc: true, makeup: true }; }
  });
  const fileRef = useRef<HTMLInputElement | null>(null);
  const refRef = useRef<HTMLInputElement | null>(null);
  const lyricsRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => { try { localStorage.setItem('create-advanced', advanced ? '1' : '0'); } catch { /* noop */ } }, [advanced]);
  useEffect(() => { try { localStorage.setItem('create-finish', JSON.stringify(finish)); } catch { /* noop */ } }, [finish]);

  const isBusy = !!p.activeJob && ['queued', 'planning', 'generating'].includes(p.activeJob.status);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !isBusy) { e.preventDefault(); p.onGenerate(); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') { e.preventDefault(); lyricsRef.current?.focus(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const caps = gpuCapsForVram(p.vramGb);
  const hardCaps = capsForHardware({ vramGb: p.vramGb });
  const withLm = params.thinking || params.creationMode === 'simple';
  const durationCap = caps ? maxDuration(caps, withLm) : 600;
  const batchCap = caps ? maxBatch(caps, withLm) : 8;
  const needsSource = params.taskType !== 'text2music';
  const needsTrackClass = ['extract', 'lego', 'complete'].includes(params.taskType);
  const progress = p.activeTrack.duration > 0 ? Math.min(1, p.currentTime / p.activeTrack.duration) : 0;
  const modelReady = p.activeModel.downloaded;
  const nextAction = !p.apiConnected ? 'Engine starts itself — watch the status banner'
    : !modelReady ? `Download ${p.activeModel.name} in Models`
    : isBusy ? 'Generation running — watch the panel above' : 'Ready — press Generate';

  const toggleList = (list: string[], item: string, limit = 3) =>
    list.includes(item) ? list.filter((x) => x !== item)
      : list.length >= limit ? [...list.slice(1), item] : [...list, item];
  const appendPrompt = (tag: string) => {
    const cur = (params.creationMode === 'simple' ? params.simpleDescription : params.prompt).trim();
    if (cur.toLowerCase().includes(tag.toLowerCase())) return;
    const next = (cur ? `${cur.replace(/,\s*$/, '')}, ${tag}` : tag).slice(0, 1000);
    onParamsChange(params.creationMode === 'simple' ? { simpleDescription: next } : { prompt: next });
  };
  const insertSection = (tag: string) =>
    onParamsChange({ lyrics: params.lyrics.trimEnd() ? `${params.lyrics.trimEnd()}\n\n${tag}\n` : `${tag}\n` });
  const promptValue = params.creationMode === 'simple' ? params.simpleDescription : params.prompt;

  const pipeline = [
    { icon: Music2, title: 'Song', hint: `${params.duration}s · ${params.bpm} BPM`, on: true },
    { icon: ImageIcon, title: 'Poster', hint: 'Auto cover after the song, then model off', on: p.autoPoster ?? true },
    { icon: Mic, title: 'My Voice', hint: 'RVC clone, isolated, music suspended', on: finish.rvc },
    { icon: Sparkles, title: 'Finished song', hint: 'Makeup, fit, mix & master', on: finish.makeup },
  ];

  return (
    <div className="relative px-4 sm:px-6 lg:px-8 py-6 pb-16 max-w-[1500px] mx-auto w-full">
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-[420px] bg-[radial-gradient(60%_100%_at_30%_0%,rgba(124,58,237,0.22),transparent),radial-gradient(50%_100%_at_80%_0%,rgba(14,165,233,0.16),transparent)]" />
      <div className="relative space-y-5">
        {/* Hero composer */}
        <header className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="min-w-0 flex-1">
              <p className={label}>Create · ACE-Step 1.5 · fully local</p>
              <input value={p.songTitle} onChange={(e) => p.onSongTitleChange(e.target.value)}
                placeholder="Name your song…" aria-label="Song title"
                className="mt-1 w-full max-w-[640px] bg-transparent text-3xl sm:text-4xl font-display font-bold tracking-tight text-white placeholder-[#4B4B55] focus:outline-none border-b border-transparent focus:border-white/30 pb-1" />
            </div>
            <div className="flex items-center gap-2">
              <div className="flex p-1 rounded-full bg-white/[0.05] border border-white/[0.08]" role="tablist" aria-label="Creation mode">
                {(['simple', 'custom'] as const).map((m) => (
                  <button key={m} type="button" onClick={() => onParamsChange({ creationMode: m })}
                    className={`px-4 py-1.5 rounded-full text-xs font-semibold capitalize transition-all ${params.creationMode === m ? 'bg-white text-black' : 'text-[#9A9AA4] hover:text-white'}`}>
                    {m}
                  </button>
                ))}
              </div>
              <button type="button" disabled={randomizing}
                onClick={async () => { setRandomizing(true); try { await p.onRandomSample(); } finally { setRandomizing(false); } }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-medium bg-white/[0.05] border border-white/[0.1] text-[#E4E4E7] hover:bg-white/[0.12] disabled:opacity-50">
                {randomizing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Shuffle className="w-3.5 h-3.5" />} Surprise me
              </button>
            </div>
          </div>

          <section className={`${card} !p-0 overflow-hidden border-white/[0.14] shadow-[0_20px_60px_rgba(0,0,0,0.45)]`}>
            <textarea
              value={promptValue} rows={4} aria-label="Describe your song"
              onChange={(e) => onParamsChange(params.creationMode === 'simple'
                ? { simpleDescription: e.target.value.slice(0, 1000) }
                : { prompt: e.target.value.slice(0, 1000) })}
              placeholder={params.creationMode === 'simple'
                ? 'Describe the song in your head — genre, mood, instruments, voice, era… e.g. “Persian pop with santur, emotional vocal, night drive”'
                : 'Style & sound prompt — instruments, vocal timbre, drum groove, mix and era…'}
              className="w-full min-h-[132px] bg-transparent px-5 pt-5 text-[17px] leading-relaxed text-white placeholder-[#55555F] resize-y focus:outline-none" />
            <div className="flex flex-wrap items-center gap-1.5 px-5 pb-4">
              {PRESETS.map((preset) => (
                <button key={preset.label} type="button" className={chip(false)}
                  onClick={() => onParamsChange(params.creationMode === 'simple' ? { simpleDescription: preset.text } : { prompt: preset.text })}>
                  {preset.label}
                </button>
              ))}
              <span className="ml-auto text-[11px] font-mono text-[#66666F]">{promptValue.length} / 1000 · Ctrl+Enter to generate</span>
            </div>
          </section>

          {/* Readiness strip */}
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border border-white/[0.08] bg-black/40 px-4 py-2.5 text-xs">
            <span className="inline-flex items-center gap-1.5">
              <span className={`w-2 h-2 rounded-full ${p.apiConnected ? 'bg-emerald-400' : 'bg-amber-400'}`} />
              Engine {p.apiConnected ? 'connected' : 'not connected'}
            </span>
            <span className="text-[#B8B8C0]">{p.activeModel.name}{modelReady ? '' : ' · not downloaded'}</span>
            <span className="text-[#B8B8C0]">LM {p.activeLmModel.name.replace('5Hz LM Planner ', '')}</span>
            <span className="text-[#B8B8C0]">{p.vramGb > 0 ? `${p.vramGb.toFixed(0)} GB VRAM · max ${durationCap}s · ${batchCap} take${batchCap > 1 ? 's' : ''} · ${hardCaps.maxSteps} steps` : 'No GPU detected — generation blocked by caps'}</span>
            <span className="ml-auto font-medium text-white">{nextAction}</span>
            <button type="button" onClick={() => p.onOpenModels('all')} className="text-[#9A9AA4] hover:text-white underline underline-offset-2">Models</button>
          </div>
        </header>

        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* Left: lyrics + style */}
          <div className="xl:col-span-7 space-y-5 min-w-0">
            <section className={card}>
              <div className="flex items-center justify-between gap-3 mb-3">
                <h2 className="text-base font-semibold text-white">Lyrics</h2>
                <div className="flex items-center gap-3 text-xs">
                  <button type="button" onClick={p.onOpenLyricsLab} className="text-[#B8B8C0] hover:text-white">Lyrics Lab</button>
                  <button type="button" disabled={formatting || params.instrumental}
                    onClick={async () => { setFormatting(true); try { await p.onFormatLyrics(); } finally { setFormatting(false); } }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/[0.07] border border-white/[0.1] text-white disabled:opacity-40">
                    {formatting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5" />} Format
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5 mb-2">
                {SECTIONS.map((t) => <button key={t} type="button" onClick={() => insertSection(t)} className={`${chip(false)} font-mono !px-2.5`}>{t}</button>)}
              </div>
              <div className="flex flex-wrap gap-1.5 mb-3">
                {CUES.map((t) => <button key={t} type="button" onClick={() => insertSection(t)} className={`${chip(false)} font-mono !px-2.5 opacity-80`}>{t}</button>)}
              </div>
              <textarea ref={lyricsRef} value={params.instrumental ? '[Instrumental]' : params.lyrics}
                disabled={params.instrumental} aria-label="Lyrics"
                onChange={(e) => onParamsChange({ lyrics: e.target.value.slice(0, 3000) })}
                placeholder={'[Verse 1]\nWrite your verse…\n\n[Chorus]\n[Powerful Belt]\nYour hook here…'}
                className="w-full min-h-[240px] bg-black/50 border border-white/[0.08] rounded-xl p-4 text-sm leading-relaxed text-[#ECECEF] placeholder-[#4B4B55] resize-y focus:border-white/40 focus:outline-none disabled:opacity-50" />
              <p className="mt-2 text-[11px] text-[#777780]">Section tags on their own line. Ctrl+L jumps here. <span className="float-right font-mono">{params.instrumental ? 14 : params.lyrics.length} / 3000</span></p>
            </section>

            <section className={card}>
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-base font-semibold text-white">Style</h2>
                <button type="button" className="text-xs text-[#8E8E98] hover:text-white"
                  onClick={() => onParamsChange({ genres: [], moods: [], themes: [] })}>Clear</button>
              </div>
              {([['Genre', GENRE_OPTIONS.slice(0, 12), params.genres, 'genres'],
                 ['Mood', MOOD_OPTIONS.slice(0, 9), params.moods, 'moods'],
                 ['Theme', THEME_OPTIONS.slice(0, 9), params.themes, 'themes']] as const).map(([name, opts, sel, key]) => (
                <div key={name} className="mb-4 last:mb-0">
                  <p className={`${label} mb-2`}>{name}</p>
                  <div className="flex flex-wrap gap-1.5">
                    {opts.map((o) => (
                      <button key={o} type="button" aria-pressed={sel.includes(o)} className={chip(sel.includes(o))}
                        onClick={() => onParamsChange({ [key]: toggleList([...sel], o) } as Partial<GenerationParams>)}>{o}</button>
                    ))}
                  </div>
                </div>
              ))}
              <p className={`${label} mb-2 mt-4`}>Instruments & era — tap to add to prompt</p>
              <div className="flex flex-wrap gap-1.5">
                {[...INSTRUMENTS, ...ERAS].map((t) => (
                  <button key={t} type="button" className={chip(promptValue.toLowerCase().includes(t.toLowerCase()))}
                    onClick={() => appendPrompt(t)}>+ {t}</button>
                ))}
              </div>
            </section>
          </div>

          {/* Right: settings + pipeline + generate */}
          <div className="xl:col-span-5 space-y-5 min-w-0 xl:sticky xl:top-4">
            <section className={card}>
              <h2 className="text-base font-semibold text-white mb-4">Song settings</h2>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={label} htmlFor="create-task">Task</label>
                  <select id="create-task" value={params.taskType} className={`${input} mt-1.5`}
                    onChange={(e) => onParamsChange({ taskType: e.target.value as AceTaskType })}>
                    {TASKS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                  </select>
                </div>
                <div>
                  <label className={label} htmlFor="create-lang">Vocal language</label>
                  <select id="create-lang" value={params.language} className={`${input} mt-1.5`}
                    onChange={(e) => onParamsChange({ language: e.target.value })}>
                    {LANGUAGES.map((l) => <option key={l} value={l}>{l}</option>)}
                  </select>
                </div>
              </div>
              <p className="mt-1.5 text-[11px] text-[#777780]">{TASKS.find((t) => t.id === params.taskType)?.hint}</p>
              {needsTrackClass && (
                <div className="mt-3">
                  <label className={label} htmlFor="create-stem">Target stem</label>
                  <select id="create-stem" value={params.targetTrackClass} className={`${input} mt-1.5`}
                    onChange={(e) => onParamsChange({ targetTrackClass: e.target.value as GenerationParams['targetTrackClass'] })}>
                    {TRACK_CLASSES.map((tc) => <option key={tc.id} value={tc.id}>{tc.label}</option>)}
                  </select>
                </div>
              )}

              <div className="mt-5">
                <div className="flex justify-between text-xs"><span className={label}>Tempo</span>
                  <span className="font-mono text-white">{params.bpm} BPM</span></div>
                <input type="range" min={30} max={240} value={params.bpm} aria-label="Tempo BPM"
                  onChange={(e) => onParamsChange({ bpm: Number(e.target.value) })} className="w-full studio-slider mt-2" />
              </div>
              <div className="grid grid-cols-2 gap-3 mt-4">
                <div>
                  <label className={label} htmlFor="create-key">Key</label>
                  <select id="create-key" value={params.keyScale} className={`${input} mt-1.5`}
                    onChange={(e) => onParamsChange({ keyScale: e.target.value })}>
                    {KEY_OPTIONS.map((k) => <option key={k} value={k}>{k}</option>)}
                  </select>
                </div>
                <div>
                  <span className={label}>Vocals</span>
                  <div className="mt-1.5 grid grid-cols-2 gap-1 p-1 rounded-xl bg-black/50 border border-white/[0.08]">
                    <button type="button" aria-pressed={!params.instrumental} onClick={() => onParamsChange({ instrumental: false })}
                      className={`py-2 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1 ${!params.instrumental ? 'bg-white text-black' : 'text-[#8E8E98]'}`}>
                      <Mic className="w-3.5 h-3.5" /> On
                    </button>
                    <button type="button" aria-pressed={params.instrumental} onClick={() => onParamsChange({ instrumental: true })}
                      className={`py-2 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1 ${params.instrumental ? 'bg-white text-black' : 'text-[#8E8E98]'}`}>
                      <MicOff className="w-3.5 h-3.5" /> Off
                    </button>
                  </div>
                </div>
              </div>

              <div className="mt-4">
                <span className={label}>Length · cap {durationCap}s on this GPU</span>
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {DURATIONS.map((s) => (
                    <button key={s} type="button" disabled={s > durationCap} aria-pressed={params.duration === s}
                      title={s > durationCap ? 'Over GPU cap' : undefined}
                      onClick={() => onParamsChange({ duration: s })}
                      className={`${chip(params.duration === s)} font-mono disabled:opacity-30 disabled:cursor-not-allowed`}>
                      {formatTime(s)}
                    </button>
                  ))}
                </div>
              </div>
              <div className="mt-4">
                <span className={label}>Takes · cap {batchCap}</span>
                <div className="flex gap-1.5 mt-2">
                  {[1, 2, 3].map((n) => (
                    <button key={n} type="button" disabled={n > batchCap} aria-pressed={params.batchSize === n}
                      onClick={() => onParamsChange({ batchSize: n })}
                      className={`${chip(params.batchSize === n)} font-mono disabled:opacity-30 disabled:cursor-not-allowed`}>{n}</button>
                  ))}
                </div>
              </div>

              <div className="mt-5">
                <ChordTrackEditor progression={p.chordProgression} onChange={p.onChordProgressionChange}
                  keyScale={params.keyScale} bpm={params.bpm} appliesTo="the generation prompt and caption" />
              </div>

              {/* Source / reference */}
              <input ref={fileRef} type="file" accept=".wav,.mp3,.flac,.ogg,.m4a" className="hidden"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) p.onImportAudioFile(f); e.target.value = ''; }} />
              <input ref={refRef} type="file" accept=".wav,.mp3,.flac,.ogg,.m4a" className="hidden"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) p.onImportRefAudioFile(f); e.target.value = ''; }} />
              <div onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) p.onImportAudioFile(f); }}
                className={`mt-4 rounded-xl border border-dashed p-3.5 text-center ${needsSource && !params.sourceAudioFile ? 'border-amber-400/60 bg-amber-400/[0.05]' : 'border-white/15 bg-white/[0.02]'}`}>
                {params.sourceAudioFile ? (
                  <div className="flex items-center justify-between gap-2 text-left">
                    <span className="text-xs text-white truncate">{params.sourceAudioName}</span>
                    <button type="button" aria-label="Remove source audio" className="text-[#9A9AA4] hover:text-white"
                      onClick={() => onParamsChange({ sourceAudioName: undefined, sourceAudioUrl: undefined, sourceAudioFile: undefined })}>
                      <X className="w-4 h-4" /></button>
                  </div>
                ) : (
                  <button type="button" onClick={() => fileRef.current?.click()} className="text-xs text-[#D4D4D8]">
                    <Upload className="w-4 h-4 mx-auto mb-1" />
                    {needsSource ? 'Source audio required for this task — drop or click' : 'Drop source audio (optional)'}
                  </button>
                )}
              </div>
              <div className="mt-2 flex items-center justify-between gap-2 text-xs px-1">
                <span className="text-[#9A9AA4] truncate">{params.referenceAudioName || 'Reference audio (style timbre, optional)'}</span>
                {params.referenceAudioName
                  ? <button type="button" aria-label="Clear reference audio" className="text-[#9A9AA4] hover:text-white"
                      onClick={() => onParamsChange({ referenceAudioName: undefined, referenceAudioUrl: undefined, referenceAudioFile: undefined })}><X className="w-3.5 h-3.5" /></button>
                  : <button type="button" onClick={() => refRef.current?.click()} className="text-white underline underline-offset-2 shrink-0">Select</button>}
              </div>

              <button type="button" onClick={() => setAdvanced((v) => !v)} aria-expanded={advanced}
                className="mt-5 w-full flex items-center justify-between text-xs font-semibold text-[#B8B8C0] hover:text-white">
                <span className="inline-flex items-center gap-1.5"><SlidersHorizontal className="w-3.5 h-3.5" /> Advanced</span>
                <ChevronDown className={`w-4 h-4 transition-transform ${advanced ? 'rotate-180' : ''}`} />
              </button>
              {advanced && (
                <div className="mt-3 space-y-4 border-t border-white/[0.08] pt-4">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className={label} htmlFor="create-model">DiT model</label>
                      <select id="create-model" value={p.activeModel.id} className={`${input} mt-1.5`}
                        onChange={(e) => { const m = p.models.find((x) => x.id === e.target.value); if (m) p.onLoadModel(m); }}>
                        {p.models.filter((m) => m.category === 'dit' || m.category === 'dit-xl')
                          .map((m) => <option key={m.id} value={m.id}>{m.name}{m.downloaded ? '' : ' (not downloaded)'}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className={label} htmlFor="create-lm">LM planner</label>
                      <select id="create-lm" value={p.activeLmModel.id} className={`${input} mt-1.5`}
                        onChange={(e) => { const m = p.models.find((x) => x.id === e.target.value); if (m) p.onLoadModel(m); }}>
                        {p.models.filter((m) => m.category === 'lm')
                          .map((m) => <option key={m.id} value={m.id}>{m.name}{m.downloaded ? '' : ' (not downloaded)'}</option>)}
                      </select>
                    </div>
                  </div>
                  <div>
                    <div className="flex justify-between text-xs"><span className={label}>Steps · cap {hardCaps.maxSteps}</span>
                      <span className="font-mono text-white">{Math.min(params.inferenceSteps, hardCaps.maxSteps || params.inferenceSteps)}</span></div>
                    <input type="range" min={4} max={Math.max(4, hardCaps.maxSteps)} value={Math.min(params.inferenceSteps, hardCaps.maxSteps || params.inferenceSteps)}
                      aria-label="Inference steps" className="w-full studio-slider mt-2"
                      onChange={(e) => onParamsChange({ inferenceSteps: Number(e.target.value) })} />
                  </div>
                  <div>
                    <div className="flex justify-between text-xs"><span className={label}>Guidance</span>
                      <span className="font-mono text-white">{params.guidanceScale.toFixed(1)}</span></div>
                    <input type="range" min={1} max={15} step={0.5} value={params.guidanceScale} aria-label="Guidance scale"
                      className="w-full studio-slider mt-2" onChange={(e) => onParamsChange({ guidanceScale: Number(e.target.value) })} />
                  </div>
                  <div className="grid grid-cols-2 gap-3 items-end">
                    <div>
                      <label className={label} htmlFor="create-seed">Seed</label>
                      <input id="create-seed" type="number" value={params.seed} disabled={params.useRandomSeed}
                        className={`${input} mt-1.5 font-mono disabled:opacity-40`}
                        onChange={(e) => onParamsChange({ seed: Number(e.target.value) })} />
                    </div>
                    <label className="flex items-center gap-2 text-xs text-[#D4D4D8] pb-2.5">
                      <input type="checkbox" checked={params.useRandomSeed} className="accent-white w-4 h-4"
                        onChange={(e) => onParamsChange({ useRandomSeed: e.target.checked })} /> Random seed
                    </label>
                  </div>
                  <label className="flex items-center justify-between text-xs text-[#D4D4D8]">
                    <span>5Hz LM thinking (CoT)</span>
                    <input type="checkbox" checked={params.thinking} className="accent-white w-4 h-4"
                      onChange={(e) => onParamsChange({ thinking: e.target.checked })} />
                  </label>
                </div>
              )}
            </section>

            {/* Finish pipeline */}
            <section className={card}>
              <h2 className="text-base font-semibold text-white">Finish chain</h2>
              <p className="text-[11px] text-[#8E8E98] mt-1 mb-3">What happens after the song. Poster runs automatically; My Voice + makeup run in Studio → My Voice on the result.</p>
              <div className="flex items-stretch gap-1.5 overflow-x-auto pb-1">
                {pipeline.map((s, i) => (
                  <React.Fragment key={s.title}>
                    <div className={`flex-1 min-w-[104px] rounded-xl border p-3 ${s.on ? 'border-white/35 bg-white/[0.07]' : 'border-white/[0.07] bg-black/30 opacity-45'}`}>
                      <s.icon className="w-4 h-4 text-white" />
                      <p className="mt-1.5 text-xs font-semibold text-white">{s.title}</p>
                      <p className="text-[10px] leading-snug text-[#9A9AA4]">{s.hint}</p>
                    </div>
                    {i < pipeline.length - 1 && <ArrowRight className="w-3.5 h-3.5 self-center shrink-0 text-[#66666F]" />}
                  </React.Fragment>
                ))}
              </div>
              <div className="flex flex-wrap gap-2 mt-3">
                <Toggle on={p.autoPoster ?? true} title="Auto poster" hint="Cover art right after the song"
                  onClick={() => p.onAutoPosterChange?.(!(p.autoPoster ?? true))} />
                <Toggle on={finish.rvc} title="My Voice clone" hint="RVC in Studio → My Voice"
                  onClick={() => setFinish((f: typeof finish) => ({ ...f, rvc: !f.rvc }))} />
                <Toggle on={finish.makeup} title="Makeup & master" hint="Dry vocal → finished song"
                  onClick={() => setFinish((f: typeof finish) => ({ ...f, makeup: !f.makeup }))} />
              </div>
            </section>

            <div className="space-y-2">
              <button type="button" disabled={isBusy} onClick={p.onGenerate}
                className="w-full py-4 rounded-2xl text-base font-bold text-black bg-gradient-to-r from-white via-[#E9E4FF] to-[#BFE3FF] hover:brightness-110 active:scale-[0.99] transition disabled:opacity-60 shadow-[0_12px_40px_rgba(255,255,255,0.15)] inline-flex items-center justify-center gap-2">
                {isBusy
                  ? <><Loader2 className="w-5 h-5 animate-spin" /> {p.activeJob?.message || 'Generating…'}</>
                  : <><Sparkles className="w-5 h-5" /> Generate song</>}
              </button>
              {isBusy && p.onCancelJob && (
                <button type="button" onClick={p.onCancelJob}
                  className="w-full py-2.5 rounded-xl text-xs font-semibold bg-[#E5484D]/15 border border-[#E5484D]/40 text-[#FFD7D9]">
                  Cancel — I changed my mind
                </button>
              )}
              <p className="text-center text-[11px] text-[#777780]">
                {p.apiConnected ? `${params.inferenceSteps} steps · ${params.batchSize} take${params.batchSize > 1 ? 's' : ''} · ${params.language}` : 'Engine activating — see the status banner above'}
              </p>
            </div>
          </div>
        </div>

        {/* Now playing / active result */}
        <section id="waveform-preview" className={card}>
          <div className="flex flex-wrap items-center gap-4">
            <button type="button" onClick={p.onTogglePlay} aria-label={p.isPlaying ? 'Pause' : 'Play'}
              className="w-12 h-12 rounded-full bg-white text-black flex items-center justify-center shrink-0 hover:scale-105 transition">
              {p.isPlaying ? <Pause className="w-5 h-5 fill-current" /> : <Play className="w-5 h-5 fill-current ml-0.5" />}
            </button>
            <div className="min-w-0 flex-1">
              <h3 className="text-base font-semibold text-white truncate">
                {p.activeTrack.title} {p.activeTrack.variationLabel && <span className="text-xs font-mono text-[#9A9AA4]">{p.activeTrack.variationLabel}</span>}
              </h3>
              <p className="text-xs text-[#8E8E98] truncate">
                {p.activeTrack.id === 'empty' ? 'Your finished song will land here.'
                  : `${p.activeTrack.genre} · ${p.activeTrack.mood} · ${p.activeTrack.bpm} BPM · ${p.activeTrack.keyScale}`}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => p.onOpenInStems(p.activeTrack)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold bg-white/[0.08] border border-white/[0.12] text-white hover:bg-white/[0.15]">
                <Layers className="w-3.5 h-3.5" /> Open in Studio
              </button>
              <button type="button" aria-label="Toggle favorite" onClick={() => p.onToggleLike(p.activeTrack.id)}
                className={`p-2.5 rounded-full border ${p.activeTrack.liked ? 'text-white border-white/40 bg-white/[0.08]' : 'text-[#8E8E98] border-white/[0.1]'}`}>
                <Heart className={`w-4 h-4 ${p.activeTrack.liked ? 'fill-current' : ''}`} />
              </button>
              <button type="button" aria-label="Download WAV" title="Export stereo WAV"
                onClick={() => void p.onDownloadWav(p.activeTrack)}
                className="p-2.5 rounded-full border border-white/[0.1] text-[#B8B8C0] hover:text-white">
                <Download className="w-4 h-4" />
              </button>
            </div>
          </div>
          {p.waveformStatus?.state === 'loading' && !hasUsablePeaks(p.activeTrack.waveform) && (
            <p className="text-xs text-[#9A9AA4] mt-3">Decoding waveform from the real audio…</p>)}
          {p.waveformStatus?.state === 'error' && !hasUsablePeaks(p.activeTrack.waveform) && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#FFD7D9] mt-3" role="alert">
              <span>Waveform failed: {p.waveformStatus.message}</span>
              {p.onRetryWaveform && <button type="button" onClick={p.onRetryWaveform}
                className="px-2.5 py-1 rounded-full bg-white/[0.1] border border-white/25 text-white font-semibold">Retry waveform</button>}
            </div>)}
          <div className="mt-3 rounded-xl bg-black/50 border border-white/[0.05] px-2 py-2 overflow-hidden">
            <WaveformBar peaks={p.activeTrack.waveform} progress={progress} height={76} barCount={112}
              variant="hero" onSeek={(r) => p.onSeek(r * p.activeTrack.duration)} />
          </div>
          <div className="flex justify-between text-[11px] font-mono text-[#777780] mt-1.5">
            <span>{formatTime(p.currentTime)}</span>
            {p.activeTrack.waveformDiag && <span title="Waveform diagnostic">waveform: {p.activeTrack.waveformDiag}</span>}
            <span>{formatTime(p.activeTrack.duration)}</span>
          </div>
        </section>

        {/* Recent results rail */}
        <section>
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-white">Recent takes</h3>
            <span className="text-xs text-[#777780]">{p.variations.length} take{p.variations.length === 1 ? '' : 's'}</span>
          </div>
          {p.variations.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-white/[0.1] px-4 py-8 text-center text-xs text-[#777780]">
              No takes yet — describe a song above and press Generate.
            </p>
          ) : (
            <div className="flex gap-3 overflow-x-auto pb-2">
              {p.variations.map((track) => {
                const current = track.id === p.activeTrack.id;
                return (
                  <article key={track.id}
                    className={`shrink-0 w-[280px] rounded-2xl border p-3.5 space-y-2.5 ${current ? 'border-white/45 bg-white/[0.07]' : 'border-white/[0.08] bg-[#121214] hover:border-white/20'}`}>
                    <div className="flex items-center gap-3">
                      <img src={track.coverUrl} alt="" referrerPolicy="no-referrer"
                        className="w-11 h-11 rounded-lg object-cover bg-[#222226] shrink-0" />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-white truncate">{track.title}</p>
                        <p className="text-[11px] text-[#8E8E98] truncate">
                          {track.variationLabel ? `${track.variationLabel} · ` : ''}{track.genre} · {track.bpm} BPM · {formatTime(track.duration)}
                        </p>
                      </div>
                      {current && <Check className="w-4 h-4 text-emerald-400 shrink-0" />}
                    </div>
                    <WaveformBar peaks={track.waveform} progress={current ? progress : 0} height={30} barCount={48}
                      variant="mini" onSeek={(r) => { if (!current) p.onPlayTrack(track); p.onSeek(r * track.duration); }} />
                    <div className="flex items-center gap-1.5">
                      <button type="button" onClick={() => p.onPlayTrack(track)}
                        aria-label={`${current && p.isPlaying ? 'Pause' : 'Play'} ${track.title}`}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-[11px] font-semibold bg-white text-black">
                        {current && p.isPlaying ? <Pause className="w-3 h-3 fill-current" /> : <Play className="w-3 h-3 fill-current" />}
                        {current && p.isPlaying ? 'Pause' : 'Play'}
                      </button>
                      <button type="button" onClick={() => p.onOpenInStems(track)}
                        className="px-3 py-1.5 rounded-full text-[11px] font-medium bg-white/[0.07] text-[#E4E4E7]">Studio</button>
                      <button type="button" aria-label="Toggle like" onClick={() => p.onToggleLike(track.id)}
                        className={`p-1.5 ${track.liked ? 'text-white' : 'text-[#777780]'}`}>
                        <Heart className={`w-3.5 h-3.5 ${track.liked ? 'fill-current' : ''}`} /></button>
                      <button type="button" aria-label="Download WAV" onClick={() => void p.onDownloadWav(track)}
                        className="p-1.5 text-[#8E8E98] hover:text-white"><Download className="w-3.5 h-3.5" /></button>
                      <button type="button" className="ml-auto text-[11px] text-[#8E8E98] hover:text-white"
                        onClick={() => { navigator.clipboard?.writeText(track.prompt).catch(() => {}); p.onNotify('Style prompt copied to clipboard.'); }}>
                        Copy prompt</button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
