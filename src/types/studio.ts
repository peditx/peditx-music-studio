/** 'vocal'/'stems' are legacy routes kept for migration into the unified Studio. */
export type ViewRoute = 'create' | 'studio' | 'vocal' | 'stems' | 'lyrics' | 'models' | 'library' | 'likes' | 'training' | 'setup';
export type StudioDockTab = 'chat' | 'vocal' | 'mix' | 'poster' | 'rvc' | 'midi';

/** MIDI lane data: notes are the source of truth, audio is a render. */
export type MidiInstrumentId = 'piano' | 'strings' | 'bass' | 'synth' | 'drums' | 'santur';
export type AudioToMidiMode = 'vocal' | 'melodic' | 'bass' | 'drums' | 'polyphonic';
export interface MidiNote {
  id: string;
  /** MIDI note number 0..127 (drums: GM percussion map). */
  pitch: number;
  startSec: number;
  durationSec: number;
  /** 1..127 */
  velocity: number;
  channel?: number;
  /** Detection confidence 0..1 when transcribed from audio. */
  confidence?: number;
}
export interface MidiLaneData {
  notes: MidiNote[];
  instrument: MidiInstrumentId;
  /** How these notes got here. */
  source: 'audio-to-midi' | 'imported' | 'controller' | 'manual';
  sourceStemId?: string;
  mode?: AudioToMidiMode;
  /** Mean detection confidence 0..1 (transcription honesty). */
  confidence?: number;
  /** Guide summary fed to Lego/generation (key/chords/melody). */
  guideText?: string;
}

export type AceTaskType =
  | 'text2music'
  | 'cover'
  | 'repaint'
  | 'extract'
  | 'lego'
  | 'complete';

export type AceTrackClass =
  | 'vocals'
  | 'backing_vocals'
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
  /**
   * Non-destructive edit segment. Absent fields mean the legacy whole-file
   * clip (source 0..track duration at timeline 0, unity gain, no pitch).
   * The original audio file is never modified; playback/export render
   * these segments.
   */
  sourceStartSec?: number;
  sourceEndSec?: number;
  timelineStartSec?: number;
  /** Clip gain multiplier (1 = unity), on top of stem volume. */
  gain?: number;
  fadeInSec?: number;
  fadeOutSec?: number;
  pitchSemitones?: number;
  pitchCents?: number;
  /** Duration multiplier: >1 longer/slower, <1 shorter/faster. */
  timeStretch?: number;
  reverse?: boolean;
  muted?: boolean;
}

/**
 * Breakpoint automation (Phase 3). An envelope is a sorted list of
 * (timeSec, value) points with linear interpolation between them; before
 * the first point and after the last the value holds. `bypass` keeps the
 * points but renders the static lane value instead. Empty/absent points
 * mean the parameter is not automated.
 * Value ranges: gain/masterGain 0..1.5 (multiplier, 1 = unity),
 * pan -1..1 (absolute), reverbSend/delaySend 0..1 (absolute send amount,
 * replacing the static send while the envelope is active).
 */
export type AutomationParam = 'gain' | 'pan' | 'reverbSend' | 'delaySend' | 'sidechainAmount';

export interface AutomationPoint {
  id: string;
  timeSec: number;
  value: number;
  /** Segment curve from this point to the next. Default linear. */
  curve?: 'linear' | 'smooth' | 'step' | 'exp';
}

/** Sidechain ducking/compression: source lane drives this lane's gain. */
export interface SidechainSettings {
  enabled: boolean;
  sourceStemId: string;
  thresholdDb: number;
  ratio: number;
  attackMs: number;
  releaseMs: number;
  /** 0..1 depth scale on computed gain reduction. */
  amount: number;
  /** Detector band: full, low (kick), vocal presence, high. */
  detectorBand: 'full' | 'low' | 'vocal' | 'high';
  /** Duck only below this Hz (0 = full-band). */
  targetBelowHz: number;
  presetName?: string;
}

export interface AutomationEnvelope {
  bypass?: boolean;
  points: AutomationPoint[];
}

export type StemAutomation = Partial<Record<AutomationParam, AutomationEnvelope>>;

/** Chord track (Phase 3): one chord per bar, model guidance only. */
export type ChordQuality =
  | 'maj'
  | 'min'
  | '7'
  | 'maj7'
  | 'min7'
  | 'dim'
  | 'dim7'
  | 'aug'
  | 'sus2'
  | 'sus4'
  | '6'
  | 'min6'
  | '9'
  | 'add9'
  | 'm7b5'
  | '5';

export interface ChordBar {
  /** 1-based bar number. */
  bar: number;
  /** Root note name, e.g. 'C', 'F#', 'Eb'. */
  root: string;
  quality: ChordQuality;
}

export interface ChordProgression {
  enabled: boolean;
  bars: ChordBar[];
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
  /** Breakpoint envelopes per parameter (Phase 3), rendered live + export. */
  automation?: StemAutomation;
  /** Real stem audio (backend URL, local-file:<path>, or blob:). Absent = lane only. */
  customAudioUrl?: string;
  /** Absolute path when this stem was imported into <install>/imports. */
  localAudioPath?: string;
  /** How this stem was made (Stem Chat / stem task), for takes and honesty. */
  originTask?: AceTaskType;
  originPrompt?: string;
  takeNumber?: number;
  /** Microphone take / comp lane (Phase 2 recording); auto-tuned lane. */
  origin?: 'recording' | 'comp' | 'autotune' | 'vocal-studio' | 'rvc';
  vocalStudio?: { role: string; sourceStemId?: string; report?: string[] };
  /** Auto-tune provenance for a tuned lane (original lane id + settings). */
  autoTune?: {
    sourceStemId: string;
    presetName?: string;
    keyLabel: string;
    strength: number;
    retuneMs: number;
    humanize: number;
    percentCorrected: number;
    avgCentsBefore: number;
    avgCentsAfter: number;
  };
  recording?: {
    takeNumber: number;
    recordedAt: string;
    deviceLabel?: string;
    latencyMs: number;
    punchInSec?: number;
    punchOutSec?: number;
  };
  /** Auto-mix lane processing (app-side DSP, applied in playback/export). */
  mix?: StemMixSettings;
  /** Reorderable per-lane insert FX chain. */
  fxChain?: FxInsert[];
  /** Send amounts to the shared reverb/delay buses, 0..1. */
  sends?: StemSends;
  /** Lane kind: audio (default) or MIDI (notes + rendered audio). */
  kind?: 'audio' | 'midi';
  midi?: MidiLaneData;
  sidechain?: SidechainSettings;
  /** FX parameter automation keyed `${insertId}:${paramKey}`. */
  fxAutomation?: Record<string, AutomationEnvelope>;
}

export type FxType =
  | 'eq4'
  | 'compressor'
  | 'gate'
  | 'deesser'
  | 'saturation'
  | 'chorus'
  | 'flanger'
  | 'phaser'
  | 'tremolo'
  | 'widener'
  | 'telephone';

export interface FxInsert {
  id: string;
  type: FxType;
  bypass: boolean;
  params: Record<string, number>;
}

export interface StemSends {
  reverb: number;
  delay: number;
}

export type ReverbType = 'room' | 'hall' | 'plate' | 'cathedral';
export type DelayDivision = '1/4' | '1/8' | '1/8d' | '1/16';

export interface FxBusSettings {
  reverbType: ReverbType;
  reverbSizeSec: number;
  reverbDecay: number;
  reverbPreDelayMs: number;
  reverbDamping: number;
  reverbReturn: number;
  delayDivision: DelayDivision;
  delayFeedback: number;
  delayPingPong: boolean;
  delayFilterHz: number;
  delayReturn: number;
}

export interface FxPreset {
  id: string;
  name: string;
  chain: FxInsert[];
  sends: StemSends;
  user?: boolean;
  /** User-saved vocal variant: auto-tune part of the chain. */
  tune?: { strength: number; retuneMs: number; humanize: number };
  scaleMode?: 'auto' | 'chromatic';
  description?: string;
}

export interface StemMixSettings {
  highPassHz: number;
  /** Peaking cut around 300 Hz, dB (negative = cut). */
  deMudDb: number;
  /** High-shelf presence, dB. */
  presenceDb: number;
  compThresholdDb: number;
  compRatio: number;
  /** Vocal ducking depth for accompaniment lanes, dB (0 = off). */
  duckDb: number;
}

export interface MasterSettings {
  enabled: boolean;
  targetLufs: number;
  ceilingDbTp: number;
  /** Low-shelf warmth, dB. */
  warmthDb: number;
  glueThresholdDb: number;
  glueRatio: number;
  bypass: boolean;
  /** Loudness normalization gain computed from the last measurement, dB. */
  normalizationGainDb?: number;
  /** Measured before/after from the last auto master analysis. */
  beforeLufs?: number;
  beforePeakDb?: number;
  afterLufs?: number;
  afterPeakDb?: number;
  report?: string[];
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
  /** All classes for complete (multi-instrument); falls back to targetTrackClass. */
  targetTrackClasses?: AceTrackClass[];
  /** Full-song context for lego/complete (engine global_caption). */
  globalCaption?: string;
  /**
   * Chord progression guidance (Phase 3). Injected into the generation
   * prompt/caption as text for the model — guidance, not a harmony
   * guarantee; ACE-Step has no chord-conditioning input.
   */
  chordProgression?: ChordProgression;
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
  /** True only when waveform peaks were decoded from the real audio. */
  waveformReal?: boolean;
  /** Visible waveform diagnostic: source, bytes, samples, peak max. */
  waveformDiag?: string;
  stems: StemTrack[];
  liked: boolean;
  createdAt: string;
  modelId: string;
  lmModelId: string;
  taskType: AceTaskType;
  inferenceSteps: number;
  seed: number;
  /** How the track's audio got here: generated by ACE-Step, or imported. */
  source: 'api' | 'imported';
  audioUrl?: string;
  /** Absolute path when imported into <install>/imports (audioUrl is local-file:<path>). */
  localAudioPath?: string;
  notes?: string;
  songMap?: SongMap;
}

export type ModelCategory = 'dit' | 'dit-xl' | 'lm' | 'core' | 'poster';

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
  status: 'queued' | 'planning' | 'generating' | 'completed' | 'failed' | 'cancelled';
  progress: number;
  message: string;
  startedAt: number;
  remoteTaskId?: string;
  /** Plain-English stage for the big generation panel. */
  stage?: string;
  modelId?: string;
  promptSummary?: string;
  /** Real backend progress 0-100; null/undefined = indeterminate, never faked. */
  progressReal?: number | null;
  /** ETA estimate seconds from backend stats, labeled as estimate. */
  etaSec?: number | null;
  resultTrackId?: string;
  resultStemIds?: string[];
}

/** Vocal Studio song map: estimated, user-editable. */
export interface SongSection { id: string; label: string; startSec: number; endSec: number; energy: number }
export interface SongMap {
  bpm: number; tempoConfidence: number; firstBeatSec: number; beatsPerBar: number;
  keyRootPc: number; keyScale: 'major' | 'minor'; keyConfidence: number;
  chords: ChordBar[]; sections: SongSection[]; durationSec: number;
  analyzedAt: string; source: 'analysis' | 'edited';
}
