/**
 * Local DSP for Stem Studio editing + auto mix/master.
 * Pure TypeScript, offline, no dependencies. Honest limits:
 * - Pitch shift is WSOLA time-stretch + resampling: good for a few
 *   semitones on stems, not a mastering-grade formant-preserving shifter.
 * - LUFS is a BS.1770-style K-weighted gated approximation.
 * - True peak is a 4x cubic-oversampling approximation.
 * - The limiter is a simple lookahead peak limiter, not a mastering
 *   true-peak limiter.
 */

export function reverseChannel(input: Float32Array): Float32Array {
  const out = new Float32Array(input.length);
  for (let i = 0; i < input.length; i += 1) out[i] = input[input.length - 1 - i];
  return out;
}

export function peakOf(channels: Float32Array[]): number {
  let peak = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i += 1) peak = Math.max(peak, Math.abs(ch[i]));
  }
  return peak;
}

export function normalizeGain(channels: Float32Array[], targetPeakDb = -1): number {
  const peak = peakOf(channels);
  if (peak <= 0) return 1;
  return Math.pow(10, targetPeakDb / 20) / peak;
}

function hannWindow(size: number): Float32Array {
  const win = new Float32Array(size);
  for (let i = 0; i < size; i += 1) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1));
  return win;
}

/**
 * WSOLA time-stretch one channel. factor > 1 = longer (slower),
 * factor < 1 = shorter (faster). Pitch is preserved.
 */
export function timeStretchChannel(
  input: Float32Array,
  factor: number,
  sampleRate = 44100
): Float32Array {
  if (!input.length || !Number.isFinite(factor) || factor <= 0) return new Float32Array(input);
  if (Math.abs(factor - 1) < 0.001) return new Float32Array(input);
  const clamped = Math.max(0.25, Math.min(4, factor));
  const windowSize = sampleRate >= 32000 ? 2048 : 1024;
  const synthHop = windowSize / 4;
  const analysisHop = synthHop / clamped;
  const tolerance = windowSize / 4;
  const win = hannWindow(windowSize);
  const outLength = Math.max(1, Math.round(input.length * clamped));
  const out = new Float32Array(outLength + windowSize);
  const norm = new Float32Array(outLength + windowSize);

  let analysisPos = 0;
  let synthPos = 0;
  let prevAnalysisEnd = -1;
  while (synthPos < outLength) {
    let bestPos = Math.round(analysisPos);
    if (prevAnalysisEnd >= 0 && synthPos > 0) {
      // WSOLA similarity search around the expected analysis position.
      const overlap = windowSize - synthHop;
      let bestScore = -Infinity;
      const from = Math.max(0, bestPos - tolerance);
      const to = Math.min(input.length - windowSize, bestPos + tolerance);
      for (let candidate = from; candidate <= to; candidate += 16) {
        let score = 0;
        let energy = 0;
        for (let i = 0; i < overlap; i += 8) {
          const reference = out[synthPos + i];
          const sample = input[candidate + i] || 0;
          score += reference * sample;
          energy += sample * sample;
        }
        const normalized = score / Math.sqrt(energy + 1e-12);
        if (normalized > bestScore) {
          bestScore = normalized;
          bestPos = candidate;
        }
      }
    }
    for (let i = 0; i < windowSize; i += 1) {
      const sample = input[bestPos + i] || 0;
      out[synthPos + i] += sample * win[i];
      norm[synthPos + i] += win[i];
    }
    prevAnalysisEnd = bestPos + synthHop;
    analysisPos += analysisHop;
    synthPos += synthHop;
    if (analysisPos > input.length - windowSize && synthPos < outLength) {
      // Tail: copy remaining samples directly to avoid looping forever.
      const remaining = Math.min(input.length - Math.max(0, Math.round(analysisPos)), outLength - synthPos);
      for (let i = 0; i < remaining; i += 1) {
        out[synthPos + i] += input[Math.round(analysisPos) + i] || 0;
        norm[synthPos + i] += 1;
      }
      break;
    }
  }
  const result = new Float32Array(outLength);
  for (let i = 0; i < outLength; i += 1) {
    result[i] = norm[i] > 1e-6 ? out[i] / norm[i] : out[i];
  }
  return result;
}

/** Resample by ratio (ratio > 1 = higher pitch, shorter). Cubic interpolation. */
export function resampleChannel(input: Float32Array, ratio: number): Float32Array {
  if (!input.length || ratio <= 0) return new Float32Array(input);
  if (Math.abs(ratio - 1) < 0.0005) return new Float32Array(input);
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLength);
  const sampleAt = (idx: number) => input[Math.max(0, Math.min(input.length - 1, idx))] || 0;
  for (let i = 0; i < outLength; i += 1) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const p0 = sampleAt(idx - 1);
    const p1 = sampleAt(idx);
    const p2 = sampleAt(idx + 1);
    const p3 = sampleAt(idx + 2);
    out[i] =
      p1 +
      0.5 * frac * (p2 - p0 + frac * (2 * p0 - 5 * p1 + 4 * p2 - p3 + frac * (3 * (p1 - p2) + p3 - p0)));
  }
  return out;
}

/**
 * Pitch shift without changing duration: WSOLA-stretch by the pitch ratio,
 * then resample back to the original length. Length is preserved exactly
 * (trimmed/padded to the input length).
 */
export function pitchShiftChannel(
  input: Float32Array,
  semitones: number,
  cents = 0,
  sampleRate = 44100
): Float32Array {
  const total = semitones + cents / 100;
  if (!input.length || Math.abs(total) < 0.005) return new Float32Array(input);
  const ratio = Math.pow(2, total / 12);
  const stretched = timeStretchChannel(input, ratio, sampleRate);
  const shifted = resampleChannel(stretched, ratio);
  const out = new Float32Array(input.length);
  out.set(shifted.subarray(0, Math.min(shifted.length, out.length)));
  return out;
}

export function pitchShiftChannels(
  channels: Float32Array[],
  semitones: number,
  cents = 0,
  sampleRate = 44100
): Float32Array[] {
  return channels.map((ch) => pitchShiftChannel(ch, semitones, cents, sampleRate));
}

export function timeStretchChannels(
  channels: Float32Array[],
  factor: number,
  sampleRate = 44100
): Float32Array[] {
  return channels.map((ch) => timeStretchChannel(ch, factor, sampleRate));
}

// ---------------------------------------------------------------------------
// Analysis: loudness / peak / spectrum
// ---------------------------------------------------------------------------

export interface AudioAnalysis {
  /** K-weighted gated integrated loudness approximation, LUFS. */
  lufs: number;
  samplePeakDb: number;
  truePeakDb: number;
  rmsDb: number;
  crestDb: number;
  /** Relative band energies in dB (0 = loudest band). */
  bands: { sub: number; low: number; mid: number; high: number; air: number };
  durationSec: number;
}

interface BiquadCoeffs { b0: number; b1: number; b2: number; a1: number; a2: number }

function highShelf(sampleRate: number, freq: number, gainDb: number, q: number): BiquadCoeffs {
  const a = Math.pow(10, gainDb / 40);
  const w = (2 * Math.PI * freq) / sampleRate;
  const alpha = Math.sin(w) / (2 * q);
  const cos = Math.cos(w);
  const sqrtA = Math.sqrt(a);
  const b0 = a * (a + 1 + (a - 1) * cos + 2 * sqrtA * alpha);
  const b1 = -2 * a * (a - 1 + (a + 1) * cos);
  const b2 = a * (a + 1 + (a - 1) * cos - 2 * sqrtA * alpha);
  const a0 = a + 1 - (a - 1) * cos + 2 * sqrtA * alpha;
  const a1 = 2 * (a - 1 - (a + 1) * cos);
  const a2 = a + 1 - (a - 1) * cos - 2 * sqrtA * alpha;
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

function highPass(sampleRate: number, freq: number, q: number): BiquadCoeffs {
  const w = (2 * Math.PI * freq) / sampleRate;
  const alpha = Math.sin(w) / (2 * q);
  const cos = Math.cos(w);
  const b0 = (1 + cos) / 2;
  const b1 = -(1 + cos);
  const b2 = (1 + cos) / 2;
  const a0 = 1 + alpha;
  const a1 = -2 * cos;
  const a2 = 1 - alpha;
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

function runBiquad(input: Float32Array, c: BiquadCoeffs): Float32Array {
  const out = new Float32Array(input.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < input.length; i += 1) {
    const x = input[i];
    const y = c.b0 * x + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    out[i] = y;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
  }
  return out;
}

/** BS.1770-style K weighting: pre-filter shelf + RLB high-pass. */
export function kWeighted(channels: Float32Array[], sampleRate: number): Float32Array[] {
  const shelf = highShelf(sampleRate, 1681.97, 3.999843, 0.707175);
  const rlb = highPass(sampleRate, 38.135, 0.500327);
  return channels.map((ch) => runBiquad(runBiquad(ch, shelf), rlb));
}

export function integratedLufs(channels: Float32Array[], sampleRate: number): number {
  if (!channels.length || !channels[0].length) return -Infinity;
  const weighted = kWeighted(channels, sampleRate);
  const blockSize = Math.round(sampleRate * 0.4);
  const hop = Math.round(sampleRate * 0.1);
  const length = weighted[0].length;
  const blockEnergies: number[] = [];
  for (let start = 0; start + blockSize <= length; start += hop) {
    let energy = 0;
    for (const ch of weighted) {
      let sum = 0;
      for (let i = start; i < start + blockSize; i += 1) sum += ch[i] * ch[i];
      energy += sum / blockSize;
    }
    blockEnergies.push(energy);
  }
  if (!blockEnergies.length) {
    let energy = 0;
    for (const ch of weighted) {
      let sum = 0;
      for (let i = 0; i < ch.length; i += 1) sum += ch[i] * ch[i];
      energy += ch.length ? sum / ch.length : 0;
    }
    return energy > 0 ? -0.691 + 10 * Math.log10(energy) : -Infinity;
  }
  const loudness = (energies: number[]) => {
    const mean = energies.reduce((a, b) => a + b, 0) / energies.length;
    return mean > 0 ? -0.691 + 10 * Math.log10(mean) : -Infinity;
  };
  const absolute = blockEnergies.filter((e) => -0.691 + 10 * Math.log10(e || 1e-12) > -70);
  if (!absolute.length) return -Infinity;
  const ungated = loudness(absolute);
  const relative = absolute.filter(
    (e) => -0.691 + 10 * Math.log10(e || 1e-12) > ungated - 10
  );
  return loudness(relative.length ? relative : absolute);
}

export function truePeakDb(channels: Float32Array[]): number {
  let peak = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i += 1) {
      peak = Math.max(peak, Math.abs(ch[i]));
      // 4x cubic interpolation between samples (approximation).
      const p0 = ch[Math.max(0, i - 1)] || 0;
      const p1 = ch[i];
      const p2 = ch[Math.min(ch.length - 1, i + 1)] || 0;
      const p3 = ch[Math.min(ch.length - 1, i + 2)] || 0;
      for (const frac of [0.25, 0.5, 0.75]) {
        const v =
          p1 +
          0.5 *
            frac *
            (p2 - p0 + frac * (2 * p0 - 5 * p1 + 4 * p2 - p3 + frac * (3 * (p1 - p2) + p3 - p0)));
        peak = Math.max(peak, Math.abs(v));
      }
    }
  }
  return peak > 0 ? 20 * Math.log10(peak) : -Infinity;
}

function fftMagnitudes(input: Float32Array): Float32Array {
  const n = input.length;
  const real = new Float32Array(input);
  const imag = new Float32Array(n);
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [real[i], real[j]] = [real[j], real[i]];
      [imag[i], imag[j]] = [imag[j], imag[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = (-2 * Math.PI) / len;
    const wReal = Math.cos(angle);
    const wImag = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let curReal = 1;
      let curImag = 0;
      for (let j = 0; j < len / 2; j += 1) {
        const uReal = real[i + j];
        const uImag = imag[i + j];
        const vReal = real[i + j + len / 2] * curReal - imag[i + j + len / 2] * curImag;
        const vImag = real[i + j + len / 2] * curImag + imag[i + j + len / 2] * curReal;
        real[i + j] = uReal + vReal;
        imag[i + j] = uImag + vImag;
        real[i + j + len / 2] = uReal - vReal;
        imag[i + j + len / 2] = uImag - vImag;
        const nextReal = curReal * wReal - curImag * wImag;
        curImag = curReal * wImag + curImag * wReal;
        curReal = nextReal;
      }
    }
  }
  const mags = new Float32Array(n / 2);
  for (let i = 0; i < n / 2; i += 1) mags[i] = Math.hypot(real[i], imag[i]);
  return mags;
}

export function bandEnergies(
  channels: Float32Array[],
  sampleRate: number
): AudioAnalysis['bands'] {
  const size = 4096;
  const win = hannWindow(size);
  const sums = { sub: 0, low: 0, mid: 0, high: 0, air: 0 };
  let windows = 0;
  const monoLength = channels[0]?.length || 0;
  for (let start = 0; start + size <= monoLength; start += size) {
    const frame = new Float32Array(size);
    for (let i = 0; i < size; i += 1) {
      let sample = 0;
      for (const ch of channels) sample += ch[start + i] || 0;
      frame[i] = (sample / Math.max(1, channels.length)) * win[i];
    }
    const mags = fftMagnitudes(frame);
    for (let bin = 1; bin < mags.length; bin += 1) {
      const freq = (bin * sampleRate) / size;
      const energy = mags[bin] * mags[bin];
      if (freq < 60) sums.sub += energy;
      else if (freq < 250) sums.low += energy;
      else if (freq < 4000) sums.mid += energy;
      else if (freq < 10000) sums.high += energy;
      else sums.air += energy;
    }
    windows += 1;
    if (windows >= 64) break;
  }
  const max = Math.max(sums.sub, sums.low, sums.mid, sums.high, sums.air, 1e-12);
  const rel = (v: number) => Math.round(10 * Math.log10((v || 1e-12) / max) * 10) / 10;
  return { sub: rel(sums.sub), low: rel(sums.low), mid: rel(sums.mid), high: rel(sums.high), air: rel(sums.air) };
}

export function analyzeChannels(channels: Float32Array[], sampleRate: number): AudioAnalysis {
  const length = channels[0]?.length || 0;
  let sumSquares = 0;
  let count = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i += 1) {
      sumSquares += ch[i] * ch[i];
      count += 1;
    }
  }
  const rms = count ? Math.sqrt(sumSquares / count) : 0;
  const peak = peakOf(channels);
  const samplePeakDb = peak > 0 ? 20 * Math.log10(peak) : -Infinity;
  const rmsDb = rms > 0 ? 20 * Math.log10(rms) : -Infinity;
  return {
    lufs: integratedLufs(channels, sampleRate),
    samplePeakDb,
    truePeakDb: truePeakDb(channels),
    rmsDb,
    crestDb: Number.isFinite(samplePeakDb) && Number.isFinite(rmsDb) ? samplePeakDb - rmsDb : 0,
    bands: bandEnergies(channels, sampleRate),
    durationSec: sampleRate ? length / sampleRate : 0,
  };
}

/**
 * Simple lookahead peak limiter (linked channels). Not a mastering-grade
 * true-peak limiter; it guarantees the sample ceiling after gain staging.
 */
export function applyLookaheadLimiter(
  channels: Float32Array[],
  ceilingDb = -1,
  sampleRate = 44100
): Float32Array[] {
  const ceiling = Math.pow(10, ceilingDb / 20);
  const length = channels[0]?.length || 0;
  if (!length) return channels.map((c) => new Float32Array(c));
  const lookahead = Math.max(1, Math.round(sampleRate * 0.005));
  const release = Math.exp(-1 / (sampleRate * 0.08));
  const gain = new Float32Array(length).fill(1);
  let current = 1;
  for (let i = length - 1; i >= 0; i -= 1) {
    let peak = 0;
    for (const ch of channels) peak = Math.max(peak, Math.abs(ch[i]));
    const needed = peak > ceiling ? ceiling / peak : 1;
    current = Math.min(needed, current + (1 - current) * (1 - release));
    gain[i] = current;
  }
  // Smooth attack over the lookahead window.
  for (let i = 0; i < length; i += 1) {
    let min = gain[i];
    for (let j = 1; j <= lookahead && i + j < length; j += 1) {
      min = Math.min(min, gain[i + j] + (1 - gain[i + j]) * (j / lookahead) * 0.5);
    }
    gain[i] = Math.min(gain[i], min);
  }
  return channels.map((ch) => {
    const out = new Float32Array(ch.length);
    for (let i = 0; i < ch.length; i += 1) out[i] = ch[i] * gain[i];
    return out;
  });
}

/** RMS envelope in dB per hop, for vocal ducking. */
export function rmsEnvelopeDb(
  channels: Float32Array[],
  sampleRate: number,
  hopSec = 0.1
): number[] {
  const hop = Math.max(1, Math.round(sampleRate * hopSec));
  const length = channels[0]?.length || 0;
  const out: number[] = [];
  for (let start = 0; start < length; start += hop) {
    let sum = 0;
    let count = 0;
    for (const ch of channels) {
      for (let i = start; i < Math.min(length, start + hop); i += 1) {
        sum += ch[i] * ch[i];
        count += 1;
      }
    }
    const rms = count ? Math.sqrt(sum / count) : 0;
    out.push(rms > 0 ? 20 * Math.log10(rms) : -90);
  }
  return out;
}
