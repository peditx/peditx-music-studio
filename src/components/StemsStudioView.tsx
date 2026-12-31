import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Disc3,
  Download,
  FileAudio,
  Layers,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Scissors,
  SkipBack,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { TRACK_CLASSES, formatDawTimecode } from '../data/aceCatalog';
import type {
  AceTrackClass,
  AceModelSpec,
  FxBusSettings,
  FxPreset,
  FxType,
  MasterSettings,
  StemClip,
  StemTrack,
  StudioTrack,
  SynthEffects,
} from '../types/studio';
import { StemChatPanel } from './StemChatPanel';
import type {
  StemChatCommand,
  StemChatEditCommand,
  StemChatMessage,
  StemChatRunResult,
} from '../lib/stemChat';
import {
  clipTimelineDuration,
  copyAllClips,
  copyRange,
  deleteRange,
  duplicateRange,
  moveClip,
  normalizeClips,
  pasteClips,
  patchClips,
  silenceRange,
  snapSeconds,
  splitClipsAt,
  syncClipBars,
  timelineDuration,
  trimClipEdge,
  trimToRange,
  type NormalizedClip,
} from '../lib/clipEdit';
import { audioEngine } from '../lib/audioEngine';
import {
  applyAutoMix,
  MASTER_TARGETS,
  planAutoMix,
  type AutoMixChange,
  type LaneAnalysis,
} from '../lib/autoMix';
import {
  BUILTIN_FX_PRESETS,
  defaultSendsForClass,
  FX_DEFS,
  instantiatePreset,
  moveFxInsert,
  newFxInsert,
  REVERB_PRESETS,
  toggleFxBypass,
} from '../lib/fx';
import { RotaryKnob } from './RotaryKnob';
import { SpectrumAnalyzer } from './SpectrumAnalyzer';

interface StemsStudioViewProps {
  tracks: StudioTrack[];
  activeTrack: StudioTrack;
  isPlaying: boolean;
  currentTime: number;
  effects: SynthEffects;
  metronome: boolean;
  onSelectTrack: (track: StudioTrack) => void;
  onTogglePlay: () => void;
  onStop: () => void;
  onSeek: (seconds: number) => void;
  onToggleMetronome: () => void;
  onUpdateStems: (stems: StemTrack[]) => void;
  onUpdateEffects: (patch: Partial<SynthEffects>) => void;
  onTriggerStemTask: (task: 'extract' | 'lego' | 'repaint' | 'complete', trackClass: AceTrackClass) => void;
  stemChatMessages: StemChatMessage[];
  onStemChatMessagesChange: (messages: StemChatMessage[]) => void;
  onRunStemChatCommand: (
    command: Extract<StemChatCommand, { kind: 'gpu' }>,
    onProgress: (message: string) => void
  ) => Promise<StemChatRunResult>;
  activeModel: AceModelSpec;
  apiStatus: 'disconnected' | 'checking' | 'connected' | 'error';
  vramGb: number;
  masterSettings: MasterSettings;
  onMasterSettingsChange: (settings: MasterSettings) => void;
  fxBusSettings: FxBusSettings;
  onFxBusSettingsChange: (settings: FxBusSettings) => void;
  fxUserPresets: FxPreset[];
  onFxUserPresetsChange: (presets: FxPreset[]) => void;
  onExportMix: (withMaster?: boolean) => Promise<void>;
  onImportStemFile: (file: File) => void;
  onNotify: (msg: string) => void;
}

// Timeline length follows the real track: bars = duration / seconds-per-bar.
function totalBars(track: StudioTrack): number {
  if (!track.duration || !track.bpm) return 48;
  const beatsPerBar = track.timeSignature === '3/4' ? 3 : track.timeSignature === '6/8' ? 6 : 4;
  const secPerBar = (60 / track.bpm) * beatsPerBar;
  return Math.max(8, Math.ceil(track.duration / secPerBar));
}

export const StemsStudioView: React.FC<StemsStudioViewProps> = ({
  tracks,
  activeTrack,
  isPlaying,
  currentTime,
  effects,
  metronome,
  onSelectTrack,
  onTogglePlay,
  onStop,
  onSeek,
  onToggleMetronome,
  onUpdateStems,
  onUpdateEffects,
  onTriggerStemTask,
  stemChatMessages,
  onStemChatMessagesChange,
  onRunStemChatCommand,
  activeModel,
  apiStatus,
  vramGb,
  masterSettings,
  onMasterSettingsChange,
  fxBusSettings,
  onFxBusSettingsChange,
  fxUserPresets,
  onFxUserPresetsChange,
  onExportMix,
  onImportStemFile,
  onNotify,
}) => {
  const [selectedStemId, setSelectedStemId] = useState<string>(activeTrack.stems[0]?.id || '');
  const [zoom, setZoom] = useState(1);
  const [inspectorTab, setInspectorTab] = useState<'instrument' | 'effects' | 'task' | 'fxrack'>('instrument');
  const [addingTrack, setAddingTrack] = useState(false);
  const [newTrackClass, setNewTrackClass] = useState<AceTrackClass>('strings');
  const [snapGrid, setSnapGrid] = useState(true);
  const [exporting, setExporting] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [chatOpen, setChatOpen] = useState(true);
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);
  const [selectedClipId, setSelectedClipId] = useState<string>('');
  const [clipboard, setClipboard] = useState<NormalizedClip[]>([]);
  const [undoStack, setUndoStack] = useState<StemTrack[][]>([]);
  const [redoStack, setRedoStack] = useState<StemTrack[][]>([]);
  const [mixReport, setMixReport] = useState<AutoMixChange[] | null>(null);
  const [mixBusy, setMixBusy] = useState(false);
  const [newFxType, setNewFxType] = useState<FxType>('eq4');
  const [presetId, setPresetId] = useState('pop-vocal');
  const dragRef = useRef<{ startX: number; startSec: number; moved: boolean } | null>(null);
  const clipDragRef = useRef<{
    stemId: string;
    clipId: string;
    mode: 'move' | 'trim-left' | 'trim-right';
    startX: number;
    original: StemTrack[];
  } | null>(null);

  const selectedStem =
    activeTrack.stems.find((s) => s.id === selectedStemId) || activeTrack.stems[0];

  const anySolo = activeTrack.stems.some((s) => s.solo);
  const progressRatio = activeTrack.duration > 0 ? Math.min(1, currentTime / activeTrack.duration) : 0;
  const pxPerBar = Math.round(28 * zoom);
  const bars = totalBars(activeTrack);
  const timelineWidth = bars * pxPerBar;
  const realStemCount = activeTrack.stems.filter((s) => s.customAudioUrl).length;
  const isDemo = activeTrack.source === 'demo';

  const updateStem = (id: string, patch: Partial<StemTrack>) => {
    onUpdateStems(activeTrack.stems.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  };

  const pxPerSec = activeTrack.duration > 0 ? timelineWidth / activeTrack.duration : 10;
  const secPerBar =
    activeTrack.bpm > 0
      ? (60 / activeTrack.bpm) * (activeTrack.timeSignature === '3/4' ? 3 : 4)
      : 2;
  const snap = useCallback(
    (sec: number) => snapSeconds(sec, activeTrack.bpm, snapGrid),
    [activeTrack.bpm, snapGrid]
  );
  const cloneStems = (stems: StemTrack[]): StemTrack[] =>
    JSON.parse(JSON.stringify(stems)) as StemTrack[];

  /** Every edit/mixer/auto-mix/FX change goes through here so undo works. */
  const commitStems = useCallback(
    (next: StemTrack[]) => {
      setUndoStack((prev) => [...prev.slice(-49), cloneStems(activeTrack.stems)]);
      setRedoStack([]);
      onUpdateStems(next);
    },
    [activeTrack.stems, onUpdateStems]
  );

  const undo = useCallback(() => {
    setUndoStack((prev) => {
      if (!prev.length) return prev;
      const previous = prev[prev.length - 1];
      setRedoStack((r) => [...r, cloneStems(activeTrack.stems)]);
      onUpdateStems(previous);
      return prev.slice(0, -1);
    });
  }, [activeTrack.stems, onUpdateStems]);

  const redo = useCallback(() => {
    setRedoStack((prev) => {
      if (!prev.length) return prev;
      const next = prev[prev.length - 1];
      setUndoStack((u) => [...u, cloneStems(activeTrack.stems)]);
      onUpdateStems(next);
      return prev.slice(0, -1);
    });
  }, [activeTrack.stems, onUpdateStems]);

  const stemClips = (stem: StemTrack): NormalizedClip[] =>
    normalizeClips(stem.clips, activeTrack.duration || 0);
  const withClips = (stem: StemTrack, clips: NormalizedClip[]): StemTrack => ({
    ...stem,
    clips: clips.map((c) => syncClipBars(c, secPerBar)),
  });
  const editStem = (stemId: string, clips: NormalizedClip[]) => {
    commitStems(
      activeTrack.stems.map((s) => (s.id === stemId ? withClips(s, clips) : s))
    );
  };
  const targetStem = (instruments?: { trackClass: AceTrackClass }[]): StemTrack | undefined => {
    if (instruments?.length) {
      const cls = instruments[0].trackClass;
      const matches = activeTrack.stems.filter((s) => s.trackClass === cls && s.customAudioUrl);
      if (matches.length) return matches[matches.length - 1];
    }
    if (selectedStem?.customAudioUrl) return selectedStem;
    return activeTrack.stems.find((s) => s.customAudioUrl);
  };
  const rangeOrSelection = (start?: number, end?: number) => {
    if (start !== undefined) return { start, end: end ?? Math.min(activeTrack.duration, start + 10) };
    if (selection) return selection;
    return { start: currentTime, end: Math.min(activeTrack.duration, currentTime + 10) };
  };

  const doSplit = () => {
    const stem = targetStem();
    if (!stem) return onNotify('No real stem to split. Extract or import audio first.');
    editStem(stem.id, splitClipsAt(stemClips(stem), snap(currentTime)));
  };
  const doDelete = (ripple: boolean) => {
    const stem = targetStem();
    if (!stem) return;
    const range = rangeOrSelection();
    editStem(stem.id, deleteRange(stemClips(stem), range.start, range.end, ripple));
  };
  const doCopy = (cut = false) => {
    const stem = targetStem();
    if (!stem) return;
    const range = rangeOrSelection();
    setClipboard(copyRange(stemClips(stem), range.start, range.end));
    if (cut) {
      editStem(stem.id, deleteRange(stemClips(stem), range.start, range.end, true));
    }
    onNotify(cut ? 'Cut selection to clipboard.' : 'Copied selection.');
  };
  const doPaste = (atEnd = false) => {
    const stem = targetStem();
    if (!stem || !clipboard.length) return onNotify('Clipboard is empty — copy a selection first.');
    const at = atEnd ? timelineDuration(stemClips(stem)) : snap(currentTime);
    editStem(stem.id, pasteClips(stemClips(stem), clipboard, at, true));
  };
  const doDuplicate = () => {
    const stem = targetStem();
    if (!stem) return;
    const range = rangeOrSelection();
    editStem(stem.id, duplicateRange(stemClips(stem), range.start, range.end));
  };

  const selectedClip: NormalizedClip | undefined = useMemo(() => {
    if (!selectedStem) return undefined;
    const clips = stemClips(selectedStem);
    return clips.find((c) => c.id === selectedClipId) || clips[0];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedStem, selectedClipId, activeTrack.duration]);

  const patchSelectedClip = (patch: Partial<StemClip>) => {
    const stem = targetStem();
    if (!stem || !selectedClip) return;
    editStem(stem.id, patchClips(stemClips(stem), new Set([selectedClip.id]), patch));
  };

  const normalizeSelected = async (): Promise<string> => {
    const stem = targetStem();
    if (!stem || !selectedClip) return 'No real stem selected.';
    const analysis = await audioEngine.analyzeStem(stem);
    if (!analysis) return 'Could not decode stem audio for normalize.';
    const gainDb = Math.min(18, -1 - analysis.samplePeakDb);
    const gain = Math.max(0.05, Math.min(4, Math.pow(10, gainDb / 20)));
    patchSelectedClip({ gain });
    return `Normalized ${stem.name} clip: peak ${analysis.samplePeakDb.toFixed(1)} dB -> -1 dB (gain x${gain.toFixed(2)}).`;
  };

  // --- Chat: edit commands ---
  const handleChatEdit = async (command: StemChatEditCommand): Promise<string> => {
    const fa = command.lang === 'fa';
    if (command.action === 'undo') {
      undo();
      return fa ? 'برگردوندم.' : 'Undone.';
    }
    if (command.action === 'redo') {
      redo();
      return fa ? 'دوباره انجام دادم.' : 'Redone.';
    }
    const stem = targetStem(command.instruments);
    if (!stem) {
      return fa
        ? 'هنوز استم واقعی نداریم. اول وکال/ساز را جدا کن یا فایل وارد کن، بعد ویرایش می‌کنم.'
        : 'No real stem yet. Extract or import audio first, then I can edit it.';
    }
    const clips = stemClips(stem);
    const range = rangeOrSelection(command.startSec, command.endSec);
    const name = stem.name;
    switch (command.action) {
      case 'split':
        editStem(stem.id, splitClipsAt(clips, snap(currentTime)));
        return fa ? `${name} را در ${currentTime.toFixed(1)} ثانیه بریدم.` : `Split ${name} at ${currentTime.toFixed(1)}s.`;
      case 'delete_range':
        editStem(stem.id, deleteRange(clips, range.start, range.end, true));
        return fa ? `از ${range.start} تا ${range.end} ثانیه‌ی ${name} را حذف کردم و فاصله بسته شد.` : `Ripple-deleted ${range.start}-${range.end}s of ${name}.`;
      case 'lift_range':
        editStem(stem.id, deleteRange(clips, range.start, range.end, false));
        return fa ? `از ${range.start} تا ${range.end} ثانیه‌ی ${name} را خالی کردم (فاصله ماند).` : `Lifted ${range.start}-${range.end}s of ${name} (gap kept).`;
      case 'cut_range': {
        setClipboard(copyRange(clips, range.start, range.end));
        editStem(stem.id, deleteRange(clips, range.start, range.end, true));
        return fa ? `بریدم و در کلیپ‌بورد گذاشتم؛ با «بچسبون» هرجا خواستی می‌چسبونم.` : 'Cut to clipboard; say "paste" to insert it.';
      }
      case 'copy_range':
        setClipboard(copyRange(clips, range.start, range.end));
        return fa ? `از ${range.start} تا ${range.end} ثانیه‌ی ${name} کپی شد.` : `Copied ${range.start}-${range.end}s of ${name}.`;
      case 'paste':
      case 'paste_end': {
        const source = clipboard.length ? clipboard : copyRange(clips, range.start, range.end);
        const at = command.action === 'paste_end' ? timelineDuration(clips) : snap(currentTime);
        editStem(stem.id, pasteClips(clips, source, at, true));
        return fa ? `چسبوندم ${command.action === 'paste_end' ? 'آخر تایم‌لاین' : `در ${at.toFixed(1)} ثانیه`}.` : `Pasted ${command.action === 'paste_end' ? 'at the end' : `at ${at.toFixed(1)}s`}.`;
      }
      case 'duplicate':
        editStem(stem.id, duplicateRange(clips, range.start, range.end));
        return fa ? `بخش ${range.start} تا ${range.end} ثانیه تکرار شد.` : `Duplicated ${range.start}-${range.end}s.`;
      case 'trim_to_range':
        editStem(stem.id, trimToRange(clips, range.start, range.end));
        return fa ? `فقط ${range.start} تا ${range.end} ثانیه ماند.` : `Kept only ${range.start}-${range.end}s.`;
      case 'silence_range':
        editStem(stem.id, silenceRange(clips, range.start, range.end));
        return fa ? `از ${range.start} تا ${range.end} ثانیه ساکت شد.` : `Silenced ${range.start}-${range.end}s.`;
      case 'pitch': {
        const ids = selectedClip && stem.id === selectedStem?.id ? [selectedClip.id] : clips.map((c) => c.id);
        const base = clips.find((c) => c.id === ids[0]);
        const semis = (base?.pitchSemitones || 0) + (command.pitchSemitones || 0);
        const cents = (base?.pitchCents || 0) + (command.pitchCents || 0);
        editStem(stem.id, patchClips(clips, new Set(ids), { pitchSemitones: semis, pitchCents: cents }));
        return fa
          ? `پیچ ${name} شد ${semis > 0 ? '+' : ''}${semis} نیم‌پرده${cents ? ` و ${cents} سنت` : ''}، بدون تغییر مدت (WSOLA).`
          : `${name} pitch is now ${semis > 0 ? '+' : ''}${semis} semitones${cents ? ` ${cents} cents` : ''}, duration preserved (WSOLA).`;
      }
      case 'reverse': {
        const ids = selectedClip && stem.id === selectedStem?.id ? [selectedClip.id] : clips.map((c) => c.id);
        const now = !(clips.find((c) => c.id === ids[0])?.reverse);
        editStem(stem.id, patchClips(clips, new Set(ids), { reverse: now }));
        return fa ? (now ? `${name} برعکس شد.` : `${name} به حالت عادی برگشت.`) : now ? `Reversed ${name}.` : `${name} un-reversed.`;
      }
      case 'normalize':
        return normalizeSelected();
      case 'fade_in':
      case 'fade_out': {
        const ids = selectedClip && stem.id === selectedStem?.id ? [selectedClip.id] : clips.map((c) => c.id);
        editStem(stem.id, patchClips(clips, new Set(ids), command.action === 'fade_in' ? { fadeInSec: 0.8 } : { fadeOutSec: 0.8 }));
        return fa ? 'فید اعمال شد.' : 'Fade applied.';
      }
      default:
        return fa ? 'این ویرایش را نفهمیدم.' : 'I did not understand that edit.';
    }
  };

  // --- Auto mix / master (app-side DSP, honest report) ---
  const runAutoMix = async (vocalFrontDb = 0): Promise<string> => {
    const real = activeTrack.stems.filter((s) => s.customAudioUrl);
    if (!real.length) return 'No real stems to mix. Extract or import stems first.';
    setMixBusy(true);
    try {
      const analyses: LaneAnalysis[] = [];
      for (const stem of real) {
        const analysis = await audioEngine.analyzeStem(stem);
        if (analysis) analyses.push({ stemId: stem.id, analysis });
      }
      const changes = planAutoMix(activeTrack.stems, analyses, { vocalFrontDb });
      if (!changes.length) return 'Could not analyze stem audio.';
      let next = applyAutoMix(activeTrack.stems, changes);
      next = next.map((s) =>
        s.customAudioUrl ? { ...s, sends: s.sends || defaultSendsForClass(s.trackClass) } : s
      );
      commitStems(next);
      setMixReport(changes);
      return changes
        .map((c) => {
          const lane = next.find((x) => x.id === c.stemId);
          const sends = lane?.sends
            ? `, sends reverb ${lane.sends.reverb.toFixed(2)} / delay ${lane.sends.delay.toFixed(2)}`
            : '';
          return `${c.name}: ${c.gainDb >= 0 ? '+' : ''}${c.gainDb.toFixed(1)} dB, pan ${c.panBefore.toFixed(2)} -> ${c.panAfter.toFixed(2)}${c.panKeptManual ? ' (manual pan kept)' : ''}${sends}${c.notes.length ? ` — ${c.notes.join('; ')}` : ''}`;
        })
        .join('\n');
    } finally {
      setMixBusy(false);
    }
  };

  const runAutoMaster = async (targetLufs?: number, warmthDb?: number): Promise<string> => {
    const real = activeTrack.stems.filter((s) => s.customAudioUrl);
    if (!real.length) return 'No real stems to master. Extract or import stems first.';
    setMixBusy(true);
    try {
      const before = await audioEngine.analyzeMix(activeTrack, null);
      const settings: MasterSettings = {
        ...masterSettings,
        enabled: true,
        bypass: false,
        targetLufs: targetLufs ?? masterSettings.targetLufs,
        ceilingDbTp: -1,
        warmthDb: warmthDb ?? masterSettings.warmthDb,
      };
      const rendered = await audioEngine.renderMixChannels(activeTrack, settings, true);
      const after = rendered.analysis;
      const report = `Before: ${before.lufs.toFixed(1)} LUFS, true peak ${before.truePeakDb.toFixed(1)} dBTP\nAfter: ${after.lufs.toFixed(1)} LUFS (target ${settings.targetLufs}), true peak ${after.truePeakDb.toFixed(1)} dBTP (ceiling -1)\nApp-side DSP: LUFS is a BS.1770 approximation; limiter is not mastering-grade.`;
      onMasterSettingsChange({
        ...settings,
        beforeLufs: before.lufs,
        beforePeakDb: before.truePeakDb,
        afterLufs: after.lufs,
        afterPeakDb: after.truePeakDb,
        report: report.split('\n'),
      });
      return report;
    } finally {
      setMixBusy(false);
    }
  };

  const handleChatMix = async (
    command: Extract<StemChatCommand, { kind: 'mix' }>
  ): Promise<string> => {
    const fa = command.lang === 'fa';
    switch (command.action) {
      case 'undo_mix':
        undo();
        return fa ? 'میکس برگشت.' : 'Mix undone.';
      case 'auto_mix': {
        const report = await runAutoMix();
        return fa ? `میکس خودکار انجام شد (DSP داخلی برنامه، نه مدل):\n${report}` : `Auto mix done (app-side DSP, not the model):\n${report}`;
      }
      case 'auto_master': {
        const report = await runAutoMaster();
        return fa ? `مستر خودکار انجام شد:\n${report}` : `Auto master done:\n${report}`;
      }
      case 'auto_mix_master': {
        const mix = await runAutoMix();
        const master = await runAutoMaster();
        return fa ? `میکس:\n${mix}\nمستر:\n${master}` : `Mix:\n${mix}\nMaster:\n${master}`;
      }
      case 'vocal_front': {
        const report = await runAutoMix(3);
        return fa ? `وکال جلوتر آمد:\n${report}` : `Vocal brought forward:\n${report}`;
      }
      case 'warm': {
        const warmth = Math.min(4, masterSettings.warmthDb + 1.5);
        const report = await runAutoMaster(masterSettings.targetLufs, warmth);
        return fa ? `گرم‌تر شد (گرمای مستر ${warmth.toFixed(1)} dB):\n${report}` : `Warmer (master warmth ${warmth.toFixed(1)} dB):\n${report}`;
      }
      case 'louder': {
        const report = await runAutoMaster(-9);
        return fa ? `بلندتر شد با سقف -1 dBTP تا خراب نشود:\n${report}` : `Louder with a -1 dBTP ceiling:\n${report}`;
      }
    }
  };

  // --- Chat: FX rack ---
  const handleChatFx = async (
    command: Extract<StemChatCommand, { kind: 'fx' }>
  ): Promise<string> => {
    const fa = command.lang === 'fa';
    const stem = targetStem(command.instruments);
    if (command.action === 'reverb_less' || command.action === 'reverb_more') {
      const delta = command.action === 'reverb_less' ? -0.12 : 0.12;
      commitStems(
        activeTrack.stems.map((s) =>
          s.customAudioUrl
            ? { ...s, sends: { reverb: Math.max(0, Math.min(1, (s.sends?.reverb ?? 0.2) + delta)), delay: s.sends?.delay ?? 0 } }
            : s
        )
      );
      return fa ? (delta < 0 ? 'ریورب کمتر شد.' : 'ریورب بیشتر شد.') : delta < 0 ? 'Less reverb.' : 'More reverb.';
    }
    if (!stem) return fa ? 'استم واقعی پیدا نکردم.' : 'No real stem found.';
    const patchStem = (patch: Partial<StemTrack>) =>
      commitStems(activeTrack.stems.map((s) => (s.id === stem.id ? { ...s, ...patch } : s)));
    switch (command.action) {
      case 'reverb_send': {
        if (command.reverbType) {
          onFxBusSettingsChange({
            ...fxBusSettings,
            reverbType: command.reverbType,
            ...REVERB_PRESETS[command.reverbType],
          });
        }
        patchStem({ sends: { reverb: 0.38, delay: stem.sends?.delay ?? 0 } });
        return fa
          ? `به ${stem.name} ریورب ${command.reverbType || ''} دادم (سند مشترک).`
          : `Sent ${stem.name} to the ${command.reverbType || ''} reverb bus.`;
      }
      case 'delay_send':
        patchStem({ sends: { reverb: stem.sends?.reverb ?? 0, delay: 0.3 } });
        return fa
          ? `دیلی ${stem.name} هم‌ضرب شد (${fxBusSettings.delayDivision} روی ${activeTrack.bpm} BPM).`
          : `${stem.name} delay is tempo-synced (${fxBusSettings.delayDivision} at ${activeTrack.bpm} BPM).`;
      case 'telephone':
        patchStem({ fxChain: [...(stem.fxChain || []), newFxInsert('telephone')] });
        return fa ? `صدای ${stem.name} تلفنی شد.` : `${stem.name} is telephone/lo-fi now.`;
      case 'clear_fx':
        patchStem({ fxChain: [], sends: { reverb: 0, delay: 0 } });
        return fa ? `افکت‌های ${stem.name} حذف شد.` : `Cleared FX on ${stem.name}.`;
      case 'preset': {
        const presetDef = [...BUILTIN_FX_PRESETS, ...fxUserPresets].find((x) => x.id === command.presetId);
        if (!presetDef) return fa ? 'پریست پیدا نشد.' : 'Preset not found.';
        const applied = instantiatePreset(presetDef);
        patchStem({ fxChain: applied.chain, sends: applied.sends });
        return fa ? `پریست ${presetDef.name} روی ${stem.name} نشست.` : `Applied ${presetDef.name} to ${stem.name}.`;
      }
      default:
        return fa ? 'نفهمیدم.' : 'Not understood.';
    }
  };

  const editMainTrackAsStem = () => {
    if (!activeTrack.audioUrl) return;
    const stem: StemTrack = {
      id: `${activeTrack.id}-main-${Date.now()}`,
      name: 'Main Track',
      instrument: 'Full mix (non-destructive edits)',
      trackClass: 'fx',
      color: '#E4E4E7',
      volume: 0.9,
      pan: 0,
      muted: false,
      solo: false,
      customAudioUrl: activeTrack.audioUrl,
      clips: normalizeClips([], activeTrack.duration || 0),
    };
    commitStems([...activeTrack.stems, stem]);
    setSelectedStemId(stem.id);
    onNotify('Main track added as an editable lane. Original audio is never modified.');
  };

  // Keyboard shortcuts (ignored while typing in chat/inputs).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && key === 'z' && e.shiftKey) { e.preventDefault(); redo(); }
      else if (mod && key === 'z') { e.preventDefault(); undo(); }
      else if (mod && key === 'x') { e.preventDefault(); doCopy(true); }
      else if (mod && key === 'c') { e.preventDefault(); doCopy(false); }
      else if (mod && key === 'v') { e.preventDefault(); doPaste(false); }
      else if (!mod && key === 's') { doSplit(); }
      else if (!mod && (key === 'delete' || key === 'backspace')) { doDelete(e.shiftKey); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const addStemTrack = (cls: AceTrackClass, mode: 'new' | 'lego' | 'extract') => {
    const meta = TRACK_CLASSES.find((c) => c.id === cls) || TRACK_CLASSES[0];
    // Empty pending lane only — no invented clip/waveform. The real stem
    // (with audio) is added when the backend task actually returns.
    const newStem: StemTrack = {
      id: `${activeTrack.id}-${cls}-${Date.now()}`,
      name: `${meta.label} (pending)`,
      instrument: meta.defaultInstrument,
      trackClass: cls,
      color: meta.color,
      volume: 0.78,
      pan: 0,
      muted: false,
      solo: false,
      clips: [],
    };
    onUpdateStems([...activeTrack.stems, newStem]);
    setSelectedStemId(newStem.id);
    setAddingTrack(false);
    if (mode !== 'new') {
      onTriggerStemTask(mode, cls);
    } else {
      onNotify(`Added empty ${meta.label} lane. Import audio or run Lego/Extract to fill it.`);
    }
  };

  const timeFromEvent = (e: React.PointerEvent | React.MouseEvent, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    const x = e.clientX - rect.left;
    return Math.max(0, Math.min(activeTrack.duration, (x / timelineWidth) * activeTrack.duration));
  };
  const handleTimelineClick = (e: React.MouseEvent<HTMLDivElement>) => {
    onSeek(timeFromEvent(e, e.currentTarget));
  };
  // Drag = selection range, click = seek.
  const timelinePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const sec = timeFromEvent(e, e.currentTarget);
    dragRef.current = { startX: e.clientX, startSec: sec, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const timelinePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (Math.abs(e.clientX - drag.startX) > 4) drag.moved = true;
    if (drag.moved) {
      const sec = timeFromEvent(e, e.currentTarget);
      setSelection({
        start: snap(Math.min(drag.startSec, sec)),
        end: snap(Math.max(drag.startSec, sec)),
      });
    }
  };
  const timelinePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag && !drag.moved) onSeek(snap(drag.startSec));
  };
  const clipPointerDown = (
    e: React.PointerEvent,
    stem: StemTrack,
    clip: NormalizedClip,
    mode: 'move' | 'trim-left' | 'trim-right'
  ) => {
    e.stopPropagation();
    setSelectedStemId(stem.id);
    setSelectedClipId(clip.id);
    clipDragRef.current = {
      stemId: stem.id,
      clipId: clip.id,
      mode,
      startX: e.clientX,
      original: cloneStems(activeTrack.stems),
    };
    const onMove = (ev: PointerEvent) => {
      const drag = clipDragRef.current;
      if (!drag) return;
      const deltaSec = (ev.clientX - drag.startX) / pxPerSec;
      const origStem = drag.original.find((x) => x.id === drag.stemId);
      if (!origStem) return;
      const clips = stemClips(origStem);
      const next =
        drag.mode === 'move'
          ? moveClip(clips, drag.clipId, snap(clip.timelineStartSec + deltaSec))
          : trimClipEdge(
              clips,
              drag.clipId,
              drag.mode === 'trim-left' ? 'left' : 'right',
              snap(
                (drag.mode === 'trim-left'
                  ? clip.timelineStartSec
                  : clip.timelineStartSec + clipTimelineDuration(clip)) + deltaSec
              ) -
                (drag.mode === 'trim-left'
                  ? clip.timelineStartSec
                  : clip.timelineStartSec + clipTimelineDuration(clip))
            );
      onUpdateStems(
        drag.original.map((x) => (x.id === drag.stemId ? withClips(x, next) : x))
      );
    };
    const onUp = () => {
      const drag = clipDragRef.current;
      clipDragRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (drag) {
        setUndoStack((prev) => [...prev.slice(-49), drag.original]);
        setRedoStack([]);
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleExport = async (withMaster = true) => {
    setExporting(true);
    try {
      await onExportMix(withMaster);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="flex flex-col h-full min-h-0 bg-[#0D0D0F] text-white overflow-hidden">
      {/* Top DAW Transport Bar matching Reference 2 */}
      <header className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 bg-[#111113] border-b border-white/[0.08] shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <select
            value={activeTrack.id}
            onChange={(e) => {
              const found = tracks.find((t) => t.id === e.target.value);
              if (found) {
                onSelectTrack(found);
                setSelectedStemId(found.stems[0]?.id || '');
              }
            }}
            aria-label="Select track for Stems Studio"
            className="bg-[#1C1C20] border border-white/[0.1] rounded-lg px-3 py-1.5 text-xs font-medium text-white max-w-[200px] truncate"
          >
            {tracks.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title} {t.variationLabel ? `(${t.variationLabel})` : ''}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setSnapGrid((s) => !s)}
            className={`px-2 py-1.5 rounded-md text-xs font-mono border transition-colors ${
              snapGrid
                ? 'bg-white/[0.11] border-white/25 text-[#F4F4F5]'
                : 'bg-white/[0.04] border-white/[0.08] text-[#7E7E87]'
            }`}
            title="Toggle bar snap grid"
          >
            #
          </button>
        </div>

        {/* Center Transport Controls & Big Timecode */}
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onSeek(0)}
              aria-label="Rewind to start"
              className="p-2 rounded-lg text-[#B8B8C0] hover:text-white hover:bg-white/[0.06]"
            >
              <SkipBack className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onTogglePlay}
              aria-label={isPlaying ? 'Pause' : 'Play'}
              className="w-9 h-9 rounded-md bg-[#F4F4F5] hover:bg-white text-[#09090B] flex items-center justify-center transition-colors"
            >
              {isPlaying ? (
                <Pause className="w-4 h-4 fill-current" />
              ) : (
                <Play className="w-4 h-4 fill-current ml-0.5" />
              )}
            </button>
            <button
              type="button"
              onClick={onStop}
              aria-label="Stop"
              className="p-2 rounded-lg text-[#B8B8C0] hover:text-white hover:bg-white/[0.06]"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
            </button>
          </div>

          <div className="font-mono tabular-nums text-lg font-semibold tracking-tight text-white px-3 py-0.5 rounded-md bg-[#09090A] border border-white/[0.06]">
            {formatDawTimecode(currentTime)}
          </div>

          <div className="hidden md:flex items-center gap-3 text-xs font-mono tabular-nums text-[#A1A1AA]">
            <span>{activeTrack.bpm} BPM</span>
            <span aria-hidden="true">·</span>
            <span>{activeTrack.timeSignature}</span>
            <span aria-hidden="true">·</span>
            <span>{activeTrack.keyScale}</span>
          </div>
        </div>

        {/* Right Zoom / Metronome / Export */}
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onToggleMetronome}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
              metronome
                ? 'bg-white/[0.11] border-white/25 text-[#F4F4F5]'
                : 'bg-white/[0.04] border-white/[0.08] text-[#7E7E87] hover:text-white'
            }`}
          >
            Click {metronome ? 'On' : 'Off'}
          </button>

          <div className="hidden xl:flex items-center gap-2 w-24">
            <input
              type="range"
              min={0.65}
              max={2.1}
              step={0.05}
              value={zoom}
              onChange={(e) => setZoom(Number(e.target.value))}
              aria-label="Timeline zoom"
              className="w-full studio-slider-mini"
            />
          </div>

          <button
            type="button"
            onClick={() => setChatOpen((v) => !v)}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
              chatOpen
                ? 'bg-white/[0.11] border-white/25 text-[#F4F4F5]'
                : 'bg-white/[0.04] border-white/[0.08] text-[#7E7E87] hover:text-white'
            }`}
          >
            Stem Chat
          </button>
          <button
            type="button"
            onClick={() => {
              void handleExport();
            }}
            disabled={exporting || realStemCount === 0}
            title={
              realStemCount === 0
                ? 'No real stem audio yet — extract or import stems first'
                : 'Mix real stems with mute/solo/gain/pan applied'
            }
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-semibold bg-[#F4F4F5] hover:bg-white text-[#09090B] transition-colors whitespace-nowrap disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            {exporting ? 'Rendering...' : `Export Mix (${realStemCount} real)`}
          </button>
        </div>
      </header>

      {isDemo && (
        <div className="px-4 py-2 bg-[#F59E0B]/10 border-b border-[#F59E0B]/30 text-xs text-[#FCD34D]">
          DEMO track — these stems are illustrative lanes with synth preview sound, not a real
          recording. Generate a track to get real stems via Extract.
        </div>
      )}
      {!isDemo && activeTrack.stems.length === 0 && (
        <div className="px-4 py-2 bg-white/[0.04] border-b border-white/[0.08] text-xs text-[#A1A1AA]">
          No stems yet for this track. Use Extract (Base model) to isolate a real stem, Lego to
          add a layer, or import stem audio.
        </div>
      )}

      {/* Edit toolbar: selection, split/cut/copy/paste, pitch, undo */}
      <div className="flex flex-wrap items-center gap-1.5 px-4 py-2 bg-[#0F0F11] border-b border-white/[0.08] shrink-0 text-xs">
        <button type="button" onClick={undo} disabled={!undoStack.length} className="px-2 py-1 rounded bg-white/[0.06] disabled:opacity-35">Undo</button>
        <button type="button" onClick={redo} disabled={!redoStack.length} className="px-2 py-1 rounded bg-white/[0.06] disabled:opacity-35">Redo</button>
        <span className="w-px h-4 bg-white/10 mx-1" />
        <button type="button" onClick={doSplit} className="px-2 py-1 rounded bg-white/[0.06]">Split (S)</button>
        <button type="button" onClick={() => doCopy(true)} className="px-2 py-1 rounded bg-white/[0.06]">Cut</button>
        <button type="button" onClick={() => doCopy(false)} className="px-2 py-1 rounded bg-white/[0.06]">Copy</button>
        <button type="button" onClick={() => doPaste(false)} className="px-2 py-1 rounded bg-white/[0.06]">Paste</button>
        <button type="button" onClick={() => doPaste(true)} className="px-2 py-1 rounded bg-white/[0.06]">Paste End</button>
        <button type="button" onClick={doDuplicate} className="px-2 py-1 rounded bg-white/[0.06]">Duplicate</button>
        <button type="button" onClick={() => doDelete(false)} className="px-2 py-1 rounded bg-white/[0.06]" title="Delete selection, leave gap">Lift</button>
        <button type="button" onClick={() => doDelete(true)} className="px-2 py-1 rounded bg-white/[0.06]" title="Ripple delete, close gap">Ripple Del</button>
        <span className="w-px h-4 bg-white/10 mx-1" />
        <label className="flex items-center gap-1 text-[#A1A1AA]">Sel
          <input type="number" step={0.1} min={0} value={selection ? selection.start.toFixed(1) : ''} placeholder="start"
            onChange={(e) => setSelection({ start: Number(e.target.value) || 0, end: selection?.end ?? activeTrack.duration })}
            className="w-16 bg-[#09090A] border border-white/10 rounded px-1.5 py-1 text-white" />
          <input type="number" step={0.1} min={0} value={selection ? selection.end.toFixed(1) : ''} placeholder="end"
            onChange={(e) => setSelection({ start: selection?.start ?? 0, end: Number(e.target.value) || 0 })}
            className="w-16 bg-[#09090A] border border-white/10 rounded px-1.5 py-1 text-white" />
          s
        </label>
        {selection && (
          <button type="button" onClick={() => setSelection(null)} className="px-2 py-1 rounded bg-white/[0.06]">Clear Sel</button>
        )}
        <span className="w-px h-4 bg-white/10 mx-1" />
        {selectedClip && (
          <>
            <label className="flex items-center gap-1 text-[#A1A1AA]">Pitch
              <input type="number" step={1} min={-24} max={24} value={selectedClip.pitchSemitones}
                onChange={(e) => patchSelectedClip({ pitchSemitones: Number(e.target.value) || 0 })}
                className="w-14 bg-[#09090A] border border-white/10 rounded px-1.5 py-1 text-white" /> st
              <input type="number" step={10} min={-100} max={100} value={selectedClip.pitchCents}
                onChange={(e) => patchSelectedClip({ pitchCents: Number(e.target.value) || 0 })}
                className="w-14 bg-[#09090A] border border-white/10 rounded px-1.5 py-1 text-white" /> ct
            </label>
            <label className="flex items-center gap-1 text-[#A1A1AA]">Tempo
              <input type="number" step={0.05} min={0.25} max={4} value={selectedClip.timeStretch}
                onChange={(e) => patchSelectedClip({ timeStretch: Math.max(0.25, Math.min(4, Number(e.target.value) || 1)) })}
                className="w-16 bg-[#09090A] border border-white/10 rounded px-1.5 py-1 text-white" />x
            </label>
            <label className="flex items-center gap-1 text-[#A1A1AA]">Gain
              <input type="range" min={0} max={2} step={0.05} value={selectedClip.gain}
                onChange={(e) => patchSelectedClip({ gain: Number(e.target.value) })}
                className="w-20 studio-slider-mini" />
            </label>
            <button type="button" onClick={() => patchSelectedClip({ fadeInSec: 0.8 })} className="px-2 py-1 rounded bg-white/[0.06]">Fade In</button>
            <button type="button" onClick={() => patchSelectedClip({ fadeOutSec: 0.8 })} className="px-2 py-1 rounded bg-white/[0.06]">Fade Out</button>
            <button type="button" onClick={() => patchSelectedClip({ reverse: !selectedClip.reverse })} className="px-2 py-1 rounded bg-white/[0.06]">Reverse</button>
            <button type="button" onClick={() => void normalizeSelected().then(onNotify)} className="px-2 py-1 rounded bg-white/[0.06]">Normalize</button>
          </>
        )}
        {!realStemCount && activeTrack.audioUrl && !isDemo && (
          <button type="button" onClick={editMainTrackAsStem} className="px-2 py-1 rounded bg-[#F4F4F5] text-[#09090B] font-semibold">
            Edit Main Track
          </button>
        )}
      </div>

      <div className="flex flex-1 min-h-0 overflow-hidden">
      <div className="flex flex-col flex-1 min-w-0 min-h-0">
      {/* Middle Area: Left Tool Rail + Multitrack Timeline */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Left Narrow Tool Rail matching Reference 2 */}
        <aside className="hidden md:flex flex-col w-[164px] shrink-0 bg-[#0F0F11] border-r border-white/[0.08] p-2.5 gap-1.5 overflow-y-auto">
          <p className="px-2 pt-1 pb-1 text-[11px] font-medium text-[#71717A]">Stem Tools</p>
          <button
            type="button"
            onClick={() => setAddingTrack(true)}
            className="flex items-center gap-2.5 px-2.5 py-2.5 rounded-lg bg-[#1C1C20] hover:bg-[#29292E] border border-white/[0.06] text-left transition-colors"
          >
            <span className="w-7 h-7 rounded-md bg-white/[0.14] text-[#E4E4E7] flex items-center justify-center shrink-0">
              <Plus className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <div className="text-xs font-medium text-white truncate">New Track</div>
              <div className="text-[10px] text-[#71717A] truncate">Add stem lane</div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onTriggerStemTask('extract', selectedStem?.trackClass || 'vocals')}
            className="flex items-center gap-2.5 px-2.5 py-2.5 rounded-lg bg-[#1C1C20] hover:bg-[#29292E] border border-white/[0.06] text-left transition-colors"
          >
            <span className="w-7 h-7 rounded-md bg-[#F59E0B]/20 text-[#FCD34D] flex items-center justify-center shrink-0">
              <Scissors className="w-3.5 h-3.5" />
            </span>
            <div className="min-w-0">
              <div className="text-xs font-medium text-white truncate">Extract</div>
              <div className="text-[10px] text-[#71717A] truncate">Isolate stem</div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onTriggerStemTask('lego', selectedStem?.trackClass || 'guitar')}
            className="flex items-center gap-2.5 px-2.5 py-2.5 rounded-lg bg-[#1C1C20] hover:bg-[#29292E] border border-white/[0.06] text-left transition-colors"
          >
            <span className="w-7 h-7 rounded-md bg-[#30A46C]/15 text-[#67CE9A] flex items-center justify-center shrink-0">
              <Layers className="w-3.5 h-3.5" />
            </span>
            <div className="min-w-0">
              <div className="text-xs font-medium text-white truncate">Lego Layer</div>
              <div className="text-[10px] text-[#71717A] truncate">Add instrument</div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onTriggerStemTask('repaint', selectedStem?.trackClass || 'synth')}
            className="flex items-center gap-2.5 px-2.5 py-2.5 rounded-lg bg-[#1C1C20] hover:bg-[#29292E] border border-white/[0.06] text-left transition-colors"
          >
            <span className="w-7 h-7 rounded-md bg-[#F472B6]/15 text-[#F9A8D4] flex items-center justify-center shrink-0">
              <RefreshCw className="w-3.5 h-3.5" />
            </span>
            <div className="min-w-0">
              <div className="text-xs font-medium text-white truncate">Repaint</div>
              <div className="text-[10px] text-[#71717A] truncate">Edit region</div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onTriggerStemTask('complete', selectedStem?.trackClass || 'vocals')}
            className="flex items-center gap-2.5 px-2.5 py-2.5 rounded-lg bg-[#1C1C20] hover:bg-[#29292E] border border-white/[0.06] text-left transition-colors"
          >
            <span className="w-7 h-7 rounded-md bg-[#27C6DA]/15 text-[#E4E4E7] flex items-center justify-center shrink-0">
              <Disc3 className="w-3.5 h-3.5" />
            </span>
            <div className="min-w-0">
              <div className="text-xs font-medium text-white truncate">Complete</div>
              <div className="text-[10px] text-[#71717A] truncate">Full backing</div>
            </div>
          </button>

          <input
            ref={fileRef}
            type="file"
            accept="audio/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onImportStemFile(f);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="flex items-center gap-2.5 px-2.5 py-2.5 rounded-lg bg-[#1C1C20] hover:bg-[#29292E] border border-white/[0.06] text-left transition-colors mt-1"
          >
            <span className="w-7 h-7 rounded-md bg-white/[0.08] text-[#E4E4E7] flex items-center justify-center shrink-0">
              <FileAudio className="w-3.5 h-3.5" />
            </span>
            <div className="min-w-0">
              <div className="text-xs font-medium text-white truncate">Import Audio</div>
              <div className="text-[10px] text-[#71717A] truncate">WAV / MP3</div>
            </div>
          </button>
        </aside>

        {/* Center Multitrack Timeline Area */}
        <div className="flex flex-1 min-w-0 overflow-hidden">
          {/* Track Headers Column */}
          <div className="w-[196px] sm:w-[216px] shrink-0 bg-[#111113] border-r border-white/[0.08] flex flex-col overflow-y-auto">
            <div className="h-7 px-3 flex items-center justify-between border-b border-white/[0.08] text-[11px] font-medium text-[#71717A] shrink-0">
              <span>{activeTrack.stems.length} Stems</span>
              <button
                type="button"
                onClick={() => setAddingTrack((v) => !v)}
                className="text-[#E4E4E7] hover:text-white"
                aria-label="Add track"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>

            {activeTrack.stems.map((stem) => {
              const selected = stem.id === selectedStem?.id;
              const silenced = stem.muted || (anySolo && !stem.solo);
              return (
                <div
                  key={stem.id}
                  onClick={() => setSelectedStemId(stem.id)}
                  className={`h-[76px] px-3 py-2 border-b border-white/[0.06] flex flex-col justify-between cursor-pointer transition-colors ${
                    selected ? 'bg-[#F4F4F5]/[0.1]' : 'hover:bg-white/[0.025]'
                  } ${silenced ? 'opacity-55' : ''}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: stem.color }}
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white truncate">
                          {stem.name}
                        </div>
                        <div className="text-[10px] text-[#71717A] truncate">
                          {stem.instrument}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          updateStem(stem.id, { muted: !stem.muted });
                        }}
                        aria-label={`Mute ${stem.name}`}
                        className={`w-5 h-5 rounded text-[10px] font-semibold transition-colors ${
                          stem.muted
                            ? 'bg-[#EF4444]/85 text-white'
                            : 'bg-white/[0.06] text-[#94949D] hover:text-white'
                        }`}
                      >
                        M
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          updateStem(stem.id, { solo: !stem.solo });
                        }}
                        aria-label={`Solo ${stem.name}`}
                        className={`w-5 h-5 rounded text-[10px] font-semibold transition-colors ${
                          stem.solo
                            ? 'bg-[#F59E0B] text-black'
                            : 'bg-white/[0.06] text-[#94949D] hover:text-white'
                        }`}
                      >
                        S
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {stem.muted ? (
                      <VolumeX className="w-3 h-3 text-[#71717A] shrink-0" />
                    ) : (
                      <Volume2 className="w-3 h-3 text-[#71717A] shrink-0" />
                    )}
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.01}
                      value={stem.volume}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) =>
                        updateStem(stem.id, { volume: Number(e.target.value) })
                      }
                      aria-label={`${stem.name} volume`}
                      className="flex-1 studio-slider-mini"
                    />
                    <span className="text-[10px] font-mono tabular-nums text-[#71717A] w-7 text-right">
                      {Math.round(stem.volume * 100)}
                    </span>
                    <span className="text-[10px] text-[#71717A]">Pan</span>
                    <input
                      type="range"
                      min={-1}
                      max={1}
                      step={0.05}
                      value={stem.pan}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => updateStem(stem.id, { pan: Number(e.target.value) })}
                      aria-label={`${stem.name} pan`}
                      className="w-14 studio-slider-mini"
                    />
                  </div>
                  {!stem.customAudioUrl && !isDemo && (
                    <div className="text-[10px] text-[#71717A]">No audio yet</div>
                  )}
                </div>
              );
            })}

            {/* Add Track Inline Drawer */}
            {addingTrack ? (
              <div className="p-2.5 border-b border-white/[0.06] bg-[#17171A] space-y-2">
                <select
                  value={newTrackClass}
                  onChange={(e) => setNewTrackClass(e.target.value as AceTrackClass)}
                  className="w-full bg-[#09090A] border border-white/[0.1] rounded-md px-2 py-1.5 text-xs text-white"
                >
                  {TRACK_CLASSES.map((tc) => (
                    <option key={tc.id} value={tc.id}>
                      {tc.label}
                    </option>
                  ))}
                </select>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => addStemTrack(newTrackClass, 'lego')}
                    className="flex-1 py-1 rounded-md text-[11px] font-semibold bg-[#F4F4F5] text-[#09090B]"
                  >
                    Add Stem
                  </button>
                  <button
                    type="button"
                    onClick={() => setAddingTrack(false)}
                    className="px-2 py-1 rounded-md text-[11px] bg-white/[0.06] text-[#A1A1AA]"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setAddingTrack(true)}
                className="m-2.5 py-2 rounded-lg border border-dashed border-white/[0.15] hover:border-white/35 text-xs text-[#A1A1AA] hover:text-white flex items-center justify-center gap-1.5 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Track
              </button>
            )}
          </div>

          {/* Scrollable Bars + Colored Audio Clips Timeline */}
          <div className="flex-1 overflow-auto relative daw-timeline-bg">
            <div style={{ width: timelineWidth, minWidth: '100%' }} className="relative">
              {/* Bar Ruler */}
              <div
                onPointerDown={timelinePointerDown}
                onPointerMove={timelinePointerMove}
                onPointerUp={timelinePointerUp}
                className="h-7 bg-[#111113] border-b border-white/[0.08] flex items-end sticky top-0 z-20 cursor-pointer select-none"
              >
                {Array.from({ length: Math.ceil(bars / 4) }).map((_, i) => {
                  const barNum = i * 4 + 1;
                  return (
                    <div
                      key={barNum}
                      style={{ width: pxPerBar * 4 }}
                      className="h-full border-l border-white/[0.08] pl-1.5 pb-1 flex items-end text-[10px] font-mono tabular-nums text-[#71717A] shrink-0"
                    >
                      {barNum}
                    </div>
                  );
                })}
              </div>

              {/* Stem Lanes */}
              <div
                onPointerDown={timelinePointerDown}
                onPointerMove={timelinePointerMove}
                onPointerUp={timelinePointerUp}
                className="relative cursor-pointer"
              >
                {selection && (
                  <div
                    className="absolute top-0 bottom-0 bg-white/[0.13] border-x border-white/50 pointer-events-none z-10"
                    style={{
                      left: selection.start * pxPerSec,
                      width: Math.max(2, (selection.end - selection.start) * pxPerSec),
                    }}
                  />
                )}
                {activeTrack.stems.map((stem) => {
                  const silenced = stem.muted || (anySolo && !stem.solo);
                  return (
                    <div
                      key={stem.id}
                      onClick={() => setSelectedStemId(stem.id)}
                      className={`h-[76px] border-b border-white/[0.06] relative ${
                        silenced ? 'opacity-35' : ''
                      }`}
                    >
                      {stemClips(stem).map((clip) => {
                        const left = clip.timelineStartSec * pxPerSec;
                        const width = Math.max(24, clipTimelineDuration(clip) * pxPerSec);
                        const isSelectedClip = clip.id === selectedClip?.id && stem.id === selectedStem?.id;
                        return (
                          <div
                            key={clip.id}
                            onPointerDown={(e) => clipPointerDown(e, stem, clip, 'move')}
                            className={`absolute top-2 bottom-2 rounded-md overflow-hidden border cursor-grab ${clip.muted ? 'opacity-40' : ''} ${isSelectedClip ? 'ring-2 ring-white/70' : ''}`}
                            style={{
                              left,
                              width,
                              backgroundColor: `${stem.color}30`,
                              borderColor: `${stem.color}88`,
                            }}
                          >
                            <div
                              onPointerDown={(e) => clipPointerDown(e, stem, clip, 'trim-left')}
                              className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize z-10"
                            />
                            <div
                              onPointerDown={(e) => clipPointerDown(e, stem, clip, 'trim-right')}
                              className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize z-10"
                            />
                            <div
                              className="px-2 py-0.5 text-[10px] font-medium truncate text-white/95"
                              style={{ backgroundColor: `${stem.color}55` }}
                            >
                              {clip.label}
                              {clip.pitchSemitones || clip.pitchCents
                                ? ` · ${clip.pitchSemitones > 0 ? '+' : ''}${clip.pitchSemitones}st`
                                : ''}
                              {clip.timeStretch !== 1 ? ` · ${clip.timeStretch.toFixed(2)}x` : ''}
                              {clip.reverse ? ' · rev' : ''}
                            </div>
                            <div className="h-[calc(100%-18px)] px-1 flex items-center gap-[2px]">
                              {clip.waveform.map((pk, idx) => (
                                <span
                                  key={idx}
                                  className="flex-1 rounded-full"
                                  style={{
                                    height: `${Math.max(12, Math.round(pk * 88))}%`,
                                    backgroundColor: stem.color,
                                    opacity: 0.9,
                                  }}
                                />
                              ))}
                            </div>
                          </div>
                        );
                      })}

                      {/* Automation line on FX track matching Reference 2 */}
                      {stem.automationPoints && stem.automationPoints.length > 1 && (
                        <svg
                          className="absolute inset-0 pointer-events-none"
                          width={timelineWidth}
                          height={76}
                        >
                          <polyline
                            fill="none"
                            stroke="#F472B6"
                            strokeWidth="2"
                            strokeOpacity="0.9"
                            points={stem.automationPoints
                              .map((pt) => `${(pt.bar - 1) * pxPerBar},${70 - pt.value * 58}`)
                              .join(' ')}
                          />
                          {stem.automationPoints.map((pt, idx) => (
                            <circle
                              key={idx}
                              cx={(pt.bar - 1) * pxPerBar}
                              cy={70 - pt.value * 58}
                              r="3.5"
                              fill="#F9A8D4"
                              stroke="#0D0D0F"
                              strokeWidth="1.5"
                            />
                          ))}
                        </svg>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Vertical White Playhead Line */}
              <div
                className="absolute top-0 bottom-0 w-[2px] bg-white shadow-[0_0_10px_rgba(255,255,255,0.8)] pointer-events-none z-30"
                style={{ left: progressRatio * timelineWidth }}
              >
                <div className="w-2.5 h-2.5 -ml-[4px] bg-white rounded-b-sm" />
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Inspector Dock matching Reference 2 (3 zones) */}
      <footer className="grid grid-cols-1 lg:grid-cols-12 gap-4 px-4 py-3 bg-[#111113] border-t border-white/[0.08] shrink-0">
        {/* Left: Instrument / Effects / Knobs */}
        <div className="lg:col-span-6 flex flex-col gap-2 min-w-0">
          <div className="flex items-center gap-4 text-xs border-b border-white/[0.06] pb-1.5">
            {(['instrument', 'effects', 'fxrack', 'task'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setInspectorTab(tab)}
                className={`capitalize font-medium transition-colors whitespace-nowrap ${
                  inspectorTab === tab
                    ? 'text-[#E4E4E7] border-b-2 border-white/45 -mb-[7px] pb-1.5'
                    : 'text-[#7E7E87] hover:text-white'
                }`}
              >
                {tab === 'task' ? 'ACE-Step Task' : tab === 'fxrack' ? 'FX Rack' : tab}
              </button>
            ))}
          </div>


          {inspectorTab === 'fxrack' ? (
            <div className="flex flex-col gap-2 py-1 max-h-56 overflow-y-auto pr-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-[#A1A1AA]">
                  Lane: <strong className="text-white">{selectedStem?.name || '—'}</strong>
                </span>
                <select
                  value={newFxType}
                  onChange={(e) => setNewFxType(e.target.value as FxType)}
                  className="bg-[#09090A] border border-white/10 rounded px-2 py-1 text-xs text-white"
                >
                  {(Object.keys(FX_DEFS) as FxType[]).map((t) => (
                    <option key={t} value={t}>{FX_DEFS[t].label}</option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!selectedStem}
                  onClick={() =>
                    selectedStem &&
                    commitStems(activeTrack.stems.map((x) =>
                      x.id === selectedStem.id
                        ? { ...x, fxChain: [...(x.fxChain || []), newFxInsert(newFxType)] }
                        : x
                    ))
                  }
                  className="px-2 py-1 rounded bg-[#F4F4F5] text-[#09090B] text-xs font-semibold disabled:opacity-40"
                >
                  Add FX
                </button>
                <select
                  value={presetId}
                  onChange={(e) => setPresetId(e.target.value)}
                  className="bg-[#09090A] border border-white/10 rounded px-2 py-1 text-xs text-white"
                >
                  {[...BUILTIN_FX_PRESETS, ...fxUserPresets].map((presetDef) => (
                    <option key={presetDef.id} value={presetDef.id}>
                      {presetDef.name}{presetDef.user ? ' (mine)' : ''}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!selectedStem}
                  onClick={() => {
                    const presetDef = [...BUILTIN_FX_PRESETS, ...fxUserPresets].find((x) => x.id === presetId);
                    if (!presetDef || !selectedStem) return;
                    const applied = instantiatePreset(presetDef);
                    commitStems(activeTrack.stems.map((x) =>
                      x.id === selectedStem.id ? { ...x, fxChain: applied.chain, sends: applied.sends } : x
                    ));
                  }}
                  className="px-2 py-1 rounded bg-white/[0.08] text-xs disabled:opacity-40"
                >
                  Apply Preset
                </button>
                <button
                  type="button"
                  disabled={!selectedStem}
                  onClick={() => {
                    if (!selectedStem) return;
                    const name = `${selectedStem.name} FX ${fxUserPresets.length + 1}`;
                    onFxUserPresetsChange([
                      ...fxUserPresets,
                      {
                        id: `user-${Date.now()}`,
                        name,
                        chain: JSON.parse(JSON.stringify(selectedStem.fxChain || [])) as FxPreset['chain'],
                        sends: { ...(selectedStem.sends || { reverb: 0, delay: 0 }) },
                        user: true,
                      },
                    ]);
                    onNotify(`Saved preset "${name}".`);
                  }}
                  className="px-2 py-1 rounded bg-white/[0.08] text-xs disabled:opacity-40"
                >
                  Save Preset
                </button>
                <label className="flex items-center gap-1 text-xs text-[#A1A1AA]">Reverb send
                  <input type="range" min={0} max={1} step={0.02} value={selectedStem?.sends?.reverb ?? 0}
                    onChange={(e) => selectedStem && onUpdateStems(activeTrack.stems.map((x) =>
                      x.id === selectedStem.id ? { ...x, sends: { reverb: Number(e.target.value), delay: x.sends?.delay ?? 0 } } : x))}
                    className="w-20 studio-slider-mini" />
                </label>
                <label className="flex items-center gap-1 text-xs text-[#A1A1AA]">Delay send
                  <input type="range" min={0} max={1} step={0.02} value={selectedStem?.sends?.delay ?? 0}
                    onChange={(e) => selectedStem && onUpdateStems(activeTrack.stems.map((x) =>
                      x.id === selectedStem.id ? { ...x, sends: { reverb: x.sends?.reverb ?? 0, delay: Number(e.target.value) } } : x))}
                    className="w-20 studio-slider-mini" />
                </label>
              </div>

              {(selectedStem?.fxChain || []).map((insert, idx) => (
                <div key={insert.id} className={`flex flex-wrap items-center gap-2 px-2 py-1.5 rounded-lg bg-[#09090A] border border-white/[0.06] ${insert.bypass ? 'opacity-45' : ''}`}>
                  <span className="text-xs font-semibold text-white w-32">{idx + 1}. {FX_DEFS[insert.type].label}</span>
                  <button type="button" title="Move up" onClick={() => selectedStem && commitStems(activeTrack.stems.map((x) => x.id === selectedStem.id ? { ...x, fxChain: moveFxInsert(x.fxChain || [], insert.id, -1) } : x))} className="px-1.5 py-0.5 rounded bg-white/[0.06] text-xs">↑</button>
                  <button type="button" title="Move down" onClick={() => selectedStem && commitStems(activeTrack.stems.map((x) => x.id === selectedStem.id ? { ...x, fxChain: moveFxInsert(x.fxChain || [], insert.id, 1) } : x))} className="px-1.5 py-0.5 rounded bg-white/[0.06] text-xs">↓</button>
                  <button type="button" onClick={() => selectedStem && commitStems(activeTrack.stems.map((x) => x.id === selectedStem.id ? { ...x, fxChain: toggleFxBypass(x.fxChain || [], insert.id) } : x))} className="px-1.5 py-0.5 rounded bg-white/[0.06] text-xs">
                    {insert.bypass ? 'Enable' : 'Bypass'}
                  </button>
                  <button type="button" onClick={() => selectedStem && commitStems(activeTrack.stems.map((x) => x.id === selectedStem.id ? { ...x, fxChain: (x.fxChain || []).filter((f) => f.id !== insert.id) } : x))} className="px-1.5 py-0.5 rounded bg-[#EF4444]/20 text-xs">Remove</button>
                  {FX_DEFS[insert.type].params.map((param) => (
                    <label key={param.key} className="flex items-center gap-1 text-[11px] text-[#A1A1AA]">
                      {param.label}
                      <input
                        type="range" min={param.min} max={param.max} step={param.step}
                        value={insert.params[param.key] ?? FX_DEFS[insert.type].defaults[param.key] ?? 0}
                        onChange={(e) => selectedStem && onUpdateStems(activeTrack.stems.map((x) =>
                          x.id === selectedStem.id
                            ? { ...x, fxChain: (x.fxChain || []).map((f) => f.id === insert.id ? { ...f, params: { ...f.params, [param.key]: Number(e.target.value) } } : f) }
                            : x))}
                        className="w-16 studio-slider-mini"
                      />
                      <span className="font-mono tabular-nums text-white w-12">
                        {(insert.params[param.key] ?? 0).toFixed(param.step < 1 ? 2 : 0)}{param.unit || ''}
                      </span>
                    </label>
                  ))}
                </div>
              ))}
              {!(selectedStem?.fxChain || []).length && (
                <p className="text-xs text-[#71717A]">No inserts on this lane. Add EQ/comp/chorus… or apply a preset. Sends feed the shared reverb/delay buses.</p>
              )}

              <div className="flex flex-wrap items-center gap-2 px-2 py-1.5 rounded-lg bg-white/[0.03] border border-white/[0.06] text-xs">
                <span className="font-semibold text-white">Buses</span>
                <select
                  value={fxBusSettings.reverbType}
                  onChange={(e) => {
                    const type = e.target.value as FxBusSettings['reverbType'];
                    onFxBusSettingsChange({ ...fxBusSettings, reverbType: type, ...REVERB_PRESETS[type] });
                  }}
                  className="bg-[#09090A] border border-white/10 rounded px-2 py-1 text-white"
                >
                  <option value="room">Room</option>
                  <option value="hall">Hall</option>
                  <option value="plate">Plate</option>
                  <option value="cathedral">Cathedral</option>
                </select>
                <label className="flex items-center gap-1 text-[#A1A1AA]">Size
                  <input type="range" min={0.4} max={6} step={0.1} value={fxBusSettings.reverbSizeSec}
                    onChange={(e) => onFxBusSettingsChange({ ...fxBusSettings, reverbSizeSec: Number(e.target.value) })}
                    className="w-16 studio-slider-mini" />
                </label>
                <label className="flex items-center gap-1 text-[#A1A1AA]">Decay
                  <input type="range" min={0.8} max={5} step={0.1} value={fxBusSettings.reverbDecay}
                    onChange={(e) => onFxBusSettingsChange({ ...fxBusSettings, reverbDecay: Number(e.target.value) })}
                    className="w-16 studio-slider-mini" />
                </label>
                <label className="flex items-center gap-1 text-[#A1A1AA]">Pre-delay
                  <input type="range" min={0} max={120} step={2} value={fxBusSettings.reverbPreDelayMs}
                    onChange={(e) => onFxBusSettingsChange({ ...fxBusSettings, reverbPreDelayMs: Number(e.target.value) })}
                    className="w-16 studio-slider-mini" />
                </label>
                <label className="flex items-center gap-1 text-[#A1A1AA]">Damping
                  <input type="range" min={0} max={0.9} step={0.05} value={fxBusSettings.reverbDamping}
                    onChange={(e) => onFxBusSettingsChange({ ...fxBusSettings, reverbDamping: Number(e.target.value) })}
                    className="w-16 studio-slider-mini" />
                </label>
                <select
                  value={fxBusSettings.delayDivision}
                  onChange={(e) => onFxBusSettingsChange({ ...fxBusSettings, delayDivision: e.target.value as FxBusSettings['delayDivision'] })}
                  className="bg-[#09090A] border border-white/10 rounded px-2 py-1 text-white"
                  aria-label="Delay division"
                >
                  <option value="1/4">Delay 1/4</option>
                  <option value="1/8">Delay 1/8</option>
                  <option value="1/8d">Delay 1/8 dotted</option>
                  <option value="1/16">Delay 1/16</option>
                </select>
                <label className="flex items-center gap-1 text-[#A1A1AA]">Feedback
                  <input type="range" min={0} max={0.8} step={0.02} value={fxBusSettings.delayFeedback}
                    onChange={(e) => onFxBusSettingsChange({ ...fxBusSettings, delayFeedback: Number(e.target.value) })}
                    className="w-16 studio-slider-mini" />
                </label>
                <button
                  type="button"
                  onClick={() => onFxBusSettingsChange({ ...fxBusSettings, delayPingPong: !fxBusSettings.delayPingPong })}
                  className={`px-2 py-1 rounded ${fxBusSettings.delayPingPong ? 'bg-white/[0.14] text-white' : 'bg-white/[0.06] text-[#A1A1AA]'}`}
                >
                  Ping-Pong {fxBusSettings.delayPingPong ? 'On' : 'Off'}
                </button>
              </div>
            </div>
          ) : inspectorTab === 'task' ? (
            <div className="flex flex-wrap items-center gap-2 py-2">
              <span className="text-xs text-[#A1A1AA] mr-2">
                Active stem: <strong className="text-white">{selectedStem?.name}</strong>
              </span>
              {(['extract', 'lego', 'repaint', 'complete'] as const).map((task) => (
                <button
                  key={task}
                  type="button"
                  onClick={() =>
                    onTriggerStemTask(task, selectedStem?.trackClass || 'vocals')
                  }
                  className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#222226] hover:bg-white/[0.14] border border-white/[0.08] hover:border-white/25 text-white capitalize transition-colors"
                >
                  Run {task}
                </button>
              ))}
            </div>
          ) : (
            <div className="flex items-center gap-4 overflow-x-auto pb-1">
              {/* Envelope Curve Card */}
              <div className="hidden sm:flex flex-col justify-between w-36 h-[74px] shrink-0 p-2 rounded-lg bg-[#09090A] border border-white/[0.06]">
                <span className="text-[11px] font-medium text-white truncate">
                  {selectedStem?.instrument || 'Analog Glide'}
                </span>
                <svg viewBox="0 0 120 38" className="w-full h-9">
                  <defs>
                    <linearGradient id="envFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#F4F4F5" stopOpacity="0.45" />
                      <stop offset="100%" stopColor="#F4F4F5" stopOpacity="0.02" />
                    </linearGradient>
                  </defs>
                  <path
                    d={`M 2 35 L ${Math.max(8, effects.attack * 34)} 6 L ${
                      Math.max(22, effects.attack * 34 + effects.decay * 30)
                    } ${34 - effects.sustain * 22} L ${Math.min(96, 114 - effects.release * 28)} ${
                      34 - effects.sustain * 22
                    } L 118 35 Z`}
                    fill="url(#envFill)"
                    stroke="#F4F4F5"
                    strokeWidth="2"
                  />
                </svg>
              </div>

              {/* Rotary Hardware Knobs */}
              <div className="flex items-center gap-3.5">
                <RotaryKnob
                  label="Cutoff"
                  value={(effects.cutoff - 120) / 11880}
                  defaultValue={0.44}
                  displayValue={
                    effects.cutoff >= 1000
                      ? `${(effects.cutoff / 1000).toFixed(1)}k`
                      : `${Math.round(effects.cutoff)}Hz`
                  }
                  onChange={(v) => onUpdateEffects({ cutoff: 120 + v * 11880 })}
                />
                <RotaryKnob
                  label="Reso"
                  value={(effects.resonance - 0.5) / 13.5}
                  defaultValue={0.1}
                  displayValue={effects.resonance.toFixed(1)}
                  onChange={(v) => onUpdateEffects({ resonance: 0.5 + v * 13.5 })}
                />
                <RotaryKnob
                  label="Attack"
                  value={effects.attack}
                  defaultValue={0.14}
                  displayValue={`${Math.round(effects.attack * 100)}%`}
                  onChange={(v) => onUpdateEffects({ attack: v })}
                />
                <RotaryKnob
                  label="Sustain"
                  value={effects.sustain}
                  defaultValue={0.68}
                  displayValue={`${Math.round(effects.sustain * 100)}%`}
                  onChange={(v) => onUpdateEffects({ sustain: v })}
                />
                <RotaryKnob
                  label="Reverb"
                  value={effects.reverb}
                  defaultValue={0.28}
                  accent="#27C6DA"
                  displayValue={`${Math.round(effects.reverb * 100)}%`}
                  onChange={(v) => onUpdateEffects({ reverb: v })}
                />
                <RotaryKnob
                  label="Delay"
                  value={effects.delay}
                  defaultValue={0.2}
                  accent="#30A46C"
                  displayValue={`${Math.round(effects.delay * 100)}%`}
                  onChange={(v) => onUpdateEffects({ delay: v })}
                />
                <RotaryKnob
                  label="Chorus"
                  value={effects.chorus}
                  defaultValue={0.24}
                  accent="#F6B73C"
                  displayValue={`${Math.round(effects.chorus * 100)}%`}
                  onChange={(v) => onUpdateEffects({ chorus: v })}
                />
              </div>
            </div>
          )}
        </div>

        {/* Center: Master Output & Live FFT Spectrum Analyzer */}
        <div className="lg:col-span-4 flex items-center gap-4 border-t lg:border-t-0 lg:border-l border-white/[0.06] pt-3 lg:pt-0 lg:pl-4">
          <div className="flex flex-col gap-2 w-36 shrink-0">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[#A1A1AA]">Master</span>
              <span className="font-mono tabular-nums text-white">
                {((effects.masterGain - 1) * 12).toFixed(1)} dB
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={1.2}
              step={0.02}
              value={effects.masterGain}
              onChange={(e) => onUpdateEffects({ masterGain: Number(e.target.value) })}
              aria-label="Master output volume"
              className="w-full studio-slider"
            />
            <span className="text-[10px] text-[#63636C]">48kHz Stereo Bus</span>
            <div className="flex flex-wrap gap-1 mt-1">
              <button type="button" disabled={mixBusy || !realStemCount} onClick={() => void runAutoMix().then(onNotify)} className="px-2 py-1 rounded bg-white/[0.08] text-[11px] disabled:opacity-40">Auto Mix</button>
              <button type="button" disabled={mixBusy || !realStemCount} onClick={() => void runAutoMaster().then(onNotify)} className="px-2 py-1 rounded bg-white/[0.08] text-[11px] disabled:opacity-40">Auto Master</button>
              <select
                value={masterSettings.targetLufs}
                onChange={(e) => onMasterSettingsChange({ ...masterSettings, targetLufs: Number(e.target.value) })}
                className="bg-[#09090A] border border-white/10 rounded px-1 py-1 text-[11px] text-white"
                aria-label="Master loudness target"
              >
                {MASTER_TARGETS.map((t) => (
                  <option key={t.id} value={t.targetLufs}>{t.label}</option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => onMasterSettingsChange({ ...masterSettings, bypass: !masterSettings.bypass })}
                className={`px-2 py-1 rounded text-[11px] ${masterSettings.bypass ? 'bg-[#F59E0B] text-black' : 'bg-white/[0.08]'}`}
                title="A/B bypass: compare before/after mix+master"
              >
                {masterSettings.bypass ? 'Bypassed (A)' : 'Bypass A/B'}
              </button>
              <button type="button" disabled={exporting || !realStemCount} onClick={() => void handleExport(false)} className="px-2 py-1 rounded bg-white/[0.08] text-[11px] disabled:opacity-40">Export No Master</button>
            </div>
            {masterSettings.report?.length ? (
              <pre className="text-[10px] leading-snug text-[#A1A1AA] whitespace-pre-wrap max-w-[260px]">{masterSettings.report.join('\n')}</pre>
            ) : null}
            {mixReport && (
              <div className="text-[10px] leading-snug text-[#A1A1AA] max-w-[260px]">
                {mixReport.map((c) => (
                  <div key={c.stemId}>
                    {c.name}: {c.gainDb >= 0 ? '+' : ''}{c.gainDb.toFixed(1)} dB · pan {c.panAfter.toFixed(2)}
                    {c.panKeptManual ? ' (manual kept)' : ''}
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="flex-1 min-w-[140px]">
            <SpectrumAnalyzer isPlaying={isPlaying} />
          </div>
        </div>

        {/* Right: Clip Details */}
        <div className="lg:col-span-2 hidden lg:flex flex-col justify-between border-l border-white/[0.06] pl-4 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-[#71717A]">Clip</span>
            <span
              className="w-2.5 h-2.5 rounded-full"
              style={{ backgroundColor: selectedStem?.color || '#F4F4F5' }}
            />
          </div>
          <div>
            <p className="font-semibold text-white truncate">
              {selectedStem?.name || 'None'}
            </p>
            <p className="text-[11px] text-[#7E7E87] truncate">
              {selectedStem?.instrument || '—'}
            </p>
          </div>
          <div className="space-y-0.5 text-[11px] font-mono tabular-nums text-[#7E7E87]">
            <div className="flex justify-between">
              <span>Start</span>
              <span className="text-white">
                {selectedStem?.clips[0]?.startBar ?? 1}.1.00
              </span>
            </div>
            <div className="flex justify-between">
              <span>End</span>
              <span className="text-white">
                {selectedStem?.clips[selectedStem.clips.length - 1]?.endBar ?? 49}.1.00
              </span>
            </div>
          </div>
        </div>
      </footer>
      </div>
      {chatOpen && (
        <aside className="w-[340px] max-w-[42vw] shrink-0 border-l border-white/[0.08] min-h-0">
          <StemChatPanel
            track={activeTrack}
            messages={stemChatMessages}
            onMessagesChange={onStemChatMessagesChange}
            onUpdateStems={commitStems}
            onRunCommand={onRunStemChatCommand}
            onEditCommand={handleChatEdit}
            onMixCommand={handleChatMix}
            onFxCommand={handleChatFx}
            activeModel={activeModel}
            apiStatus={apiStatus}
            vramGb={vramGb}
            onClose={() => setChatOpen(false)}
          />
        </aside>
      )}
      </div>
    </div>
  );
};
