import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  Cpu,
  FileText,
  FolderOpen,
  Heart,
  Layers,
  Library,
  Menu,
  Pause,
  Play,
  Repeat,
  Save,
  Shuffle,
  Square,
  SkipBack,
  SkipForward,
  Sparkles,
  Upload,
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
  SIMPLE_MODE_SAMPLES,
  TRACK_CLASSES,
  formatTime,
} from './data/aceCatalog';
import { clampToCaps, gpuCapsForVram, maxDuration } from './lib/gpuCaps';
import { oomRecovery, preflightJob } from './lib/caps';
import {
  isLegacyBundledTitle,
  pruneTrackRecords,
  sanitizeSavedTracks,
} from './lib/trackMigration';
import { decodePeaks, hasUsablePeaks } from './lib/waveform';
import { rustWaveformPeaks } from './lib/tauriBridge';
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
import { injectChordGuidance, progressionToPrompt } from './lib/chords';
import {
  aceRequest,
  clearAutosaves,
  getServiceStatus,
  importAudioFile,
  isDesktopRuntime,
  listAutosaves,
  loadUiState,
  pickProjectFile,
  probeEnvironment,
  readProjectFile,
  readSessionMarker,
  saveAutosave,
  saveBinaryFile,
  saveProjectAs,
  saveUiState,
  cancelActiveOperation,
  generatePosterImage,
  profileFs,
  runAceCommand,
  writeProjectFile,
  writeSessionMarker,
} from './lib/tauriBridge';
import {
  AUTOSAVE_KEEP,
  parseProject,
  projectFileName,
  serializeParams,
  serializeProject,
  shouldOfferRecovery,
  stripDeadBlobUrls,
  upsertRecentProject,
  type ProjectState,
  type RecentProject,
  type StudioProjectFile,
} from './lib/projectFile';
import {
  AUDIO_ACCEPT,
  classifyAudioFile,
  importFileName,
  localFileUrl,
  titleFromFileName,
} from './lib/audioImport';
import type {
  AceModelSpec,
  AutomationEnvelope,
  ChordProgression,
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
  StudioDockTab,
  ViewRoute,
} from './types/studio';
import { CreateView } from './components/CreateView';
import { GenerationPanel } from './components/GenerationPanel';
import { LibraryView } from './components/LibraryView';
import { LyricsLabView } from './components/LyricsLabView';
import { ModelsView, type SettingsSection } from './components/ModelsView';
import { PedItxLogo } from './components/PedItxLogo';
import { StemsStudioView } from './components/StemsStudioView';
import { VocalStudioView } from './components/VocalStudioView';
import { PosterPanel, drawPoster } from './components/PosterPanel';
import { RvcPanel } from './components/RvcPanel';
import {
  POSTER_MODEL, POSTER_NEGATIVE_PROMPT, autoPosterPlan, buildAutoPosterPrompt,
  gpuJobDecision, paletteFor,
} from './lib/poster';
import { defaultMasterSettings } from './lib/autoMix';
import { defaultFxBusSettings } from './lib/fx';
import { SetupView } from './components/SetupView';
import { TrainingView } from './components/TrainingView';
import { ProfilesView, ProfilePicker } from './components/ProfilesView';
import { injectTriggers, matchProfileInText, type SelectedProfile, type TrainingProfile } from './lib/profiles';
import { dnaGuidancePrompt, makeupFromDna } from './lib/styleDna';
import {
  engineBusy, enginePhaseLabel, runEngineAutoStart, type EngineStatus,
} from './lib/engineAutoStart';
import { contextForRoute, planActivation } from './lib/activation';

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
  /** Phase 3: master automation + chord progressions. */
  masterAutomationByTrack?: Record<string, AutomationEnvelope>;
  chordProgression?: ChordProgression;
  chordByTrack?: Record<string, ChordProgression>;
  /** Phase 1 named-project session (the project file itself is separate). */
  projectName?: string;
  projectPath?: string | null;
  projectCreatedAt?: string | null;
  recentProjects?: RecentProject[];
  lastManualSaveAtMs?: number | null;
  setupWizardSeen?: boolean;
  songTitle?: string;
  notes?: string;
  params?: ProjectState['params'];
  effects?: SynthEffects;
  activeTrackId?: string;
  rvcInstallDir?: string | null;
  nimEndpoint?: string;
  route?: ViewRoute;
  studioDockTab?: StudioDockTab;
  autoPoster?: boolean;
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
  if (!models) return undefined;
  const merged = models.map((m) => ({ ...m, downloaded: false, loaded: false }));
  for (const spec of ACE_MODELS) {
    if (!merged.some((m) => m.id === spec.id)) merged.push({ ...spec });
  }
  return merged;
}

const FAKE_LORA_IDS = new Set(['lora-analog-tape', 'lora-cinematic-strings']);

function sanitizeSavedLoras(loras?: LoraAdapter[]): LoraAdapter[] {
  return (loras || []).filter((l) => !FAKE_LORA_IDS.has(l.id));
}

// Placeholder for "no track selected" UI states. It is never added to the
// library: a fresh install starts with an empty library.
const EMPTY_TRACK: StudioTrack = {
  id: 'empty',
  title: 'No track yet',
  genre: '',
  mood: '',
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
  source: 'api',
  notes: 'Generate a track in Create, or import audio, to get started.',
};

export default function App() {
  const saved = useMemo(() => loadSavedState(), []);

  const [studioDockTab, setStudioDockTab] = useState<StudioDockTab>(() =>
    new URLSearchParams(window.location.search).get('view') === 'vocal' ? 'vocal' : 'chat'
  );
  const [route, setRouteState] = useState<ViewRoute>(() => {
    const v = new URLSearchParams(window.location.search).get('view');
    // Legacy Stems/Vocal routes open inside the one unified Studio.
    if (v === 'stems' || v === 'vocal') return 'studio';
    const valid: ViewRoute[] = ['create', 'studio', 'lyrics', 'models', 'library', 'likes', 'training', 'setup'];
    return valid.includes(v as ViewRoute) ? (v as ViewRoute) : 'create';
  });
  const setRoute = useCallback((next: ViewRoute) => {
    if (next === 'vocal') { setStudioDockTab('vocal'); setRouteState('studio'); return; }
    if (next === 'stems') { setRouteState('studio'); return; }
    setRouteState(next);
  }, []);
  const [modelsSection, setModelsSection] = useState<SettingsSection>('all');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // First launch (and saved libraries that held only bundled tracks from
  // earlier builds) start empty; nothing is seeded.
  const initialTracks = useMemo(() => sanitizeSavedTracks(saved.tracks), [saved]);
  const [tracks, setTracks] = useState<StudioTrack[]>(initialTracks);
  const [activeTrackId, setActiveTrackId] = useState<string>(
    initialTracks.some((t) => t.id === saved.activeTrackId)
      ? (saved.activeTrackId as string)
      : initialTracks[0]?.id || EMPTY_TRACK.id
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
  const [masterAutomationByTrack, setMasterAutomationByTrack] = useState<
    Record<string, AutomationEnvelope>
  >(saved.masterAutomationByTrack || {});
  const [chordProgression, setChordProgression] = useState<ChordProgression | undefined>(
    saved.chordProgression
  );
  const [chordByTrack, setChordByTrack] = useState<Record<string, ChordProgression>>(
    saved.chordByTrack || {}
  );
  // ---- Phase 1: named projects, autosave, crash recovery ----
  const [projectName, setProjectName] = useState<string>(saved.projectName || 'Untitled Project');
  const [projectPath, setProjectPath] = useState<string | null>(saved.projectPath || null);
  const [projectCreatedAt, setProjectCreatedAt] = useState<string | null>(
    saved.projectCreatedAt || null
  );
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>(
    saved.recentProjects || []
  );
  const [setupWizardSeen, setSetupWizardSeen] = useState<boolean>(
    Boolean(saved.setupWizardSeen)
  );
  const [projectDirty, setProjectDirty] = useState(false);
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [recoveryOffer, setRecoveryOffer] = useState<{
    path: string;
    name: string;
    modifiedMs: number;
  } | null>(null);
  const [importChoice, setImportChoice] = useState<File[] | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const savedHashRef = useRef<string | null>(null);
  const lastManualSaveAtRef = useRef<number | null>(saved.lastManualSaveAtMs ?? null);
  const projectFileInputRef = useRef<HTMLInputElement | null>(null);
  const audioImportInputRef = useRef<HTMLInputElement | null>(null);
  const audioImportTargetRef = useRef<'track' | 'stem'>('track');
  const dragDepthRef = useRef(0);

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

  const seededFormOnly =
    initialTracks.length === 0 && isLegacyBundledTitle(saved.songTitle);
  const [songTitle, setSongTitle] = useState<string>(
    seededFormOnly ? '' : saved.songTitle || ''
  );
  const [params, setParams] = useState<GenerationParams>({
    creationMode: 'custom',
    simpleDescription: 'Uplifting modern pop track with glowing analog synth pads, crisp 808 kit, airy clean guitar, and studio vocals',
    taskType: 'text2music',
    prompt: 'crisp 808 kit, glowing analog synth pads, airy clean guitar, wide stereo mix',
    lyrics: '',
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
    seed: 0,
    useRandomSeed: true,
    targetTrackClass: 'vocals',
    audioCoverStrength: 0.65,
    repaintStart: 15,
    repaintEnd: 45,
  });

  const [notes, setNotes] = useState<string>(seededFormOnly ? '' : saved.notes || '');
  const [effects, setEffects] = useState<SynthEffects>(DEFAULT_EFFECTS);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [repeat, setRepeat] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const [metronome, setMetronome] = useState(false);
  const [mutedMaster, setMutedMaster] = useState(false);
  const [activeJob, setActiveJob] = useState<ActiveJob | null>(null);
  // Poster AI runs in a separate short-lived process (0 VRAM idle) and is
  // mutually exclusive with music GPU jobs: neither steals VRAM from the other.
  const [posterRunning, setPosterRunning] = useState(false);
  const posterRunningRef = useRef(false);
  posterRunningRef.current = posterRunning;
  const [autoPoster, setAutoPoster] = useState(true);
  // User training profiles: named LoRA adapters recalled by name.
  const [trainingProfiles, setTrainingProfiles] = useState<TrainingProfile[]>([]);
  const [selectedProfiles, setSelectedProfiles] = useState<SelectedProfile[]>([]);
  const selectedProfilesRef = useRef<SelectedProfile[]>([]);
  selectedProfilesRef.current = selectedProfiles;
  const [trainingRunning, setTrainingRunning] = useState(false);
  const [rvcSuspended, setRvcSuspended] = useState(false);
  const [rvcInstallDir, setRvcInstallDir] = useState<string | null>(saved.rvcInstallDir || null);
  const [nimEndpoint, setNimEndpoint] = useState<string>(saved.nimEndpoint || '');
  const trainingRunningRef = useRef(false);
  trainingRunningRef.current = trainingRunning;
  const refreshProfiles = useCallback(async () => {
    try {
      const res = await profileFs('list', {});
      setTrainingProfiles(res.profiles || []);
    } catch { /* browser preview: no desktop runtime */ }
  }, []);
  useEffect(() => { void refreshProfiles(); }, [refreshProfiles]);
  const applySelectedProfiles = useCallback(async () => {
    // Load each selected profile adapter (multi-adapter) + set strength.
    for (const sel of selectedProfilesRef.current) {
      await loraControl(apiConfig, 'load', { lora_path: sel.adapterPath, adapter_name: sel.id });
      await loraControl(apiConfig, 'scale', { adapter_name: sel.id, scale: sel.strength });
    }
  }, [apiConfig]);
  const autoPosterRef = useRef(true);
  autoPosterRef.current = autoPoster;
  const posterJobIdRef = useRef<string | null>(null);
  const [finishedJob, setFinishedJob] = useState<ActiveJob | null>(null);
  const [highlightStemIds, setHighlightStemIds] = useState<string[]>([]);
  const cancelledJobsRef = useRef<Set<string>>(new Set());
  const activeJobRef = useRef<ActiveJob | null>(null);
  activeJobRef.current = activeJob;
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const modelsRef = useRef(models);
  modelsRef.current = models;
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

  // ---- Context-aware activation: the app starts/loads what each place
  // needs by itself. Downloads/installs stay explicit (one Prepare step).
  const [engineStatus, setEngineStatus] = useState<EngineStatus>({
    phase: 'checking', message: 'Checking engine…',
  });
  const engineStatusRef = useRef(engineStatus);
  engineStatusRef.current = engineStatus;
  const engineFlightRef = useRef<Promise<boolean> | null>(null);
  const engineFlightKeyRef = useRef<string>('');
  const rvcSuspendedRef = useRef(false);
  rvcSuspendedRef.current = rvcSuspended;

  const ensureEngine = useCallback((modelOverride?: AceModelSpec): Promise<boolean> => {
    const target = modelOverride || activeModel;
    const key = `${target.id}|${activeLmId}`;
    if (engineFlightRef.current && engineFlightKeyRef.current === key) {
      return engineFlightRef.current;
    }
    const flight = (async (): Promise<boolean> => {
      const status = await runEngineAutoStart({
        probe: async () => {
          const probe = await probeEnvironment().catch(() => null);
          if (!probe) return null;
          const vram = probe.hardware.vram_gb;
          if (vram) setVramGb(Math.round(vram * 10) / 10);
          const onDisk = probe.downloaded_models ?? [];
          if (onDisk.length) {
            const set = new Set(onDisk);
            setModels((prev) => prev.map((m) => set.has(m.id) ? { ...m, downloaded: true } : m));
          }
          const caps = vram ? gpuCapsForVram(vram) : null;
          const lmAllowed = caps ? caps.availableLmModels.includes(activeLmId) : true;
          return {
            desktop: isDesktopRuntime(),
            venvHealth: probe.venv.state ?? (probe.venv.exists ? 'broken' : 'missing'),
            venvError: probe.venv.error ?? null,
            depsInstalled: probe.deps_installed ?? null,
            downloadedModelIds: onDisk,
            ditModelId: target.id,
            lmModelId: caps && caps.availableLmModels.length === 0 ? null : activeLmId,
            foreignPortOwner:
              probe.engine_port?.owner && !probe.engine_port.owner.ours
                ? { pid: probe.engine_port.owner.pid, processName: probe.engine_port.owner.process_name, port: probe.engine_port.port }
                : null,
            vramGb: vram ?? (probe.hardware.cuda_available || probe.hardware.mps_available || probe.hardware.rocm_available ? null : 0),
            ditVramMinGb: target.vramMinGb,
            lmAllowed,
            suspended: rvcSuspendedRef.current,
          };
        },
        serviceStatus: async () => {
          const svc = await getServiceStatus().catch(() => null);
          return svc ? { running: svc.running, state: svc.state, pid: svc.pid } : null;
        },
        health: async () => {
          const res = await aceRequest('GET', '/health', undefined, apiConfig.baseUrl).catch(
            () => ({ ok: false, status: 0, data: null as unknown })
          );
          if (!res.ok) return { reachable: false, modelsInitialized: null, llmInitialized: null };
          const data = ((res.data as any)?.data ?? res.data ?? {}) as Record<string, unknown>;
          return {
            reachable: true,
            modelsInitialized: Boolean(data.models_initialized),
            llmInitialized: Boolean(data.llm_initialized),
          };
        },
        runCommand: (action) => runAceCommand(action),
        sleep: (ms) => new Promise((r) => window.setTimeout(r, ms)),
        onStatus: (st) => {
          setEngineStatus(st);
          if (st.phase === 'ready') {
            setApiConfig((prev) => ({ ...prev, enabled: true, status: 'connected', lastMessage: st.message }));
            setModels((prev) => prev.map((m) =>
              m.id === target.id || m.id === activeLmId ? { ...m, downloaded: true, loaded: true } : m));
          } else if (engineBusy(st.phase)) {
            setApiConfig((prev) => ({ ...prev, status: 'checking', lastMessage: st.message }));
          } else if (st.phase === 'needs_prepare' || st.phase === 'error') {
            setApiConfig((prev) => ({ ...prev, status: 'error', lastMessage: st.detail || st.message }));
          }
        },
      });
      return status.phase === 'ready';
    })();
    engineFlightRef.current = flight;
    engineFlightKeyRef.current = key;
    void flight.finally(() => {
      if (engineFlightRef.current === flight) engineFlightRef.current = null;
    });
    return flight;
  }, [activeModel, activeLmId, apiConfig.baseUrl]);

  // Launch + selection change: a prepared install starts itself.
  // Entering Create/Studio/Training re-activates their context too.
  const autoStartKeyRef = useRef('');
  useEffect(() => {
    if (!stateHydrated || !isDesktopRuntime() || rvcSuspended) return;
    const context = contextForRoute(route);
    const key = `${activeModelId}|${activeLmId}|${context}`;
    if (autoStartKeyRef.current === key && engineStatusRef.current.phase === 'ready') return;
    if (context === 'idle' && autoStartKeyRef.current) return; // launch already done
    autoStartKeyRef.current = key;
    void ensureEngine();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateHydrated, activeModelId, activeLmId, route, rvcSuspended]);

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
          // Bundled tracks from earlier builds are dropped here; a saved
          // library that held only those comes back empty, not reseeded.
          const cleanTracks = sanitizeSavedTracks(parsed.tracks);
          const seededOnly =
            cleanTracks.length === 0 && isLegacyBundledTitle(parsed.songTitle);
          if (parsed.tracks) {
            setTracks(cleanTracks);
            setActiveTrackId(
              cleanTracks.some((t) => t.id === parsed.activeTrackId)
                ? (parsed.activeTrackId as string)
                : cleanTracks[0]?.id || EMPTY_TRACK.id
            );
          }
          if (parsed.models?.length) setModels(sanitizeSavedModels(parsed.models) as AceModelSpec[]);
          setLoras(sanitizeSavedLoras(parsed.loras));
          if (parsed.stemChats) {
            // Migrate away old canned bot replies persisted by earlier builds.
            const cleaned = Object.fromEntries(Object.entries(parsed.stemChats).map(([k, msgs]) =>
              [k, (msgs as {text?:string}[]).filter((m) => !/not a general chatbot/i.test(m.text || ''))]));
            setStemChats(pruneTrackRecords(cleaned as typeof parsed.stemChats, cleanTracks));
          }
          if (parsed.masterByTrack) {
            setMasterByTrack(pruneTrackRecords(parsed.masterByTrack, cleanTracks));
          }
          if (parsed.fxBusByTrack) {
            setFxBusByTrack(pruneTrackRecords(parsed.fxBusByTrack, cleanTracks));
          }
          if (parsed.fxUserPresets) setFxUserPresets(parsed.fxUserPresets);
          if (parsed.masterAutomationByTrack) {
            setMasterAutomationByTrack(
              pruneTrackRecords(parsed.masterAutomationByTrack, cleanTracks)
            );
          }
          if (parsed.chordProgression) setChordProgression(parsed.chordProgression);
          if (parsed.chordByTrack) {
            setChordByTrack(pruneTrackRecords(parsed.chordByTrack, cleanTracks));
          }
          if (parsed.activeModelId) setActiveModelId(parsed.activeModelId);
          if (parsed.activeLmId) setActiveLmId(parsed.activeLmId);
          if (parsed.projectName) setProjectName(parsed.projectName);
          if (parsed.projectPath !== undefined) setProjectPath(parsed.projectPath);
          if (parsed.projectCreatedAt !== undefined) setProjectCreatedAt(parsed.projectCreatedAt);
          if (parsed.recentProjects) setRecentProjects(parsed.recentProjects);
          if (parsed.lastManualSaveAtMs !== undefined) {
            lastManualSaveAtRef.current = parsed.lastManualSaveAtMs;
          }
          if (parsed.setupWizardSeen) setSetupWizardSeen(true);
          // Stay where the user was: never surprise-jump to Create on launch.
          if (parsed.route && !new URLSearchParams(window.location.search).get('view')) setRoute(parsed.route);
          if (parsed.studioDockTab) setStudioDockTab(parsed.studioDockTab);
          if (parsed.autoPoster !== undefined) setAutoPoster(parsed.autoPoster);
          if (seededOnly) {
            // Title/notes/lyrics were seeded from a bundled track; clear
            // them with it instead of leaving its content in the form.
            setSongTitle('');
            setNotes('');
          } else {
            if (parsed.songTitle) setSongTitle(parsed.songTitle);
            if (parsed.notes !== undefined) setNotes(parsed.notes);
          }
          if (parsed.params && Object.keys(parsed.params).length) {
            setParams((prev) => ({
              ...prev,
              ...parsed.params,
              ...(seededOnly ? { lyrics: '' } : null),
            }));
          }
          if (parsed.effects) setEffects(parsed.effects);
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
    // Auto-detect with retry: first launch after install can race the
    // desktop runtime; never leave VRAM/caps unknown until a manual press.
    const probeWithRetry = async (attempt = 0): Promise<Awaited<ReturnType<typeof probeEnvironment>>> => {
      const probe = await probeEnvironment().catch(() => null);
      if (probe?.hardware.vram_gb || attempt >= 8 || !alive) return probe;
      await new Promise((r) => window.setTimeout(r, Math.min(15000, 800 * 2 ** attempt)));
      return probeWithRetry(attempt + 1);
    };
    void probeWithRetry().then((probe) => {
      if (!alive) return;
      // Disk inventory is truth across reinstall: models already in
      // checkpoints must never show NOT DOWNLOADED.
      if (probe?.downloaded_models?.length) {
        const onDisk = new Set(probe.downloaded_models);
        setModels((prev) => prev.map((m) => onDisk.has(m.id) ? { ...m, downloaded: true } : m));
      }
      if (!probe?.hardware.vram_gb) return;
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
      tracks: stripDeadBlobUrls(tracks),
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
      masterAutomationByTrack,
      chordProgression,
      chordByTrack,
      projectName,
      projectPath,
      projectCreatedAt,
      recentProjects,
      lastManualSaveAtMs: lastManualSaveAtRef.current,
      setupWizardSeen,
      songTitle,
      notes,
      params: serializeParams(params),
      effects,
      activeTrackId,
      rvcInstallDir,
      nimEndpoint,
      route,
      studioDockTab,
      autoPoster,
    };
    const raw = JSON.stringify(payload);
    if (isDesktopRuntime()) {
      // Coalesce rapid saves; Rust writes atomically with a .bak fallback.
      const w = window as unknown as { __peditxSaveTimer?: number };
      if (w.__peditxSaveTimer) window.clearTimeout(w.__peditxSaveTimer);
      w.__peditxSaveTimer = window.setTimeout(() => { void saveUiState(raw).catch(() => undefined); }, 400);
    } else {
      try {
        window.localStorage.setItem(STORAGE_KEY, raw);
      } catch {
        // Ignore quota exceeded
      }
    }
  }, [stateHydrated, tracks, models, loras, activeModelId, activeLmId, vramGb, apiConfig.baseUrl, apiConfig.enabled, stemChats, masterByTrack, fxBusByTrack, fxUserPresets, masterAutomationByTrack, chordProgression, chordByTrack, projectName, projectPath, projectCreatedAt, recentProjects, setupWizardSeen, songTitle, notes, params, effects, activeTrackId, rvcInstallDir, nimEndpoint, route, studioDockTab, autoPoster]);

  // Master chain + FX buses follow the active track's saved settings.
  useEffect(() => {
    audioEngine.setMasterSettings(masterByTrack[activeTrack.id] || defaultMasterSettings());
    audioEngine.setFxBusSettings(fxBusByTrack[activeTrack.id] || defaultFxBusSettings());
    audioEngine.setMasterAutomation(masterAutomationByTrack[activeTrack.id] || null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTrack.id, masterByTrack, fxBusByTrack, masterAutomationByTrack]);

  // Wire Web Audio engine listener
  useEffect(() => {
    audioEngine.setTimeListener((t, ended) => {
      setCurrentTime(t);
      if (ended && !repeat) {
        setIsPlaying(false);
        // Advance to the next real track instead of just stopping.
        setTracks((current) => {
          const playable = current.filter((x) => x.audioUrl);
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
    audioEngine.setStemMode(route === 'studio');
  }, [route]);

  // Decode real waveform peaks for the active track. Failure is VISIBLE
  // (loading -> peaks, or explicit error + retry), never silent empty:
  // previously a failed fetch/decode left a flat line forever with no retry.
  const [waveformStatus, setWaveformStatus] = useState<
    Record<string, { state: 'loading' | 'error'; message?: string }>
  >({});
  const [waveformRetry, setWaveformRetry] = useState(0);
  useEffect(() => {
    const track = activeTrack;
    if (!track.audioUrl || (track.waveformReal && hasUsablePeaks(track.waveform))) return;
    let alive = true;
    setWaveformStatus((prev) => ({ ...prev, [track.id]: { state: 'loading' } }));
    void (async () => {
      try {
        // Rust first: peaks computed from the file/backend bytes in Rust
        // (WAV), bypassing WebView decode entirely. Frontend decode is
        // the fallback for MP3/FLAC/OGG and non-desktop.
        const rust = await rustWaveformPeaks(track.audioUrl as string, 512, apiConfig.apiKey).catch(() => null);
        if (!alive) return;
        if (rust && hasUsablePeaks(rust.peaks)) {
          setTracks((prev) => prev.map((t) => t.id === track.id
            ? { ...t, waveform: rust.peaks, waveformReal: true, waveformDiag: rust.diag, duration: rust.duration ? Math.round(rust.duration) : t.duration }
            : t));
          setWaveformStatus((prev) => { const n = { ...prev }; delete n[track.id]; return n; });
          return;
        }
        const bytes = await audioEngine.fetchAudioBytes(track.audioUrl as string);
        if (!alive) return;
        if (!bytes) {
          throw new Error(`Could not fetch the audio bytes. Diagnostic: ${audioEngine.lastFetchDiagnostic || 'no fetch attempted'}. Playback may still work; press Retry waveform.`);
        }
        const { peaks, duration, diag } = await decodePeaks(bytes, 512);
        if (!alive) return;
        if (!peaks.length || !peaks.some((x) => x > 0)) {
          throw new Error('Decoded audio produced no waveform peaks (silent or empty file).');
        }
        setTracks((prev) =>
          prev.map((t) =>
            t.id === track.id
              ? { ...t, waveform: peaks, waveformReal: true, waveformDiag: diag, duration: Math.round(duration) }
              : t
          )
        );
        setWaveformStatus((prev) => {
          const next = { ...prev };
          delete next[track.id];
          return next;
        });
      } catch (err) {
        if (!alive) return;
        setWaveformStatus((prev) => ({
          ...prev,
          [track.id]: {
            state: 'error',
            message: err instanceof Error ? err.message : String(err),
          },
        }));
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTrack.id, activeTrack.audioUrl, activeTrack.waveformReal, activeTrack.waveform.length, waveformRetry]);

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
    if (!tracks.length) {
      notify('No track yet. Create a song or import audio to get started.');
      return;
    }
    if (isPlaying) {
      audioEngine.pause();
      setIsPlaying(false);
    } else {
      audioEngine.play(activeTrack, currentTime);
      setIsPlaying(true);
    }
  }, [activeTrack, currentTime, isPlaying, tracks.length, notify]);

  const handleStop = useCallback(() => {
    audioEngine.stop();
    setIsPlaying(false);
    setCurrentTime(0);
  }, []);

  /** Cancel the running GPU job: stop waiting now, discard any late result.
   *  The engine API has no cancel endpoint, so the backend may finish the
   *  render in the background — its result is never landed in the UI. */
  const handleCancelActiveJob = useCallback(() => {
    const job = activeJobRef.current;
    if (!job) return;
    if (posterJobIdRef.current === job.id) {
      // Cancelling the poster never affects the finished song.
      void cancelActiveOperation().catch(() => undefined);
      posterJobIdRef.current = null;
      setPosterRunning(false);
      setActiveJob(null);
      setFinishedJob({
        ...job, status: 'cancelled', stage: 'Poster cancelled — your song is untouched',
        message: 'Poster cancelled. The finished song stays exactly as it was; the poster process shuts off.',
      });
      notify('Poster cancelled. Your song is untouched.');
      return;
    }
    cancelledJobsRef.current.add(job.id);
    setActiveJob(null);
    setFinishedJob({
      ...job,
      status: 'cancelled',
      message: 'You changed your mind — nothing was added. The engine may finish in the background; its result is discarded.',
    });
    notify('Cancelled. The engine may finish in the background; its result will be discarded.');
  }, [notify]);

  const jobCancelled = useCallback(
    (jobId: string) => cancelledJobsRef.current.has(jobId),
    []
  );
  const throwIfCancelled = useCallback(
    (jobId: string) => {
      if (cancelledJobsRef.current.has(jobId)) {
        throw new Error('__cancelled__');
      }
    },
    []
  );
  /** Interruptible sleep so Cancel frees the UI immediately. */
  const sleepUnlessCancelled = useCallback(async (jobId: string, ms: number) => {
    const step = 150;
    for (let waited = 0; waited < ms; waited += step) {
      throwIfCancelled(jobId);
      await new Promise((r) => window.setTimeout(r, Math.min(step, ms - waited)));
    }
    throwIfCancelled(jobId);
  }, [throwIfCancelled]);

  // Transport keys: Space = play/pause, Ctrl+. = stop. Ignored while typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
      if (typing) return;
      if (e.code === 'Space' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        handleTogglePlay();
      } else if ((e.ctrlKey || e.metaKey) && e.key === '.') {
        e.preventDefault();
        handleStop();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleTogglePlay, handleStop]);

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
      notify('This track has no audio file yet. Generate it or import audio first.');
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

  /**
   * Phase 1 audio import: validate format, decode for real waveform +
   * duration, copy into <install>/imports on desktop (persistent
   * local-file: reference), then land as a new track or a stem lane.
   * A file that cannot be decoded is rejected honestly, never added as
   * a silent track. Browser preview falls back to a session blob: URL.
   */
  const importOneAudioFile = useCallback(
    async (
      file: File,
      target: 'track' | 'stem'
    ): Promise<{ ok: boolean; message: string }> => {
      const classified = classifyAudioFile(file.name, file.type);
      if (!classified.ok) return { ok: false, message: `${file.name}: ${classified.reason}` };
      let peaks: number[] = [];
      let duration = 0;
      try {
        const decoded = await decodePeaks(await file.arrayBuffer(), target === 'stem' ? 80 : 148);
        peaks = decoded.peaks;
        duration = decoded.duration;
      } catch {
        return {
          ok: false,
          message: `${file.name}: this WebView could not decode .${classified.ext} audio (codec missing?). Convert to wav/mp3 and retry.`,
        };
      }
      if (!duration || !peaks.length) {
        return { ok: false, message: `${file.name}: decoded audio is empty.` };
      }
      let audioUrl = URL.createObjectURL(file);
      let localAudioPath: string | undefined;
      let copied = false;
      if (isDesktopRuntime()) {
        try {
          const stored = await importAudioFile(file, importFileName(file.name, classified.ext));
          if (stored) {
            localAudioPath = stored.path;
            audioUrl = localFileUrl(stored.path);
            copied = true;
          }
        } catch {
          // Fall through to blob with an honest warning below.
        }
      }
      const title = titleFromFileName(file.name);
      if (target === 'stem') {
        if (!tracks.some((t) => t.id === activeTrack.id)) {
          return {
            ok: false,
            message: 'No track to attach a stem lane to yet — import as a new track first.',
          };
        }
        const bars = Math.max(1, Math.round(duration / (240 / (activeTrack.bpm || 120))));
        const newStem: StemTrack = {
          id: `imp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          name: title.slice(0, 18),
          instrument: 'Imported Audio',
          trackClass: 'fx',
          color: '#E4E4E7',
          volume: 0.85,
          pan: 0,
          muted: false,
          solo: false,
          customAudioUrl: audioUrl,
          localAudioPath,
          clips: [
            {
              id: `imp-c-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              label: title,
              startBar: 1,
              endBar: 1 + bars,
              waveform: peaks,
              sourceStartSec: 0,
              sourceEndSec: duration,
              timelineStartSec: 0,
            },
          ],
        };
        setTracks((prev) =>
          prev.map((t) =>
            t.id === activeTrack.id ? { ...t, stems: [...t.stems, newStem] } : t
          )
        );
        return {
          ok: true,
          message: copied
            ? `Imported "${title}" as a stem lane (copied to imports).`
            : `Imported "${title}" as a stem lane (session only — copy to imports failed).`,
        };
      }
      const newTrack: StudioTrack = {
        id: `imported-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        title,
        genre: 'Imported',
        mood: '—',
        themes: [],
        bpm: params.bpm || 120,
        keyScale: params.keyScale,
        timeSignature: params.timeSignature,
        duration: Math.round(duration),
        language: params.language,
        instrumental: false,
        coverUrl: COVER_IMAGES[0],
        prompt: '',
        lyrics: '',
        waveform: peaks,
        waveformReal: true,
        stems: [],
        liked: false,
        createdAt: new Date().toISOString(),
        modelId: activeModelId,
        lmModelId: activeLmId,
        taskType: 'text2music',
        inferenceSteps: params.inferenceSteps,
        seed: 0,
        source: 'imported',
        audioUrl,
        localAudioPath,
        notes: copied
          ? `Imported from ${file.name} (copied into the install imports folder).`
          : `Imported from ${file.name} (session only).`,
      };
      setTracks((prev) => [newTrack, ...prev]);
      setActiveTrackId(newTrack.id);
      return {
        ok: true,
        message: copied
          ? `Imported "${title}" as a new track (${Math.round(duration)}s, copied to imports).`
          : `Imported "${title}" as a new track (${Math.round(duration)}s, session only).`,
      };
    },
    [tracks, activeTrack.id, activeTrack.bpm, params.bpm, params.keyScale, params.timeSignature, params.language, params.inferenceSteps, activeModelId, activeLmId]
  );

  const handleImportFiles = useCallback(
    async (files: File[], target: 'track' | 'stem') => {
      if (!files.length) return;
      const failures: string[] = [];
      let okCount = 0;
      let lastMessage = '';
      for (const file of files) {
        const res = await importOneAudioFile(file, target);
        lastMessage = res.message;
        if (res.ok) okCount++;
        else failures.push(res.message);
      }
      notify(
        files.length === 1
          ? lastMessage
          : `Imported ${okCount}/${files.length} file(s).${failures.length ? ` Failed: ${failures.join(' ')}` : ''}`
      );
      if (okCount && target === 'track') setRoute('library');
      if (okCount && target === 'stem') setRoute('stems');
    },
    [importOneAudioFile, notify]
  );

  const handleImportAudioFile = useCallback(
    (file: File, addAsStem = false) => {
      if (addAsStem) {
        void handleImportFiles([file], 'stem');
        return;
      }
      const classified = classifyAudioFile(file.name, file.type);
      if (!classified.ok) {
        notify(classified.reason);
        return;
      }
      const url = URL.createObjectURL(file);
      setParams((prev) => ({
        ...prev,
        sourceAudioName: file.name,
        sourceAudioUrl: url,
        sourceAudioFile: file,
        taskType: prev.taskType === 'text2music' ? 'cover' : prev.taskType,
      }));
      notify(`Loaded source audio: ${file.name}`);
    },
    [handleImportFiles, notify]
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

  useEffect(() => {
    if (apiConfig.status !== 'connected') return;
    let alive = true;
    const timer = window.setInterval(async () => {
      const res = await aceRequest('GET', '/health', undefined, apiConfig.baseUrl).catch(
        () => ({ ok: false, status: 0, data: null as unknown })
      );
      if (!alive || res.ok) return;
      const svc = await getServiceStatus().catch(() => null);
      if (!alive) return;
      setApiConfig((prev) =>
        prev.status !== 'connected'
          ? prev
          : {
              ...prev,
              status: 'error',
              lastCheckedAt: new Date().toISOString(),
              lastMessage:
                svc?.state === 'error'
                  ? svc.message
                  : 'Local ACE-Step service stopped answering /health. Open Setup & Control to check its state and log.',
            }
      );
    }, 10000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [apiConfig.status, apiConfig.baseUrl]);

  // Keep backend status honest without a manual Test press: check on
  // launch and whenever Stems Studio opens, so gating never uses a stale
  // "disconnected" while the service is actually running.
  useEffect(() => {
    if (!['studio', 'create', 'training', 'setup'].includes(route)) return;
    let alive = true;
    void checkAceHealth(apiConfig).then((res) => {
      if (!alive) return;
      setApiConfig((prev) => ({
        ...prev,
        status: res.ok ? 'connected' : prev.status === 'connected' ? 'error' : 'disconnected',
        enabled: res.ok ? true : prev.enabled,
        remoteModels: res.ok ? res.models : prev.remoteModels,
        lastCheckedAt: new Date().toISOString(),
        lastMessage: res.message,
      }));
    }).catch(() => undefined);
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route]);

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

  /**
   * Auto poster, PeDram's exact sequence: music finishes first, then the
   * poster is made from the song's info, then the poster process shuts
   * off completely (VRAM 0). Failure/cancel never affects the song.
   */
  const runAutoPoster = useCallback(async (track: StudioTrack) => {
    const modelDownloaded = Boolean(modelsRef.current.find((m) => m.id === POSTER_MODEL.id)?.downloaded);
    const plan = autoPosterPlan({
      enabled: autoPosterRef.current, modelDownloaded, musicStatus: 'completed',
    });
    if (!plan.run) return;
    const jobId = `poster-${Date.now()}`;
    posterJobIdRef.current = jobId;
    const baseJob: ActiveJob = {
      id: jobId, title: track.title, taskType: 'text2music', status: 'generating',
      progress: 0, progressReal: null, stage: 'Music done — making poster',
      modelId: plan.mode === 'ai' ? POSTER_MODEL.id : 'template',
      promptSummary: `${track.genre} · ${track.mood} · ${track.bpm} BPM · ${track.keyScale}`,
      message: plan.reason, startedAt: Date.now(), resultTrackId: track.id,
    };
    setActiveJob(baseJob);
    try {
      let coverUrl: string;
      if (plan.mode === 'ai') {
        setPosterRunning(true);
        const res = await generatePosterImage({
          prompt: buildAutoPosterPrompt({
            title: track.title, genre: track.genre, mood: track.mood,
            themes: track.themes || [], lyrics: track.lyrics || '',
            bpm: track.bpm, keyScale: track.keyScale,
          }),
          negativePrompt: POSTER_NEGATIVE_PROMPT, width: 768, height: 768, seed: -1,
        });
        setPosterRunning(false); // process exited: VRAM back to 0
        if (posterJobIdRef.current !== jobId) return; // cancelled meanwhile
        if (!res.ok || !res.bytes) throw new Error(res.message);
        const url = URL.createObjectURL(new Blob([res.bytes], { type: 'image/png' }));
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const i = new Image();
          i.onload = () => resolve(i);
          i.onerror = () => reject(new Error('Generated poster image could not be decoded.'));
          i.src = url;
        });
        const canvas = document.createElement('canvas');
        canvas.width = 1200; canvas.height = 1200;
        drawPoster(canvas, {
          title: track.title, artist: '', template: 'wave',
          palette: paletteFor(track.genre, track.mood),
          peaks: track.waveform || [], aiImage: img,
        });
        coverUrl = canvas.toDataURL('image/jpeg', 0.9);
      } else {
        const canvas = document.createElement('canvas');
        canvas.width = 1200; canvas.height = 1200;
        drawPoster(canvas, {
          title: track.title, artist: '', template: 'wave',
          palette: paletteFor(track.genre, track.mood),
          peaks: track.waveform || [], aiImage: null,
        });
        coverUrl = canvas.toDataURL('image/jpeg', 0.9);
      }
      if (posterJobIdRef.current !== jobId) return;
      setTracks((prev) => prev.map((t) => (t.id === track.id ? { ...t, coverUrl } : t)));
      posterJobIdRef.current = null;
      setActiveJob(null);
      setFinishedJob({
        ...baseJob, status: 'completed', stage: 'Poster done — cover set on your song',
        message: plan.mode === 'ai'
          ? 'Poster made from the song info and set as cover. The poster model has shut off completely (VRAM 0).'
          : 'Template poster made from the song info and set as cover. Download Poster AI in Studio → Poster for AI art.',
      });
      notify('Poster done — cover set on your song.');
    } catch (err) {
      setPosterRunning(false);
      if (posterJobIdRef.current !== jobId) return; // cancelled; song untouched
      posterJobIdRef.current = null;
      setActiveJob(null);
      setFinishedJob({
        ...baseJob, status: 'completed', stage: 'Music done — poster failed, song is fine',
        message: `Poster failed (${err instanceof Error ? err.message : String(err)}). Your finished song is untouched; regenerate the poster manually in Studio → Poster.`,
      });
      notify('Poster failed, but your song is fine. Regenerate it in Studio → Poster.');
    }
  }, [notify]);

  const handleGenerate = useCallback(async () => {
    const decision = gpuJobDecision('music', {
      musicRunning: Boolean(activeJobRef.current),
      posterRunning: posterRunningRef.current,
      trainingRunning: trainingRunningRef.current,
    });
    if (!decision.ok) { notify(decision.message); return; }
    const jobId = `job-${Date.now()}`;
    const baseTitle = songTitle.trim() || 'Untitled Track';
    // Context-aware activation: Create generation starts the engine and
    // loads the right model by itself (Base for extract/lego/complete).
    const baseModel = models.find((m) => m.id === 'acestep-v15-base');
    const plan = planActivation({
      context: ['extract', 'lego', 'complete'].includes(params.taskType) ? 'stems_task' : 'create',
      stemTask: params.taskType as 'extract' | 'lego' | 'complete',
      selectedModelId: activeModel.id,
      selectedModelSupportsStems: activeModel.supportsTasks.includes('extract'),
      baseModelId: 'acestep-v15-base',
      baseDownloaded: true, // disk truth probed in ensureEngine; missing Base => one Prepare step
      selectedDownloaded: Boolean(activeModel.downloaded),
      engineReady: engineStatusRef.current.phase === 'ready',
      musicJobRunning: false,
      posterModelDownloaded: false,
      ferdowsiDownloaded: false,
      rvcReady: false,
      currentOwner: 'none',
    });
    const genModel =
      plan.actions.some((a) => a.kind === 'switch_model') && baseModel ? baseModel : activeModel;
    if (genModel.id !== activeModel.id) {
      setActiveModelId(genModel.id);
      notify(`Switching to Base model for ${params.taskType}…`);
    }
    let liveMode = apiConfig.enabled && apiConfig.status === 'connected';
    if (isDesktopRuntime()) {
      const ready = await ensureEngine(genModel);
      if (!ready) {
        notify(engineStatusRef.current.detail || engineStatusRef.current.message);
        if (engineStatusRef.current.phase === 'needs_prepare') setRoute('setup');
        return;
      }
      liveMode = true;
    }

    setActiveJob({
      id: jobId,
      title: baseTitle,
      taskType: params.taskType,
      status: 'planning',
      progress: 0,
      progressReal: null,
      stage: 'Preparing model, lyrics and melody',
      modelId: genModel.id,
      promptSummary: (params.prompt || params.lyrics || '').slice(0, 160) || undefined,
      message: liveMode ? 'Submitting the job to the local engine…' : 'Checking the local engine…',
      startedAt: Date.now(),
    });

    if (liveMode) {
      try {
        const health = await checkAceHealth(apiConfig);
        if (!health.ok) {
          setActiveJob(null);
          setRoute('setup');
          notify(engineStatusRef.current.detail || 'Engine did not answer. Press Retry in the engine banner.');
          return;
        }
        const needsLm = params.thinking || params.creationMode === 'simple';
        const lmAllowedForTask = ['text2music', 'lego', 'complete'].includes(params.taskType);
        if (needsLm && lmAllowedForTask && !health.llmInitialized) {
          setActiveJob(null);
          setRoute('setup');
          notify('Language planner did not load. Press Retry in the engine banner.');
          return;
        }
        // extract/lego/complete only exist on Base checkpoints; sending
        // them to Turbo/SFT fails late or returns unrelated audio.
        if (!genModel.supportsTasks.includes(params.taskType)) {
          setActiveJob(null);
          notify(
            `${genModel.name} does not support ${params.taskType}. Select a Base model (acestep-v15-base) in Models first.`
          );
          setRoute('models');
          return;
        }
        if (vramGb > 0 && vramGb < genModel.vramMinGb) {
          setActiveJob(null);
          notify(
            `${genModel.name} needs at least ${genModel.vramMinGb} GB VRAM; this GPU has ${vramGb.toFixed(0)} GB. Pick a smaller model to avoid an out-of-memory crash.`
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
        const pre = preflightJob('music', {
          durationSec: params.duration, batch: params.batchSize, steps: params.inferenceSteps,
          modelVramMinGb: genModel.vramMinGb,
          profileCount: selectedProfilesRef.current.length,
          totalStrength: selectedProfilesRef.current.reduce((s, p) => s + p.strength, 0),
        }, { vramGb });
        if (!pre.ok) {
          setActiveJob(null);
          notify(`${pre.blockedReason} ${pre.alternative ?? ''}`);
          return;
        }
        const caps = gpuCapsForVram(vramGb);
        let effectiveParams = { ...params, inferenceSteps: pre.effective.steps || params.inferenceSteps };
        if (pre.applied.length) notify(`Card caps applied: ${pre.applied.join(', ')}. Estimated peak ${pre.estimatedPeakGb} GB.`);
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
        effectiveParams = { ...effectiveParams, chordProgression };
        if (selectedProfilesRef.current.length) {
          await applySelectedProfiles();
          effectiveParams = { ...effectiveParams, prompt: injectTriggers(effectiveParams.prompt || '', selectedProfilesRef.current) };
        }
        const payload = buildReleaseTaskPayload(effectiveParams, genModel.id);
        const { taskId } = await submitAceReleaseTask(apiConfig, payload, {
          srcAudio: effectiveParams.sourceAudioFile,
          refAudio: effectiveParams.referenceAudioFile,
        });
        setActiveJob((prev) =>
          prev
            ? {
                ...prev,
                status: 'generating',
                progress: 0,
                progressReal: null,
                stage: 'Generating audio on the GPU',
                message: 'The engine accepted the job and is rendering.',
                remoteTaskId: taskId,
              }
            : null
        );

        let done = false;
        let attempts = 0;
        const maxAttempts = Math.min(600, Math.max(120, Math.ceil(params.duration / 2)));
        while (!done && attempts < maxAttempts) {
          attempts += 1;
          await sleepUnlessCancelled(jobId, 1500);
          const stats = await getAceStats(apiConfig);
          setActiveJob((prev) =>
            prev
              ? {
                  ...prev,
                  message: stats
                    ? `Engine queue: ${stats.queue_size} job(s) waiting.`
                    : 'Rendering on the GPU…',
                  etaSec: stats?.avg_job_seconds
                    ? Math.max(0, Math.round(stats.avg_job_seconds - (Date.now() - prev.startedAt) / 1000))
                    : prev.etaSec,
                  progressReal: null,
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
            throwIfCancelled(jobId);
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
              setHighlightStemIds(newStems.map((x) => x.id));
              setFinishedJob((prev) =>
                activeJobRef.current
                  ? { ...activeJobRef.current, status: 'completed', stage: 'Done — new lane added in Studio', resultStemIds: newStems.map((x) => x.id) }
                  : prev
              );
              setActiveJob(null);
              setRoute('studio');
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
                modelId: genModel.id,
                lmModelId: activeLmModel.id,
                taskType: effectiveParams.taskType,
                inferenceSteps: effectiveParams.inferenceSteps,
                seed,
                source: 'api',
                audioUrl: rawPath ? buildAceAudioUrl(apiConfig.baseUrl, rawPath) : undefined,
              };
            });

            setTracks((prev) => [...generated, ...prev]);
            if (chordProgression?.enabled && chordProgression.bars.length) {
              setChordByTrack((prev) => {
                const next = { ...prev };
                for (const g of generated) next[g.id] = chordProgression;
                return next;
              });
            }
            setActiveTrackId(generated[0].id);
            setCurrentTime(0);
            audioEngine.play(generated[0], 0);
            setIsPlaying(true);
            setFinishedJob((prev) =>
              activeJobRef.current
                ? { ...activeJobRef.current, status: 'completed', stage: 'Done — your song is ready and playing', resultTrackId: generated[0].id }
                : prev
            );
            setActiveJob(null);
            notify(`Generated ${generated.length} track(s) via ACE-Step API.`);
            // Music is done first; only now may the poster start.
            void runAutoPoster(generated[0]);
            return;
          }
        }
        throw new Error('Timed out waiting for ACE-Step API response.');
      } catch (err) {
        if (jobCancelled(jobId)) return; // user cancelled; UI already freed
        setActiveJob(null);
        notify(oomRecovery(err instanceof Error ? err.message : '') ?? (err instanceof Error ? err.message : 'ACE-Step API request failed.'));
        return;
      }
    }

    // No fake/preview synthesis: the local ACE-Step engine must be started explicitly.
    setActiveJob(null);
    setRoute('setup');
    notify(engineStatusRef.current.detail || 'Engine is not ready. Press Retry in the engine banner.');
  }, [songTitle, params, apiConfig, activeModel, models, ensureEngine, activeLmModel.id, activeTrack, vramGb, notify, chordProgression, sleepUnlessCancelled, throwIfCancelled, jobCancelled, runAutoPoster]);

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
      const track = activeTrack;
      const fail = (message: string): StemChatRunResult => ({ ok: false, message });
      const decision = gpuJobDecision('music', {
        musicRunning: Boolean(activeJob),
        posterRunning: posterRunningRef.current,
        trainingRunning: trainingRunningRef.current,
      });
      if (!decision.ok) {
        return fail(decision.message);
      }
      if (!track.audioUrl) {
        return fail(
          'This track has no real audio yet; generate a track or import audio first.'
        );
      }
      // Context-aware activation: stem tasks switch to Base and load it
      // by themselves when it is on disk; missing Base = one Prepare step.
      const baseModel = models.find((m) => m.id === 'acestep-v15-base');
      const plan = planActivation({
        context: 'stems_task',
        stemTask: command.task as 'extract' | 'lego' | 'complete' | 'repaint',
        selectedModelId: activeModel.id,
        selectedModelSupportsStems: activeModel.supportsTasks.includes('extract'),
        baseModelId: 'acestep-v15-base',
        baseDownloaded: true, // disk truth probed in ensureEngine; missing Base => one Prepare step
        selectedDownloaded: Boolean(activeModel.downloaded),
        engineReady: engineStatusRef.current.phase === 'ready',
        musicJobRunning: false,
        posterModelDownloaded: false,
        ferdowsiDownloaded: false,
        rvcReady: false,
        currentOwner: 'none',
      });
      if (plan.needsPrepare) return fail(plan.status);
      const stemModel =
        plan.actions.some((a) => a.kind === 'switch_model') && baseModel ? baseModel : activeModel;
      if (stemModel.id !== activeModel.id) {
        setActiveModelId(stemModel.id);
        onProgress(`Switching to Base model for ${command.task}…`);
      }
      if (isDesktopRuntime()) {
        onProgress(plan.status);
        const ready = await ensureEngine(stemModel);
        if (!ready) {
          return fail(engineStatusRef.current.detail || engineStatusRef.current.message);
        }
      }
      if (vramGb > 0 && vramGb < stemModel.vramMinGb) {
        return fail(
          `This model needs at least ${stemModel.vramMinGb} GB VRAM; this GPU has ${vramGb.toFixed(1)} GB.`
        );
      }
      const pre = preflightJob('stem', {
        durationSec: track.duration, batch: 1, steps: stemModel.stepsDefault,
        modelVramMinGb: stemModel.vramMinGb,
      }, { vramGb });
      if (!pre.ok) return fail(`${pre.blockedReason} ${pre.alternative ?? ''}`);
      const caps = gpuCapsForVram(vramGb);
      if (caps && track.duration > maxDuration(caps, false)) {
        return fail(
          `Track length (${Math.round(track.duration)}s) exceeds the ${caps.tier} cap for this GPU; pick a shorter track.`
        );
      }

      const jobId = `stem-chat-${Date.now()}`;
      try {
        onProgress('Checking the backend…');
        const health = await checkAceHealth(apiConfig);
        if (!health.ok) {
          return fail(`Backend is not answering (${health.message}). Press Retry in the engine banner.`);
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
            'Could not load this track audio from the backend. Is the service still running?'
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
          chordProgression: chordByTrack[track.id] || chordProgression,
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
          inferenceSteps: stemModel.stepsDefault,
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
        const payload = buildReleaseTaskPayload(effectiveParams, stemModel.id);
        setActiveJob({
          id: jobId,
          title: track.title,
          taskType: command.task,
          status: 'generating',
          progress: 0,
          progressReal: null,
          stage: command.task === 'extract' ? 'Extracting the stem on the GPU' : 'Generating audio on the GPU',
          modelId: stemModel.id,
          promptSummary: command.stylePrompt?.slice(0, 160),
          message: 'Sending the job to the local engine…',
          startedAt: Date.now(),
        });
        onProgress(`Generating ${command.instruments.map((i) => i.labelEn).join(' and ')} on the GPU…`);
        const { taskId } = await submitAceReleaseTask(apiConfig, payload, { srcAudio: file });

        const maxAttempts = Math.min(600, Math.max(160, Math.ceil(effectiveParams.duration / 2)));
        for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
          await sleepUnlessCancelled(jobId, 1500);
          const stats = await getAceStats(apiConfig).catch(() => null);
          if (stats && attempt % 4 === 0) {
            onProgress(`Generating on the GPU… queue: ${stats.queue_size}`);
          }
          const items = await queryAceTaskResult(apiConfig, [taskId]);
          const item = items.find((x) => x.task_id === taskId) || items[0];
          if (!item) continue;
          if (item.status === 2) {
            throw new Error(item.error || 'ACE-Step generation task failed.');
          }
          if (item.status !== 1) continue;
          throwIfCancelled(jobId);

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
              if (stemBytes) peaks = (await decodePeaks(stemBytes, 512)).peaks;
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
              originPrompt: injectChordGuidance(
                command.stylePrompt,
                chordByTrack[track.id] || chordProgression,
                { keyScale: track.keyScale, bpm: track.bpm }
              ),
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
          setHighlightStemIds(newStems.map((x) => x.id));
          setFinishedJob((prev) =>
            activeJobRef.current
              ? { ...activeJobRef.current, status: 'completed', stage: 'Done — new lane added below', resultStemIds: newStems.map((x) => x.id) }
              : prev
          );
          setActiveJob(null);
          const names = newStems.map((s) => s.name);
          return {
            ok: true,
            stemNames: names,
            message: `Done: ${names.join(' and ')} landed as a real stem on the track.${command.regenerate ? ' The previous take is kept and muted for comparison.' : ''}`,
          };
        }
        throw new Error('Timed out waiting for ACE-Step API response.');
      } catch (err) {
        if (jobCancelled(jobId)) {
          return { ok: false, cancelled: true, message: 'Cancelled — nothing was added. The engine may finish in the background; its result is discarded.' };
        }
        setActiveJob(null);
        return fail(
          `Failed: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    },
    [activeJob, activeTrack, activeModel, models, ensureEngine, apiConfig, params, vramGb, currentTime, chordByTrack, chordProgression, sleepUnlessCancelled, throwIfCancelled, jobCancelled]
  );

  const handleSongMapChange = useCallback((map: StudioTrack['songMap']) => {
    setTracks((prev) => prev.map((t) => (t.id === activeTrack.id ? { ...t, songMap: map } : t)));
  }, [activeTrack.id]);

  const handleGenerateVocal = useCallback(async (prompt: string, lyrics: string): Promise<string> => {
    if (lyrics.trim()) {
      setTracks((prev) => prev.map((t) => (t.id === activeTrack.id ? { ...t, lyrics, instrumental: false } : t)));
    }
    const result = await handleRunStemChatCommand(
      {
        kind: 'gpu', task: 'lego',
        instruments: [{ trackClass: 'vocals', promptName: 'lead vocal', labelFa: 'Vocals', labelEn: 'Vocals', mapped: false }],
        stylePrompt: prompt, styleLabels: ['Vocals'], timingNote: false,
        regenerate: false, raw: 'generate vocal from song map', lang: 'en',
      },
      () => undefined
    );
    return result.message;
  }, [handleRunStemChatCommand, activeTrack.id]);

  /**
   * Stem tool buttons run IN PLACE through the same runner as Stem Chat.
   * Previously they only prepared a Create form and waited for a second
   * Generate press elsewhere, which read as "Stems does not work at all".
   */
  const handleTriggerStemTask = useCallback(
    async (
      task: 'extract' | 'lego' | 'repaint' | 'complete',
      trackClass: AceTrackClass,
      onProgress: (message: string) => void
    ): Promise<StemChatRunResult> => {
      const meta = TRACK_CLASSES.find((c) => c.id === trackClass);
      const label = meta?.label || trackClass;
      const prompts: Record<typeof task, string> = {
        extract: `isolated ${label.toLowerCase()} stem, clean separation`,
        lego: `${meta?.defaultInstrument || label}, fits the existing track`,
        complete: `full backing arrangement around the existing track`,
        repaint: activeTrack.prompt || `repainted section, same style as the track`,
      };
      return handleRunStemChatCommand(
        {
          kind: 'gpu',
          task,
          instruments: [
            {
              trackClass,
              promptName: meta?.defaultInstrument || label,
              labelFa: label,
              labelEn: label,
              mapped: false,
            },
          ],
          stylePrompt: prompts[task],
          styleLabels: [label],
          timingNote: false,
          regenerate: false,
          raw: `${task} ${label}`,
          lang: 'en',
        },
        onProgress
      );
    },
    [handleRunStemChatCommand, activeTrack.prompt]
  );

  /** Import an audio file as a new track and stay in Stems Studio. */
  const handleImportTrackForStems = useCallback(
    async (file: File) => {
      const res = await importOneAudioFile(file, 'track');
      notify(res.message);
      if (res.ok) setRoute('stems');
    },
    [importOneAudioFile, notify]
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

  const collectProjectState = useCallback((): ProjectState => ({
    tracks,
    activeTrackId,
    songTitle,
    notes,
    params: serializeParams(params),
    effects,
    models,
    loras,
    activeModelId,
    activeLmId,
    stemChats,
    masterByTrack,
    fxBusByTrack,
    fxUserPresets,
    masterAutomationByTrack,
    chordProgression,
    chordByTrack,
    apiBaseUrl: apiConfig.baseUrl,
    apiEnabled: apiConfig.enabled,
  }), [tracks, activeTrackId, songTitle, notes, params, effects, models, loras, activeModelId, activeLmId, stemChats, masterByTrack, fxBusByTrack, fxUserPresets, masterAutomationByTrack, chordProgression, chordByTrack, apiConfig.baseUrl, apiConfig.enabled]);

  const projectHash = useCallback(
    (name: string, state: ProjectState) => JSON.stringify({ name, state: { ...state, tracks: stripDeadBlobUrls(state.tracks) } }),
    []
  );

  const applyProject = useCallback(
    (project: StudioProjectFile, path: string | null) => {
      const st = project.state;
      const cleanTracks = sanitizeSavedTracks(st.tracks);
      const seededOnly =
        cleanTracks.length === 0 && isLegacyBundledTitle(st.songTitle);
      audioEngine.stop();
      setIsPlaying(false);
      setTracks(cleanTracks);
      setActiveTrackId(
        cleanTracks.some((t) => t.id === st.activeTrackId)
          ? (st.activeTrackId as string)
          : cleanTracks[0]?.id || EMPTY_TRACK.id
      );
      setSongTitle(seededOnly ? '' : st.songTitle || project.name);
      setNotes(seededOnly ? '' : st.notes || '');
      if (st.params && Object.keys(st.params).length) {
        setParams((prev) => ({
          ...prev,
          ...st.params,
          ...(seededOnly ? { lyrics: '' } : null),
          sourceAudioFile: undefined,
          referenceAudioFile: undefined,
        }));
      }
      if (st.effects) setEffects(st.effects);
      if (st.models?.length) setModels(sanitizeSavedModels(st.models) as AceModelSpec[]);
      setLoras(sanitizeSavedLoras(st.loras));
      if (st.activeModelId) setActiveModelId(st.activeModelId);
      if (st.activeLmId) setActiveLmId(st.activeLmId);
      setStemChats(pruneTrackRecords(st.stemChats, cleanTracks));
      setMasterByTrack(pruneTrackRecords(st.masterByTrack, cleanTracks));
      setFxBusByTrack(pruneTrackRecords(st.fxBusByTrack, cleanTracks));
      setFxUserPresets(st.fxUserPresets || []);
      setMasterAutomationByTrack(pruneTrackRecords(st.masterAutomationByTrack, cleanTracks));
      setChordProgression(st.chordProgression);
      setChordByTrack(pruneTrackRecords(st.chordByTrack, cleanTracks));
      setProjectName(project.name);
      setProjectPath(path);
      setProjectCreatedAt(project.createdAt);
      savedHashRef.current = projectHash(project.name, { ...st, tracks: cleanTracks });
      setProjectDirty(false);
    },
    [projectHash]
  );

  const markSaved = useCallback(
    (name: string, path: string, createdAt: string, state: ProjectState) => {
      const now = Date.now();
      lastManualSaveAtRef.current = now;
      savedHashRef.current = projectHash(name, state);
      setProjectDirty(false);
      setProjectPath(path);
      setProjectCreatedAt(createdAt);
      setRecentProjects((prev) =>
        upsertRecentProject(prev, { name, path, openedAt: new Date(now).toISOString() })
      );
      if (isDesktopRuntime()) {
        void writeSessionMarker(
          JSON.stringify({ cleanExit: false, lastManualSaveAtMs: now })
        ).catch(() => undefined);
      }
    },
    [projectHash]
  );

  const handleSaveProjectAs = useCallback(async () => {
    setProjectMenuOpen(false);
    const name = projectName.trim() || songTitle.trim() || 'Untitled Project';
    const state = collectProjectState();
    const project = serializeProject(name, state, projectCreatedAt ? { createdAt: projectCreatedAt } : null);
    const json = JSON.stringify(project, null, 2);
    if (isDesktopRuntime()) {
      try {
        const path = await saveProjectAs(projectFileName(name), json);
        if (!path) return; // cancelled in dialog
        markSaved(name, path, project.createdAt, state);
        notify(`Project saved: ${path}`);
      } catch (err) {
        notify(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = projectFileName(name);
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 3000);
    savedHashRef.current = projectHash(name, state);
    setProjectDirty(false);
    notify('Project downloaded as JSON (browser preview).');
  }, [projectName, songTitle, collectProjectState, projectCreatedAt, markSaved, notify, projectHash]);

  const handleSaveProject = useCallback(async () => {
    setProjectMenuOpen(false);
    if (!isDesktopRuntime()) {
      await handleSaveProjectAs();
      return;
    }
    const name = projectName.trim() || songTitle.trim() || 'Untitled Project';
    const state = collectProjectState();
    const project = serializeProject(name, state, projectCreatedAt ? { createdAt: projectCreatedAt } : null);
    try {
      // First save (no path yet) lands in <install>/projects/<name>.peditx.json;
      // later saves write the same file in place.
      const path = await writeProjectFile(projectPath, projectFileName(name), JSON.stringify(project, null, 2));
      if (!path) throw new Error('Desktop runtime not detected.');
      markSaved(name, path, project.createdAt, state);
      notify(`Project saved: ${path}`);
    } catch (err) {
      notify(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [projectName, songTitle, collectProjectState, projectCreatedAt, projectPath, markSaved, notify, handleSaveProjectAs]);

  const openProjectFromText = useCallback(
    (raw: string, path: string | null) => {
      const parsed = parseProject(raw);
      if (!parsed.ok) {
        notify(parsed.error);
        return false;
      }
      applyProject(parsed.project, path);
      if (path) {
        setRecentProjects((prev) =>
          upsertRecentProject(prev, {
            name: parsed.project.name,
            path,
            openedAt: new Date().toISOString(),
          })
        );
      }
      notify(
        parsed.migratedFrom
          ? `Project opened (migrated from ${parsed.migratedFrom}): ${parsed.project.name}`
          : `Project opened: ${parsed.project.name}`
      );
      return true;
    },
    [applyProject, notify]
  );

  const handleOpenProject = useCallback(async () => {
    setProjectMenuOpen(false);
    if (!isDesktopRuntime()) {
      projectFileInputRef.current?.click();
      return;
    }
    try {
      const picked = await pickProjectFile();
      if (!picked) return;
      openProjectFromText(picked.content, picked.path);
    } catch (err) {
      notify(`Open failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [openProjectFromText, notify]);

  const handleOpenRecent = useCallback(
    async (recent: RecentProject) => {
      setProjectMenuOpen(false);
      try {
        const raw = await readProjectFile(recent.path);
        if (!raw) throw new Error('Desktop runtime not detected.');
        openProjectFromText(raw, recent.path);
      } catch (err) {
        notify(
          `Could not open "${recent.name}" (${recent.path}): ${err instanceof Error ? err.message : String(err)}`
        );
        setRecentProjects((prev) => prev.filter((r) => r.path !== recent.path));
      }
    },
    [openProjectFromText, notify]
  );

  // Dirty tracking against the last manual save/open.
  useEffect(() => {
    if (!stateHydrated) return;
    const hash = projectHash(projectName, collectProjectState());
    if (savedHashRef.current === null) {
      savedHashRef.current = hash;
      return;
    }
    setProjectDirty(hash !== savedHashRef.current);
  }, [stateHydrated, projectName, collectProjectState, projectHash]);

  // Rotating autosave inside <install>/projects/.autosave (desktop only;
  // browser preview has no install folder to contain it).
  const maybeAutosave = useCallback(async () => {
    if (!isDesktopRuntime() || !stateHydrated) return;
    const name = projectName.trim() || 'Untitled Project';
    const project = serializeProject(
      name,
      collectProjectState(),
      projectCreatedAt ? { createdAt: projectCreatedAt } : null
    );
    await saveAutosave(JSON.stringify(project), AUTOSAVE_KEEP).catch(() => null);
  }, [stateHydrated, projectName, collectProjectState, projectCreatedAt]);

  useEffect(() => {
    if (!projectDirty) return;
    const timer = window.setTimeout(() => void maybeAutosave(), 8000);
    return () => window.clearTimeout(timer);
  }, [projectDirty, maybeAutosave]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (projectDirty) void maybeAutosave();
    }, 60000);
    return () => window.clearInterval(timer);
  }, [projectDirty, maybeAutosave]);

  // Session marker + crash-recovery offer + one-time first-run routing.
  useEffect(() => {
    if (!stateHydrated || !isDesktopRuntime()) return;
    let alive = true;
    void (async () => {
      try {
        const markerRaw = await readSessionMarker();
        const marker = markerRaw ? (JSON.parse(markerRaw) as Record<string, unknown>) : null;
        const autosaves = await listAutosaves();
        const latest = autosaves[0];
        if (
          alive &&
          latest &&
          shouldOfferRecovery({
            previousCleanExit: marker ? marker.cleanExit === true : null,
            latestAutosaveAtMs: latest.modified_ms || null,
            lastManualSaveAtMs:
              typeof marker?.lastManualSaveAtMs === 'number'
                ? marker.lastManualSaveAtMs
                : lastManualSaveAtRef.current,
          })
        ) {
          setRecoveryOffer({ path: latest.path, name: latest.name, modifiedMs: latest.modified_ms });
        }
        await writeSessionMarker(
          JSON.stringify({
            cleanExit: false,
            startedAt: new Date().toISOString(),
            lastManualSaveAtMs: lastManualSaveAtRef.current,
          })
        );
      } catch {
        // Marker/autosave trouble must never block startup.
      }
      // First run: engine not prepared yet -> land on the guided wizard once.
      if (!setupWizardSeen) {
        const probe = await probeEnvironment().catch(() => null);
        if (alive && probe && (!probe.venv.exists || !(probe.downloaded_models?.length))) {
          setRoute('setup');
          notify('First run: follow the guided setup to prepare the engine.');
        }
        if (alive) setSetupWizardSeen(true);
      }
    })();
    const onUnload = () => {
      void writeSessionMarker(
        JSON.stringify({ cleanExit: true, lastManualSaveAtMs: lastManualSaveAtRef.current })
      ).catch(() => undefined);
    };
    window.addEventListener('beforeunload', onUnload);
    return () => {
      alive = false;
      window.removeEventListener('beforeunload', onUnload);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateHydrated]);

  // Ctrl/Cmd+S save, Ctrl/Cmd+O open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      if (key === 's') {
        e.preventDefault();
        void handleSaveProject();
      } else if (key === 'o') {
        e.preventDefault();
        void handleOpenProject();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleSaveProject, handleOpenProject]);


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
    { id: 'studio', label: 'Studio', icon: <Layers className="w-4 h-4" /> },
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
    <div
      className="flex flex-col h-screen bg-[#0A0A0B] text-[#F4F4F5] overflow-hidden"
      onDragEnter={(e) => {
        if (Array.from(e.dataTransfer.types).includes('Files')) {
          dragDepthRef.current++;
          setDragActive(true);
        }
      }}
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer.types).includes('Files')) e.preventDefault();
      }}
      onDragLeave={() => {
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setDragActive(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepthRef.current = 0;
        setDragActive(false);
        const files = Array.from(e.dataTransfer.files || []);
        if (files.length) setImportChoice(files);
      }}
    >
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
                      engineStatus.phase === 'ready' ? 'bg-[#30A46C]' : engineBusy(engineStatus.phase) ? 'bg-[#E5A03B] animate-pulse' : 'bg-[#E5484D]'
                    }`}
                  />
                  <span
                    className={
                      engineStatus.phase === 'ready' ? 'text-[#67CE9A]' : 'text-[#A1A1AA]'
                    }
                  >
                    {enginePhaseLabel(engineStatus.phase)}
                  </span>
                </span>
              </div>
              <p className="text-[11px] font-mono text-[#A1A1AA] truncate">
                {activeModel.id}
              </p>
              <p className="text-[10px] text-[#71717A] truncate">
                {engineStatus.message}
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
                  : route === 'studio'
                  ? 'Studio — Stems · Chat · Vocal'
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

            <div className="flex items-center gap-2 shrink-0">
              <span
                title={engineStatus.detail || engineStatus.message}
                className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-[11px] font-medium border ${
                  engineStatus.phase === 'ready'
                    ? 'bg-[#30A46C]/10 border-[#30A46C]/30 text-[#67CE9A]'
                    : engineBusy(engineStatus.phase)
                      ? 'bg-[#E5A03B]/10 border-[#E5A03B]/30 text-[#F0C07A]'
                      : 'bg-[#E5484D]/10 border-[#E5484D]/30 text-[#FF9A9E]'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${engineStatus.phase === 'ready' ? 'bg-[#30A46C]' : engineBusy(engineStatus.phase) ? 'bg-[#E5A03B] animate-pulse' : 'bg-[#E5484D]'}`} />
                {engineStatus.message}
              </span>
              <div className="hidden lg:flex items-center gap-1.5" title={projectPath || 'Not saved to a project file yet'}>
                <input
                  value={projectName}
                  onChange={(e) => setProjectName(e.target.value)}
                  aria-label="Project name"
                  className="w-[150px] bg-transparent border border-transparent hover:border-white/[0.12] focus:border-white/[0.25] rounded-md px-2 py-1.5 text-xs font-medium text-[#ECECEF] outline-none"
                />
                <span
                  className={`w-1.5 h-1.5 rounded-full ${projectDirty ? 'bg-[#E5A03B]' : 'bg-[#30A46C]'}`}
                  title={projectDirty ? 'Unsaved changes' : 'Saved'}
                />
              </div>
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setProjectMenuOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-xs font-medium bg-[#1B1B1E] hover:bg-[#29292E] border border-white/[0.1] text-[#F4F4F5] transition-colors whitespace-nowrap"
                >
                  <FolderOpen className="w-3.5 h-3.5" /> Project <ChevronDown className="w-3 h-3" />
                </button>
                {projectMenuOpen && (
                  <>
                    <div className="fixed inset-0 z-40" onClick={() => setProjectMenuOpen(false)} />
                    <div className="absolute right-0 top-full mt-1.5 z-50 w-[260px] rounded-lg bg-[#18181B] border border-white/[0.14] shadow-2xl p-1.5 text-xs">
                      <button type="button" onClick={() => void handleSaveProject()} className="w-full text-left px-2.5 py-2 rounded-md hover:bg-white/[0.06] text-[#ECECEF]">
                        Save project <span className="float-right font-mono text-[#71717A]">Ctrl+S</span>
                      </button>
                      <button type="button" onClick={() => void handleSaveProjectAs()} className="w-full text-left px-2.5 py-2 rounded-md hover:bg-white/[0.06] text-[#ECECEF]">
                        Save as…
                      </button>
                      <button type="button" onClick={() => void handleOpenProject()} className="w-full text-left px-2.5 py-2 rounded-md hover:bg-white/[0.06] text-[#ECECEF]">
                        Open project… <span className="float-right font-mono text-[#71717A]">Ctrl+O</span>
                      </button>
                      <div className="border-t border-white/[0.08] my-1.5" />
                      <button
                        type="button"
                        onClick={() => {
                          setProjectMenuOpen(false);
                          audioImportTargetRef.current = 'track';
                          audioImportInputRef.current?.click();
                        }}
                        className="w-full text-left px-2.5 py-2 rounded-md hover:bg-white/[0.06] text-[#ECECEF]"
                      >
                        <Upload className="w-3.5 h-3.5 inline mr-1.5" /> Import audio as track
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setProjectMenuOpen(false);
                          audioImportTargetRef.current = 'stem';
                          audioImportInputRef.current?.click();
                        }}
                        className="w-full text-left px-2.5 py-2 rounded-md hover:bg-white/[0.06] text-[#ECECEF]"
                      >
                        <Upload className="w-3.5 h-3.5 inline mr-1.5" /> Import audio as stem lane
                      </button>
                      {recentProjects.length > 0 && (
                        <>
                          <div className="border-t border-white/[0.08] my-1.5" />
                          <div className="px-2.5 py-1 text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
                            Recent
                          </div>
                          {recentProjects.slice(0, 6).map((r) => (
                            <button
                              key={r.path}
                              type="button"
                              title={r.path}
                              onClick={() => void handleOpenRecent(r)}
                              className="w-full text-left px-2.5 py-1.5 rounded-md hover:bg-white/[0.06] text-[#ECECEF] truncate"
                            >
                              {r.name}
                              <span className="block text-[10px] font-mono text-[#71717A] truncate">{r.path}</span>
                            </button>
                          ))}
                        </>
                      )}
                      <div className="border-t border-white/[0.08] my-1.5" />
                      <div className="px-2.5 py-1 text-[10px] text-[#71717A]">
                        {projectPath
                          ? projectPath
                          : 'First save goes to <install>/projects'}
                      </div>
                    </div>
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={() => void handleSaveProject()}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md text-xs font-medium bg-[#1B1B1E] hover:bg-[#29292E] border border-white/[0.1] text-[#F4F4F5] transition-colors whitespace-nowrap"
              >
                <Save className="w-3.5 h-3.5 text-[#F4F4F5]" />
                Save{projectDirty ? ' •' : ''}
              </button>
              <input
                ref={projectFileInputRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (!f) return;
                  void f.text().then((raw) => openProjectFromText(raw, null));
                }}
              />
              <input
                ref={audioImportInputRef}
                type="file"
                multiple
                accept={AUDIO_ACCEPT}
                className="hidden"
                onChange={(e) => {
                  const files = Array.from(e.target.files || []);
                  e.target.value = '';
                  void handleImportFiles(files, audioImportTargetRef.current);
                }}
              />
            </div>
          </header>

          {/* Scrollable Active View */}
          <main className="flex-1 min-h-0 overflow-y-auto bg-[#0A0A0B]">
            {engineStatus.phase !== 'ready' && engineStatus.phase !== 'unavailable' && (
              <div className={`mx-3 mt-3 rounded-xl border px-4 py-3 text-sm flex flex-wrap items-center gap-3 ${
                engineBusy(engineStatus.phase)
                  ? 'border-[#E5A03B]/40 bg-[#E5A03B]/10 text-[#F5D9A8]'
                  : 'border-[#E5484D]/40 bg-[#E5484D]/10 text-[#FFC9CB]'
              }`}>
                <span className={`w-2 h-2 rounded-full shrink-0 ${engineBusy(engineStatus.phase) ? 'bg-[#E5A03B] animate-pulse' : 'bg-[#E5484D]'}`} />
                <span className="font-semibold">{engineStatus.message}</span>
                {engineStatus.detail && <span className="text-[13px] opacity-90">{engineStatus.detail}</span>}
                <span className="ml-auto flex gap-2">
                  {engineStatus.phase === 'needs_prepare' && (
                    <button type="button" onClick={() => setRoute('setup')} className="px-3 py-1.5 rounded-md bg-white text-black text-xs font-semibold">
                      Prepare
                    </button>
                  )}
                  {(engineStatus.phase === 'error' || engineStatus.phase === 'needs_prepare') && (
                    <button type="button" onClick={() => { autoStartKeyRef.current = ''; void ensureEngine(); }} className="px-3 py-1.5 rounded-md bg-white/[0.12] hover:bg-white/[0.2] text-xs font-semibold">
                      Retry
                    </button>
                  )}
                </span>
              </div>
            )}
            {rvcSuspended && (
              <div className="mx-3 mt-3 rounded-xl border border-amber-400/40 bg-amber-400/10 px-4 py-3 text-sm text-amber-200">
                Music Studio is suspended — PeDitX RVC Studio owns the GPU in isolation.
                Exit RVC (Studio → My Voice) to resume music.
              </div>
            )}
            {(activeJob || finishedJob) && (
              <GenerationPanel
                job={(activeJob || finishedJob) as ActiveJob}
                onCancel={activeJob ? handleCancelActiveJob : undefined}
                onDismiss={() => { setFinishedJob(null); setHighlightStemIds([]); }}
                onPlayResult={() => {
                  const done = finishedJob;
                  const target = done?.resultTrackId
                    ? tracks.find((t) => t.id === done.resultTrackId) || activeTrack
                    : activeTrack;
                  setRoute('studio');
                  audioEngine.play(target, 0);
                  setIsPlaying(true);
                }}
              />
            )}
            {(route === 'create' || route === 'studio') && (
              <ProfilePicker profiles={trainingProfiles} selected={selectedProfiles}
                onSelectedChange={setSelectedProfiles} onOpenProfiles={() => setRoute('training')} />
            )}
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
                waveformStatus={waveformStatus[activeTrack.id]}
                onRetryWaveform={() => setWaveformRetry((v) => v + 1)}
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
                onCancelJob={handleCancelActiveJob}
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
                chordProgression={chordProgression}
                onChordProgressionChange={setChordProgression}
                autoPoster={autoPoster}
                onAutoPosterChange={setAutoPoster}
              />
            )}

            {route === 'studio' && (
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
                masterAutomation={masterAutomationByTrack[activeTrack.id]}
                onMasterAutomationChange={(envelope) =>
                  setMasterAutomationByTrack((prev) => {
                    const next = { ...prev };
                    if (envelope?.points.length) next[activeTrack.id] = envelope;
                    else delete next[activeTrack.id];
                    return next;
                  })
                }
                chordProgression={chordByTrack[activeTrack.id]}
                chordGuidance={progressionToPrompt(
                  chordByTrack[activeTrack.id] || chordProgression,
                  { keyScale: activeTrack.keyScale, bpm: activeTrack.bpm }
                )}
                onChordProgressionChange={(progression) =>
                  setChordByTrack((prev) => {
                    const next = { ...prev };
                    if (progression) next[activeTrack.id] = progression;
                    else delete next[activeTrack.id];
                    return next;
                  })
                }
                onImportStemFile={(f) => handleImportAudioFile(f, true)}
                onImportTrackFile={(f) => void handleImportTrackForStems(f)}
                baseDownloaded={Boolean(models.find((m) => m.id === 'acestep-v15-base')?.downloaded)}
                jobRunning={Boolean(activeJob)}
                onCancelJob={handleCancelActiveJob}
                highlightStemIds={highlightStemIds}
                dockTab={studioDockTab}
                onDockTabChange={setStudioDockTab}
                loop={repeat}
                onToggleLoop={() => setRepeat((v) => !v)}
                vocalPanel={(
<VocalStudioView
                track={activeTrack}
                tracks={tracks}
                onSelectTrack={(t) => { setActiveTrackId(t.id); setCurrentTime(0); }}
                songMap={activeTrack.songMap}
                onSongMapChange={handleSongMapChange}
                onUpdateStems={handleUpdateStems}
                fxBus={fxBusByTrack[activeTrack.id] || defaultFxBusSettings()}
                onFxBusChange={(settings) => setFxBusByTrack((prev) => ({ ...prev, [activeTrack.id]: settings }))}
                master={masterByTrack[activeTrack.id] || defaultMasterSettings()}
                onMasterChange={(settings) => setMasterByTrack((prev) => ({ ...prev, [activeTrack.id]: settings }))}
                onImportVocalFile={(f) => handleImportAudioFile(f, true)}
                onGenerateVocal={handleGenerateVocal}
                jobRunning={Boolean(activeJob)}
                onCancelJob={handleCancelActiveJob}
                onExportMix={() => void handleExportMix(true)}
                onNavigate={(route) => setRoute(route)}
                onNotify={notify}
                apiStatus={apiConfig.status}
              />
                )}
                posterPanel={(
                  <PosterPanel
                    track={activeTrack}
                    vramGb={vramGb}
                    musicJobRunning={Boolean(activeJob) || trainingRunning}
                    onPosterRunningChange={setPosterRunning}
                    autoPoster={autoPoster}
                    onAutoPosterChange={setAutoPoster}
                    onSetCover={(dataUrl) =>
                      setTracks((prev) =>
                        prev.map((t) => (t.id === activeTrack.id ? { ...t, coverUrl: dataUrl } : t))
                      )
                    }
                    onNotify={notify}
                  />
                )}
                rvcPanel={(
                  <RvcPanel
                    track={activeTrack}
                    vramGb={vramGb}
                    jobRunning={Boolean(activeJob) || posterRunning || trainingRunning}
                    onCancelMusicJob={handleCancelActiveJob}
                    savedDir={rvcInstallDir}
                    onSavedDir={setRvcInstallDir}
                    onSuspendChange={setRvcSuspended}
                    songMap={activeTrack.songMap}
                    onSongMapChange={handleSongMapChange}
                    fxBus={fxBusByTrack[activeTrack.id] || defaultFxBusSettings()}
                    master={masterByTrack[activeTrack.id] || defaultMasterSettings()}
                    onApplyStems={(stems, fxBus, master) => {
                      handleUpdateStems(stems);
                      if (fxBus) setFxBusByTrack((prev) => ({ ...prev, [activeTrack.id]: fxBus }));
                      if (master) setMasterByTrack((prev) => ({ ...prev, [activeTrack.id]: master }));
                    }}
                    onExportComplete={() => void handleExportMix(true)}
                    styleProfileNames={selectedProfiles.map((x) => x.name)}
                    styleMakeup={(() => {
                      const sel = selectedProfiles
                        .map((x) => trainingProfiles.find((tp) => tp.id === x.id))
                        .find((tp) => tp && (tp.makeup || tp.styleDna));
                      return sel ? (sel.makeup || (sel.styleDna ? makeupFromDna(sel.styleDna, sel.name) : null)) : null;
                    })()}
                    nimEndpoint={nimEndpoint}
                    onNimEndpoint={setNimEndpoint}
                    onNotify={notify}
                  />
                )}
                onProfileCommand={(query) => {
                  const match = matchProfileInText(query, trainingProfiles);
                  if (!match) {
                    const names = trainingProfiles.map((p) => p.name).join(', ') || 'none yet';
                    return `Which profile? Yours: ${names}. Train/manage them in Training → Profiles.`;
                  }
                  const profile = trainingProfiles.find((p) => p.id === match.id);
                  if (!profile?.trained || !profile.adapterPath) return `"${match.name}" exists but is not trained yet. Open Training → Profiles and train it first.`;
                  setSelectedProfiles((prev) => prev.some((x) => x.id === profile.id) ? prev
                    : [...prev, { id: profile.id, name: profile.name, trigger: profile.trigger, adapterPath: profile.adapterPath, strength: 0.8, guidance: profile.styleDna ? dnaGuidancePrompt(profile.styleDna, profile.name) : undefined }]);
                  return `Profile "${profile.name}" is on (strength 0.8, trigger "${profile.trigger}"). Generate now and it will shape the result; adjust strength in the profile bar above.`;
                }}
                onNavigate={(route) => setRoute(route)}
                onSwitchToBase={() => {
                  const base = models.find((m) => m.id === 'acestep-v15-base');
                  if (base) handleLoadModel(base);
                  else setRoute('models');
                }}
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
              <div className="overflow-y-auto">
                <ProfilesView
                  apiConfig={apiConfig}
                  vramGb={vramGb}
                  gpuBusy={Boolean(activeJob) || posterRunning}
                  onTrainingRunningChange={(running) => { setTrainingRunning(running); if (!running) void refreshProfiles(); }}
                  selected={selectedProfiles}
                  onSelectedChange={setSelectedProfiles}
                  onNotify={notify}
                />
                <details className="px-4 pb-6">
                  <summary className="text-xs text-[#94949D] cursor-pointer">Advanced raw dataset / LoRA / LoKr console</summary>
                  <TrainingView
                    apiConfig={apiConfig}
                    onTestApiConnection={handleTestApiConnection}
                    onNotify={notify}
                  />
                </details>
              </div>
            )}

            {route === 'setup' && (
              <SetupView
                apiConfig={apiConfig}
                activeModelId={activeModelId}
                activeLmId={activeLmId}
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
                onImportAudio={() => {
                  audioImportTargetRef.current = 'track';
                  audioImportInputRef.current?.click();
                }}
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
              {tracks.length
                ? `${activeTrack.genre} · ${activeTrack.bpm} BPM · ${activeTrack.keyScale}`
                : 'Create or import a track to get started'}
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
            onClick={handleStop}
            aria-label="Stop"
            title="Stop (Ctrl+.)"
            className="p-1.5 rounded-md text-[#A1A1AA] hover:text-white"
          >
            <Square className="w-4 h-4 fill-current" />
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

      {/* Drag & drop import overlay */}
      {dragActive && (
        <div className="fixed inset-0 z-[60] bg-black/70 flex items-center justify-center pointer-events-none">
          <div className="rounded-xl border-2 border-dashed border-[#67CE9A]/60 bg-[#141416] px-10 py-8 text-center">
            <Upload className="w-8 h-8 mx-auto text-[#67CE9A]" />
            <div className="mt-2 text-sm font-medium text-white">Drop audio to import</div>
            <div className="text-[11px] font-mono text-[#71717A] mt-1">wav · mp3 · flac · ogg · m4a</div>
          </div>
        </div>
      )}

      {/* Import target choice */}
      {importChoice && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={() => setImportChoice(null)}>
          <div className="w-full max-w-md rounded-lg bg-[#18181B] border border-white/[0.14] p-5 space-y-4 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-display text-base font-semibold text-white">
              Import {importChoice.length} audio file(s)
            </h3>
            <p className="text-[12px] text-[#A1A1AA] truncate">
              {importChoice.map((f) => f.name).join(', ')}
            </p>
            <p className="text-[11.5px] text-[#71717A]">
              Files are copied into the install imports folder so the project keeps playing.
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => setImportChoice(null)} className="px-4 py-2 rounded-md text-xs bg-[#222226] border border-white/[0.1] text-[#ECECEF]">
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const files = importChoice;
                  setImportChoice(null);
                  void handleImportFiles(files, 'stem');
                }}
                className="px-4 py-2 rounded-md text-xs bg-[#222226] border border-white/[0.14] text-[#ECECEF]"
              >
                As stem lane on “{activeTrack.title}”
              </button>
              <button
                type="button"
                onClick={() => {
                  const files = importChoice;
                  setImportChoice(null);
                  void handleImportFiles(files, 'track');
                }}
                className="px-4 py-2 rounded-md text-xs font-medium bg-[#F4F4F5] text-[#0A0A0B] hover:bg-white"
              >
                As new track(s)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Crash recovery offer */}
      {recoveryOffer && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-lg bg-[#18181B] border border-[#E5A03B]/40 p-5 space-y-4 shadow-2xl">
            <h3 className="font-display text-base font-semibold text-white">
              Recover unsaved work?
            </h3>
            <p className="text-[12.5px] text-[#D4D4D8]">
              The app did not exit cleanly last time. An autosave from{' '}
              {new Date(recoveryOffer.modifiedMs).toLocaleString()} is newer than your last
              manual save.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setRecoveryOffer(null);
                  void clearAutosaves().catch(() => undefined);
                }}
                className="px-4 py-2 rounded-md text-xs bg-[#222226] border border-white/[0.1] text-[#ECECEF]"
              >
                Discard autosave
              </button>
              <button
                type="button"
                onClick={() => {
                  const offer = recoveryOffer;
                  setRecoveryOffer(null);
                  void (async () => {
                    try {
                      const raw = await readProjectFile(offer.path);
                      if (!raw) throw new Error('Autosave could not be read.');
                      if (openProjectFromText(raw, projectPath)) {
                        savedHashRef.current = 'recovered-unsaved';
                        setProjectDirty(true);
                        notify('Autosave restored — save the project to keep it.');
                      }
                    } catch (err) {
                      notify(`Recovery failed: ${err instanceof Error ? err.message : String(err)}`);
                    }
                  })();
                }}
                className="px-4 py-2 rounded-md text-xs font-medium bg-[#F4F4F5] text-[#0A0A0B] hover:bg-white"
              >
                Restore autosave
              </button>
            </div>
          </div>
        </div>
      )}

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
