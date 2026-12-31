import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Cpu,
  FileText,
  Heart,
  Layers,
  Library,
  Menu,
  Pause,
  Play,
  Repeat,
  Save,
  Shuffle,
  SkipBack,
  SkipForward,
  Sparkles,
  Volume2,
  VolumeX,
  Wrench,
  GraduationCap,
  X,
} from 'lucide-react';
import {
  ACE_MODELS,
  COVER_IMAGES,
  DEFAULT_EFFECTS,
  INITIAL_TRACKS,
  SIMPLE_MODE_SAMPLES,
  TRACK_CLASSES,
  formatTime,
} from './data/aceCatalog';
import { clampToCaps, gpuCapsForVram, maxDuration } from './lib/gpuCaps';
import { decodePeaks } from './lib/waveform';
import type {
  StemChatGpuCommand,
  StemChatMessage,
  StemChatRunResult,
} from './lib/stemChat';
import {
  buildAceAudioUrl,
  buildReleaseTaskPayload,
  checkAceHealth,
  createRandomSampleViaApi,
  formatInputViaApi,
  getAceStats,
  getLoraStatus,
  loraControl,
  localFormatLyrics,
  queryAceTaskResult,
  scanLoraDatasetViaApi,
  submitAceReleaseTask,
} from './lib/aceApi';
import { audioEngine } from './lib/audioEngine';
import { aceRequest, isDesktopRuntime, loadUiState, openProjectFile, probeEnvironment, saveBinaryFile, saveProjectFile, saveUiState } from './lib/tauriBridge';
import type {
  AceModelSpec,
  AceTrackClass,
  ActiveJob,
  ApiConnectionConfig,
  FxBusSettings,
  FxPreset,
  GenerationParams,
  MasterSettings,
  LoraAdapter,
  StemTrack,
  StudioTrack,
  SynthEffects,
  ViewRoute,
} from './types/studio';
import { CreateView } from './components/CreateView';
import { LibraryView } from './components/LibraryView';
import { LyricsLabView } from './components/LyricsLabView';
import { ModelsView, type SettingsSection } from './components/ModelsView';
import { PedItxLogo } from './components/PedItxLogo';
import { StemsStudioView } from './components/StemsStudioView';
import { defaultMasterSettings } from './lib/autoMix';
import { defaultFxBusSettings } from './lib/fx';
import { SetupView } from './components/SetupView';
import { TrainingView } from './components/TrainingView';

const STORAGE_KEY = 'acestep_studio_state_v1';

interface SavedState {
  tracks?: StudioTrack[];
  models?: AceModelSpec[];
  loras?: LoraAdapter[];
  activeModelId?: string;
  activeLmId?: string;
  vramGb?: number;
  apiBaseUrl?: string;
  apiEnabled?: boolean;
  /** Per-track Stem Chat history, persisted in the install-folder state file. */
  stemChats?: Record<string, StemChatMessage[]>;
  masterByTrack?: Record<string, MasterSettings>;
  fxBusByTrack?: Record<string, FxBusSettings>;
  fxUserPresets?: FxPreset[];
}

function loadSavedState(): SavedState {
  // Browser-dev fallback only. On desktop the state file lives in the
  // install folder and is loaded asynchronously in the effect below;
  // WebView2 localStorage would sit under %LOCALAPPDATA% on C:.
  if (isDesktopRuntime()) return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as SavedState;
  } catch {
    return {};
  }
}

function sanitizeSavedModels(models?: AceModelSpec[]): AceModelSpec[] | undefined {
  // Never trust persisted downloaded/loaded flags: the backend inventory
  // is the only source of truth, refreshed after a real connection.
  return models?.map((m) => ({ ...m, downloaded: false, loaded: false }));
}

const FAKE_LORA_IDS = new Set(['lora-analog-tape', 'lora-cinematic-strings']);

/**
 * Migration honesty pass over persisted tracks:
 * - old demo tracks (source 'preview', no audio) become labeled demos;
 * - fake stems on generated tracks (no real stem audio) are dropped;
 * - blob: stem URLs from a previous session are dead and dropped;
 * - seeded-random waveforms on generated tracks are cleared until real
 *   peaks are decoded from the audio.
 */
function sanitizeSavedTracks(tracks?: StudioTrack[]): StudioTrack[] | undefined {
  return tracks?.map((t) => {
    const isDemo = !t.audioUrl && (t.source === 'preview' || t.source === 'demo');
    const stems = isDemo
      ? t.stems
      : (t.stems || []).filter(
          (s) => s.customAudioUrl && !s.customAudioUrl.startsWith('blob:')
        );
    return {
      ...t,
      source: isDemo ? ('demo' as const) : t.source,
      stems,
      waveform: t.waveformReal || isDemo ? t.waveform : [],
    };
  });
}

function sanitizeSavedLoras(loras?: LoraAdapter[]): LoraAdapter[] {
  return (loras || []).filter((l) => !FAKE_LORA_IDS.has(l.id));
}

const EMPTY_TRACK: StudioTrack = {
  id: 'empty',
  title: 'No track yet',
  genre: '—',
  mood: '—',
  themes: [],
  bpm: 120,
  keyScale: 'C Major',
  timeSignature: '4/4',
  duration: 0,
  language: 'English',
  instrumental: false,
  coverUrl: COVER_IMAGES[0],
  prompt: '',
  lyrics: '',
  waveform: [],
  stems: [],
  liked: false,
  createdAt: new Date(0).toISOString(),
  modelId: 'acestep-v15-turbo',
  lmModelId: 'acestep-5Hz-lm-0.6B',
  taskType: 'text2music',
  inferenceSteps: 8,
  seed: 0,
  source: 'demo',
  notes: 'Generate a track in Create, or import audio, to get started.',
};

export default function App() {
  const saved = useMemo(() => loadSavedState(), []);

  const [route, setRoute] = useState<ViewRoute>(() => {
    const v = new URLSearchParams(window.location.search).get('view');
    const valid: ViewRoute[] = ['create', 'stems', 'lyrics', 'models', 'library', 'likes', 'training', 'setup'];
    return valid.includes(v as ViewRoute) ? (v as ViewRoute) : 'create';
  });
  const [modelsSection, setModelsSection] = useState<SettingsSection>('all');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [tracks, setTracks] = useState<StudioTrack[]>(
    saved.tracks?.length ? (sanitizeSavedTracks(saved.tracks) as StudioTrack[]) : INITIAL_TRACKS
  );
  const [activeTrackId, setActiveTrackId] = useState<string>(
    (saved.tracks?.[0] || INITIAL_TRACKS[0]).id
  );

  const [models, setModels] = useState<AceModelSpec[]>(
    saved.models?.length ? (sanitizeSavedModels(saved.models) as AceModelSpec[]) : ACE_MODELS
  );
  const [activeModelId, setActiveModelId] = useState<string>(
    saved.activeModelId || 'acestep-v15-turbo'
  );
  const [activeLmId, setActiveLmId] = useState<string>(
    // 0.6B is the only LM the engine allows up to 12 GB VRAM (tier4);
    // the probe effect upgrades this when the card can hold more.
    saved.activeLmId || 'acestep-5Hz-lm-0.6B'
  );
  const [loras, setLoras] = useState<LoraAdapter[]>(sanitizeSavedLoras(saved.loras));
  const [stemChats, setStemChats] = useState<Record<string, StemChatMessage[]>>(
    saved.stemChats || {}
  );
  const [masterByTrack, setMasterByTrack] = useState<Record<string, MasterSettings>>(
    saved.masterByTrack || {}
  );
  const [fxBusByTrack, setFxBusByTrack] = useState<Record<string, FxBusSettings>>(
    saved.fxBusByTrack || {}
  );
  const [fxUserPresets, setFxUserPresets] = useState<FxPreset[]>(saved.fxUserPresets || []);
  const [vramGb, setVramGb] = useState<number>(0); // filled from the real hardware probe, never guessed
  const [stateHydrated, setStateHydrated] = useState<boolean>(!isDesktopRuntime());

  const [apiConfig, setApiConfig] = useState<ApiConnectionConfig>({
    baseUrl:
      saved.apiBaseUrl && !saved.apiBaseUrl.includes('localhost')
        ? saved.apiBaseUrl
        : 'http://127.0.0.1:8001',
    apiKey: '',
    enabled: Boolean(saved.apiEnabled),
    status: 'disconnected',
    remoteModels: [],
  });

  const [songTitle, setSongTitle] = useState<string>('Chasing the Light');
  const [params, setParams] = useState<GenerationParams>({
    creationMode: 'custom',
    simpleDescription: 'Uplifting modern pop track with glowing analog synth pads, crisp 808 kit, airy clean guitar, and studio vocals',
    taskType: 'text2music',
    prompt: 'crisp 808 kit, glowing analog synth pads, airy clean guitar, wide stereo mix',
    lyrics: INITIAL_TRACKS[0].lyrics,
    genres: ['Pop'],
    moods: ['Uplifting'],
    themes: ['Journey'],
    bpm: 128,
    keyScale: 'C Major',
    timeSignature: '4/4',
    duration: 150,
    instrumental: false,
    language: 'English',
    batchSize: 2,
    inferenceSteps: 8,
    guidanceScale: 7.0,
    shift: 3.0,
    inferMethod: 'ode',
    adg: false,
    cfgIntervalStart: 0.0,
    cfgIntervalEnd: 1.0,
    thinking: true,
    lmTemperature: 0.85,
    lmTopK: 0,
    lmTopP: 0.9,
    lmCfgScale: 2.0,
    audioFormat: 'wav',
    seed: 104218,
    useRandomSeed: true,
    targetTrackClass: 'vocals',
    audioCoverStrength: 0.65,
    repaintStart: 15,
    repaintEnd: 45,
  });

  const [notes, setNotes] = useState<string>(INITIAL_TRACKS[0].notes || '');
  const [effects, setEffects] = useState<SynthEffects>(DEFAULT_EFFECTS);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [repeat, setRepeat] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const [metronome, setMetronome] = useState(false);
  const [mutedMaster, setMutedMaster] = useState(false);
  const [activeJob, setActiveJob] = useState<ActiveJob | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const activeTrackIdRef = useRef(activeTrackId);
  activeTrackIdRef.current = activeTrackId;
  const handlePlayTrackRef = useRef<(track: StudioTrack) => void>(() => undefined);

  const activeTrack = useMemo(
    () => tracks.find((t) => t.id === activeTrackId) || tracks[0] || EMPTY_TRACK,
    [tracks, activeTrackId]
  );

  const activeModel = useMemo(
    () => models.find((m) => m.id === activeModelId) || models[0],
    [models, activeModelId]
  );
  const activeLmModel = useMemo(
    () => models.find((m) => m.id === activeLmId) || models[6] || models[0],
    [models, activeLmId]
  );

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  // Desktop: load UI state from the install-folder file written by Rust.
  // One-time migration from the old WebView2 localStorage (on C:) if present.
  useEffect(() => {
    if (!isDesktopRuntime()) return;
    let alive = true;
    void (async () => {
      try {
        let raw = await loadUiState();
        if (!raw) {
          raw = window.localStorage.getItem(STORAGE_KEY);
          if (raw) window.localStorage.removeItem(STORAGE_KEY);
        }
        if (alive && raw) {
          const parsed = JSON.parse(raw) as SavedState;
          if (parsed.tracks?.length) {
            const clean = sanitizeSavedTracks(parsed.tracks) as StudioTrack[];
            setTracks(clean);
            setActiveTrackId(clean[0].id);
          }
          if (parsed.models?.length) setModels(sanitizeSavedModels(parsed.models) as AceModelSpec[]);
          setLoras(sanitizeSavedLoras(parsed.loras));
          if (parsed.stemChats) setStemChats(parsed.stemChats);
          if (parsed.masterByTrack) setMasterByTrack(parsed.masterByTrack);
          if (parsed.fxBusByTrack) setFxBusByTrack(parsed.fxBusByTrack);
          if (parsed.fxUserPresets) setFxUserPresets(parsed.fxUserPresets);
          if (parsed.activeModelId) setActiveModelId(parsed.activeModelId);
          if (parsed.activeLmId) setActiveLmId(parsed.activeLmId);
          setApiConfig((prev) => ({
            ...prev,
            baseUrl:
              parsed.apiBaseUrl && !parsed.apiBaseUrl.includes('localhost')
                ? parsed.apiBaseUrl
                : prev.baseUrl,
            enabled: Boolean(parsed.apiEnabled),
          }));
        }
      } catch {
        // Corrupt state file: fall back to defaults.
      } finally {
        if (alive) setStateHydrated(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  // VRAM comes from the real probe (his card reports its true size).
  // Caps from the engine's own gpu_config tiers then clamp duration/batch
  // and the LM choice — a 10 GiB card (tier4) cannot hold the 1.7B LM.
  useEffect(() => {
    let alive = true;
    void probeEnvironment().then((probe) => {
      if (!alive || !probe?.hardware.vram_gb) return;
      const vram = probe.hardware.vram_gb;
      setVramGb(Math.round(vram * 10) / 10);
      const caps = gpuCapsForVram(vram);
      if (!caps) return;
      setActiveLmId((prev) =>
        caps.availableLmModels.length && !caps.availableLmModels.includes(prev)
          ? caps.recommendedLmModel
          : prev
      );
      setParams((prev) => {
        const withLm = prev.thinking || prev.creationMode === 'simple';
        const { duration, batchSize, clamped } = clampToCaps(
          caps,
          withLm,
          prev.duration,
          prev.batchSize
        );
        if (clamped.length) {
          notify(
            `GPU ${caps.tier} (${vram.toFixed(0)} GB VRAM) limits applied: ${clamped.join(', ')}.`
          );
        }
        return { ...prev, duration, batchSize };
      });
    });
    return () => {
      alive = false;
    };
  }, [notify]);

  // Persist user data: install-folder file on desktop, localStorage in browser dev.
  useEffect(() => {
    if (!stateHydrated) return;
    const payload: SavedState = {
      tracks,
      models,
      loras,
      activeModelId,
      activeLmId,
      vramGb,
      apiBaseUrl: apiConfig.baseUrl,
      apiEnabled: apiConfig.enabled,
      stemChats,
      masterByTrack,
      fxBusByTrack,
      fxUserPresets,
    };
    const raw = JSON.stringify(payload);
    if (isDesktopRuntime()) {
      void saveUiState(raw).catch(() => undefined);
    } else {
      try {
        window.localStorage.setItem(STORAGE_KEY, raw);
      } catch {
        // Ignore quota exceeded
      }
    }
  }, [stateHydrated, tracks, models, loras, activeModelId, activeLmId, vramGb, apiConfig.baseUrl, apiConfig.enabled, stemChats, masterByTrack, fxBusByTrack, fxUserPresets]);

  // Master chain + FX buses follow the active track's saved settings.
  useEffect(() => {
    audioEngine.setMasterSettings(masterByTrack[activeTrack.id] || defaultMasterSettings());
    audioEngine.setFxBusSettings(fxBusByTrack[activeTrack.id] || defaultFxBusSettings());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTrack.id, masterByTrack, fxBusByTrack]);

  // Wire Web Audio engine listener
  useEffect(() => {
    audioEngine.setTimeListener((t, ended) => {
      setCurrentTime(t);
      if (ended && !repeat) {
        setIsPlaying(false);
        // Advance to the next real track instead of just stopping.
        setTracks((current) => {
          const playable = current.filter((x) => x.audioUrl || x.source === 'demo');
          const idx = playable.findIndex((x) => x.id === activeTrackIdRef.current);
          const next = playable[idx + 1];
          if (next) {
            window.setTimeout(() => handlePlayTrackRef.current(next), 50);
          }
          return current;
        });
      }
    });
    audioEngine.setErrorListener((message) => {
      setIsPlaying(false);
      notify(message);
    });
    audioEngine.setDurationListener((trackId, duration) => {
      setTracks((prev) =>
        prev.map((t) =>
          t.id === trackId && Math.abs(t.duration - duration) > 0.5
            ? { ...t, duration: Math.round(duration) }
            : t
        )
      );
    });
    // No cleanup pause here: this effect re-runs when repeat toggles and
    // must not stop playback mid-song.
  }, [repeat, notify]);

  // Real stems only play in Stems Studio; elsewhere the full mix plays.
  useEffect(() => {
    audioEngine.setStemMode(route === 'stems');
  }, [route]);

  // Decode real waveform peaks for the active track once its audio exists.
  useEffect(() => {
    const track = activeTrack;
    if (!track.audioUrl || track.waveformReal) return;
    let alive = true;
    void (async () => {
      const bytes = await audioEngine.fetchAudioBytes(track.audioUrl as string);
      if (!alive || !bytes) return;
      try {
        const { peaks, duration } = await decodePeaks(bytes);
        if (!alive || !peaks.length) return;
        setTracks((prev) =>
          prev.map((t) =>
            t.id === track.id
              ? { ...t, waveform: peaks, waveformReal: true, duration: Math.round(duration) }
              : t
          )
        );
      } catch {
        // Undecodable audio: waveform stays flat, playback error will surface.
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTrack.id, activeTrack.audioUrl, activeTrack.waveformReal]);

  useEffect(() => {
    audioEngine.setRepeat(repeat);
  }, [repeat]);

  useEffect(() => {
    audioEngine.setApiKey(apiConfig.apiKey);
  }, [apiConfig.apiKey]);

  useEffect(() => {
    audioEngine.setMetronome(metronome);
  }, [metronome]);

  useEffect(() => {
    audioEngine.setEffects(mutedMaster ? { ...effects, masterGain: 0 } : effects);
  }, [effects, mutedMaster]);

  const handlePlayTrack = useCallback(
    (track: StudioTrack) => {
      if (track.id === activeTrack.id) {
        if (isPlaying) {
          audioEngine.pause();
          setIsPlaying(false);
        } else {
          audioEngine.play(track, currentTime);
          setIsPlaying(true);
        }
      } else {
        setActiveTrackId(track.id);
        setCurrentTime(0);
        audioEngine.play(track, 0);
        setIsPlaying(true);
      }
    },
    [activeTrack.id, isPlaying, currentTime]
  );

  handlePlayTrackRef.current = handlePlayTrack;

  const handleTogglePlay = useCallback(() => {
    if (isPlaying) {
      audioEngine.pause();
      setIsPlaying(false);
    } else {
      audioEngine.play(activeTrack, currentTime);
      setIsPlaying(true);
    }
  }, [activeTrack, currentTime, isPlaying]);

  const handleStop = useCallback(() => {
    audioEngine.stop();
    setIsPlaying(false);
    setCurrentTime(0);
  }, []);

  const handleSeek = useCallback((seconds: number) => {
    audioEngine.seek(seconds);
    setCurrentTime(seconds);
  }, []);

  const handleStepTrack = useCallback(
    (dir: 1 | -1) => {
      if (tracks.length < 2) return;
      if (shuffle) {
        const choices = tracks.filter((t) => t.id !== activeTrack.id);
        const pick = choices[Math.floor(Math.random() * choices.length)];
        handlePlayTrack(pick);
        return;
      }
      const idx = tracks.findIndex((t) => t.id === activeTrack.id);
      const nextIdx = (idx + dir + tracks.length) % tracks.length;
      handlePlayTrack(tracks[nextIdx]);
    },
    [tracks, activeTrack.id, shuffle, handlePlayTrack]
  );

  const handleToggleLike = useCallback((id: string) => {
    setTracks((prev) => prev.map((t) => (t.id === id ? { ...t, liked: !t.liked } : t)));
  }, []);

  const handleUpdateStems = useCallback(
    (stems: StemTrack[]) => {
      setTracks((prev) =>
        prev.map((t) => (t.id === activeTrack.id ? { ...t, stems } : t))
      );
      audioEngine.updateStems(stems);
    },
    [activeTrack.id]
  );

  const handleUpdateEffects = useCallback((patch: Partial<SynthEffects>) => {
    setEffects((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleParamsChange = useCallback((patch: Partial<GenerationParams>) => {
    setParams((prev) => ({ ...prev, ...patch }));
  }, []);

  const downloadBytes = useCallback(
    async (filename: string, bytes: ArrayBuffer): Promise<boolean> => {
      if (isDesktopRuntime()) {
        const saved = await saveBinaryFile(filename, bytes).catch(() => null);
        if (saved) {
          notify(`Saved to ${saved}`);
          return true;
        }
        return false; // cancelled in dialog
      }
      const url = URL.createObjectURL(new Blob([bytes]));
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      return true;
    },
    [notify]
  );

  const handleDownloadWav = useCallback(
    async (track: StudioTrack) => {
      const slug = track.title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      if (track.audioUrl) {
        const bytes = await audioEngine.fetchAudioBytes(track.audioUrl);
        if (!bytes) {
          notify('Could not fetch the audio file from the local backend. Is the service running?');
          return;
        }
        const extMatch = track.audioUrl.match(/\.(wav|mp3|flac|opus|aac)(\?|$)/i);
        const ext = extMatch ? extMatch[1].toLowerCase() : 'wav';
        await downloadBytes(`${slug}.${ext}`, bytes);
        return;
      }
      if (track.source !== 'demo') {
        notify('This track has no audio file yet. Generate it first.');
        return;
      }
      notify('Rendering demo preview (synth, not a real recording)...');
      try {
        const blob = await audioEngine.exportWav(track, Math.min(18, track.duration));
        await downloadBytes(`${slug}-demo-preview.wav`, await blob.arrayBuffer());
      } catch {
        notify('Could not render demo preview in this browser.');
      }
    },
    [notify, downloadBytes]
  );

  const handleExportMix = useCallback(async (withMaster = true) => {
    const track = activeTrack;
    const realStems = track.stems.filter((s) => s.customAudioUrl);
    if (!realStems.length) {
      notify('No real stems to mix yet. Extract a stem or import stem audio first.');
      return;
    }
    try {
      const master = withMaster
        ? masterByTrack[track.id] || defaultMasterSettings()
        : null;
      const { blob, analysis } = await audioEngine.exportMix(track, master);
      const slug = track.title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const saved = await downloadBytes(`${slug}-stem-mix.wav`, await blob.arrayBuffer());
      if (saved) {
        notify(`Exported edited stem mix (${realStems.length} stems${withMaster && master?.enabled ? ', master chain' : ', no master'}): ${analysis.lufs.toFixed(1)} LUFS, true peak ${analysis.truePeakDb.toFixed(1)} dBTP.`);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Stem mix export failed.');
    }
  }, [activeTrack, notify, downloadBytes, masterByTrack]);

  const handleImportAudioFile = useCallback(
    (file: File, addAsStem = false) => {
      const url = URL.createObjectURL(file);
      const cleanName = file.name.replace(/\.[^.]+$/, '');
      if (addAsStem) {
        void (async () => {
          let peaks: number[] = [];
          let endBar = 33;
          try {
            const decoded = await decodePeaks(await file.arrayBuffer(), 80);
            peaks = decoded.peaks;
            const bars = Math.max(1, Math.round(decoded.duration / (240 / activeTrack.bpm)));
            endBar = 1 + bars;
          } catch {
            // Keep empty waveform rather than inventing one.
          }
          const newStem: StemTrack = {
          id: `imp-${Date.now()}`,
          name: cleanName.slice(0, 18),
          instrument: 'Imported Audio',
          trackClass: 'fx',
          color: '#E4E4E7',
          volume: 0.85,
          pan: 0,
          muted: false,
          solo: false,
          customAudioUrl: url,
          clips: [
            {
              id: `imp-c-${Date.now()}`,
              label: cleanName,
              startBar: 1,
              endBar,
              waveform: peaks,
            },
          ],
          };
          handleUpdateStems([...activeTrack.stems, newStem]);
          notify(`Imported "${cleanName}" as a stem track.`);
        })();
        return;
      }
      setParams((prev) => ({
        ...prev,
        sourceAudioName: file.name,
        sourceAudioUrl: url,
        sourceAudioFile: file,
        taskType: prev.taskType === 'text2music' ? 'cover' : prev.taskType,
      }));
      notify(`Loaded source audio: ${file.name}`);
    },
    [activeTrack.stems, handleUpdateStems, notify]
  );

  const handleImportRefAudioFile = useCallback(
    (file: File) => {
      const url = URL.createObjectURL(file);
      setParams((prev) => ({
        ...prev,
        referenceAudioName: file.name,
        referenceAudioUrl: url,
        referenceAudioFile: file,
      }));
      notify(`Loaded reference timbre audio: ${file.name}`);
    },
    [notify]
  );

  const handleFormatLyrics = useCallback(async () => {
    if (apiConfig.enabled && apiConfig.status === 'connected') {
      try {
        const res = await formatInputViaApi(apiConfig, {
          prompt: params.prompt,
          lyrics: params.lyrics,
        });
        setParams((prev) => ({
          ...prev,
          prompt: res.prompt ?? prev.prompt,
          lyrics: res.lyrics ?? prev.lyrics,
          bpm: res.bpm ?? prev.bpm,
          keyScale: res.key_scale ?? prev.keyScale,
          duration: res.duration ?? prev.duration,
        }));
        notify('Formatted prompt & lyrics via POST /format_input.');
        return;
      } catch {
        // Fallback to local formatter
      }
    }
    const formatted = localFormatLyrics(params.lyrics);
    setParams((prev) => ({ ...prev, lyrics: formatted }));
    notify('Lyrics structured with section headers.');
  }, [apiConfig, params.lyrics, params.prompt, notify]);

  const handleRandomSample = useCallback(async () => {
    if (apiConfig.enabled && apiConfig.status === 'connected') {
      try {
        const sample = await createRandomSampleViaApi(
          apiConfig,
          params.creationMode === 'simple' ? 'simple_mode' : 'custom_mode'
        );
        setParams((prev) => ({
          ...prev,
          prompt: sample.caption || sample.prompt || prev.prompt,
          lyrics: sample.lyrics || prev.lyrics,
          bpm: sample.bpm || prev.bpm,
          keyScale: sample.key_scale || prev.keyScale,
          duration: sample.duration || prev.duration,
          instrumental: sample.instrumental ?? prev.instrumental,
          timeSignature: sample.time_signature || prev.timeSignature,
          simpleDescription: sample.caption || sample.prompt || prev.simpleDescription,
        }));
        notify('Loaded sample via POST /create_random_sample.');
        return;
      } catch {
        // Fall through to local sample presets
      }
    }
    const pick = SIMPLE_MODE_SAMPLES[Math.floor(Math.random() * SIMPLE_MODE_SAMPLES.length)];
    setSongTitle(pick.title);
    setParams((prev) => ({
      ...prev,
      simpleDescription: pick.description,
      prompt: pick.description,
      genres: [pick.genre],
      moods: [pick.mood],
      bpm: pick.bpm,
      keyScale: pick.keyScale,
      instrumental: pick.instrumental,
      lyrics: pick.lyrics,
    }));
    notify(`Loaded sample preset: ${pick.title}`);
  }, [apiConfig, params.creationMode, notify]);

  const handleScanDataset = useCallback(
    async (dir: string): Promise<{ count: number; samples: string[] }> => {
      if (apiConfig.enabled && apiConfig.status === 'connected') {
        try {
          const res = await scanLoraDatasetViaApi(apiConfig, dir);
          notify(`Scanned ${res.count} dataset sample(s).`);
          return res;
        } catch (err) {
          notify(err instanceof Error ? err.message : 'Dataset scan failed.');
          return { count: 0, samples: [] };
        }
      }
      notify('Connect your ACE-Step API server first to scan local dataset folders.');
      return { count: 0, samples: ['API not connected — start acestep-api on localhost:8001'] };
    },
    [apiConfig, notify]
  );

  const handleTestApiConnection = useCallback(async (): Promise<boolean> => {
    setApiConfig((prev) => ({ ...prev, status: 'checking', lastMessage: 'Checking /health...' }));
    const res = await checkAceHealth(apiConfig);
    setApiConfig((prev) => ({
      ...prev,
      status: res.ok ? 'connected' : 'error',
      lastCheckedAt: new Date().toISOString(),
      lastMessage: res.message,
      remoteModels: res.models,
      enabled: res.ok ? true : prev.enabled,
    }));
    notify(res.message);
    return res.ok;
  }, [apiConfig, notify]);

  const handleRefreshModels = useCallback(async () => {
    if (apiConfig.enabled || apiConfig.status === 'connected') {
      const res = await checkAceHealth(apiConfig);
      const any = await aceRequest('GET', '/v1/models', undefined, apiConfig.baseUrl).catch(() => null);
      const inv = (any?.data as any)?.data || (any?.data as any) || {};
      const remoteList: { name: string; is_loaded?: boolean }[] = Array.isArray(inv.models)
        ? inv.models
        : [];
      if (res.ok && (res.models.length > 0 || remoteList.length > 0)) {
        setModels((prev) =>
          prev.map((m) => {
            const match = remoteList.find((rm) => rm.name === m.id || rm.name?.includes(m.id));
            return match
              ? { ...m, downloaded: true, loaded: Boolean(match.is_loaded) }
              : m;
          })
        );
        setApiConfig((prev) => ({
          ...prev,
          status: 'connected',
          remoteModels: res.models,
          lastMessage: res.message,
        }));
        // Also pull real LoRA status from the service.
        const loraStatus = await getLoraStatus(apiConfig);
        if (loraStatus) {
          setLoras((prev) =>
            prev.map((l) => ({
              ...l,
              enabled:
                typeof loraStatus.active_adapter === 'string'
                  ? loraStatus.active_adapter.includes(l.id) || loraStatus.active_adapter === l.path
                  : l.enabled,
            }))
          );
        }
        notify(`Synced ${res.models.length} model(s) from ACE-Step API.`);
        return;
      }
    }
    notify('Local model catalog refreshed.');
  }, [apiConfig, notify]);

  const handleLoadModel = useCallback(
    (model: AceModelSpec) => {
      if (model.category === 'lm') {
        setActiveLmId(model.id);
        notify(`Active 5Hz LM planner set to ${model.name}.`);
      } else {
        setActiveModelId(model.id);
        setParams((prev) => ({ ...prev, inferenceSteps: model.stepsDefault }));
        notify(`Active DiT model set to ${model.name} (${model.stepsDefault} steps).`);
      }
      setModels((prev) =>
        prev.map((m) => {
          if (model.category === 'lm' && m.category === 'lm') {
            return { ...m, loaded: m.id === model.id };
          }
          if (model.category !== 'lm' && m.category !== 'lm') {
            return { ...m, loaded: m.id === model.id };
          }
          return m;
        })
      );
    },
    [notify]
  );

  const handleGenerate = useCallback(async () => {
    const jobId = `job-${Date.now()}`;
    const baseTitle = songTitle.trim() || 'Untitled Track';
    const liveMode = apiConfig.enabled && apiConfig.status === 'connected';

    setActiveJob({
      id: jobId,
      title: baseTitle,
      taskType: params.taskType,
      status: 'planning',
      progress: 15,
      message: liveMode ? 'Submitting /release_task...' : 'Planning arrangement...',
      startedAt: Date.now(),
    });

    if (liveMode) {
      try {
        const health = await checkAceHealth(apiConfig);
        if (!health.ok) {
          setActiveJob(null);
          setRoute('setup');
          notify('Local ACE-Step service is unreachable. Start it from Setup & Control.');
          return;
        }
        const needsLm = params.thinking || params.creationMode === 'simple';
        const lmAllowedForTask = ['text2music', 'lego', 'complete'].includes(params.taskType);
        if (needsLm && lmAllowedForTask && !health.llmInitialized) {
          setActiveJob(null);
          setRoute('setup');
          notify('5Hz LM is not loaded. Enable "Initialize 5Hz LM" in Setup → Model Loading.');
          return;
        }
        // extract/lego/complete only exist on Base checkpoints; sending
        // them to Turbo/SFT fails late or returns unrelated audio.
        if (!activeModel.supportsTasks.includes(params.taskType)) {
          setActiveJob(null);
          notify(
            `${activeModel.name} does not support ${params.taskType}. Select a Base model (acestep-v15-base) in Models first.`
          );
          setRoute('models');
          return;
        }
        if (vramGb > 0 && vramGb < activeModel.vramMinGb) {
          setActiveJob(null);
          notify(
            `${activeModel.name} needs at least ${activeModel.vramMinGb} GB VRAM; this GPU has ${vramGb.toFixed(0)} GB. Pick a smaller model to avoid an out-of-memory crash.`
          );
          setRoute('models');
          return;
        }
        if (
          ['cover', 'repaint', 'extract', 'lego', 'complete'].includes(params.taskType) &&
          !params.sourceAudioFile
        ) {
          setActiveJob(null);
          notify(`Select the source audio file first — ${params.taskType} needs real input audio.`);
          return;
        }
        const caps = gpuCapsForVram(vramGb);
        let effectiveParams = params;
        if (caps) {
          const withLm = params.thinking || params.creationMode === 'simple';
          const { duration, batchSize, clamped } = clampToCaps(
            caps,
            withLm,
            params.duration,
            params.batchSize
          );
          if (clamped.length) {
            effectiveParams = { ...params, duration, batchSize };
            setParams(effectiveParams);
            notify(`GPU ${caps.tier} limits applied: ${clamped.join(', ')}.`);
          }
        }
        const payload = buildReleaseTaskPayload(effectiveParams, activeModel.id);
        const { taskId } = await submitAceReleaseTask(apiConfig, payload, {
          srcAudio: effectiveParams.sourceAudioFile,
          refAudio: effectiveParams.referenceAudioFile,
        });
        setActiveJob((prev) =>
          prev
            ? {
                ...prev,
                status: 'generating',
                progress: 40,
                message: 'Rendering on GPU...',
                remoteTaskId: taskId,
              }
            : null
        );

        let done = false;
        let attempts = 0;
        const maxAttempts = Math.min(600, Math.max(120, Math.ceil(params.duration / 2)));
        while (!done && attempts < maxAttempts) {
          attempts += 1;
          await new Promise((r) => window.setTimeout(r, 1500));
          const stats = await getAceStats(apiConfig);
          setActiveJob((prev) =>
            prev
              ? {
                  ...prev,
                  message: stats
                    ? `Rendering on GPU · queue ${stats.queue_size} · ~${Math.round(stats.avg_job_seconds)}s/job`
                    : 'Rendering on GPU...',
                  progress: Math.min(95, prev.progress + 0.5),
                }
              : null
          );
          const items = await queryAceTaskResult(apiConfig, [taskId]);
          const item = items.find((x) => x.task_id === taskId) || items[0];
          if (!item) continue;
          if (item.status === 2) {
            throw new Error(item.error || 'ACE-Step generation task failed.');
          }
          if (item.status === 1) {
            done = true;
            const parsed =
              typeof item.result === 'string'
                ? (JSON.parse(item.result) as Array<{ file?: string; path?: string; audio_path?: string }>)
                : item.result || [];

            const isStemTask = ['extract', 'lego', 'complete'].includes(effectiveParams.taskType);
            const entries = parsed.length ? parsed : [{}];
            if (isStemTask) {
              const meta = TRACK_CLASSES.find((c) => c.id === effectiveParams.targetTrackClass);
              const newStems: StemTrack[] = entries
                .map((entry, idx) => {
                  const rawPath = entry.file || entry.path || entry.audio_path || '';
                  if (!rawPath) return null;
                  return {
                    id: `stem-${Date.now()}-${idx}`,
                    name: meta?.label || effectiveParams.targetTrackClass,
                    instrument: meta?.defaultInstrument || '',
                    trackClass: effectiveParams.targetTrackClass,
                    color: meta?.color || '#E4E4E7',
                    volume: 0.85,
                    pan: 0,
                    muted: false,
                    solo: false,
                    customAudioUrl: buildAceAudioUrl(apiConfig.baseUrl, rawPath),
                    clips: [
                      {
                        id: `stem-clip-${Date.now()}-${idx}`,
                        label: `${effectiveParams.taskType} ${meta?.label || ''}`.trim(),
                        startBar: 1,
                        endBar: Math.max(
                          2,
                          Math.round(effectiveParams.duration / (240 / effectiveParams.bpm))
                        ),
                        waveform: [],
                      },
                    ],
                  } as StemTrack;
                })
                .filter((x): x is StemTrack => x !== null);
              if (!newStems.length) {
                throw new Error('ACE-Step returned no stem audio file.');
              }
              setTracks((prev) =>
                prev.map((t) =>
                  t.id === activeTrack.id ? { ...t, stems: [...t.stems, ...newStems] } : t
                )
              );
              setActiveJob(null);
              setRoute('stems');
              notify(
                `${effectiveParams.taskType} finished: real ${meta?.label || ''} stem added to "${activeTrack.title}".`
              );
              return;
            }

            const generated: StudioTrack[] = entries.map((entry, idx) => {
              const rawPath = entry.file || entry.path || entry.audio_path || '';
              const seed = Math.floor(Math.random() * 900000) + 1000;
              return {
                id: `api-${Date.now()}-${idx}`,
                title: baseTitle,
                variationLabel: parsed.length > 1 ? `V${idx + 1}` : undefined,
                genre: effectiveParams.genres[0] || 'Pop',
                mood: effectiveParams.moods[0] || 'Uplifting',
                themes: effectiveParams.themes,
                bpm: effectiveParams.bpm,
                keyScale: effectiveParams.keyScale,
                timeSignature: effectiveParams.timeSignature,
                duration: effectiveParams.duration,
                language: effectiveParams.language,
                instrumental: effectiveParams.instrumental,
                coverUrl: COVER_IMAGES[idx % COVER_IMAGES.length],
                prompt: payload.prompt,
                lyrics: payload.lyrics,
                // Real peaks are decoded from the returned audio (effect on
                // active track); until then the waveform stays flat.
                waveform: [],
                waveformReal: false,
                stems: [],
                liked: false,
                createdAt: new Date().toISOString(),
                modelId: activeModel.id,
                lmModelId: activeLmModel.id,
                taskType: effectiveParams.taskType,
                inferenceSteps: effectiveParams.inferenceSteps,
                seed,
                source: 'api',
                audioUrl: rawPath ? buildAceAudioUrl(apiConfig.baseUrl, rawPath) : undefined,
              };
            });

            setTracks((prev) => [...generated, ...prev]);
            setActiveTrackId(generated[0].id);
            setCurrentTime(0);
            audioEngine.play(generated[0], 0);
            setIsPlaying(true);
            setActiveJob(null);
            notify(`Generated ${generated.length} track(s) via ACE-Step API.`);
            return;
          }
        }
        throw new Error('Timed out waiting for ACE-Step API response.');
      } catch (err) {
        setActiveJob(null);
        notify(err instanceof Error ? err.message : 'ACE-Step API request failed.');
        return;
      }
    }

    // No fake/preview synthesis: the local ACE-Step engine must be started explicitly.
    setActiveJob(null);
    setRoute('setup');
    notify('Local ACE-Step engine is not running. Start it from Setup & Control.');
  }, [songTitle, params, apiConfig, activeModel, activeLmModel.id, activeTrack, vramGb, notify]);

  const handleTriggerStemTask = useCallback(
    (task: 'extract' | 'lego' | 'repaint' | 'complete', trackClass: AceTrackClass) => {
      const meta = TRACK_CLASSES.find((c) => c.id === trackClass);
      if (!activeTrack.audioUrl) {
        notify(
          'This track has no real audio yet. Generate a track or import audio before stem tasks.'
        );
        return;
      }
      if (task !== 'repaint' && !activeModel.supportsTasks.includes(task)) {
        notify(
          `${task} needs a Base model. Select acestep-v15-base in Models, then try again.`
        );
        setRoute('models');
        return;
      }
      // Attach the track's real audio as the source file (fetched through
      // Rust, CORS-free) instead of a fake filename.
      void (async () => {
        const bytes = await audioEngine.fetchAudioBytes(activeTrack.audioUrl as string);
        if (!bytes) {
          notify('Could not load this track audio from the backend. Is the service running?');
          return;
        }
        const file = new File([bytes], `${activeTrack.title}.wav`, { type: 'audio/wav' });
        setParams((prev) => ({
          ...prev,
          taskType: task,
          targetTrackClass: trackClass,
          sourceAudioName: file.name,
          sourceAudioFile: file,
          sourceAudioUrl: undefined,
          bpm: activeTrack.bpm,
          keyScale: activeTrack.keyScale,
          timeSignature: activeTrack.timeSignature,
          duration: activeTrack.duration || prev.duration,
          lyrics: activeTrack.lyrics,
          prompt: activeTrack.prompt,
          repaintStart: task === 'repaint' ? Math.floor(currentTime) : prev.repaintStart,
          repaintEnd:
            task === 'repaint'
              ? Math.min(activeTrack.duration || prev.repaintEnd, Math.floor(currentTime) + 30)
              : prev.repaintEnd,
        }));
        setRoute('create');
        notify(
          `${task} prepared for ${meta?.label || trackClass} with this track as source. Press Generate to run it on the GPU.`
        );
      })();
    },
    [activeTrack, activeModel, currentTime, notify]
  );

  /**
   * Run a confirmed Stem Chat GPU command in place (no trip to Create).
   * Reuses the same health/submit/poll path as handleGenerate; progress and
   * real backend errors are reported back into the chat.
   */
  const handleRunStemChatCommand = useCallback(
    async (
      command: StemChatGpuCommand,
      onProgress: (message: string) => void
    ): Promise<StemChatRunResult> => {
      const fa = command.lang === 'fa';
      const track = activeTrack;
      const fail = (message: string): StemChatRunResult => ({ ok: false, message });
      if (activeJob) {
        return fail(
          fa ? 'یک کار دیگر روی GPU در حال اجراست؛ صبر کن تمام شود.' : 'Another GPU job is already running; wait for it to finish.'
        );
      }
      if (!track.audioUrl || track.source === 'demo') {
        return fail(
          fa ? 'این ترک صدای واقعی ندارد؛ اول یک ترک بساز یا صدا وارد کن.' : 'This track has no real audio yet; generate a track or import audio first.'
        );
      }
      if (!activeModel.supportsTasks.includes(command.task)) {
        return fail(
          fa
            ? `مدل فعال (${activeModel.id}) کار ${command.task} را ندارد. در Models مدل acestep-v15-base را انتخاب کن؛ Turbo و SFT این قابلیت را ندارند.`
            : `The active model (${activeModel.id}) cannot do ${command.task}. Select acestep-v15-base in Models; Turbo/SFT do not support it.`
        );
      }
      if (vramGb > 0 && vramGb < activeModel.vramMinGb) {
        return fail(
          fa
            ? `این مدل حداقل ${activeModel.vramMinGb} گیگ VRAM می‌خواهد و کارت تو ${vramGb.toFixed(1)} گیگ است.`
            : `This model needs at least ${activeModel.vramMinGb} GB VRAM; this GPU has ${vramGb.toFixed(1)} GB.`
        );
      }
      const caps = gpuCapsForVram(vramGb);
      if (caps && track.duration > maxDuration(caps, false)) {
        return fail(
          fa
            ? `طول ترک (${Math.round(track.duration)} ثانیه) از سقف ${caps.tier} برای این کارت بیشتر است؛ ترک کوتاه‌تری انتخاب کن.`
            : `Track length (${Math.round(track.duration)}s) exceeds the ${caps.tier} cap for this GPU; pick a shorter track.`
        );
      }

      const jobId = `stem-chat-${Date.now()}`;
      try {
        onProgress(fa ? 'در حال بررسی بک‌اند…' : 'Checking the backend…');
        const health = await checkAceHealth(apiConfig);
        if (!health.ok) {
          return fail(
            fa
              ? `بک‌اند جواب نمی‌دهد (${health.message}). سرویس را از Setup & Control روشن کن.`
              : `Backend is not answering (${health.message}). Start the service from Setup & Control.`
          );
        }
        setApiConfig((prev) => ({
          ...prev,
          enabled: true,
          status: 'connected',
          remoteModels: health.models,
          lastMessage: health.message,
        }));

        const bytes = await audioEngine.fetchAudioBytes(track.audioUrl);
        if (!bytes) {
          return fail(
            fa ? 'صدای ترک از بک‌اند خوانده نشد؛ سرویس هنوز روشن است؟' : 'Could not load this track audio from the backend. Is the service still running?'
          );
        }
        const file = new File([bytes], `${track.title}.wav`, { type: 'audio/wav' });
        const classes = command.instruments.map((i) => i.trackClass);
        const effectiveParams: GenerationParams = {
          ...params,
          creationMode: 'custom',
          taskType: command.task,
          targetTrackClass: classes[0] || 'guitar',
          targetTrackClasses: classes,
          prompt: command.stylePrompt,
          globalCaption: track.prompt || [track.genre, track.mood, ...track.themes].filter(Boolean).join(', '),
          genres: [],
          moods: [],
          themes: [],
          lyrics: track.instrumental ? '[Instrumental]' : track.lyrics,
          instrumental: track.instrumental,
          language: track.language,
          bpm: track.bpm,
          keyScale: track.keyScale,
          timeSignature: track.timeSignature,
          duration: track.duration || params.duration,
          batchSize: 1,
          thinking: false,
          inferenceSteps: activeModel.stepsDefault,
          useRandomSeed: true,
          repaintStart: command.timingStartSec ?? Math.floor(currentTime),
          repaintEnd:
            command.timingEndSec ??
            Math.min(track.duration || params.repaintEnd, Math.floor(currentTime) + 30),
          sourceAudioName: file.name,
          sourceAudioFile: file,
          sourceAudioUrl: undefined,
          referenceAudioFile: undefined,
          referenceAudioUrl: undefined,
        };
        const payload = buildReleaseTaskPayload(effectiveParams, activeModel.id);
        setActiveJob({
          id: jobId,
          title: track.title,
          taskType: command.task,
          status: 'generating',
          progress: 30,
          message: `Stem Chat ${command.task}...`,
          startedAt: Date.now(),
        });
        onProgress(
          fa
            ? `در حال ساخت ${command.instruments.map((i) => i.labelFa).join(' و ')} روی GPU…`
            : `Generating ${command.instruments.map((i) => i.labelEn).join(' and ')} on the GPU…`
        );
        const { taskId } = await submitAceReleaseTask(apiConfig, payload, { srcAudio: file });

        const maxAttempts = Math.min(600, Math.max(160, Math.ceil(effectiveParams.duration / 2)));
        for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
          await new Promise((r) => window.setTimeout(r, 1500));
          const stats = await getAceStats(apiConfig).catch(() => null);
          if (stats && attempt % 4 === 0) {
            onProgress(
              fa
                ? `در حال ساخت روی GPU… صف: ${stats.queue_size}`
                : `Generating on the GPU… queue: ${stats.queue_size}`
            );
          }
          const items = await queryAceTaskResult(apiConfig, [taskId]);
          const item = items.find((x) => x.task_id === taskId) || items[0];
          if (!item) continue;
          if (item.status === 2) {
            throw new Error(item.error || 'ACE-Step generation task failed.');
          }
          if (item.status !== 1) continue;

          const parsed =
            typeof item.result === 'string'
              ? (JSON.parse(item.result) as Array<{ file?: string; path?: string; audio_path?: string }>)
              : item.result || [];
          const entries = parsed.filter((e) => e.file || e.path || e.audio_path);
          if (!entries.length) throw new Error('ACE-Step returned no stem audio file.');

          const secPerBar = (60 / track.bpm) * (track.timeSignature === '3/4' ? 3 : track.timeSignature === '6/8' ? 6 : 4);
          const newStems: StemTrack[] = [];
          for (let idx = 0; idx < entries.length; idx += 1) {
            const entry = entries[idx];
            const rawPath = entry.file || entry.path || entry.audio_path || '';
            const instrument =
              command.instruments[Math.min(idx, command.instruments.length - 1)];
            const meta = TRACK_CLASSES.find((c) => c.id === instrument.trackClass);
            const sameClass = track.stems.filter((s) => s.trackClass === instrument.trackClass);
            const takeNumber = command.regenerate ? sameClass.length + 1 : undefined;
            const baseName = instrument.mapped
              ? instrument.promptName.split(',')[0]
              : meta?.label || instrument.labelEn;
            const audioUrl = buildAceAudioUrl(apiConfig.baseUrl, rawPath);
            let peaks: number[] = [];
            try {
              const stemBytes = await audioEngine.fetchAudioBytes(audioUrl);
              if (stemBytes) peaks = (await decodePeaks(stemBytes, 96)).peaks;
            } catch {
              // Flat waveform until real peaks can be decoded; never invented.
            }
            newStems.push({
              id: `stem-chat-${Date.now()}-${idx}`,
              name: takeNumber ? `${baseName} Take ${takeNumber}` : baseName,
              instrument: instrument.promptName,
              trackClass: instrument.trackClass,
              color: meta?.color || '#E4E4E7',
              volume: 0.85,
              pan: 0,
              muted: false,
              solo: false,
              customAudioUrl: audioUrl,
              originTask: command.task,
              originPrompt: command.stylePrompt,
              takeNumber,
              clips: [
                {
                  id: `stem-chat-clip-${Date.now()}-${idx}`,
                  label: `${command.task} ${baseName}`,
                  startBar: 1,
                  endBar: Math.max(2, Math.round(effectiveParams.duration / secPerBar) + 1),
                  waveform: peaks,
                  sourceStartSec: 0,
                  sourceEndSec: effectiveParams.duration,
                  timelineStartSec: 0,
                  gain: 1,
                  fadeInSec: 0,
                  fadeOutSec: 0,
                  pitchSemitones: 0,
                  pitchCents: 0,
                  timeStretch: 1,
                  reverse: false,
                },
              ],
            });
          }

          setTracks((prev) =>
            prev.map((t) => {
              if (t.id !== track.id) return t;
              // Regenerate: keep the previous take as its own lane, muted so
              // the new take is what he hears; he can unmute to compare.
              const previous = command.regenerate
                ? t.stems.map((s) =>
                    command.instruments.some((i) => i.trackClass === s.trackClass) &&
                    s.customAudioUrl
                      ? { ...s, muted: true }
                      : s
                  )
                : t.stems;
              return { ...t, stems: [...previous, ...newStems] };
            })
          );
          setActiveJob(null);
          const names = newStems.map((s) => s.name);
          return {
            ok: true,
            stemNames: names,
            message: fa
              ? `تمام شد: ${names.join(' و ')} به‌صورت استم واقعی روی ترک نشست.${command.regenerate ? ' نسخه‌ی قبلی سر جایش هست و برای مقایسه بی‌صدا شد.' : ''}`
              : `Done: ${names.join(' and ')} landed as a real stem on the track.${command.regenerate ? ' The previous take is kept and muted for comparison.' : ''}`,
          };
        }
        throw new Error('Timed out waiting for ACE-Step API response.');
      } catch (err) {
        setActiveJob(null);
        return fail(
          fa
            ? `اجرا نشد: ${err instanceof Error ? err.message : String(err)}`
            : `Failed: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    },
    [activeJob, activeTrack, activeModel, apiConfig, params, vramGb, currentTime]
  );

  const handleOpenInStems = useCallback((track: StudioTrack) => {
    setActiveTrackId(track.id);
    setRoute('stems');
  }, []);

  const handleLoadInCreate = useCallback((track: StudioTrack) => {
    setActiveTrackId(track.id);
    setSongTitle(track.title);
    setNotes(track.notes || '');
    setParams((prev) => ({
      ...prev,
      lyrics: track.lyrics,
      prompt: track.prompt,
      genres: [track.genre],
      moods: [track.mood],
      themes: track.themes,
      bpm: track.bpm,
      keyScale: track.keyScale,
      timeSignature: track.timeSignature,
      duration: track.duration,
      instrumental: track.instrumental,
      language: track.language,
      taskType: track.taskType,
    }));
    setRoute('create');
  }, []);

  const handleDeleteTrack = useCallback(
    (id: string) => {
      setTracks((prev) => {
        const next = prev.filter((t) => t.id !== id);
        if (id === activeTrackId) {
          setActiveTrackId(next[0]?.id || EMPTY_TRACK.id);
          audioEngine.stop();
          setIsPlaying(false);
        }
        return next;
      });
      notify('Track removed from library.');
    },
    [activeTrackId, notify]
  );

  const handleSaveProject = useCallback(async () => {
    const projectJson = JSON.stringify(
      {
        title: songTitle,
        model: activeModel.id,
        lmModel: activeLmModel.id,
        params,
        activeTrack,
        exportedAt: new Date().toISOString(),
      },
      null,
      2
    );
    const filename = `${songTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'project'}.peditx.json`;
    const savedPath = await saveProjectFile(filename, projectJson);
    if (savedPath) {
      notify(`Project saved to ${savedPath}`);
      return;
    }
    const blob = new Blob([projectJson], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 3000);
    notify('Project snapshot saved as JSON.');
  }, [songTitle, activeModel.id, activeLmModel.id, params, activeTrack, notify]);

  const variations = useMemo(() => {
    if (activeTrack.parentId) {
      return tracks.filter(
        (t) => t.parentId === activeTrack.parentId || t.id === activeTrack.parentId
      );
    }
    const children = tracks.filter((t) => t.parentId === activeTrack.id);
    if (children.length > 0) return [activeTrack, ...children];
    return tracks.slice(0, 4);
  }, [tracks, activeTrack]);

  const navLinks: { id: ViewRoute; label: string; icon: React.ReactNode }[] = [
    { id: 'create', label: 'Create', icon: <Sparkles className="w-4 h-4" /> },
    { id: 'stems', label: 'Stems Studio', icon: <Layers className="w-4 h-4" /> },
    { id: 'lyrics', label: 'Lyrics Lab', icon: <FileText className="w-4 h-4" /> },
    { id: 'models', label: 'Models', icon: <Cpu className="w-4 h-4" /> },
    { id: 'library', label: 'Library', icon: <Library className="w-4 h-4" /> },
    { id: 'likes', label: 'Likes', icon: <Heart className="w-4 h-4" /> },
    { id: 'training', label: 'Training', icon: <GraduationCap className="w-4 h-4" /> },
    { id: 'setup', label: 'Setup & Control', icon: <Wrench className="w-4 h-4" /> },
  ];

  const progressRatio =
    activeTrack.duration > 0 ? Math.min(100, (currentTime / activeTrack.duration) * 100) : 0;

  return (
    <div className="flex flex-col h-screen bg-[#0A0A0B] text-[#F4F4F5] overflow-hidden">
      {/* Main Horizontal Frame: Console Sidebar + Workspace */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Left Vertical Studio Navigation Rail */}
        <aside
          className={`${
            mobileNavOpen ? 'fixed inset-y-0 left-0 z-50 flex' : 'hidden md:flex'
          } flex-col w-[228px] shrink-0 bg-[#0F0F11] border-r border-white/[0.08]`}
        >
          {/* Brand Header */}
          <div className="flex items-center justify-between px-4 h-[58px] border-b border-white/[0.07] shrink-0">
            <button
              type="button"
              onClick={() => {
                setRoute('create');
                setMobileNavOpen(false);
              }}
              className="flex items-center gap-2.5 text-left min-w-0"
            >
              <PedItxLogo className="w-7 h-7 shrink-0" />
              <div className="min-w-0 leading-none">
                <span className="block font-display font-bold text-[15px] tracking-tight text-white truncate">
                  PeDitX
                </span>
                <span className="block text-[9.5px] font-medium uppercase tracking-[0.16em] text-[#71717A] mt-0.5 truncate">
                  Music Studio
                </span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setMobileNavOpen(false)}
              className="md:hidden p-1.5 text-[#A1A1AA] hover:text-white"
              aria-label="Close navigation"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Primary Nav */}
          <nav className="flex-1 p-2.5 space-y-0.5 overflow-y-auto" aria-label="Studio navigation">
            {navLinks.map((item) => {
              const active = route === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    if (item.id === 'models') setModelsSection('all');
                    setRoute(item.id);
                    setMobileNavOpen(false);
                  }}
                  className={`w-full flex items-center gap-3 px-3 py-2 rounded-md text-[13px] font-medium transition-colors duration-150 whitespace-nowrap border ${
                    active
                      ? 'bg-[#222226] text-white border-white/[0.12]'
                      : 'text-[#94949D] hover:text-white hover:bg-white/[0.04] border-transparent'
                  }`}
                >
                  <span className={active ? 'text-white' : ''}>{item.icon}</span>
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Bottom Engine Summary Module */}
          <div className="p-2.5 border-t border-white/[0.07]">
            <button
              type="button"
              onClick={() => {
                setRoute('setup');
                setMobileNavOpen(false);
              }}
              className="w-full p-3 rounded-md bg-[#141416] hover:bg-[#1C1C20] border border-white/[0.08] text-left transition-colors space-y-1"
            >
              <div className="flex items-center justify-between text-[11px] font-semibold text-[#ECECEF]">
                <span>Local Engine</span>
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      apiConfig.status === 'connected' ? 'bg-[#30A46C]' : 'bg-[#E5484D]'
                    }`}
                  />
                  <span
                    className={
                      apiConfig.status === 'connected' ? 'text-[#67CE9A]' : 'text-[#A1A1AA]'
                    }
                  >
                    {apiConfig.status === 'connected' ? 'Running' : 'Stopped'}
                  </span>
                </span>
              </div>
              <p className="text-[11px] font-mono text-[#A1A1AA] truncate">
                {activeModel.id}
              </p>
              <p className="text-[10px] text-[#71717A] truncate">
                {apiConfig.status === 'connected'
                  ? apiConfig.baseUrl
                  : 'Open Setup & Control to start'}
              </p>
            </button>
          </div>
        </aside>

        {mobileNavOpen && (
          <div
            onClick={() => setMobileNavOpen(false)}
            className="fixed inset-0 bg-black/60 z-40 md:hidden"
          />
        )}

        {/* Right Workspace Column */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
          {/* Compact Console Top Bar */}
          <header className="h-[58px] px-4 lg:px-6 bg-[#0F0F11] border-b border-white/[0.08] flex items-center justify-between gap-4 shrink-0">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileNavOpen(true)}
                className="md:hidden p-2 rounded-md text-[#A1A1AA] hover:text-white hover:bg-white/[0.06]"
                aria-label="Open menu"
              >
                <Menu className="w-5 h-5" />
              </button>
              <span className="text-xs font-medium text-[#A1A1AA] truncate">
                {route === 'create'
                  ? 'Session Composer'
                  : route === 'stems'
                  ? 'Multitrack Stems Console'
                  : route === 'lyrics'
                  ? 'Lyrics Arrangement Sheet'
                  : route === 'models'
                  ? 'Models & Engine Settings'
                  : route === 'likes'
                  ? 'Starred Masters'
                  : route === 'training'
                  ? 'Dataset & Adapter Training'
                  : route === 'setup'
                  ? 'Setup & Engine Control'
                  : 'Project Library'}
              </span>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <button
                type="button"
                onClick={async () => {
                  const raw = await openProjectFile();
                  if (!raw) return;
                  try {
                    const snap = JSON.parse(raw);
                    if (Array.isArray(snap.tracks) && snap.tracks.length) setTracks(snap.tracks);
                    if (snap.params) setParams((prev) => ({ ...prev, ...snap.params }));
                    if (typeof snap.songTitle === 'string') setSongTitle(snap.songTitle);
                    notify('Project loaded from file.');
                  } catch {
                    notify('Invalid project JSON file.');
                  }
                }}
                className="inline-flex items-center gap-2 px-3 py-2 rounded-md text-xs font-medium bg-[#1B1B1E] hover:bg-[#29292E] border border-white/[0.1] text-[#F4F4F5] transition-colors whitespace-nowrap"
              >
                Open
              </button>
              <button
                type="button"
                onClick={handleSaveProject}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md text-xs font-medium bg-[#1B1B1E] hover:bg-[#29292E] border border-white/[0.1] text-[#F4F4F5] transition-colors whitespace-nowrap"
              >
                <Save className="w-3.5 h-3.5 text-[#F4F4F5]" />
                Save Project
              </button>
            </div>
          </header>

          {/* Scrollable Active View */}
          <main className="flex-1 min-h-0 overflow-y-auto bg-[#0A0A0B]">
            {route === 'create' && (
              <CreateView
                songTitle={songTitle}
                onSongTitleChange={setSongTitle}
                params={params}
                onParamsChange={handleParamsChange}
                activeTrack={activeTrack}
                variations={variations}
                isPlaying={isPlaying}
                currentTime={currentTime}
                activeJob={activeJob}
                activeModel={activeModel}
                activeLmModel={activeLmModel}
                models={models}
                apiConnected={apiConfig.status === 'connected' && apiConfig.enabled}
                vramGb={vramGb}
                onLoadModel={handleLoadModel}
                onOpenModels={(sec) => {
                  setModelsSection(sec || 'all');
                  setRoute('models');
                }}
                onPlayTrack={handlePlayTrack}
                onTogglePlay={handleTogglePlay}
                onSeek={handleSeek}
                onToggleLike={handleToggleLike}
                onGenerate={() => {
                  void handleGenerate();
                }}
                onFormatLyrics={handleFormatLyrics}
                onRandomSample={handleRandomSample}
                onDownloadWav={handleDownloadWav}
                onOpenInStems={handleOpenInStems}
                onOpenLyricsLab={() => setRoute('lyrics')}
                onImportAudioFile={(f) => handleImportAudioFile(f, false)}
                onImportRefAudioFile={handleImportRefAudioFile}
                onNotify={notify}
              />
            )}

            {route === 'stems' && (
              <StemsStudioView
                tracks={tracks}
                activeTrack={activeTrack}
                isPlaying={isPlaying}
                currentTime={currentTime}
                effects={effects}
                metronome={metronome}
                onSelectTrack={(t) => {
                  setActiveTrackId(t.id);
                  setCurrentTime(0);
                  if (isPlaying) audioEngine.play(t, 0);
                }}
                onTogglePlay={handleTogglePlay}
                onStop={handleStop}
                onSeek={handleSeek}
                onToggleMetronome={() => setMetronome((v) => !v)}
                onUpdateStems={handleUpdateStems}
                onUpdateEffects={handleUpdateEffects}
                onTriggerStemTask={handleTriggerStemTask}
                stemChatMessages={stemChats[activeTrack.id] || []}
                onStemChatMessagesChange={(messages) =>
                  setStemChats((prev) => ({ ...prev, [activeTrack.id]: messages }))
                }
                onRunStemChatCommand={handleRunStemChatCommand}
                activeModel={activeModel}
                apiStatus={apiConfig.status}
                vramGb={vramGb}
                masterSettings={masterByTrack[activeTrack.id] || defaultMasterSettings()}
                onMasterSettingsChange={(settings) =>
                  setMasterByTrack((prev) => ({ ...prev, [activeTrack.id]: settings }))
                }
                fxBusSettings={fxBusByTrack[activeTrack.id] || defaultFxBusSettings()}
                onFxBusSettingsChange={(settings) =>
                  setFxBusByTrack((prev) => ({ ...prev, [activeTrack.id]: settings }))
                }
                fxUserPresets={fxUserPresets}
                onFxUserPresetsChange={setFxUserPresets}
                onExportMix={handleExportMix}
                onImportStemFile={(f) => handleImportAudioFile(f, true)}
                onNotify={notify}
              />
            )}

            {route === 'lyrics' && (
              <LyricsLabView
                songTitle={songTitle}
                onSongTitleChange={setSongTitle}
                params={params}
                onParamsChange={handleParamsChange}
                activeModel={activeModel}
                notes={notes}
                onNotesChange={setNotes}
                onSendToCreate={() => setRoute('create')}
                onNotify={notify}
              />
            )}

            {route === 'models' && (
              <ModelsView
                models={models}
                loras={loras}
                activeModelId={activeModelId}
                activeLmId={activeLmId}
                vramGb={vramGb}
                apiConfig={apiConfig}
                initialSection={modelsSection}
                onSelectVram={setVramGb}
                onLoadModel={handleLoadModel}
                onDownloadModel={(id) => {
                  setRoute('setup');
                  notify(`Select "${id}" in Setup → Model Downloads to download it explicitly.`);
                }}
                onRemoveModel={(id) => {
                  setRoute('setup');
                  notify(`Open Setup → Model Loading to initialize "${id}" in the local service.`);
                }}
                onToggleLora={async (id) => {
                  const lora = loras.find((l) => l.id === id);
                  if (!lora) return;
                  if (apiConfig.status !== 'connected') {
                    setRoute('setup');
                    notify('Start the local ACE-Step service to control LoRA adapters.');
                    return;
                  }
                  try {
                    await loraControl(apiConfig, lora.enabled ? 'unload' : 'load', {
                      lora_path: lora.path,
                      adapter_name: lora.id,
                    });
                    setLoras((prev) =>
                      prev.map((l) => (l.id === id ? { ...l, enabled: !l.enabled } : l))
                    );
                    notify(lora.enabled ? `Unloaded LoRA "${lora.name}".` : `Loaded LoRA "${lora.name}".`);
                  } catch (err) {
                    notify(err instanceof Error ? err.message : 'LoRA control failed.');
                  }
                }}
                onUpdateLoraScale={async (id, scale) => {
                  const lora = loras.find((l) => l.id === id);
                  if (!lora || apiConfig.status !== 'connected') return;
                  try {
                    await loraControl(apiConfig, 'scale', {
                      lora_path: lora.path,
                      scale,
                    });
                  } catch {
                    // Keep local UI value if server does not support live scaling.
                  }
                  setLoras((prev) =>
                    prev.map((l) => (l.id === id ? { ...l, scale } : l))
                  );
                }}
                onAddLora={(name, path, baseModel) => {
                  setLoras((prev) => [
                    ...prev,
                    {
                      id: `lora-${Date.now()}`,
                      name,
                      path,
                      baseModel,
                      scale: 0.75,
                      enabled: true,
                      description: 'Custom registered LoRA adapter.',
                    },
                  ]);
                  notify(`Added LoRA adapter "${name}".`);
                }}
                onUpdateApiConfig={(patch) =>
                  setApiConfig((prev) => ({ ...prev, ...patch }))
                }
                onTestApiConnection={handleTestApiConnection}
                onRefreshModels={handleRefreshModels}
                onScanDataset={handleScanDataset}
                onOpenTraining={() => setRoute('training')}
                onNotify={notify}
              />
            )}

            {route === 'training' && (
              <TrainingView
                apiConfig={apiConfig}
                onTestApiConnection={handleTestApiConnection}
                onNotify={notify}
              />
            )}

            {route === 'setup' && (
              <SetupView
                apiConfig={apiConfig}
                onUpdateApiConfig={(patch) => setApiConfig((prev) => ({ ...prev, ...patch }))}
                onTestApiConnection={handleTestApiConnection}
                onRefreshModels={handleRefreshModels}
                onNotify={notify}
              />
            )}

            {(route === 'library' || route === 'likes') && (
              <LibraryView
                mode={route}
                tracks={tracks}
                activeTrackId={activeTrack.id}
                isPlaying={isPlaying}
                onPlayTrack={handlePlayTrack}
                onToggleLike={handleToggleLike}
                onOpenInStems={handleOpenInStems}
                onLoadInCreate={handleLoadInCreate}
                onDownloadWav={handleDownloadWav}
                onDeleteTrack={handleDeleteTrack}
                onGoToCreate={() => setRoute('create')}
              />
            )}
          </main>
        </div>
      </div>

      {/* Pinned Global Transport Deck */}
      <footer className="h-[66px] px-4 lg:px-6 bg-[#0F0F11] border-t border-white/[0.09] flex items-center justify-between gap-4 shrink-0 z-30">
        {/* Left: Active Track Cover & Meta */}
        <div className="flex items-center gap-3 min-w-0 w-[220px] sm:w-[270px]">
          <img
            src={activeTrack.coverUrl}
            alt={activeTrack.title}
            referrerPolicy="no-referrer"
            className="w-10 h-10 rounded-md object-cover shrink-0 bg-[#18181B] border border-white/10"
          />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium text-[#ECECEF] truncate">{activeTrack.title}</div>
            <div className="text-[11px] font-mono text-[#71717A] truncate tabular-nums">
              {activeTrack.genre} · {activeTrack.bpm} BPM · {activeTrack.keyScale}
            </div>
          </div>
          <button
            type="button"
            onClick={() => handleToggleLike(activeTrack.id)}
            aria-label="Toggle favorite"
            className={`p-1.5 rounded-md transition-colors hidden sm:block ${
              activeTrack.liked ? 'text-[#F4F4F5]' : 'text-[#71717A] hover:text-white'
            }`}
          >
            <Heart className={`w-4 h-4 ${activeTrack.liked ? 'fill-current' : ''}`} />
          </button>
        </div>

        {/* Center: Hardware Transport Buttons */}
        <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => setShuffle((v) => !v)}
            aria-label="Toggle shuffle"
            className={`hidden sm:block p-1.5 rounded-md transition-colors ${
              shuffle ? 'text-[#F4F4F5]' : 'text-[#71717A] hover:text-white'
            }`}
          >
            <Shuffle className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => handleStepTrack(-1)}
            aria-label="Previous track"
            className="p-1.5 rounded-md text-[#A1A1AA] hover:text-white"
          >
            <SkipBack className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={handleTogglePlay}
            aria-label={isPlaying ? 'Pause' : 'Play'}
            className="w-9 h-9 rounded-md bg-[#F4F4F5] hover:bg-white text-[#09090B] transition-colors flex items-center justify-center"
          >
            {isPlaying ? (
              <Pause className="w-4 h-4 fill-current" />
            ) : (
              <Play className="w-4 h-4 fill-current ml-0.5" />
            )}
          </button>
          <button
            type="button"
            onClick={() => handleStepTrack(1)}
            aria-label="Next track"
            className="p-1.5 rounded-md text-[#A1A1AA] hover:text-white"
          >
            <SkipForward className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setRepeat((v) => !v)}
            aria-label="Toggle repeat"
            className={`hidden sm:block p-1.5 rounded-md transition-colors ${
              repeat ? 'text-[#F4F4F5]' : 'text-[#71717A] hover:text-white'
            }`}
          >
            <Repeat className="w-4 h-4" />
          </button>
        </div>

        {/* Right: Seek Fader + Master Gain */}
        <div className="hidden md:flex items-center gap-3 flex-1 max-w-[420px] justify-end">
          <span className="text-[11px] font-mono tabular-nums text-[#A1A1AA] w-9 text-right">
            {formatTime(currentTime)}
          </span>
          <input
            type="range"
            min={0}
            max={activeTrack.duration || 100}
            step={0.1}
            value={currentTime}
            onChange={(e) => handleSeek(Number(e.target.value))}
            aria-label="Playback position"
            className="flex-1 studio-slider"
            style={{
              background: `linear-gradient(90deg, #F4F4F5 ${progressRatio}%, rgba(255,255,255,0.14) ${progressRatio}%)`,
            }}
          />
          <span className="text-[11px] font-mono tabular-nums text-[#71717A] w-9">
            {formatTime(activeTrack.duration)}
          </span>

          <div className="flex items-center gap-2 ml-2 w-28 shrink-0">
            <button
              type="button"
              onClick={() => setMutedMaster((m) => !m)}
              aria-label={mutedMaster ? 'Unmute' : 'Mute'}
              className="text-[#A1A1AA] hover:text-white"
            >
              {mutedMaster || effects.masterGain === 0 ? (
                <VolumeX className="w-4 h-4" />
              ) : (
                <Volume2 className="w-4 h-4" />
              )}
            </button>
            <input
              type="range"
              min={0}
              max={1.2}
              step={0.02}
              value={mutedMaster ? 0 : effects.masterGain}
              onChange={(e) => {
                setMutedMaster(false);
                handleUpdateEffects({ masterGain: Number(e.target.value) });
              }}
              aria-label="Volume"
              className="w-full studio-slider-mini"
            />
          </div>
        </div>
      </footer>

      {/* Subtle Toast Notification */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-20 right-5 z-50 px-4 py-2.5 rounded-md bg-[#1A1A1D] border border-white/25 text-xs font-medium text-[#F4F4F5] shadow-[0_8px_24px_rgba(0,0,0,0.55)]"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
