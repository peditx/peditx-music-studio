export type ViewRoute = 'create' | 'stems' | 'lyrics' | 'models' | 'library' | 'likes' | 'training' | 'setup';

export type AceTaskType =
  | 'text2music'
  | 'cover'
  | 'repaint'
  | 'extract'
  | 'lego'
  | 'complete';

export type AceTrackClass =
  | 'vocals'
  | 'backing vocals'
  | 'drums'
  | 'bass'
  | 'guitar'
  | 'keyboard'
  | 'percussion'
  | 'strings'
  | 'synth'
  | 'brass'
  | 'woodwinds'
  | 'fx';

export type InferMethod = 'ode' | 'sde';

export type CreationMode = 'simple' | 'custom';

export type AudioOutputFormat = 'wav' | 'mp3' | 'flac' | 'opus' | 'aac';

export type LmBackend = 'vllm' | 'pt' | 'mlx';

export interface StemClip {
  id: string;
  label: string;
  startBar: number;
  endBar: number;
  waveform: number[];
}

export interface StemTrack {
  id: string;
  name: string;
  instrument: string;
  trackClass: AceTrackClass;
  color: string;
  volume: number; // 0..1
  pan: number; // -1..1
  muted: boolean;
  solo: boolean;
  clips: StemClip[];
  automationPoints?: { bar: number; value: number }[];
  customAudioUrl?: string;
}

export interface SynthEffects {
  cutoff: number; // 120..12000 Hz
  resonance: number; // 0.5..14 Q
  attack: number; // 0..1
  decay: number; // 0..1
  sustain: number; // 0..1
  release: number; // 0..1
  reverb: number; // 0..1
  delay: number; // 0..1
  chorus: number; // 0..1
  masterGain: number; // 0..1.2
}

export interface GenerationParams {
  creationMode: CreationMode;
  simpleDescription: string;
  taskType: AceTaskType;
  prompt: string;
  lyrics: string;
  genres: string[];
  moods: string[];
  themes: string[];
  bpm: number;
  keyScale: string;
  timeSignature: '4/4' | '3/4' | '6/8';
  duration: number; // seconds
  instrumental: boolean;
  language: string;
  batchSize: number;
  inferenceSteps: number;
  guidanceScale: number;
  shift: number;
  inferMethod: InferMethod;
  adg: boolean;
  cfgIntervalStart: number;
  cfgIntervalEnd: number;
  thinking: boolean;
  lmTemperature: number;
  lmTopK: number;
  lmTopP: number;
  lmCfgScale: number;
  audioFormat: AudioOutputFormat;
  seed: number;
  useRandomSeed: boolean;
  targetTrackClass: AceTrackClass;
  audioCoverStrength: number;
  repaintStart: number;
  repaintEnd: number;
  sourceAudioName?: string;
  sourceAudioUrl?: string;
  sourceAudioFile?: File;
  referenceAudioName?: string;
  referenceAudioUrl?: string;
  referenceAudioFile?: File;
}

export interface StudioTrack {
  id: string;
  title: string;
  variationLabel?: string;
  parentId?: string;
  genre: string;
  mood: string;
  themes: string[];
  bpm: number;
  keyScale: string;
  timeSignature: '4/4' | '3/4' | '6/8';
  duration: number; // seconds
  language: string;
  instrumental: boolean;
  coverUrl: string;
  prompt: string;
  lyrics: string;
  waveform: number[];
  stems: StemTrack[];
  liked: boolean;
  createdAt: string;
  modelId: string;
  lmModelId: string;
  taskType: AceTaskType;
  inferenceSteps: number;
  seed: number;
  source: 'preview' | 'api' | 'imported';
  audioUrl?: string;
  notes?: string;
}

export type ModelCategory = 'dit' | 'dit-xl' | 'lm' | 'core';

export interface AceModelSpec {
  id: string;
  name: string;
  category: ModelCategory;
  familyLabel: string;
  sizeGb: number;
  vramMinGb: number;
  vramRecommendedGb: number;
  stepsDefault: number;
  supportsTasks: AceTaskType[];
  description: string;
  gradient: string;
  topPick?: boolean;
  downloaded: boolean;
  loaded: boolean;
  license: string;
  architecture: string;
}

export interface LoraAdapter {
  id: string;
  name: string;
  path: string;
  baseModel: string;
  scale: number;
  enabled: boolean;
  description: string;
}

export interface ApiConnectionConfig {
  baseUrl: string;
  apiKey: string;
  enabled: boolean;
  lastCheckedAt?: string;
  status: 'disconnected' | 'checking' | 'connected' | 'error';
  lastMessage?: string;
  remoteModels: string[];
}

export interface ActiveJob {
  id: string;
  title: string;
  taskType: AceTaskType;
  status: 'queued' | 'planning' | 'generating' | 'completed' | 'failed';
  progress: number;
  message: string;
  startedAt: number;
  remoteTaskId?: string;
}
