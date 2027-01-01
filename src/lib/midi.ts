import type {
  AudioToMidiMode,
  ChordBar,
  MidiInstrumentId,
  MidiLaneData,
  MidiNote,
} from '../types/studio';
import { mixToMono, segmentNotes, trackPitch } from './autoTune';

/**
 * MIDI core — pure logic shared by the piano-roll UI, live controller,
 * offline render and tests.
 *
 * Honesty notes (stated in the UI):
 * - Audio→MIDI monophonic modes use the same YIN F0 tracker as auto-tune.
 * - Polyphonic mode is best-effort spectral-peak tracking with a
 *   confidence number; dense mixes will produce wrong/extra notes.
 * - Drum mode classifies onsets by band energy (kick/snare/hat).
 * - Built-in instruments are simple synthesized voices, not samples.
 */

let noteSeq = 0;
export function newMidiNoteId(): string {
  noteSeq += 1;
  return `note-${Date.now()}-${noteSeq}-${Math.random().toString(36).slice(2, 7)}`;
}

export const MIDI_INSTRUMENTS: { id: MidiInstrumentId; label: string; gmProgram: number }[] = [
  { id: 'piano', label: 'Piano', gmProgram: 0 },
  { id: 'strings', label: 'Strings', gmProgram: 48 },
  { id: 'bass', label: 'Bass', gmProgram: 33 },
  { id: 'synth', label: 'Synth', gmProgram: 81 },
  { id: 'drums', label: 'Drums', gmProgram: 0 },
  { id: 'santur', label: 'Santur (pluck)', gmProgram: 15 },
];

export function instrumentForTrackClass(trackClass: string): MidiInstrumentId {
  if (trackClass === 'drums' || trackClass === 'percussion') return 'drums';
  if (trackClass === 'bass') return 'bass';
  if (trackClass === 'strings') return 'strings';
  if (trackClass === 'synth' || trackClass === 'fx') return 'synth';
  if (trackClass === 'guitar') return 'santur';
  return 'piano';
}

export function modeForTrackClass(trackClass: string): AudioToMidiMode {
  if (trackClass === 'drums' || trackClass === 'percussion') return 'drums';
  if (trackClass === 'bass') return 'bass';
  if (trackClass === 'vocals' || trackClass === 'backing_vocals') return 'vocal';
  return 'melodic';
}

export const clampNote = (n: MidiNote): MidiNote => ({
  ...n,
  pitch: Math.max(0, Math.min(127, Math.round(n.pitch))),
  startSec: Math.max(0, n.startSec),
  durationSec: Math.max(0.03, n.durationSec),
  velocity: Math.max(1, Math.min(127, Math.round(n.velocity))),
});

export const sortNotes = (notes: MidiNote[]): MidiNote[] =>
  [...notes].map(clampNote).sort((a, b) => a.startSec - b.startSec || a.pitch - b.pitch);

/** Quantize note starts (and optionally ends) to a beat subdivision. */
export function quantizeNotes(
  notes: MidiNote[],
  bpm: number,
  subdivision = 4,
  strength = 1,
  quantizeEnds = false
): MidiNote[] {
  if (!(bpm > 0) || subdivision <= 0) return sortNotes(notes);
  const grid = 60 / bpm / subdivision;
  const snap = (t: number) => t + (Math.round(t / grid) * grid - t) * Math.max(0, Math.min(1, strength));
  return sortNotes(
    notes.map((n) => {
      const startSec = snap(n.startSec);
      const end = quantizeEnds ? snap(n.startSec + n.durationSec) : startSec + n.durationSec;
      return { ...n, startSec, durationSec: Math.max(grid / 2, end - startSec) };
    })
  );
}

export function transposeNotes(notes: MidiNote[], semitones: number): MidiNote[] {
  return sortNotes(notes.map((n) => ({ ...n, pitch: n.pitch + semitones })));
}

// ---------------------------------------------------------------------------
// Audio → MIDI
// ---------------------------------------------------------------------------

function rmsAt(mono: Float32Array, sampleRate: number, startSec: number, endSec: number): number {
  const a = Math.max(0, Math.floor(startSec * sampleRate));
  const b = Math.min(mono.length, Math.ceil(endSec * sampleRate));
  if (b <= a) return 0;
  let sum = 0;
  for (let i = a; i < b; i += 1) sum += mono[i] * mono[i];
  return Math.sqrt(sum / (b - a));
}

const velocityFromRms = (rms: number) =>
  Math.max(20, Math.min(127, Math.round(30 + Math.min(1, rms * 3.2) * 97)));

function monophonicToMidi(
  channels: Float32Array[],
  sampleRate: number,
  mode: AudioToMidiMode
): MidiNote[] {
  const mono = mixToMono(channels);
  const frames = trackPitch(mono, sampleRate);
  const detected = segmentNotes(frames, mode === 'bass' ? 0.07 : 0.09);
  return sortNotes(
    detected
      .filter((d) => (mode === 'bass' ? d.midi <= 64 : d.midi >= 36))
      .map((d) => ({
        id: newMidiNoteId(),
        pitch: d.midi,
        startSec: Math.max(0, d.startSec - 0.03),
        durationSec: Math.max(0.06, d.endSec - d.startSec + 0.05),
        velocity: velocityFromRms(rmsAt(mono, sampleRate, d.startSec, d.endSec)),
        confidence: d.confidence,
      }))
  );
}

/** Iterative radix-2 FFT magnitude (power-of-two length). */
export function fftMagnitudes(frame: Float32Array): Float32Array {
  const n = frame.length;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    // Hann window
    re[i] = frame[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
  }
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cwr = 1;
      let cwi = 0;
      for (let j = 0; j < len / 2; j += 1) {
        const ur = re[i + j];
        const ui = im[i + j];
        const vr = re[i + j + len / 2] * cwr - im[i + j + len / 2] * cwi;
        const vi = re[i + j + len / 2] * cwi + im[i + j + len / 2] * cwr;
        re[i + j] = ur + vr;
        im[i + j] = ui + vi;
        re[i + j + len / 2] = ur - vr;
        im[i + j + len / 2] = ui - vi;
        const nwr = cwr * wr - cwi * wi;
        cwi = cwr * wi + cwi * wr;
        cwr = nwr;
      }
    }
  }
  const mags = new Float32Array(n / 2);
  for (let i = 0; i < n / 2; i += 1) mags[i] = Math.hypot(re[i], im[i]) / n;
  return mags;
}

function polyphonicToMidi(channels: Float32Array[], sampleRate: number): MidiNote[] {
  const mono = mixToMono(channels);
  const frameSize = 4096;
  const hop = 1024;
  const hopSec = hop / sampleRate;
  type Active = { start: number; last: number; peak: number; frames: number };
  const active = new Map<number, Active>();
  const notes: MidiNote[] = [];
  const close = (pitch: number, endSec: number) => {
    const a = active.get(pitch);
    if (!a) return;
    active.delete(pitch);
    if (endSec - a.start >= 0.09) {
      notes.push({
        id: newMidiNoteId(),
        pitch,
        startSec: a.start,
        durationSec: endSec - a.start,
        velocity: velocityFromRms(a.peak),
        // Spectral-peak tracking on real mixes is approximate by design.
        confidence: Math.min(0.75, 0.35 + a.frames * 0.03),
      });
    }
  };
  for (let start = 0; start + frameSize <= mono.length; start += hop) {
    const mags = fftMagnitudes(mono.subarray(start, start + frameSize));
    const timeSec = start / sampleRate;
    // Candidate fundamentals: local peaks mapped to MIDI 36..96, with
    // harmonic suppression (a peak explained by a lower fundamental's
    // harmonic series is not a separate note).
    const peaks: { pitch: number; mag: number }[] = [];
    for (let pitch = 36; pitch <= 96; pitch += 1) {
      const freq = 440 * Math.pow(2, (pitch - 69) / 12);
      const bin = Math.round((freq / sampleRate) * frameSize);
      if (bin < 2 || bin >= mags.length - 2) continue;
      const mag = Math.max(mags[bin - 1], mags[bin], mags[bin + 1]);
      if (mag > 0.012) peaks.push({ pitch, mag });
    }
    peaks.sort((a, b) => b.mag - a.mag);
    const chosen: { pitch: number; mag: number }[] = [];
    for (const peak of peaks) {
      const harmonicOf = chosen.some((c) => {
        const ratio = Math.pow(2, (peak.pitch - c.pitch) / 12);
        const nearest = Math.round(ratio);
        return nearest >= 2 && Math.abs(ratio - nearest) < 0.06 && peak.mag < c.mag * 0.9;
      });
      if (!harmonicOf && chosen.length < 6) chosen.push(peak);
    }
    const present = new Set(chosen.map((c) => c.pitch));
    for (const c of chosen) {
      const a = active.get(c.pitch);
      if (a) {
        a.last = timeSec;
        a.peak = Math.max(a.peak, c.mag * 4);
        a.frames += 1;
      } else {
        active.set(c.pitch, { start: timeSec, last: timeSec, peak: c.mag * 4, frames: 1 });
      }
    }
    for (const pitch of [...active.keys()]) {
      if (!present.has(pitch) && timeSec - active.get(pitch)!.last > hopSec * 2.5) {
        close(pitch, active.get(pitch)!.last + hopSec);
      }
    }
  }
  const endSec = mono.length / sampleRate;
  for (const pitch of [...active.keys()]) close(pitch, endSec);
  return sortNotes(notes);
}

/** GM percussion: 36 kick, 38 snare, 42 closed hat, 46 open hat, 49 crash. */
function drumsToMidi(channels: Float32Array[], sampleRate: number): MidiNote[] {
  const mono = mixToMono(channels);
  const hop = 512;
  const frameSize = 2048;
  const notes: MidiNote[] = [];
  let prevEnergy = 0;
  let lastOnset = -1;
  const bandEnergy = (mags: Float32Array, loHz: number, hiHz: number) => {
    const lo = Math.max(1, Math.floor((loHz / sampleRate) * frameSize));
    const hi = Math.min(mags.length - 1, Math.ceil((hiHz / sampleRate) * frameSize));
    let sum = 0;
    for (let i = lo; i <= hi; i += 1) sum += mags[i] * mags[i];
    return Math.sqrt(sum / Math.max(1, hi - lo));
  };
  for (let start = 0; start + frameSize <= mono.length; start += hop) {
    const frame = mono.subarray(start, start + frameSize);
    let energy = 0;
    for (let i = 0; i < frame.length; i += 1) energy += frame[i] * frame[i];
    energy = Math.sqrt(energy / frame.length);
    const timeSec = start / sampleRate;
    const isOnset = energy > 0.03 && energy > prevEnergy * 1.9 && timeSec - lastOnset > 0.07;
    if (isOnset) {
      lastOnset = timeSec;
      const mags = fftMagnitudes(frame);
      const low = bandEnergy(mags, 30, 160);
      const mid = bandEnergy(mags, 160, 2500);
      const high = bandEnergy(mags, 5000, 14000);
      const total = low + mid + high + 1e-9;
      let pitch = 38;
      let confidence = 0.55;
      if (low / total > 0.5) { pitch = 36; confidence = 0.8; }
      else if (high / total > 0.45) { pitch = energy > 0.22 ? 46 : 42; confidence = 0.7; }
      else if (mid / total > 0.4) { pitch = 38; confidence = 0.65; }
      notes.push({
        id: newMidiNoteId(),
        pitch,
        startSec: timeSec,
        durationSec: pitch === 46 || pitch === 49 ? 0.35 : 0.12,
        velocity: velocityFromRms(energy),
        channel: 9,
        confidence,
      });
    }
    prevEnergy = Math.max(energy, prevEnergy * 0.72);
  }
  return sortNotes(notes);
}

export interface AudioToMidiResult {
  notes: MidiNote[];
  confidence: number;
  mode: AudioToMidiMode;
}

export function audioToMidi(
  channels: Float32Array[],
  sampleRate: number,
  mode: AudioToMidiMode
): AudioToMidiResult {
  const notes =
    mode === 'drums'
      ? drumsToMidi(channels, sampleRate)
      : mode === 'polyphonic'
        ? polyphonicToMidi(channels, sampleRate)
        : monophonicToMidi(channels, sampleRate, mode);
  const confidence = notes.length
    ? notes.reduce((sum, n) => sum + (n.confidence ?? 0.5), 0) / notes.length
    : 0;
  return { notes, confidence, mode };
}

// ---------------------------------------------------------------------------
// Guide summary for Lego / generation
// ---------------------------------------------------------------------------

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const midiPitchName = (pitch: number) =>
  `${NOTE_NAMES[((pitch % 12) + 12) % 12]}${Math.floor(pitch / 12) - 1}`;

export function midiGuideSummary(
  notes: MidiNote[],
  bpm: number,
  beatsPerBar = 4
): { text: string; chords: ChordBar[]; keyLabel: string } {
  const pitched = notes.filter((n) => (n.channel ?? 0) !== 9);
  if (!pitched.length) return { text: '', chords: [], keyLabel: '' };
  const histogram = new Array(12).fill(0) as number[];
  for (const n of pitched) histogram[((n.pitch % 12) + 12) % 12] += n.durationSec;
  const rootPc = histogram.indexOf(Math.max(...histogram));
  const keyLabel = `${NOTE_NAMES[rootPc]} (from MIDI notes)`;
  const secPerBar = bpm > 0 ? (60 / bpm) * beatsPerBar : 2;
  const lastBar = Math.max(1, Math.ceil(Math.max(...pitched.map((n) => n.startSec + n.durationSec)) / secPerBar));
  const chords: ChordBar[] = [];
  for (let bar = 1; bar <= Math.min(64, lastBar); bar += 1) {
    const inBar = pitched.filter(
      (n) => n.startSec >= (bar - 1) * secPerBar && n.startSec < bar * secPerBar
    );
    if (!inBar.length) continue;
    const hist = new Array(12).fill(0) as number[];
    for (const n of inBar) hist[((n.pitch % 12) + 12) % 12] += n.durationSec;
    const root = hist.indexOf(Math.max(...hist));
    const minor = hist[(root + 3) % 12] > hist[(root + 4) % 12];
    chords.push({ bar, root: NOTE_NAMES[root], quality: minor ? 'min' : 'maj' });
  }
  const melody = [...pitched]
    .sort((a, b) => a.startSec - b.startSec)
    .slice(0, 24)
    .map((n) => midiPitchName(n.pitch))
    .join(' ');
  const range = `${midiPitchName(Math.min(...pitched.map((n) => n.pitch)))}–${midiPitchName(Math.max(...pitched.map((n) => n.pitch)))}`;
  const text =
    `MIDI guide: key center ${NOTE_NAMES[rootPc]}, range ${range}, ` +
    `${pitched.length} notes, melody starts ${melody}. ` +
    `Chords per bar: ${chords.map((c) => `${c.bar}:${c.root}${c.quality === 'min' ? 'm' : ''}`).join(' ')}`;
  return { text, chords, keyLabel };
}

// ---------------------------------------------------------------------------
// Standard MIDI File write / parse (own code, no dependency)
// ---------------------------------------------------------------------------

function varLen(value: number): number[] {
  const bytes = [value & 0x7f];
  let v = Math.floor(value / 128);
  while (v > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  return bytes;
}

export function writeSmf(
  notes: MidiNote[],
  options: { bpm: number; instrument: MidiInstrumentId; name?: string; ppq?: number }
): Uint8Array {
  const ppq = options.ppq || 480;
  const secToTick = (sec: number) => Math.round((sec * options.bpm * ppq) / 60);
  const isDrums = options.instrument === 'drums';
  const channel = isDrums ? 9 : 0;
  type Ev = { tick: number; bytes: number[]; order: number };
  const events: Ev[] = [];
  const mpq = Math.round(60_000_000 / Math.max(20, options.bpm));
  events.push({ tick: 0, order: 0, bytes: [0xff, 0x51, 0x03, (mpq >> 16) & 0xff, (mpq >> 8) & 0xff, mpq & 0xff] });
  if (options.name) {
    const nameBytes = [...new TextEncoder().encode(options.name.slice(0, 64))];
    events.push({ tick: 0, order: 1, bytes: [0xff, 0x03, ...varLen(nameBytes.length), ...nameBytes] });
  }
  const program = MIDI_INSTRUMENTS.find((i) => i.id === options.instrument)?.gmProgram ?? 0;
  if (!isDrums) events.push({ tick: 0, order: 2, bytes: [0xc0 | channel, program] });
  for (const n of sortNotes(notes)) {
    const ch = n.channel ?? channel;
    const onTick = secToTick(n.startSec);
    const offTick = Math.max(onTick + 1, secToTick(n.startSec + n.durationSec));
    events.push({ tick: onTick, order: 4, bytes: [0x90 | ch, n.pitch, n.velocity] });
    events.push({ tick: offTick, order: 3, bytes: [0x80 | ch, n.pitch, 0] });
  }
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);
  const track: number[] = [];
  let lastTick = 0;
  for (const ev of events) {
    track.push(...varLen(Math.max(0, ev.tick - lastTick)), ...ev.bytes);
    lastTick = ev.tick;
  }
  track.push(0x00, 0xff, 0x2f, 0x00);
  const header = [
    0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1,
    (ppq >> 8) & 0xff, ppq & 0xff,
    0x4d, 0x54, 0x72, 0x6b,
    (track.length >>> 24) & 0xff, (track.length >>> 16) & 0xff,
    (track.length >>> 8) & 0xff, track.length & 0xff,
  ];
  return new Uint8Array([...header, ...track]);
}

export interface ParsedSmf {
  notes: MidiNote[];
  bpm: number;
  name?: string;
  isDrums: boolean;
}

export function parseSmf(bytes: Uint8Array): ParsedSmf {
  const text = (a: number, b: number) => String.fromCharCode(...bytes.subarray(a, b));
  if (bytes.length < 14 || text(0, 4) !== 'MThd') throw new Error('Not a Standard MIDI File (.mid).');
  const u16 = (o: number) => (bytes[o] << 8) | bytes[o + 1];
  const u32 = (o: number) => ((bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3]) >>> 0;
  const trackCount = u16(10);
  const division = u16(12);
  if (division & 0x8000) throw new Error('SMPTE-time MIDI files are not supported yet.');
  const ppq = division || 480;
  let offset = 8 + u32(4);
  let bpm = 120;
  let name: string | undefined;
  type Raw = { pitch: number; channel: number; startTick: number; endTick: number; velocity: number };
  const raw: Raw[] = [];
  const tempoMap: { tick: number; mpq: number }[] = [{ tick: 0, mpq: 500_000 }];
  for (let t = 0; t < trackCount && offset + 8 <= bytes.length; t += 1) {
    if (text(offset, offset + 4) !== 'MTrk') break;
    const length = u32(offset + 4);
    let pos = offset + 8;
    const end = Math.min(bytes.length, pos + length);
    let tick = 0;
    let running = 0;
    const open = new Map<string, { startTick: number; velocity: number }[]>();
    const readVar = () => {
      let value = 0;
      while (pos < end) {
        const b = bytes[pos];
        pos += 1;
        value = (value << 7) | (b & 0x7f);
        if (!(b & 0x80)) break;
      }
      return value;
    };
    while (pos < end) {
      tick += readVar();
      if (pos >= end) break;
      let status = bytes[pos];
      if (status & 0x80) {
        pos += 1;
        if (status < 0xf0) running = status;
      } else {
        status = running;
      }
      if (status === 0xff) {
        const type = bytes[pos];
        pos += 1;
        const len = readVar();
        if (type === 0x51 && len === 3) {
          const mpq = (bytes[pos] << 16) | (bytes[pos + 1] << 8) | bytes[pos + 2];
          tempoMap.push({ tick, mpq });
          if (tempoMap.length === 2) bpm = 60_000_000 / mpq;
        } else if (type === 0x03 && !name) {
          name = new TextDecoder().decode(bytes.subarray(pos, pos + len));
        }
        pos += len;
      } else if (status === 0xf0 || status === 0xf7) {
        pos += readVar();
      } else {
        const kind = status & 0xf0;
        const channel = status & 0x0f;
        const d1 = bytes[pos];
        const d2 = kind === 0xc0 || kind === 0xd0 ? 0 : bytes[pos + 1];
        pos += kind === 0xc0 || kind === 0xd0 ? 1 : 2;
        if (kind === 0x90 && d2 > 0) {
          const key = `${channel}:${d1}`;
          const list = open.get(key) || [];
          list.push({ startTick: tick, velocity: d2 });
          open.set(key, list);
        } else if (kind === 0x80 || (kind === 0x90 && d2 === 0)) {
          const key = `${channel}:${d1}`;
          const list = open.get(key);
          const started = list?.shift();
          if (started) {
            raw.push({ pitch: d1, channel, startTick: started.startTick, endTick: tick, velocity: started.velocity });
          }
        }
      }
    }
    offset = end;
  }
  tempoMap.sort((a, b) => a.tick - b.tick);
  const tickToSec = (tick: number) => {
    let sec = 0;
    for (let i = 0; i < tempoMap.length; i += 1) {
      const segStart = tempoMap[i].tick;
      const segEnd = i + 1 < tempoMap.length ? tempoMap[i + 1].tick : tick;
      if (tick <= segStart) break;
      sec += ((Math.min(tick, segEnd) - segStart) / ppq) * (tempoMap[i].mpq / 1_000_000);
      if (tick <= segEnd) break;
    }
    return sec;
  };
  const notes = sortNotes(
    raw.map((r) => ({
      id: newMidiNoteId(),
      pitch: r.pitch,
      channel: r.channel,
      startSec: tickToSec(r.startTick),
      durationSec: Math.max(0.03, tickToSec(r.endTick) - tickToSec(r.startTick)),
      velocity: r.velocity,
    }))
  );
  return { notes, bpm: Math.round(bpm * 10) / 10, name, isDrums: notes.some((n) => n.channel === 9) };
}

// ---------------------------------------------------------------------------
// Built-in synth render (pure DSP, identical for preview/export/tests)
// ---------------------------------------------------------------------------

interface VoiceSpec {
  harmonics: number[];
  attackSec: number;
  decayTau: number;
  sustain: number;
  releaseSec: number;
  noiseMix: number;
}

const VOICES: Record<MidiInstrumentId, VoiceSpec> = {
  piano: { harmonics: [1, 0.55, 0.28, 0.14, 0.06], attackSec: 0.004, decayTau: 0.55, sustain: 0.25, releaseSec: 0.18, noiseMix: 0.02 },
  strings: { harmonics: [1, 0.6, 0.4, 0.25, 0.15, 0.08], attackSec: 0.09, decayTau: 2.5, sustain: 0.85, releaseSec: 0.3, noiseMix: 0 },
  bass: { harmonics: [1, 0.35, 0.12], attackSec: 0.006, decayTau: 0.4, sustain: 0.55, releaseSec: 0.12, noiseMix: 0 },
  synth: { harmonics: [1, 0.5, 0.33, 0.25, 0.2, 0.16], attackSec: 0.01, decayTau: 1.2, sustain: 0.7, releaseSec: 0.2, noiseMix: 0 },
  santur: { harmonics: [1, 0.7, 0.45, 0.3, 0.18, 0.1], attackSec: 0.002, decayTau: 0.32, sustain: 0.08, releaseSec: 0.25, noiseMix: 0.05 },
  drums: { harmonics: [1], attackSec: 0.001, decayTau: 0.1, sustain: 0, releaseSec: 0.05, noiseMix: 1 },
};

let noiseSeed = 22222;
function noise(): number {
  noiseSeed = (noiseSeed * 1103515245 + 12345) & 0x7fffffff;
  return (noiseSeed / 0x40000000) - 1;
}

function renderDrumHit(out: Float32Array, start: number, pitch: number, velocity: number, sampleRate: number) {
  const amp = (velocity / 127) * 0.9;
  const dur = pitch === 46 || pitch === 49 ? 0.5 : pitch === 36 ? 0.28 : 0.18;
  const frames = Math.min(out.length - start, Math.floor(dur * sampleRate));
  let lp = 0;
  for (let i = 0; i < frames; i += 1) {
    const t = i / sampleRate;
    let sample = 0;
    if (pitch === 36) {
      const freq = 120 * Math.exp(-t * 28) + 42;
      sample = Math.sin(2 * Math.PI * freq * t) * Math.exp(-t * 16);
    } else if (pitch === 38 || pitch === 40) {
      lp += 0.35 * (noise() - lp);
      sample = (lp * 1.6 + Math.sin(2 * Math.PI * 190 * t) * 0.5) * Math.exp(-t * 22);
    } else {
      const hp = noise() - lp;
      lp += 0.08 * (noise() - lp);
      sample = hp * Math.exp(-t * (pitch === 46 || pitch === 49 ? 7 : 45));
    }
    out[start + i] += sample * amp;
  }
}

export function renderMidiToChannels(
  notes: MidiNote[],
  instrument: MidiInstrumentId,
  options: { sampleRate?: number; durationSec?: number; pitchBendSemitones?: number } = {}
): { channels: Float32Array[]; sampleRate: number } {
  const sampleRate = options.sampleRate || 44100;
  const lastEnd = notes.reduce((m, n) => Math.max(m, n.startSec + n.durationSec), 0);
  const durationSec = Math.max(0.1, options.durationSec || lastEnd + 0.6);
  const frames = Math.ceil(durationSec * sampleRate);
  const mono = new Float32Array(frames);
  const voice = VOICES[instrument];
  const bend = Math.pow(2, (options.pitchBendSemitones || 0) / 12);
  for (const note of sortNotes(notes)) {
    const start = Math.floor(note.startSec * sampleRate);
    if (start >= frames) continue;
    if (instrument === 'drums' || note.channel === 9) {
      renderDrumHit(mono, start, note.pitch, note.velocity, sampleRate);
      continue;
    }
    const freq = 440 * Math.pow(2, (note.pitch - 69) / 12) * bend;
    const amp = (note.velocity / 127) * 0.32;
    const totalSec = note.durationSec + voice.releaseSec;
    const count = Math.min(frames - start, Math.ceil(totalSec * sampleRate));
    const harmonicSum = voice.harmonics.reduce((a, b) => a + b, 0);
    for (let i = 0; i < count; i += 1) {
      const t = i / sampleRate;
      let env: number;
      if (t < voice.attackSec) env = t / voice.attackSec;
      else if (t <= note.durationSec) {
        env = voice.sustain + (1 - voice.sustain) * Math.exp(-(t - voice.attackSec) / voice.decayTau);
      } else {
        const atRelease =
          voice.sustain + (1 - voice.sustain) * Math.exp(-Math.max(0, note.durationSec - voice.attackSec) / voice.decayTau);
        env = atRelease * Math.exp(-(t - note.durationSec) / (voice.releaseSec / 3));
      }
      let sample = 0;
      for (let h = 0; h < voice.harmonics.length; h += 1) {
        sample += voice.harmonics[h] * Math.sin(2 * Math.PI * freq * (h + 1) * t);
      }
      sample /= harmonicSum;
      if (voice.noiseMix > 0) sample += noise() * voice.noiseMix * Math.exp(-t * 60);
      mono[start + i] += sample * env * amp;
    }
  }
  // Gentle peak guard so stacked notes do not clip the render.
  let peak = 0;
  for (const v of mono) peak = Math.max(peak, Math.abs(v));
  if (peak > 0.95) {
    const scale = 0.95 / peak;
    for (let i = 0; i < mono.length; i += 1) mono[i] *= scale;
  }
  return { channels: [mono, new Float32Array(mono)], sampleRate };
}

export function makeMidiLaneData(
  notes: MidiNote[],
  instrument: MidiInstrumentId,
  source: MidiLaneData['source'],
  extra: Partial<MidiLaneData> = {}
): MidiLaneData {
  return { notes: sortNotes(notes), instrument, source, ...extra };
}

// ---------------------------------------------------------------------------
// MIDI controller mapping (pure decisions; Web MIDI wiring in the panel)
// ---------------------------------------------------------------------------

export type ControllerTarget =
  | 'playPause'
  | 'stop'
  | 'metronome'
  | 'laneVolume'
  | 'lanePan'
  | 'reverbSend'
  | 'delaySend'
  | 'sidechainAmount';

export interface ControllerMapping {
  target: ControllerTarget;
  /** CC number, or note number for button targets. */
  control: number;
  kind: 'cc' | 'note';
  channel: number;
}

export const CONTROLLER_TARGETS: { id: ControllerTarget; label: string; kind: 'cc' | 'note' }[] = [
  { id: 'playPause', label: 'Play / Pause', kind: 'note' },
  { id: 'stop', label: 'Stop', kind: 'note' },
  { id: 'metronome', label: 'Metronome', kind: 'note' },
  { id: 'laneVolume', label: 'Selected lane volume', kind: 'cc' },
  { id: 'lanePan', label: 'Selected lane pan', kind: 'cc' },
  { id: 'reverbSend', label: 'Reverb send', kind: 'cc' },
  { id: 'delaySend', label: 'Delay send', kind: 'cc' },
  { id: 'sidechainAmount', label: 'Sidechain amount', kind: 'cc' },
];

export interface MidiMessageInfo {
  kind: 'noteOn' | 'noteOff' | 'cc' | 'pitchBend' | 'other';
  channel: number;
  note: number;
  velocity: number;
  control: number;
  value: number;
  /** -1..1 for pitch bend. */
  bend: number;
}

export function parseMidiMessage(data: ArrayLike<number>): MidiMessageInfo {
  const status = data[0] || 0;
  const kind = status & 0xf0;
  const channel = status & 0x0f;
  const d1 = data[1] || 0;
  const d2 = data[2] || 0;
  if (kind === 0x90 && d2 > 0) return { kind: 'noteOn', channel, note: d1, velocity: d2, control: 0, value: d2, bend: 0 };
  if (kind === 0x80 || (kind === 0x90 && d2 === 0)) return { kind: 'noteOff', channel, note: d1, velocity: d2, control: 0, value: 0, bend: 0 };
  if (kind === 0xb0) return { kind: 'cc', channel, note: 0, velocity: 0, control: d1, value: d2, bend: 0 };
  if (kind === 0xe0) {
    const raw = d1 | (d2 << 7);
    return { kind: 'pitchBend', channel, note: 0, velocity: 0, control: 0, value: raw, bend: (raw - 8192) / 8192 };
  }
  return { kind: 'other', channel, note: d1, velocity: d2, control: d1, value: d2, bend: 0 };
}

/** Which mapped action (if any) a message triggers, with scaled value. */
export function controllerAction(
  mappings: ControllerMapping[],
  msg: MidiMessageInfo
): { target: ControllerTarget; value: number } | null {
  for (const mapping of mappings) {
    if (mapping.channel !== msg.channel) continue;
    if (mapping.kind === 'cc' && msg.kind === 'cc' && mapping.control === msg.control) {
      const unit = msg.value / 127;
      return { target: mapping.target, value: mapping.target === 'lanePan' ? unit * 2 - 1 : unit };
    }
    if (mapping.kind === 'note' && msg.kind === 'noteOn' && mapping.control === msg.note) {
      return { target: mapping.target, value: 1 };
    }
  }
  return null;
}

export function learnMapping(
  mappings: ControllerMapping[],
  target: ControllerTarget,
  msg: MidiMessageInfo
): ControllerMapping[] | null {
  const def = CONTROLLER_TARGETS.find((t) => t.id === target);
  if (!def) return null;
  if (def.kind === 'cc' && msg.kind !== 'cc') return null;
  if (def.kind === 'note' && msg.kind !== 'noteOn') return null;
  const next: ControllerMapping = {
    target,
    kind: def.kind,
    channel: msg.channel,
    control: def.kind === 'cc' ? msg.control : msg.note,
  };
  return [...mappings.filter((m) => m.target !== target), next];
}

export function sanitizeControllerMappings(raw: unknown): ControllerMapping[] {
  if (!Array.isArray(raw)) return [];
  const valid = new Set(CONTROLLER_TARGETS.map((t) => t.id));
  return raw.filter(
    (m): m is ControllerMapping =>
      Boolean(m) &&
      typeof m === 'object' &&
      valid.has((m as ControllerMapping).target) &&
      Number.isFinite((m as ControllerMapping).control) &&
      ((m as ControllerMapping).kind === 'cc' || (m as ControllerMapping).kind === 'note')
  );
}

/** Honest Web MIDI availability state for the UI. */
export function webMidiState(hasApi: boolean, error?: string | null): { ok: boolean; message: string } {
  if (!hasApi) {
    return {
      ok: false,
      message:
        'Web MIDI is not available in this WebView. MIDI controllers need a Chromium WebView2 with MIDI permission; audio→MIDI, piano-roll editing and .mid import/export still work.',
    };
  }
  if (error) return { ok: false, message: `MIDI access was refused or failed: ${error}` };
  return { ok: true, message: 'MIDI access granted.' };
}
