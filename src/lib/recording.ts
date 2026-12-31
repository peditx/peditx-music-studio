/**
 * Microphone recording over a track — pure logic (unit-tested) plus
 * the small Web Audio capture helper the Record panel drives.
 *
 * A take is a WAV file in <install>/recordings referenced as
 * local-file:<path>, landed as a stem lane. Comping picks ranges
 * from takes and renders them into one comp WAV lane; the original
 * takes stay untouched so the comp can be rebuilt.
 */
import type { AceTrackClass, StemClip, StemTrack } from '../types/studio';
import { normalizeClip, syncClipBars } from './clipEdit';
import { peaksFromChannelData } from './waveform';

export interface RecordedTake {
  id: string;
  takeNumber: number;
  /** Stem lane id this take landed as. */
  stemId: string;
  name: string;
  trackClass: AceTrackClass;
  /** local-file:<abs path> on desktop, blob: in browser preview. */
  audioUrl: string;
  localAudioPath?: string;
  /** Timeline position the take starts at, seconds (latency applied). */
  startSec: number;
  durationSec: number;
  sampleRate: number;
  deviceLabel?: string;
  latencyMs: number;
  punchInSec?: number;
  punchOutSec?: number;
  recordedAt: string;
  waveform: number[];
}

export interface CompSegment {
  id: string;
  takeId: string;
  /** Range inside the take, seconds from take start. */
  sourceStartSec: number;
  sourceEndSec: number;
  /** Where it lands on the timeline, seconds. */
  timelineStartSec: number;
}

let seq = 0;
export function newTakeId(): string {
  seq += 1;
  return `take-${Date.now()}-${seq}`;
}

/**
 * Where a take lands: recording start on the timeline, shifted
 * earlier by the calibrated input latency (the singer sang along
 * with what they heard; the captured audio arrives late).
 */
export function takePlacementSec(recordStartSec: number, latencyMs: number): number {
  return Math.max(0, recordStartSec - latencyMs / 1000);
}

export function clampLatencyMs(ms: number): number {
  if (!Number.isFinite(ms)) return 0;
  return Math.max(-500, Math.min(1000, Math.round(ms)));
}

/** Count-in click times (seconds from count-in start), BPM-aware. */
export function countInClicks(
  bpm: number,
  beats: number,
  beatsPerBar = 4
): { atSec: number; accent: boolean }[] {
  if (!bpm || bpm <= 0 || beats <= 0) return [];
  const beatSec = 60 / bpm;
  return Array.from({ length: beats }, (_, i) => ({
    atSec: i * beatSec,
    accent: i % beatsPerBar === 0,
  }));
}

export function countInDurationSec(bpm: number, beats: number): number {
  if (!bpm || bpm <= 0 || beats <= 0) return 0;
  return beats * (60 / bpm);
}

/** Punch range from the clip-edit selection; null when unusable. */
export function punchRange(
  selection: { start: number; end: number } | null,
  trackDurationSec: number
): { start: number; end: number } | null {
  if (!selection) return null;
  const start = Math.max(0, Math.min(selection.start, selection.end));
  const end = Math.min(
    trackDurationSec > 0 ? trackDurationSec : Math.max(selection.start, selection.end),
    Math.max(selection.start, selection.end)
  );
  if (end - start < 0.1) return null;
  return { start, end };
}

/** Build the stem lane a finished take lands as. */
export function takeToStem(
  take: RecordedTake,
  color: string,
  secPerBar: number
): StemTrack {
  const clip = syncClipBars(
    normalizeClip(
      {
        id: `${take.id}-clip`,
        label: take.name,
        startBar: 1,
        endBar: 2,
        waveform: take.waveform,
        sourceStartSec: 0,
        sourceEndSec: take.durationSec,
        timelineStartSec: take.startSec,
      } as StemClip,
      take.durationSec
    ),
    secPerBar
  );
  return {
    id: take.stemId,
    name: take.name,
    instrument: 'Microphone recording',
    trackClass: take.trackClass,
    color,
    volume: 0.85,
    pan: 0,
    muted: false,
    solo: false,
    clips: [clip],
    customAudioUrl: take.audioUrl,
    localAudioPath: take.localAudioPath,
    takeNumber: take.takeNumber,
    origin: 'recording',
    recording: {
      takeNumber: take.takeNumber,
      recordedAt: take.recordedAt,
      deviceLabel: take.deviceLabel,
      latencyMs: take.latencyMs,
      punchInSec: take.punchInSec,
      punchOutSec: take.punchOutSec,
    },
  };
}

/**
 * Add a comp segment: a range of a take placed on the timeline.
 * Segments are kept sorted and non-overlapping — a new segment
 * replaces whatever it overlaps (standard comping behaviour).
 */
export function addCompSegment(
  segments: CompSegment[],
  segment: CompSegment
): CompSegment[] {
  const start = segment.timelineStartSec;
  const end = start + (segment.sourceEndSec - segment.sourceStartSec);
  if (end <= start) return segments;
  const kept = segments.filter((s) => {
    const sEnd = s.timelineStartSec + (s.sourceEndSec - s.sourceStartSec);
    return sEnd <= start + 0.001 || s.timelineStartSec >= end - 0.001;
  });
  return [...kept, segment].sort((a, b) => a.timelineStartSec - b.timelineStartSec);
}

export function compDurationSec(segments: CompSegment[]): number {
  return segments.reduce(
    (max, s) =>
      Math.max(max, s.timelineStartSec + (s.sourceEndSec - s.sourceStartSec)),
    0
  );
}

/**
 * Render comp segments into one mono/stereo buffer. `takeChannels`
 * maps take id -> decoded channels at `sampleRate`. Segments are
 * summed (they do not overlap by construction) with 5 ms edge fades
 * to avoid clicks at joins.
 */
export function renderCompChannels(
  segments: CompSegment[],
  takeChannels: Map<string, Float32Array[]>,
  sampleRate: number,
  channelCount = 1
): Float32Array[] {
  const totalSec = compDurationSec(segments);
  const frames = Math.ceil(totalSec * sampleRate);
  const out = Array.from({ length: channelCount }, () => new Float32Array(frames));
  const fadeFrames = Math.floor(0.005 * sampleRate);
  for (const seg of segments) {
    const src = takeChannels.get(seg.takeId);
    if (!src?.length) continue;
    const srcStart = Math.floor(seg.sourceStartSec * sampleRate);
    const len = Math.floor((seg.sourceEndSec - seg.sourceStartSec) * sampleRate);
    const dstStart = Math.floor(seg.timelineStartSec * sampleRate);
    for (let ch = 0; ch < channelCount; ch++) {
      const srcCh = src[Math.min(ch, src.length - 1)];
      for (let i = 0; i < len; i++) {
        const si = srcStart + i;
        const di = dstStart + i;
        if (si < 0 || si >= srcCh.length || di < 0 || di >= frames) continue;
        let gain = 1;
        if (fadeFrames > 0) {
          if (i < fadeFrames) gain = Math.min(gain, i / fadeFrames);
          if (i > len - fadeFrames) gain = Math.min(gain, (len - i) / fadeFrames);
        }
        out[ch][di] += srcCh[si] * gain;
      }
    }
  }
  return out;
}

export function takeWaveform(channels: Float32Array[], bars = 80): number[] {
  return peaksFromChannelData(channels, bars);
}

/** Honest message for getUserMedia failures (WebView2 included). */
export function micErrorMessage(err: unknown): string {
  const name =
    err && typeof err === 'object' && 'name' in err
      ? String((err as { name: unknown }).name)
      : '';
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return 'Microphone permission was denied. Allow microphone access for PeDitX Music Studio in Windows Settings > Privacy > Microphone (and check the WebView prompt), then try again.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'No microphone was found. Connect or enable an input device in Windows sound settings, then refresh the device list.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'The microphone could not be opened — another app may be using it exclusively. Close other recording apps and try again.';
    case 'OverconstrainedError':
      return 'The selected microphone does not support the requested settings. Pick another device or "System default".';
    case 'SecurityError':
      return 'Microphone access is blocked in this context. Recording needs the desktop app (WebView2) with microphone permission.';
    default:
      return `Microphone could not be started${name ? ` (${name})` : ''}. Check the device and Windows microphone privacy settings.`;
  }
}

export interface MicDevice {
  deviceId: string;
  label: string;
}

export async function listMicDevices(): Promise<MicDevice[]> {
  if (!navigator.mediaDevices?.enumerateDevices) {
    throw new Error('This WebView does not expose media devices.');
  }
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((d) => d.kind === 'audioinput')
    .map((d, i) => ({
      deviceId: d.deviceId,
      label: d.label || `Microphone ${i + 1} (allow access to see names)`,
    }));
}

/**
 * Capture helper: getUserMedia -> source -> analyser (meter) +
 * ScriptProcessor (sample capture) + optional monitor gain.
 * ScriptProcessorNode is deprecated but is the capture path that
 * works in WebView2 without shipping a separate worklet module;
 * buffer 4096 keeps CPU low and the take is sample-accurate enough
 * with the latency calibration field.
 */
export class MicCapture {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private monitorGain: GainNode | null = null;
  private chunks: Float32Array[] = [];
  private capturing = false;
  sampleRate = 44100;
  deviceLabel = '';

  async open(deviceId: string): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('This WebView does not expose getUserMedia.');
    }
    const constraints: MediaStreamConstraints = {
      audio: {
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    };
    this.stream = await navigator.mediaDevices.getUserMedia(constraints);
    const track = this.stream.getAudioTracks()[0];
    this.deviceLabel = track?.label || '';
    const AC =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    this.ctx = new AC();
    this.sampleRate = this.ctx.sampleRate;
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.source.connect(this.analyser);
    this.processor = this.ctx.createScriptProcessor(4096, 1, 1);
    this.processor.onaudioprocess = (e) => {
      if (!this.capturing) return;
      this.chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
    };
    this.source.connect(this.processor);
    // ScriptProcessor only runs when connected to destination; route
    // through a zero gain so capture itself is never audible.
    const silent = this.ctx.createGain();
    silent.gain.value = 0;
    this.processor.connect(silent);
    silent.connect(this.ctx.destination);
    this.monitorGain = this.ctx.createGain();
    this.monitorGain.gain.value = 0;
    this.source.connect(this.monitorGain);
    this.monitorGain.connect(this.ctx.destination);
    if (this.ctx.state === 'suspended') await this.ctx.resume();
  }

  setMonitoring(enabled: boolean) {
    if (this.monitorGain && this.ctx) {
      this.monitorGain.gain.setTargetAtTime(enabled ? 0.8 : 0, this.ctx.currentTime, 0.02);
    }
  }

  /** Current input level 0..1 (peak of the analyser window) + RMS dB. */
  level(): { peak: number; rmsDb: number } {
    if (!this.analyser) return { peak: 0, rmsDb: -Infinity };
    const data = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(data);
    let peak = 0;
    let sum = 0;
    for (const v of data) {
      peak = Math.max(peak, Math.abs(v));
      sum += v * v;
    }
    const rms = Math.sqrt(sum / data.length);
    return { peak, rmsDb: rms > 0 ? 20 * Math.log10(rms) : -Infinity };
  }

  /** Metronome click now (count-in), accent = higher pitch. */
  click(accent: boolean) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.frequency.value = accent ? 1560 : 1040;
    gain.gain.setValueAtTime(0.25, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + 0.06);
  }

  startCapture() {
    this.chunks = [];
    this.capturing = true;
  }

  stopCapture(): Float32Array {
    this.capturing = false;
    const total = this.chunks.reduce((a, c) => a + c.length, 0);
    const out = new Float32Array(total);
    let off = 0;
    for (const c of this.chunks) {
      out.set(c, off);
      off += c.length;
    }
    this.chunks = [];
    return out;
  }

  close() {
    this.capturing = false;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (this.ctx) void this.ctx.close().catch(() => undefined);
    this.ctx = null;
    this.source = null;
    this.analyser = null;
    this.processor = null;
    this.monitorGain = null;
  }
}
