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
  INITIAL_LORAS,
  INITIAL_TRACKS,
  SIMPLE_MODE_SAMPLES,
  TRACK_CLASSES,
  createDefaultStems,
  formatTime,
  generateWaveform,
} from './data/aceCatalog';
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
import { aceRequest, openProjectFile, saveProjectFile } from './lib/tauriBridge';
import type {
  AceModelSpec,
  AceTrackClass,
  ActiveJob,
  ApiConnectionConfig,
  GenerationParams,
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
}

function loadSavedState(): SavedState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as SavedState;
  } catch {
    return {};
  }
}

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
    saved.tracks?.length ? saved.tracks : INITIAL_TRACKS
  );
  const [activeTrackId, setActiveTrackId] = useState<string>(
    (saved.tracks?.[0] || INITIAL_TRACKS[0]).id
  );

  const [models, setModels] = useState<AceModelSpec[]>(
    saved.models?.length ? saved.models : ACE_MODELS
  );
  const [activeModelId, setActiveModelId] = useState<string>(
    saved.activeModelId || 'acestep-v15-turbo'
  );
  const [activeLmId, setActiveLmId] = useState<string>(
    saved.activeLmId || 'acestep-5Hz-lm-1.7B'
  );
  const [loras, setLoras] = useState<LoraAdapter[]>(
    saved.loras?.length ? saved.loras : INITIAL_LORAS
  );
  const [vramGb, setVramGb] = useState<number>(saved.vramGb || 16);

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

  const activeTrack = useMemo(
    () => tracks.find((t) => t.id === activeTrackId) || tracks[0],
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

  // Persist user data locally
  useEffect(() => {
    try {
      const payload: SavedState = {
        tracks,
        models,
        loras,
        activeModelId,
        activeLmId,
        vramGb,
        apiBaseUrl: apiConfig.baseUrl,
        apiEnabled: apiConfig.enabled,
      };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore quota exceeded
    }
  }, [tracks, models, loras, activeModelId, activeLmId, vramGb, apiConfig.baseUrl, apiConfig.enabled]);

  // Wire Web Audio engine listener
  useEffect(() => {
    audioEngine.setTimeListener((t, ended) => {
      setCurrentTime(t);
      if (ended && !repeat) {
        setIsPlaying(false);
      }
    });
    return () => {
      audioEngine.pause();
    };
  }, [repeat]);

  useEffect(() => {
    audioEngine.setRepeat(repeat);
  }, [repeat]);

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

  const handleDownloadWav = useCallback(
    async (track: StudioTrack) => {
      if (track.audioUrl) {
        const a = document.createElement('a');
        a.href = track.audioUrl;
        a.download = `${track.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.wav`;
        a.click();
        notify('Started audio download.');
        return;
      }
      notify('Rendering stereo WAV mixdown...');
      try {
        const blob = await audioEngine.exportWav(track, Math.min(18, track.duration));
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${track.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.wav`;
        a.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 4000);
        notify(`Exported ${track.title}.wav`);
      } catch {
        notify('Could not render WAV export in this browser.');
      }
    },
    [notify]
  );

  const handleImportAudioFile = useCallback(
    (file: File, addAsStem = false) => {
      const url = URL.createObjectURL(file);
      const cleanName = file.name.replace(/\.[^.]+$/, '');
      if (addAsStem) {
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
              endBar: 33,
              waveform: generateWaveform(file.size % 997, 80, 0.85),
            },
          ],
        };
        handleUpdateStems([...activeTrack.stems, newStem]);
        notify(`Imported "${cleanName}" as a stem track.`);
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

  const handleTestApiConnection = useCallback(async () => {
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
        const payload = buildReleaseTaskPayload(params, activeModel.id);
        const { taskId } = await submitAceReleaseTask(apiConfig, payload, {
          srcAudio: params.sourceAudioFile,
          refAudio: params.referenceAudioFile,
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

            const generated: StudioTrack[] = (parsed.length ? parsed : [{}]).map((entry, idx) => {
              const rawPath = entry.file || entry.path || entry.audio_path || '';
              const seed = Math.floor(Math.random() * 900000) + 1000;
              return {
                id: `api-${Date.now()}-${idx}`,
                title: baseTitle,
                variationLabel: parsed.length > 1 ? `V${idx + 1}` : undefined,
                genre: params.genres[0] || 'Pop',
                mood: params.moods[0] || 'Uplifting',
                themes: params.themes,
                bpm: params.bpm,
                keyScale: params.keyScale,
                timeSignature: params.timeSignature,
                duration: params.duration,
                language: params.language,
                instrumental: params.instrumental,
                coverUrl: COVER_IMAGES[idx % COVER_IMAGES.length],
                prompt: payload.prompt,
                lyrics: payload.lyrics,
                waveform: generateWaveform(seed % 997, 148, 0.9),
                stems: createDefaultStems(seed % 997, params.instrumental),
                liked: false,
                createdAt: new Date().toISOString(),
                modelId: activeModel.id,
                lmModelId: activeLmModel.id,
                taskType: params.taskType,
                inferenceSteps: params.inferenceSteps,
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
  }, [songTitle, params, apiConfig, activeModel.id, activeLmModel.id, notify]);

  const handleTriggerStemTask = useCallback(
    (task: 'extract' | 'lego' | 'repaint' | 'complete', trackClass: AceTrackClass) => {
      const meta = TRACK_CLASSES.find((c) => c.id === trackClass);
      setParams((prev) => ({
        ...prev,
        taskType: task,
        targetTrackClass: trackClass,
        sourceAudioName: `${activeTrack.title}.wav`,
      }));
      if (apiConfig.enabled && apiConfig.status === 'connected') {
        notify(`Queued ACE-Step ${task} task for ${meta?.label || trackClass}.`);
        setRoute('create');
      } else {
        notify(
          `Prepared ${task} task for ${meta?.label || trackClass}. Connect your GPU API in Models to run live separation/overdubbing.`
        );
      }
    },
    [activeTrack.title, apiConfig, notify]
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
        if (prev.length <= 1) return prev;
        const next = prev.filter((t) => t.id !== id);
        if (id === activeTrackId) {
          setActiveTrackId(next[0].id);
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
                onExportMix={() => handleDownloadWav(activeTrack)}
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
