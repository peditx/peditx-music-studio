/**
 * Real waveform peaks decoded from actual audio bytes.
 * Replaces the old seeded-random decoration: a waveform is either computed
 * from the track's real audio or absent (flat line), never invented.
 */

export function peaksFromChannelData(
  channels: Float32Array[],
  barCount = 148
): number[] {
  if (!channels.length || !channels[0].length || barCount <= 0) return [];
  const length = channels[0].length;
  const samplesPerBar = Math.max(1, Math.floor(length / barCount));
  const peaks: number[] = [];
  for (let bar = 0; bar < barCount; bar++) {
    const start = bar * samplesPerBar;
    const end = Math.min(length, start + samplesPerBar);
    let peak = 0;
    for (const data of channels) {
      for (let i = start; i < end; i++) {
        const v = Math.abs(data[i]);
        if (v > peak) peak = v;
      }
    }
    peaks.push(Number(Math.min(1, peak).toFixed(3)));
  }
  // Normalize so quiet masters still read clearly, but keep true silence flat.
  const max = Math.max(...peaks);
  if (max > 0.01 && max < 0.9) {
    return peaks.map((p) => Number(Math.min(1, p / max).toFixed(3)));
  }
  return peaks;
}

let decodeCtx: AudioContext | null = null;

export async function decodePeaks(
  bytes: ArrayBuffer,
  barCount = 148
): Promise<{ peaks: number[]; duration: number }> {
  if (!decodeCtx) {
    const AC =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    decodeCtx = new AC();
  }
  // decodeAudioData detaches the buffer; hand it a copy.
  const buffer = await decodeCtx.decodeAudioData(bytes.slice(0));
  const channels: Float32Array[] = [];
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    channels.push(buffer.getChannelData(ch));
  }
  return { peaks: peaksFromChannelData(channels, barCount), duration: buffer.duration };
}
