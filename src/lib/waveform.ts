/**
 * Real waveform peaks decoded from actual audio bytes: a waveform is
 * either computed from the track's real audio or absent (flat line),
 * never invented.
 */

export function peaksFromChannelData(
  channels: Float32Array[],
  barCount = 148
): number[] {
  if (!channels.length || !channels[0].length || barCount <= 0) return [];
  const length = channels[0].length;
  const peaks: number[] = [];
  for (let bar = 0; bar < barCount; bar++) {
    // Exact fractional bucket boundaries: floor(length/barCount) dropped
    // the tail of the song and shifted every later bar (broken waveform).
    const start = Math.floor((bar * length) / barCount);
    const end = Math.max(start + 1, Math.floor(((bar + 1) * length) / barCount));
    let peak = 0;
    for (const data of channels) {
      for (let i = start; i < end; i++) {
        const v = Math.abs(data[i]);
        if (v > peak) peak = v;
      }
    }
    peaks.push(Math.min(1, peak));
  }
  // Normalize ANY nonzero master to full scale: a quiet render peaking at
  // 0.004 previously rounded every bar to 0.000 — a flat line on a song
  // that plays fine. True silence (max === 0) stays flat and is an error
  // upstream, never stored as a "real" waveform.
  const max = Math.max(...peaks);
  if (max > 0) {
    return peaks.map((p) => Number(Math.min(1, p / max).toFixed(4)));
  }
  return peaks;
}

let decodeCtx: AudioContext | null = null;

/** Stored peaks are usable only if some bar is visibly nonzero. All-zero
 *  arrays from older builds must never block a fresh decode. */
export function hasUsablePeaks(peaks?: number[] | null): boolean {
  return !!peaks?.length && peaks.some((p) => Number.isFinite(p) && p > 0.001);
}

export function peakMax(peaks?: number[] | null): number {
  return peaks?.length ? Math.max(...peaks.map((p) => Math.abs(p) || 0)) : 0;
}

export async function decodePeaks(
  bytes: ArrayBuffer,
  barCount = 148
): Promise<{ peaks: number[]; duration: number; diag: string }> {
  const format = sniffAudioFormat(bytes);
  // WAV first through the pure parser: deterministic, no WebView codec
  // quirks (the engine writes WAV). Fall through to WebView only if the
  // parser finds silence in a nonempty file.
  if (format === 'wav') {
    try {
      const wav = peaksFromWavBytes(bytes, barCount);
      if (hasUsablePeaks(wav.peaks)) {
        return { ...wav, diag: `wav-parser bytes=${bytes.byteLength} peakMax=${peakMax(wav.peaks).toFixed(3)} bars=${wav.peaks.length}` };
      }
    } catch { /* try WebView below */ }
  }
  if (!decodeCtx) {
    const AC =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    decodeCtx = new AC();
  }
  let buffer: AudioBuffer;
  try {
    // decodeAudioData detaches the buffer; hand it a copy.
    buffer = await decodeCtx.decodeAudioData(bytes.slice(0));
  } catch (err) {
    // WebView codec refusal must not mean a silently empty waveform:
    // WAV (what the engine writes) decodes through the pure parser.
    if (sniffAudioFormat(bytes) === 'wav') { const w = peaksFromWavBytes(bytes, barCount); return { ...w, diag: `wav-parser bytes=${bytes.byteLength} peakMax=${peakMax(w.peaks).toFixed(3)}` }; }
    throw new Error(
      `Could not decode ${sniffAudioFormat(bytes).toUpperCase()} audio for the waveform (${err instanceof Error ? err.message : String(err)}).`
    );
  }
  const channels: Float32Array[] = [];
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    channels.push(buffer.getChannelData(ch));
  }
  const peaks = peaksFromChannelData(channels, barCount);
  const samples = channels[0]?.length || 0;
  return {
    peaks,
    duration: buffer.duration,
    diag: `${format}-webview bytes=${bytes.byteLength} samples=${samples} channels=${buffer.numberOfChannels} peakMax=${peakMax(peaks).toFixed(3)} bars=${peaks.length}`,
  };
}

/** Max-pool peaks to a display width; nearest-neighbour sampling hid transients. */
export function downsamplePeaks(peaks: number[], targetCount: number): number[] {
  if (!peaks.length || targetCount <= 0) return [];
  if (peaks.length <= targetCount) return [...peaks];
  const out: number[] = [];
  for (let i = 0; i < targetCount; i++) {
    const start = Math.floor((i * peaks.length) / targetCount);
    const end = Math.max(start + 1, Math.floor(((i + 1) * peaks.length) / targetCount));
    let peak = 0;
    for (let j = start; j < Math.min(end, peaks.length); j++) {
      peak = Math.max(peak, Math.abs(peaks[j]) || 0);
    }
    out.push(Number(Math.min(1, peak).toFixed(3)));
  }
  return out;
}

/** Peaks for a source-time slice of a clip (edited segments stay truthful). */
export function slicePeaks(
  peaks: number[],
  sourceDurationSec: number,
  fromSec: number,
  toSec: number
): number[] {
  if (!peaks.length || sourceDurationSec <= 0 || toSec <= fromSec) return [];
  const start = Math.max(0, Math.floor((fromSec / sourceDurationSec) * peaks.length));
  const end = Math.min(peaks.length, Math.max(start + 1, Math.ceil((toSec / sourceDurationSec) * peaks.length)));
  return peaks.slice(start, end);
}

export type WaveformRenderState = 'ready' | 'loading' | 'error' | 'no-audio';

/** What a lane/track waveform area must show — never silent empty. */
export function waveformRenderState(
  peaks: number[],
  hasAudio: boolean,
  status: 'idle' | 'loading' | 'error'
): WaveformRenderState {
  if (peaks.some((p) => p > 0)) return 'ready';
  if (!hasAudio) return 'no-audio';
  if (status === 'error') return 'error';
  return 'loading';
}

export function sniffAudioFormat(bytes: ArrayBuffer): 'wav' | 'mp3' | 'flac' | 'ogg' | 'unknown' {
  const b = new Uint8Array(bytes.slice(0, 12));
  const tag = (o: number, n: number) => String.fromCharCode(...b.slice(o, o + n));
  if (tag(0, 4) === 'RIFF' && tag(8, 4) === 'WAVE') return 'wav';
  if (tag(0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return 'mp3';
  if (tag(0, 4) === 'fLaC') return 'flac';
  if (tag(0, 4) === 'OggS') return 'ogg';
  return 'unknown';
}

/**
 * Pure WAV peak decoder (PCM 16/24-bit and float32). Used when the
 * WebView's decodeAudioData refuses a file, so a WAV lane never stays
 * silently empty; also exercised directly by fixture tests.
 */
export function channelsFromWavBytes(
  bytes: ArrayBuffer
): { channels: Float32Array[]; sampleRate: number; duration: number } {
  const view = new DataView(bytes);
  const tag = (o: number) => String.fromCharCode(view.getUint8(o), view.getUint8(o + 1), view.getUint8(o + 2), view.getUint8(o + 3));
  if (bytes.byteLength < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') {
    throw new Error('Not a WAV file.');
  }
  let offset = 12;
  let channels = 1;
  let sampleRate = 44100;
  let bitsPerSample = 16;
  let audioFormat = 1;
  let dataStart = -1;
  let dataLength = 0;
  while (offset + 8 <= bytes.byteLength) {
    const id = tag(offset);
    const size = view.getUint32(offset + 4, true);
    if (id === 'fmt ') {
      audioFormat = view.getUint16(offset + 8, true);
      channels = Math.max(1, view.getUint16(offset + 10, true));
      sampleRate = view.getUint32(offset + 12, true) || 44100;
      bitsPerSample = view.getUint16(offset + 22, true);
      // WAVE_FORMAT_EXTENSIBLE (0xFFFE): real format is the SubFormat GUID
      // at fmt+24 (1=PCM, 3=float); ValidBitsPerSample at fmt+18. Reading
      // float-extensible as int32 gave near-zero garbage peaks.
      if (audioFormat === 0xfffe && size >= 40) {
        audioFormat = view.getUint16(offset + 32, true);
      }
    } else if (id === 'data') {
      dataStart = offset + 8;
      dataLength = Math.min(size, bytes.byteLength - dataStart);
      break;
    }
    offset += 8 + size + (size % 2);
  }
  if (dataStart < 0 || dataLength <= 0) throw new Error('WAV file has no audio data.');
  const bytesPerSample = Math.max(1, Math.floor(bitsPerSample / 8));
  const frameSize = bytesPerSample * channels;
  const frames = Math.floor(dataLength / frameSize);
  if (!frames) throw new Error('WAV file has no audio frames.');
  const channelData: Float32Array[] = Array.from({ length: channels }, () => new Float32Array(frames));
  for (let frame = 0; frame < frames; frame++) {
    for (let ch = 0; ch < channels; ch++) {
      const pos = dataStart + frame * frameSize + ch * bytesPerSample;
      let value = 0;
      if (audioFormat === 3 && bitsPerSample === 32) value = view.getFloat32(pos, true);
      else if (bitsPerSample === 16) value = view.getInt16(pos, true) / 32768;
      else if (bitsPerSample === 24) {
        const raw = view.getUint8(pos) | (view.getUint8(pos + 1) << 8) | (view.getUint8(pos + 2) << 16);
        value = (raw & 0x800000 ? raw - 0x1000000 : raw) / 8388608;
      } else if (bitsPerSample === 8) value = (view.getUint8(pos) - 128) / 128;
      else if (bitsPerSample === 32) value = view.getInt32(pos, true) / 2147483648;
      channelData[ch][frame] = Math.max(-1, Math.min(1, value));
    }
  }
  return { channels: channelData, sampleRate, duration: frames / sampleRate };
}

export function peaksFromWavBytes(
  bytes: ArrayBuffer,
  barCount = 512
): { peaks: number[]; duration: number } {
  const { channels, duration } = channelsFromWavBytes(bytes);
  return { peaks: peaksFromChannelData(channels, barCount), duration };
}
