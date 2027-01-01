export type TrackType = 'spoken' | 'music';

export type ViewKey =
  | 'overview'
  | 'sources'
  | 'record'
  | 'dataset'
  | 'training'
  | 'export';

export type LanguageMode = 'en' | 'fa';

export type SourcePlatform =
  | 'youtube'
  | 'podcast'
  | 'soundcloud'
  | 'spotify'
  | 'direct_audio'
  | 'web_article';

export type SourceStatus =
  | 'queued'
  | 'processing'
  | 'ready'
  | 'verified'
  | 'error';

export type SampleOrigin =
  | 'recorded'
  | 'uploaded'
  | 'video_extracted'
  | 'linked'
  | 'text';
export type DatasetSplit = 'train' | 'val' | 'test';
export type SampleStatus = 'verified' | 'review' | 'excluded';
export type TrainingStatus = 'idle' | 'running' | 'paused' | 'completed';

export type TrainingStageKey =
  | 'collection'
  | 'preprocessing'
  | 'training'
  | 'validation'
  | 'export';

export interface SourceLink {
  id: string;
  url: string;
  title: string;
  platform: SourcePlatform;
  status: SourceStatus;
  clipStart: string;
  clipEnd: string;
  durationSec: number;
  targetLabel: string;
  notes: string;
  addedAt: string;
  convertedSampleId?: string;
}

export interface SpokenMeta {
  transcript: string;
  formalEquivalent: string;
  dialect: string;
  speaker: string;
  register: 'casual' | 'slang' | 'conversational' | 'formal';
  emotion: 'neutral' | 'warm' | 'energetic' | 'calm' | 'emphatic';
  languageCode: string;
  voiceIsolated?: boolean;
  noiseReductionPct?: number;
  musicSuppressionPct?: number;
  speakersDetected?: number;
}

export interface StyleMatch {
  label: string;
  confidence: number;
}

export interface MusicMeta {
  genre: string;
  subgenre: string;
  bpm: number;
  musicalKey: string;
  mood: string;
  energy: number; // 1-100
  instruments: string[];
  arrangementNotes: string;
  vocalPresence: 'instrumental' | 'vocal_lead' | 'backing_vocals' | 'mixed';
  styleMatches?: StyleMatch[];
  stemsIsolated?: string[];
}

export interface DatasetSample {
  id: string;
  title: string;
  origin: SampleOrigin;
  durationSec: number;
  sampleRate: number;
  channels: 1 | 2;
  fileSizeBytes: number;
  trimStartSec: number;
  trimEndSec: number;
  split: DatasetSplit;
  quality: 1 | 2 | 3 | 4 | 5;
  status: SampleStatus;
  tags: string[];
  createdAt: string;
  audioBlobKey?: string;
  blob?: Blob; // real file handed to the profile dataset on save
  sourceUrl?: string;
  waveformPeaks: number[];
  evalScore?: number; // 1-5 human evaluation
  evalNotes?: string;
  spokenMeta?: SpokenMeta;
  musicMeta?: MusicMeta;
}

export interface SpokenHyperparams {
  baseModel: string;
  learningRate: number;
  batchSize: number;
  epochs: number;
  trainRatio: number;
  valRatio: number;
  testRatio: number;
  noiseAugmentation: number; // %
  prosodyWeight: number; // 0.1 - 2.0
  colloquialFocus: number; // 0 - 100
  languageTarget: string;
}

export interface MusicHyperparams {
  baseModel: string;
  learningRate: number;
  batchSize: number;
  epochs: number;
  trainRatio: number;
  valRatio: number;
  testRatio: number;
  segmentWindowSec: number;
  stemIsolationWeight: number; // 0.1 - 2.0
  spectralBalance: number; // 0 - 100
  tempoConditioning: boolean;
  keyConditioning: boolean;
}

export interface TrainingPoint {
  epoch: number;
  trainLoss: number;
  valLoss: number;
  accuracy: number; // 0 - 100
  learningRate: number;
}

export interface Checkpoint {
  id: string;
  label: string;
  epoch: number;
  progressPct: number;
  trainLoss: number;
  valLoss: number;
  accuracy: number;
  createdAt: string;
  isActive: boolean;
  note: string;
}

export interface TrainingState {
  status: TrainingStatus;
  progressPct: number; // 0 - 100
  currentEpoch: number;
  totalEpochs: number;
  elapsedSec: number;
  etaSec: number;
  stage: TrainingStageKey;
  trainLoss: number;
  valLoss: number;
  accuracy: number;
  bestAccuracy: number;
  speedMultiplier: 1 | 3 | 10;
  lastUpdatedAt: string;
  history: TrainingPoint[];
  checkpoints: Checkpoint[];
  logMessages: { id: string; timestamp: string; text: string }[];
}

export interface Project {
  id: string;
  track: TrackType;
  name: string;
  description: string;
  targetLabel: string;
  createdAt: string;
  updatedAt: string;
  sources: SourceLink[];
  samples: DatasetSample[];
  spokenParams?: SpokenHyperparams;
  musicParams?: MusicHyperparams;
  training: TrainingState;
}

export interface StudioWorkspaceState {
  activeTrack: TrackType;
  activeView: ViewKey;
  activeProjectIdByTrack: Record<TrackType, string>;
  language: LanguageMode;
  projects: Project[];
}
