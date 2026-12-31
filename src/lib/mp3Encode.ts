/**
 * MP3 export encoder written for this app — MPEG-1 Audio Layer II.
 *
 * Why Layer II and not Layer III: every ready-made pure-JS/WASM MP3
 * (Layer III) encoder is derived from LAME and carries LGPL terms,
 * and browsers/WebView2 expose no MP3 encoder (WebCodecs has AAC and
 * Opus only). Rather than ship LGPL code inside this MIT app, this is
 * a small original Layer II encoder: 32-band polyphase analysis with
 * a prototype filter designed for this project (least-squares,
 * power-complementary around pi/64), scalefactors, greedy
 * noise-to-mask bit allocation and grouped quantization. The output
 * is a standard MPEG-1 Layer II stream in an .mp3 file — decodable
 * by ffmpeg, VLC, browsers and most players — honestly labelled in
 * the UI as "MP3 (Layer II)". Quality is below LAME Layer III at the
 * same bitrate; WAV/FLAC remain the lossless choices.
 *
 * 44.1 kHz only (the mix renderer works at 44.1 kHz); other rates
 * are resampled by the caller. Bitrates keep >= 56 kbps per channel,
 * which is the range of the allocation table used here.
 */

const ALLOC_BITS = [
  4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 2, 2, 2, 2, 2, 2, 2,
];
const MAX_ALLOC = [
  15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 2, 2, 2, 2, 2, 2, 2,
];
/** Quantization levels per allocation value, by subband range. */
function levelsFor(sb: number, alloc: number): number {
  if (sb < 3)
    return [0, 3, 7, 15, 31, 63, 127, 255, 511, 1023, 2047, 4095, 8191, 16383, 32767, 65535][alloc];
  if (sb < 11)
    return [0, 3, 5, 7, 9, 15, 31, 63, 127, 255, 511, 1023, 2047, 4095, 8191, 65535][alloc];
  if (sb < 23) return [0, 3, 5, 7, 9, 15, 31, 63][alloc];
  return [0, 3, 5, 9][alloc];
}
function groupBits(levels: number): number {
  return levels === 3 ? 5 : levels === 5 ? 7 : 10;
}
function sampleBits(sb: number, alloc: number): number {
  if (!alloc) return 0;
  const lv = levelsFor(sb, alloc);
  return lv === 3 || lv === 5 || lv === 9
    ? 12 * groupBits(lv)
    : 36 * Math.ceil(Math.log2(lv + 1));
}

/** Absolute-threshold-ish masking floor per subband, dBFS. */
const ATH_DB = [
  -5, -5, -8, -10, -12, -14, -16, -18, -20, -22, -24, -26, -28, -30, -32,
  -34, -36, -38, -40, -42, -44, -46, -48, -50, -52, -54, -56, -58, -60, -62,
];

/**
 * Analysis prototype (512 taps, symmetric), designed for this encoder:
 * least-squares fit to a power-complementary magnitude response
 * (unity passband, cos-shaped transition around pi/64, zero stopband),
 * scaled so a full-scale sine reconstructs at full scale.
 */
const PROTOTYPE: number[] = [
  -0.00019748, -0.00019161, -0.00018423, -0.00017533, -0.00016493, -0.00015303, -0.00013965, -0.00012482,
  -0.00010858, -0.00009098, -0.00007207, -0.00005191, -0.00003058, -0.00000815, 0.00001528, 0.00003962,
  0.00006478, 0.00009063, 0.00011707, 0.00014398, 0.00017122, 0.00019868, 0.00022620, 0.00025365,
  0.00028090, 0.00030779, 0.00033419, 0.00035993, 0.00038489, 0.00040891, 0.00043184, 0.00045355,
  0.00047389, 0.00049273, 0.00050994, 0.00052540, 0.00053898, 0.00055058, 0.00056008, 0.00056740,
  0.00057245, 0.00057514, 0.00057542, 0.00057322, 0.00056851, 0.00056124, 0.00055141, 0.00053901,
  0.00052403, 0.00050650, 0.00048646, 0.00046394, 0.00043902, 0.00041176, 0.00038226, 0.00035061,
  0.00031693, 0.00028135, 0.00024402, 0.00020507, 0.00016469, 0.00012304, 0.00008032, 0.00003672,
  -0.00000756, -0.00005229, -0.00009725, -0.00014222, -0.00018697, -0.00023125, -0.00027482, -0.00031743,
  -0.00035885, -0.00039883, -0.00043712, -0.00047349, -0.00050769, -0.00053950, -0.00056868, -0.00059504,
  -0.00061835, -0.00063842, -0.00065507, -0.00066812, -0.00067742, -0.00068282, -0.00068419, -0.00068144,
  -0.00067446, -0.00066319, -0.00064759, -0.00062761, -0.00060325, -0.00057453, -0.00054148, -0.00050418,
  -0.00046269, -0.00041714, -0.00036766, -0.00031440, -0.00025755, -0.00019731, -0.00013392, -0.00006762,
  0.00000131, 0.00007258, 0.00014585, 0.00022080, 0.00029708, 0.00037429, 0.00045206, 0.00052997,
  0.00060760, 0.00068452, 0.00076029, 0.00083444, 0.00090653, 0.00097609, 0.00104264, 0.00110573,
  0.00116487, 0.00121961, 0.00126949, 0.00131405, 0.00135285, 0.00138546, 0.00141148, 0.00143049,
  0.00144213, 0.00144603, 0.00144187, 0.00142932, 0.00140813, 0.00137802, 0.00133880, 0.00129027,
  0.00123229, 0.00116475, 0.00108758, 0.00100074, 0.00090426, 0.00079819, 0.00068263, 0.00055773,
  0.00042368, 0.00028072, 0.00012914, -0.00003073, -0.00019850, -0.00037374, -0.00055597, -0.00074466,
  -0.00093925, -0.00113911, -0.00134357, -0.00155194, -0.00176346, -0.00197734, -0.00219275, -0.00240882,
  -0.00262466, -0.00283932, -0.00305185, -0.00326125, -0.00346651, -0.00366658, -0.00386041, -0.00404693,
  -0.00422505, -0.00439368, -0.00455171, -0.00469805, -0.00483160, -0.00495126, -0.00505596, -0.00514461,
  -0.00521617, -0.00526960, -0.00530390, -0.00531808, -0.00531122, -0.00528238, -0.00523071, -0.00515538,
  -0.00505562, -0.00493070, -0.00477994, -0.00460273, -0.00439852, -0.00416682, -0.00390721, -0.00361933,
  -0.00330290, -0.00295771, -0.00258363, -0.00218060, -0.00174865, -0.00128787, -0.00079846, -0.00028069,
  0.00026510, 0.00083847, 0.00143891, 0.00206581, 0.00271849, 0.00339618, 0.00409804, 0.00482314,
  0.00557049, 0.00633899, 0.00712749, 0.00793477, 0.00875954, 0.00960042, 0.01045600, 0.01132479,
  0.01220525, 0.01309578, 0.01399474, 0.01490044, 0.01581116, 0.01672512, 0.01764054, 0.01855559,
  0.01946842, 0.02037718, 0.02127998, 0.02217496, 0.02306023, 0.02393391, 0.02479414, 0.02563906,
  0.02646683, 0.02727565, 0.02806374, 0.02882935, 0.02957078, 0.03028636, 0.03097450, 0.03163363,
  0.03226226, 0.03285896, 0.03342235, 0.03395116, 0.03444415, 0.03490020, 0.03531824, 0.03569731,
  0.03603652, 0.03633509, 0.03659232, 0.03680760, 0.03698043, 0.03711041, 0.03719724, 0.03724070,
  0.03724070, 0.03719724, 0.03711041, 0.03698043, 0.03680760, 0.03659232, 0.03633509, 0.03603652,
  0.03569731, 0.03531824, 0.03490020, 0.03444415, 0.03395116, 0.03342235, 0.03285896, 0.03226226,
  0.03163363, 0.03097450, 0.03028636, 0.02957078, 0.02882935, 0.02806374, 0.02727565, 0.02646683,
  0.02563906, 0.02479414, 0.02393391, 0.02306023, 0.02217496, 0.02127998, 0.02037718, 0.01946842,
  0.01855559, 0.01764054, 0.01672512, 0.01581116, 0.01490044, 0.01399474, 0.01309578, 0.01220525,
  0.01132479, 0.01045600, 0.00960042, 0.00875954, 0.00793477, 0.00712749, 0.00633899, 0.00557049,
  0.00482314, 0.00409804, 0.00339618, 0.00271849, 0.00206581, 0.00143891, 0.00083847, 0.00026510,
  -0.00028069, -0.00079846, -0.00128787, -0.00174865, -0.00218060, -0.00258363, -0.00295771, -0.00330290,
  -0.00361933, -0.00390721, -0.00416682, -0.00439852, -0.00460273, -0.00477994, -0.00493070, -0.00505562,
  -0.00515538, -0.00523071, -0.00528238, -0.00531122, -0.00531808, -0.00530390, -0.00526960, -0.00521617,
  -0.00514461, -0.00505596, -0.00495126, -0.00483160, -0.00469805, -0.00455171, -0.00439368, -0.00422505,
  -0.00404693, -0.00386041, -0.00366658, -0.00346651, -0.00326125, -0.00305185, -0.00283932, -0.00262466,
  -0.00240882, -0.00219275, -0.00197734, -0.00176346, -0.00155194, -0.00134357, -0.00113911, -0.00093925,
  -0.00074466, -0.00055597, -0.00037374, -0.00019850, -0.00003073, 0.00012914, 0.00028072, 0.00042368,
  0.00055773, 0.00068263, 0.00079819, 0.00090426, 0.00100074, 0.00108758, 0.00116475, 0.00123229,
  0.00129027, 0.00133880, 0.00137802, 0.00140813, 0.00142932, 0.00144187, 0.00144603, 0.00144213,
  0.00143049, 0.00141148, 0.00138546, 0.00135285, 0.00131405, 0.00126949, 0.00121961, 0.00116487,
  0.00110573, 0.00104264, 0.00097609, 0.00090653, 0.00083444, 0.00076029, 0.00068452, 0.00060760,
  0.00052997, 0.00045206, 0.00037429, 0.00029708, 0.00022080, 0.00014585, 0.00007258, 0.00000131,
  -0.00006762, -0.00013392, -0.00019731, -0.00025755, -0.00031440, -0.00036766, -0.00041714, -0.00046269,
  -0.00050418, -0.00054148, -0.00057453, -0.00060325, -0.00062761, -0.00064759, -0.00066319, -0.00067446,
  -0.00068144, -0.00068419, -0.00068282, -0.00067742, -0.00066812, -0.00065507, -0.00063842, -0.00061835,
  -0.00059504, -0.00056868, -0.00053950, -0.00050769, -0.00047349, -0.00043712, -0.00039883, -0.00035885,
  -0.00031743, -0.00027482, -0.00023125, -0.00018697, -0.00014222, -0.00009725, -0.00005229, -0.00000756,
  0.00003672, 0.00008032, 0.00012304, 0.00016469, 0.00020507, 0.00024402, 0.00028135, 0.00031693,
  0.00035061, 0.00038226, 0.00041176, 0.00043902, 0.00046394, 0.00048646, 0.00050650, 0.00052403,
  0.00053901, 0.00055141, 0.00056124, 0.00056851, 0.00057322, 0.00057542, 0.00057514, 0.00057245,
  0.00056740, 0.00056008, 0.00055058, 0.00053898, 0.00052540, 0.00050994, 0.00049273, 0.00047389,
  0.00045355, 0.00043184, 0.00040891, 0.00038489, 0.00035993, 0.00033419, 0.00030779, 0.00028090,
  0.00025365, 0.00022620, 0.00019868, 0.00017122, 0.00014398, 0.00011707, 0.00009063, 0.00006478,
  0.00003962, 0.00001528, -0.00000815, -0.00003058, -0.00005191, -0.00007207, -0.00009098, -0.00010858,
  -0.00012482, -0.00013965, -0.00015303, -0.00016493, -0.00017533, -0.00018423, -0.00019161, -0.00019748,];

class BitWriter {
  bytes: number[] = [];
  private acc = 0;
  private accBits = 0;
  write(value: number, bits: number) {
    for (let i = bits - 1; i >= 0; i--) {
      this.acc = (this.acc << 1) | ((value >> i) & 1);
      this.accBits++;
      if (this.accBits === 8) {
        this.bytes.push(this.acc & 0xff);
        this.acc = 0;
        this.accBits = 0;
      }
    }
  }
  finish(totalBytes: number): Uint8Array {
    if (this.accBits > 0) {
      this.bytes.push((this.acc << (8 - this.accBits)) & 0xff);
      this.acc = 0;
      this.accBits = 0;
    }
    const out = new Uint8Array(totalBytes);
    out.set(this.bytes.slice(0, totalBytes));
    return out;
  }
}

/** Polyphase analysis: returns [32][36 * frames] subband samples. */
function analyze(input: Float32Array, frames: number): Float32Array[] {
  const padded = new Float32Array(frames * 1152 + 1024);
  padded.set(input.subarray(0, frames * 1152), 512);
  // Modulation matrix rows, precomputed once per call.
  const matrix: Float32Array[] = [];
  for (let sb = 0; sb < 32; sb++) {
    const row = new Float32Array(512);
    for (let t = 0; t < 512; t++) {
      row[t] = PROTOTYPE[t] * Math.cos(((2 * sb + 1) * (t - 16) * Math.PI) / 64);
    }
    matrix.push(row);
  }
  const out: Float32Array[] = Array.from({ length: 32 }, () =>
    new Float32Array(frames * 36)
  );
  for (let m = 0; m < frames * 36; m++) {
    const base = 512 + 32 * m;
    for (let sb = 0; sb < 32; sb++) {
      const row = matrix[sb];
      let sum = 0;
      // seg[t] = x[32m - t]
      for (let t = 0; t < 512; t++) sum += row[t] * padded[base - t];
      out[sb][m] = sum;
    }
  }
  return out;
}

export const MP3_BITRATES_STEREO = [160, 192, 256, 320] as const;
export const MP3_BITRATES_MONO = [96, 128, 160, 192] as const;

const BITRATE_INDEX: Record<number, number> = {
  32: 1, 48: 2, 56: 3, 64: 4, 80: 5, 96: 6, 112: 7, 128: 8, 160: 9,
  192: 10, 224: 11, 256: 12, 320: 13, 384: 14,
};

/** Header facts for tests/UI: 4-byte MPEG-1 Layer II frame header. */
export function mp3FrameHeader(bitrateKbps: number, channels: number, padding: boolean): number {
  const mode = channels === 1 ? 3 : 0;
  return (
    (0xfff << 20) |
    (1 << 19) | // MPEG-1
    (2 << 17) | // Layer II
    (1 << 16) | // no CRC
    ((BITRATE_INDEX[bitrateKbps] || 12) << 12) |
    (0 << 10) | // 44.1 kHz
    ((padding ? 1 : 0) << 9) |
    (mode << 6) |
    (1 << 2) // original
  );
}

export function encodeMp3Layer2(
  channels: Float32Array[],
  sampleRate: number,
  bitrateKbps: number
): Uint8Array {
  if (sampleRate !== 44100) {
    throw new Error(`MP3 (Layer II) encoder needs 44.1 kHz audio, got ${sampleRate} Hz.`);
  }
  const nch = Math.min(2, Math.max(1, channels.length));
  const length = channels[0]?.length || 0;
  const frames = Math.max(1, Math.ceil(length / 1152));
  const subs = channels.slice(0, nch).map((ch) => analyze(ch, frames));
  const exactFrameBytes = (144 * bitrateKbps * 1000) / 44100;
  const chunks: Uint8Array[] = [];
  let padAcc = 0;

  for (let f = 0; f < frames; f++) {
    padAcc += exactFrameBytes - Math.floor(exactFrameBytes);
    const padding = padAcc >= 1;
    if (padding) padAcc -= 1;
    const frameBytes = Math.floor(exactFrameBytes) + (padding ? 1 : 0);

    // Per-subband/channel maxima (frame and per group of 12).
    const mx: number[][] = [];
    const gmx: number[][][] = [];
    for (let sb = 0; sb < 30; sb++) {
      mx.push([]);
      gmx.push([]);
      for (let ch = 0; ch < nch; ch++) {
        let frameMax = 0;
        const groups = [0, 0, 0];
        for (let i = 0; i < 36; i++) {
          const v = Math.abs(subs[ch][sb][f * 36 + i]);
          if (v > frameMax) frameMax = v;
          const gr = Math.floor(i / 12);
          if (v > groups[gr]) groups[gr] = v;
        }
        mx[sb].push(frameMax);
        gmx[sb].push(groups);
      }
    }
    // One scalefactor per frame, or three when the level moves a lot.
    const scfsi: number[][] = [];
    for (let sb = 0; sb < 30; sb++) {
      scfsi.push([]);
      for (let ch = 0; ch < nch; ch++) {
        const g = gmx[sb][ch];
        const ratio = Math.max(...g) / Math.max(Math.min(...g), 1e-6);
        scfsi[sb].push(mx[sb][ch] > 1e-4 && ratio > 2.5 ? 0 : 2);
      }
    }
    const sfCount = (sb: number, ch: number) => (scfsi[sb][ch] === 0 ? 3 : 1);
    const headBits =
      32 + ALLOC_BITS.reduce((a, b) => a + b, 0) * nch;
    const budget = frameBytes * 8 - headBits;
    const alloc: number[][] = Array.from({ length: 30 }, () => new Array(nch).fill(0));
    const cost = (sb: number, ch: number, a: number) =>
      a === 0 ? 0 : 2 + 6 * sfCount(sb, ch) + sampleBits(sb, a);
    // Greedy allocation: each step buys the largest noise-to-mask
    // reduction per bit.
    for (;;) {
      let cur = 0;
      for (let sb = 0; sb < 30; sb++)
        for (let ch = 0; ch < nch; ch++) cur += cost(sb, ch, alloc[sb][ch]);
      let bestSb = -1;
      let bestCh = -1;
      let bestGain = 0;
      for (let sb = 0; sb < 30; sb++) {
        for (let ch = 0; ch < nch; ch++) {
          const a = alloc[sb][ch];
          if (a >= MAX_ALLOC[sb]) continue;
          const dc = cost(sb, ch, a + 1) - cost(sb, ch, a);
          if (cur + dc > budget) continue;
          const sf = mx[sb][ch] * 1.02 + 1e-9;
          const curNoise = sf / (a > 0 ? levelsFor(sb, a) : 1);
          const newNoise = sf / levelsFor(sb, a + 1);
          const mask = Math.max(
            Math.pow(10, ATH_DB[sb] / 20),
            mx[sb][ch] * Math.pow(10, -16 / 20)
          );
          const gain = (curNoise - newNoise) / mask / Math.max(dc, 1);
          if (gain > bestGain) {
            bestGain = gain;
            bestSb = sb;
            bestCh = ch;
          }
        }
      }
      if (bestSb < 0) break;
      alloc[bestSb][bestCh]++;
    }

    const bw = new BitWriter();
    bw.write(mp3FrameHeader(bitrateKbps, nch, padding), 32);
    for (let sb = 0; sb < 30; sb++)
      for (let ch = 0; ch < nch; ch++) bw.write(alloc[sb][ch], ALLOC_BITS[sb]);
    for (let sb = 0; sb < 30; sb++)
      for (let ch = 0; ch < nch; ch++)
        if (alloc[sb][ch]) bw.write(scfsi[sb][ch], 2);
    const sfVal: number[][][] = [];
    for (let sb = 0; sb < 30; sb++) {
      sfVal.push([]);
      for (let ch = 0; ch < nch; ch++) {
        sfVal[sb].push([1, 1, 1]);
        if (!alloc[sb][ch]) continue;
        const groups = scfsi[sb][ch] === 0 ? [0, 1, 2] : [0];
        for (const gr of groups) {
          const m = scfsi[sb][ch] === 0 ? gmx[sb][ch][gr] : mx[sb][ch];
          let idx = 0;
          while (idx < 62 && Math.pow(2, 1 - (idx + 1) / 3) >= m) idx++;
          const v = Math.pow(2, 1 - idx / 3);
          if (scfsi[sb][ch] === 0) sfVal[sb][ch][gr] = v;
          else sfVal[sb][ch] = [v, v, v];
          bw.write(idx, 6);
        }
      }
    }
    // Quantize (decoder requantizes with C = levels/(levels-1)).
    const quantized = new Map<string, Int32Array>();
    for (let sb = 0; sb < 30; sb++) {
      for (let ch = 0; ch < nch; ch++) {
        if (!alloc[sb][ch]) continue;
        const lv = levelsFor(sb, alloc[sb][ch]);
        const c = lv / (lv - 1);
        const q = new Int32Array(36);
        for (let i = 0; i < 36; i++) {
          const gr = Math.floor(i / 12);
          const seg = subs[ch][sb][f * 36 + i] / sfVal[sb][ch][gr] / c;
          q[i] = Math.max(0, Math.min(lv - 1, Math.floor(((seg + 1) / 2) * lv)));
        }
        quantized.set(`${sb}:${ch}`, q);
      }
    }
    // Transmission order: group, triplet, subband, channel, samples.
    for (let gr = 0; gr < 3; gr++) {
      for (let tr = 0; tr < 4; tr++) {
        for (let sb = 0; sb < 30; sb++) {
          for (let ch = 0; ch < nch; ch++) {
            if (!alloc[sb][ch]) continue;
            const lv = levelsFor(sb, alloc[sb][ch]);
            const q = quantized.get(`${sb}:${ch}`) as Int32Array;
            const base = gr * 12 + tr * 3;
            if (lv === 3 || lv === 5 || lv === 9) {
              bw.write(q[base] + lv * q[base + 1] + lv * lv * q[base + 2], groupBits(lv));
            } else {
              const bpc = Math.ceil(Math.log2(lv + 1));
              bw.write(q[base], bpc);
              bw.write(q[base + 1], bpc);
              bw.write(q[base + 2], bpc);
            }
          }
        }
      }
    }
    chunks.push(bw.finish(frameBytes));
  }
  const total = chunks.reduce((a, c) => a + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}
