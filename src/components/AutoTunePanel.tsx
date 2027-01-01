import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Search, Sparkles, X } from 'lucide-react';
import type {
  ChordBar,
  FxBusSettings,
  FxPreset,
  StemTrack,
} from '../types/studio';
import { audioEngine } from '../lib/audioEngine';
import { encodeWav } from '../lib/wavEncode';
import { localFileUrl } from '../lib/audioImport';
import { isDesktopRuntime, saveRecordingFile } from '../lib/tauriBridge';
import { peaksFromChannelData } from '../lib/waveform';
import { normalizeClip, syncClipBars } from '../lib/clipEdit';
import {
  analyzeAutoTune,
  AUTOTUNE_PRESETS,
  computeCorrection,
  keyLabel,
  NOTE_NAMES,
  midiNoteName,
  renderAutoTuneChannels,
  segmentNotes,
  resolveKey,
  type AutoTuneAnalysis,
  type AutoTuneSettings,
  type MusicalKey,
  type ScaleType,
} from '../lib/autoTune';
import {
  instantiateVocalPreset,
  VOCAL_PRESET_CATEGORIES,
  VOCAL_PRESETS,
  type VocalPreset,
  type VocalPresetCategory,
} from '../lib/vocalPresets';
import { newFxInsert, REVERB_PRESETS } from '../lib/fx';

export interface AutoTuneRunOutcome {
  message: string;
  stemId?: string;
}

/**
 * Render auto-tune for one stem into a NEW lane (original kept, muted for
 * A/B). Shared by the panel button and Stem Chat commands.
 */
export async function runAutoTuneOnStem(args: {
  stem: StemTrack;
  stems: StemTrack[];
  settings: AutoTuneSettings;
  presetName?: string;
  trackKeyScale?: string;
  chordBars?: ChordBar[] | null;
  secPerBar: number;
}): Promise<{ stems: StemTrack[]; outcome: AutoTuneRunOutcome }> {
  const { stem, stems, settings, presetName, trackKeyScale, chordBars, secPerBar } = args;
  if (!stem.customAudioUrl) {
    return { stems, outcome: { message: `"${stem.name}" has no audio to tune yet.` } };
  }
  const decoded = await audioEngine.decodeChannels(stem.customAudioUrl);
  if (!decoded) {
    return { stems, outcome: { message: `Could not decode "${stem.name}" audio for auto-tune.` } };
  }
  const tuneDurationSec = (decoded.channels[0]?.length || 0) / decoded.sampleRate;
  if (tuneDurationSec > 1800) {
    return { stems, outcome: { message: `Auto-tune render is capped at 1800s per pass (RAM cap); this lane is ${Math.round(tuneDurationSec)}s. Split the lane or render a range.` } };
  }
  const analysis = analyzeAutoTune(
    decoded.channels,
    decoded.sampleRate,
    settings,
    trackKeyScale,
    chordBars
  );
  if (!analysis.correction.stats.voicedFrames) {
    return {
      stems,
      outcome: {
        message:
          'No clear vocal pitch found. Auto-tune needs a monophonic vocal lane — a full mix or polyphonic lane will not track.',
      },
    };
  }
  const tuned = renderAutoTuneChannels(
    decoded.channels,
    analysis.frames,
    analysis.correction.shiftCents,
    decoded.sampleRate
  );
  const name = `${stem.name} (Auto-Tuned)`;
  const wav = encodeWav(tuned, decoded.sampleRate, 16, { title: name });
  let audioUrl: string;
  let localAudioPath: string | undefined;
  let persisted = false;
  if (isDesktopRuntime()) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const saved = await saveRecordingFile(`autotune-${stem.name}-${stamp}.wav`, wav).catch(
      () => null
    );
    if (saved) {
      localAudioPath = saved.path;
      audioUrl = localFileUrl(saved.path);
      persisted = true;
    } else {
      audioUrl = URL.createObjectURL(new Blob([wav.buffer as ArrayBuffer], { type: 'audio/wav' }));
    }
  } else {
    audioUrl = URL.createObjectURL(new Blob([wav.buffer as ArrayBuffer], { type: 'audio/wav' }));
  }
  const durationSec = (tuned[0]?.length || 0) / decoded.sampleRate;
  const clip = syncClipBars(
    normalizeClip(
      {
        id: `autotune-clip-${Date.now()}`,
        label: name,
        startBar: 1,
        endBar: 2,
        waveform: peaksFromChannelData(tuned, 96),
        sourceStartSec: 0,
        sourceEndSec: durationSec,
        timelineStartSec: 0,
      },
      durationSec
    ),
    secPerBar
  );
  const stats = analysis.correction.stats;
  const lane: StemTrack = {
    id: `autotune-${Date.now()}`,
    name,
    instrument: presetName ? `Auto-tune · ${presetName}` : 'Auto-tune',
    trackClass: stem.trackClass,
    color: stem.color,
    volume: stem.volume,
    pan: stem.pan,
    muted: false,
    solo: false,
    clips: [clip],
    customAudioUrl: audioUrl,
    localAudioPath,
    origin: 'autotune',
    fxChain: stem.fxChain ? stem.fxChain.map((f) => ({ ...f, params: { ...f.params } })) : undefined,
    sends: stem.sends ? { ...stem.sends } : undefined,
    mix: stem.mix ? { ...stem.mix } : undefined,
    autoTune: {
      sourceStemId: stem.id,
      presetName,
      keyLabel: keyLabel(analysis.key),
      strength: settings.strength,
      retuneMs: settings.retuneMs,
      humanize: settings.humanize,
      percentCorrected: stats.percentCorrected,
      avgCentsBefore: stats.avgCentsBefore,
      avgCentsAfter: stats.avgCentsAfter,
    },
  };
  // Original muted (not deleted) so A/B is one mute click each way.
  const next = stems.map((s) => (s.id === stem.id ? { ...s, muted: true } : s));
  return {
    stems: [...next, lane],
    outcome: {
      stemId: lane.id,
      message:
        `Auto-tuned "${stem.name}" in ${keyLabel(analysis.key)}` +
        `${presetName ? ` (${presetName})` : ''}: ${stats.percentCorrected.toFixed(0)}% of notes corrected, ` +
        `average error ${stats.avgCentsBefore.toFixed(0)} -> ${stats.avgCentsAfter.toFixed(0)} cents. ` +
        `New lane added${persisted ? ' and saved to recordings/' : ' (session only in browser preview)'}; ` +
        'original kept and muted for A/B. Undo reverts.',
    },
  };
}

interface AutoTunePanelProps {
  stem: StemTrack;
  stems: StemTrack[];
  trackKeyScale?: string;
  chordBars?: ChordBar[] | null;
  secPerBar: number;
  fxBusSettings: FxBusSettings;
  onFxBusSettingsChange: (settings: FxBusSettings) => void;
  fxUserPresets: FxPreset[];
  onFxUserPresetsChange: (presets: FxPreset[]) => void;
  onCommitStems: (stems: StemTrack[]) => void;
  onSelectStem: (stemId: string) => void;
  onNotify: (msg: string) => void;
  onClose: () => void;
}

export const AutoTunePanel: React.FC<AutoTunePanelProps> = ({
  stem,
  stems,
  trackKeyScale,
  chordBars,
  secPerBar,
  fxBusSettings,
  onFxBusSettingsChange,
  fxUserPresets,
  onFxUserPresetsChange,
  onCommitStems,
  onSelectStem,
  onNotify,
  onClose,
}) => {
  const [presetId, setPresetId] = useState('studio');
  const [settings, setSettings] = useState<AutoTuneSettings>({
    strength: 0.9,
    retuneMs: 35,
    humanize: 0.5,
    keyOverride: null,
  });
  const [keyMode, setKeyMode] = useState<'auto' | 'manual'>('auto');
  const [manualKey, setManualKey] = useState<MusicalKey>({ rootPc: 0, scale: 'major' });
  const [analysis, setAnalysis] = useState<AutoTuneAnalysis | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<VocalPresetCategory | 'All'>('All');
  const [activeVocalPreset, setActiveVocalPreset] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const effectiveSettings = useMemo<AutoTuneSettings>(
    () => ({ ...settings, keyOverride: keyMode === 'manual' ? manualKey : settings.keyOverride }),
    [settings, keyMode, manualKey]
  );

  // Analyze once per stem; settings changes only rebuild the curve.
  const [frames, setFrames] = useState<AutoTuneAnalysis['frames'] | null>(null);
  useEffect(() => {
    let cancelled = false;
    setAnalyzing(true);
    setError(null);
    setFrames(null);
    (async () => {
      if (!stem.customAudioUrl) {
        setError('This lane has no audio yet. Record, import, or extract vocals first.');
        setAnalyzing(false);
        return;
      }
      let decoded;
      try {
        decoded = await audioEngine.decodeChannelsOrThrow(stem.customAudioUrl);
      } catch (err) {
        if (cancelled) return;
        setError(
          `Note detection failed: ${err instanceof Error ? err.message : String(err)}`
        );
        setAnalyzing(false);
        return;
      }
      if (cancelled) return;
      const result = analyzeAutoTune(decoded.channels, decoded.sampleRate, effectiveSettings, trackKeyScale, chordBars);
      if (cancelled) return;
      setFrames(result.frames);
      setAnalyzing(false);
      if (!result.correction.stats.voicedFrames) {
        setError('No clear vocal pitch found. Auto-tune needs a monophonic vocal — full mixes will artifact.');
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stem.id, stem.customAudioUrl, retryTick]);

  useEffect(() => {
    if (!frames) {
      setAnalysis(null);
      return;
    }
    const { key, source } = resolveKey(frames, effectiveSettings, trackKeyScale, chordBars);
    setAnalysis({
      frames,
      key,
      keySource: source,
      correction: computeCorrection(frames, effectiveSettings, key),
    });
  }, [frames, effectiveSettings, trackKeyScale, chordBars]);

  // Pitch graph: detected curve vs corrected target.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !analysis) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { width, height } = canvas;
    ctx.clearRect(0, 0, width, height);
    const voiced = analysis.frames.filter((f) => f.voiced);
    if (!voiced.length) return;
    const midis = voiced.map((f) => f.midi);
    const min = Math.floor(Math.min(...midis)) - 1;
    const max = Math.ceil(Math.max(...midis)) + 1;
    const x = (i: number) => (i / Math.max(1, analysis.frames.length - 1)) * width;
    const y = (midi: number) => height - ((midi - min) / Math.max(1, max - min)) * height;
    // Scale grid lines.
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    ctx.font = '9px sans-serif';
    for (let m = min; m <= max; m += 1) {
      ctx.beginPath();
      ctx.moveTo(0, y(m));
      ctx.lineTo(width, y(m));
      ctx.stroke();
      if (m % 12 === 0 || max - min <= 14) {
        ctx.fillStyle = 'rgba(255,255,255,0.55)';
        ctx.fillText(midiNoteName(m), 3, y(m) - 2);
      }
    }
    // Detected note blocks with names.
    const totalSec = Math.max(0.1, analysis.frames[analysis.frames.length - 1]?.timeSec || 1);
    for (const note of segmentNotes(analysis.frames)) {
      const nx = (note.startSec / totalSec) * width;
      const nw = Math.max(14, ((note.endSec - note.startSec) / totalSec) * width);
      ctx.fillStyle = 'rgba(245,158,11,0.20)';
      ctx.fillRect(nx, y(note.midi) - 6, nw, 12);
      ctx.fillStyle = '#FCD34D';
      ctx.fillText(note.name, nx + 2, y(note.midi) + 3);
    }
    // Target (corrected) line.
    ctx.strokeStyle = '#34D399';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let started = false;
    analysis.frames.forEach((frame, i) => {
      const target = analysis.correction.targetMidi[i];
      if (!frame.voiced || Number.isNaN(target)) {
        started = false;
        return;
      }
      const corrected = frame.midi + analysis.correction.shiftCents[i] / 100;
      if (!started) {
        ctx.moveTo(x(i), y(corrected));
        started = true;
      } else ctx.lineTo(x(i), y(corrected));
    });
    ctx.stroke();
    // Detected line.
    ctx.strokeStyle = '#F59E0B';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    started = false;
    analysis.frames.forEach((frame, i) => {
      if (!frame.voiced) {
        started = false;
        return;
      }
      if (!started) {
        ctx.moveTo(x(i), y(frame.midi));
        started = true;
      } else ctx.lineTo(x(i), y(frame.midi));
    });
    ctx.stroke();
  }, [analysis]);

  const applyTunePreset = (id: string) => {
    const preset = AUTOTUNE_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    setPresetId(id);
    setActiveVocalPreset(null);
    setSettings((prev) => ({
      ...preset.settings,
      keyOverride: id === 'robot' ? { rootPc: 0, scale: 'chromatic' } : null,
    }));
    if (id === 'robot') setKeyMode('auto');
  };

  /** One click: tune settings + FX chain + sends + bus space on the lane. */
  const applyVocalPreset = useCallback(
    (preset: VocalPreset) => {
      setActiveVocalPreset(preset.id);
      setPresetId('');
      setSettings({
        ...preset.tune,
        keyOverride: preset.scaleMode === 'chromatic' ? { rootPc: 0, scale: 'chromatic' } : null,
      });
      setKeyMode('auto');
      onCommitStems(
        stems.map((s) =>
          s.id === stem.id
            ? { ...s, fxChain: instantiateVocalPreset(preset), sends: { ...preset.sends } }
            : s
        )
      );
      onFxBusSettingsChange({
        ...fxBusSettings,
        reverbType: preset.reverbType,
        ...REVERB_PRESETS[preset.reverbType],
        delayDivision: preset.delayDivision,
      });
      onNotify(
        `${preset.name} applied to "${stem.name}": tune + FX chain + reverb/delay. ` +
          'Press Auto Tune to render the tuned lane. Undo reverts the chain.'
      );
    },
    [stem, stems, fxBusSettings, onCommitStems, onFxBusSettingsChange, onNotify]
  );

  const applyUserVariant = (variant: FxPreset) => {
    setActiveVocalPreset(variant.id);
    setPresetId('');
    if (variant.tune) {
      setSettings({
        ...variant.tune,
        keyOverride: variant.scaleMode === 'chromatic' ? { rootPc: 0, scale: 'chromatic' } : null,
      });
      setKeyMode('auto');
    }
    onCommitStems(
      stems.map((s) =>
        s.id === stem.id
          ? {
              ...s,
              fxChain: variant.chain.map((f) => newFxInsert(f.type, { ...f.params })),
              sends: { ...variant.sends },
            }
          : s
      )
    );
    onNotify(`"${variant.name}" applied to "${stem.name}". Press Auto Tune to render.`);
  };

  const saveVariant = () => {
    const name = `${stem.name} Vocal ${fxUserPresets.filter((p) => p.tune).length + 1}`;
    onFxUserPresetsChange([
      ...fxUserPresets,
      {
        id: `vocal-user-${Date.now()}`,
        name,
        chain: (stem.fxChain || []).map((f) => ({ ...f, params: { ...f.params } })),
        sends: stem.sends ? { ...stem.sends } : { reverb: 0.3, delay: 0.2 },
        user: true,
        tune: {
          strength: settings.strength,
          retuneMs: settings.retuneMs,
          humanize: settings.humanize,
        },
        scaleMode: settings.keyOverride?.scale === 'chromatic' ? 'chromatic' : 'auto',
        description: 'Your saved vocal variant.',
      },
    ]);
    onNotify(`Saved "${name}" to your vocal presets.`);
  };

  const apply = async () => {
    setApplying(true);
    try {
      const presetName =
        VOCAL_PRESETS.find((p) => p.id === activeVocalPreset)?.name ||
        AUTOTUNE_PRESETS.find((p) => p.id === presetId)?.name;
      const { stems: next, outcome } = await runAutoTuneOnStem({
        stem,
        stems,
        settings: effectiveSettings,
        presetName,
        trackKeyScale,
        chordBars,
        secPerBar,
      });
      if (outcome.stemId) {
        onCommitStems(next);
        onSelectStem(outcome.stemId);
      }
      onNotify(outcome.message);
    } finally {
      setApplying(false);
    }
  };

  const filteredPresets = VOCAL_PRESETS.filter(
    (p) =>
      (category === 'All' || p.category === category) &&
      (!search ||
        `${p.artist} ${p.name} ${p.category} ${p.description}`
          .toLowerCase()
          .includes(search.toLowerCase()))
  );
  const userVariants = fxUserPresets.filter((p) => p.tune);
  const stats = analysis?.correction.stats;

  return (
    <div className="border-b border-white/[0.08] bg-[#121214] px-4 py-3 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <Sparkles className="w-4 h-4 text-[#34D399]" />
          Auto Tune — {stem.name}
          <span className="text-[10px] font-normal text-[#71717A]">
            free, automatic, on-device
          </span>
        </div>
        <button type="button" onClick={onClose} aria-label="Close auto tune" className="text-[#94949D] hover:text-white">
          <X className="w-4 h-4" />
        </button>
      </div>

      {error && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-[#FCA5A5]" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => setRetryTick((v) => v + 1)}
            className="px-2.5 py-1 rounded-md bg-white/[0.1] border border-white/25 text-white font-semibold">
            Retry note detection
          </button>
        </div>
      )}
      {analyzing && <div className="text-xs text-[#A1A1AA]">Detecting pitch and key…</div>}

      {analysis && stats && stats.voicedFrames > 0 && (
        <div className="space-y-1">
          <canvas ref={canvasRef} width={720} height={110} className="w-full rounded bg-black/40" />
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-[#A1A1AA]">
            <span>
              Key: <b className="text-white">{keyLabel(analysis.key)}</b>
              {analysis.keySource === 'track' && ' (from track)'}
              {analysis.keySource === 'chords' && ' (from chord track)'}
              {analysis.keySource === 'vocal' && ' (detected from vocal)'}
              {analysis.keySource === 'override' && ' (manual)'}
            </span>
            <span>
              <span className="text-[#F59E0B]">—</span> detected{' '}
              <span className="text-[#34D399]">—</span> corrected
            </span>
            <span>{stats.percentCorrected.toFixed(0)}% of notes corrected</span>
            <span>
              Avg error {stats.avgCentsBefore.toFixed(0)} → {stats.avgCentsAfter.toFixed(0)} cents
            </span>
          </div>
          <div className="flex flex-wrap gap-1 pt-1">
            {segmentNotes(analysis.frames).slice(0, 40).map((note, i) => (
              <span key={i} className="px-1.5 py-0.5 rounded bg-[#F59E0B]/15 border border-[#F59E0B]/35 text-[10px] text-[#FCD34D]"
                title={`${note.startSec.toFixed(1)}s–${note.endSec.toFixed(1)}s`}>
                {note.name} · {Math.round(note.confidence * 100)}%
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        {AUTOTUNE_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            title={preset.description}
            onClick={() => applyTunePreset(preset.id)}
            className={`px-2.5 py-1 rounded-md text-[11px] font-semibold ${
              presetId === preset.id
                ? 'bg-[#34D399] text-black'
                : 'bg-white/[0.06] text-[#D4D4D8] hover:bg-white/[0.1]'
            }`}
          >
            {preset.name}
          </button>
        ))}
        <span className="text-[10px] text-[#71717A]">
          {AUTOTUNE_PRESETS.find((p) => p.id === presetId)?.description || ''}
        </span>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-[11px] text-[#A1A1AA]">
        <label className="space-y-1">
          <span>Strength {Math.round(settings.strength * 100)}%</span>
          <input
            type="range" min={0} max={1} step={0.01} value={settings.strength}
            onChange={(e) => setSettings((s) => ({ ...s, strength: Number(e.target.value) }))}
            className="w-full studio-slider-mini" aria-label="Auto tune strength"
          />
        </label>
        <label className="space-y-1">
          <span>Retune speed {settings.retuneMs === 0 ? 'instant (hard)' : `${settings.retuneMs} ms`}</span>
          <input
            type="range" min={0} max={150} step={1} value={settings.retuneMs}
            onChange={(e) => setSettings((s) => ({ ...s, retuneMs: Number(e.target.value) }))}
            className="w-full studio-slider-mini" aria-label="Retune speed"
          />
        </label>
        <label className="space-y-1">
          <span>Humanize / vibrato {Math.round(settings.humanize * 100)}%</span>
          <input
            type="range" min={0} max={1} step={0.01} value={settings.humanize}
            onChange={(e) => setSettings((s) => ({ ...s, humanize: Number(e.target.value) }))}
            className="w-full studio-slider-mini" aria-label="Humanize"
          />
        </label>
        <div className="space-y-1">
          <span>Key / scale</span>
          <div className="flex gap-1">
            <select
              value={keyMode}
              onChange={(e) => setKeyMode(e.target.value as 'auto' | 'manual')}
              className="bg-[#09090A] border border-white/[0.1] rounded-md px-1.5 py-1 text-[11px] text-white"
              aria-label="Key mode"
            >
              <option value="auto">Automatic</option>
              <option value="manual">Manual</option>
            </select>
            {keyMode === 'manual' && (
              <>
                <select
                  value={manualKey.rootPc}
                  onChange={(e) => setManualKey((k) => ({ ...k, rootPc: Number(e.target.value) }))}
                  className="bg-[#09090A] border border-white/[0.1] rounded-md px-1.5 py-1 text-[11px] text-white"
                  aria-label="Key root"
                >
                  {NOTE_NAMES.map((name, pc) => (
                    <option key={name} value={pc}>{name}</option>
                  ))}
                </select>
                <select
                  value={manualKey.scale}
                  onChange={(e) => setManualKey((k) => ({ ...k, scale: e.target.value as ScaleType }))}
                  className="bg-[#09090A] border border-white/[0.1] rounded-md px-1.5 py-1 text-[11px] text-white"
                  aria-label="Scale"
                >
                  <option value="major">Major</option>
                  <option value="minor">Minor</option>
                  <option value="chromatic">Chromatic</option>
                </select>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void apply()}
          disabled={applying || analyzing || !stats?.voicedFrames}
          className="px-4 py-1.5 rounded-md text-xs font-bold bg-[#34D399] text-black disabled:opacity-40"
        >
          {applying ? 'Tuning…' : 'Auto Tune'}
        </button>
        <button
          type="button"
          onClick={saveVariant}
          className="px-3 py-1.5 rounded-md text-[11px] font-semibold bg-white/[0.06] text-[#D4D4D8] hover:bg-white/[0.1]"
        >
          Save my variant
        </button>
        <span className="text-[10px] text-[#71717A]">
          Renders a new tuned lane; original kept (muted) for A/B. Monophonic vocal only —
          full mixes will artifact. Quality depends on a clean vocal.
        </span>
      </div>

      {/* Artist-inspired vocal preset browser */}
      <div className="space-y-2 pt-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-white">Vocal presets</span>
          <span className="text-[10px] text-[#71717A]">
            Inspired-by style presets, not official artist settings.
          </span>
          <label className="flex items-center gap-1 ml-auto bg-[#09090A] border border-white/[0.1] rounded-md px-2 py-1">
            <Search className="w-3 h-3 text-[#71717A]" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search artist…"
              className="bg-transparent outline-none text-[11px] text-white w-32"
              aria-label="Search vocal presets"
            />
          </label>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(['All', ...VOCAL_PRESET_CATEGORIES] as const).map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategory(cat)}
              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                category === cat ? 'bg-white text-black' : 'bg-white/[0.06] text-[#A1A1AA]'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-1.5 max-h-56 overflow-y-auto pr-1">
          {filteredPresets.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => applyVocalPreset(preset)}
              className={`text-left rounded-md px-2.5 py-2 border transition-colors ${
                activeVocalPreset === preset.id
                  ? 'border-[#34D399] bg-[#34D399]/10'
                  : 'border-white/[0.07] bg-white/[0.03] hover:bg-white/[0.06]'
              }`}
            >
              <div className="text-[11px] font-semibold text-white">{preset.name}</div>
              <div className="text-[10px] text-[#71717A]">{preset.category}</div>
              <div className="text-[10px] text-[#A1A1AA] leading-snug">{preset.description}</div>
            </button>
          ))}
          {userVariants.map((variant) => (
            <button
              key={variant.id}
              type="button"
              onClick={() => applyUserVariant(variant)}
              className={`text-left rounded-md px-2.5 py-2 border transition-colors ${
                activeVocalPreset === variant.id
                  ? 'border-[#34D399] bg-[#34D399]/10'
                  : 'border-white/[0.07] bg-white/[0.03] hover:bg-white/[0.06]'
              }`}
            >
              <div className="text-[11px] font-semibold text-white">{variant.name}</div>
              <div className="text-[10px] text-[#71717A]">Your variant</div>
              <div className="text-[10px] text-[#A1A1AA] leading-snug">
                {variant.description || 'Saved vocal chain.'}
              </div>
            </button>
          ))}
          {!filteredPresets.length && !userVariants.length && (
            <div className="text-[11px] text-[#71717A]">No presets match that search.</div>
          )}
        </div>
      </div>
    </div>
  );
};
