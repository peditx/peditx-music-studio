import type { AceTrackClass, StemTrack, StudioTrack, SynthEffects } from '../types/studio';

const NOTE_FREQS: Record<string, number> = {
  C: 261.63,
  'C#': 277.18,
  Db: 277.18,
  D: 293.66,
  Eb: 311.13,
  E: 329.63,
  F: 349.23,
  'F#': 369.99,
  Gb: 369.99,
  G: 392.0,
  Ab: 415.3,
  A: 440.0,
  Bb: 466.16,
  B: 493.88,
};

function parseKey(keyScale: string): { rootFreq: number; minor: boolean } {
  const parts = keyScale.trim().split(/\s+/);
  const root = parts[0] || 'C';
  const minor = (parts[1] || '').toLowerCase().startsWith('min');
  return { rootFreq: NOTE_FREQS[root] || 261.63, minor };
}

function semitone(freq: number, semi: number): number {
  return freq * Math.pow(2, semi / 12);
}

function createImpulseResponse(ctx: BaseAudioContext, duration = 2.0, decay = 2.4): AudioBuffer {
  const rate = ctx.sampleRate;
  const length = Math.floor(rate * duration);
  const impulse = ctx.createBuffer(2, length, rate);
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
    }
  }
  return impulse;
}

function buildStemGain(stem: StemTrack, anySolo: boolean): number {
  if (stem.muted) return 0;
  if (anySolo && !stem.solo) return 0;
  return stem.volume;
}

class StudioAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private filter: BiquadFilterNode | null = null;
  private analyser: AnalyserNode | null = null;
  private reverbNode: ConvolverNode | null = null;
  private reverbGain: GainNode | null = null;
  private delayNode: DelayNode | null = null;
  private delayGain: GainNode | null = null;
  private delayFeedback: GainNode | null = null;

  private audioEl: HTMLAudioElement | null = null;
  private timerId: number | null = null;
  private stepCount = 0;
  private playing = false;
  private currentTime = 0;
  private lastTick = 0;

  private activeTrack: StudioTrack | null = null;
  private effects: SynthEffects = {
    cutoff: 5400,
    resonance: 1.8,
    attack: 0.14,
    decay: 0.36,
    sustain: 0.68,
    release: 0.42,
    reverb: 0.28,
    delay: 0.2,
    chorus: 0.24,
    masterGain: 0.85,
  };
  private metronome = false;
  private repeat = false;
  private freqBins = new Uint8Array(64);
  private onTimeUpdate?: (time: number, ended: boolean) => void;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AC();
      this.filter = this.ctx.createBiquadFilter();
      this.filter.type = 'lowpass';
      this.filter.frequency.value = this.effects.cutoff;
      this.filter.Q.value = this.effects.resonance;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.effects.masterGain * 0.5;

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 128;
      this.analyser.smoothingTimeConstant = 0.78;
      this.freqBins = new Uint8Array(this.analyser.frequencyBinCount);

      this.reverbNode = this.ctx.createConvolver();
      this.reverbNode.buffer = createImpulseResponse(this.ctx, 1.8, 2.5);
      this.reverbGain = this.ctx.createGain();
      this.reverbGain.gain.value = this.effects.reverb * 0.45;

      this.delayNode = this.ctx.createDelay(1.0);
      this.delayNode.delayTime.value = 0.32;
      this.delayFeedback = this.ctx.createGain();
      this.delayFeedback.gain.value = 0.32;
      this.delayGain = this.ctx.createGain();
      this.delayGain.gain.value = this.effects.delay * 0.4;

      this.filter.connect(this.masterGain);
      this.filter.connect(this.reverbNode);
      this.reverbNode.connect(this.reverbGain);
      this.reverbGain.connect(this.masterGain);

      this.filter.connect(this.delayNode);
      this.delayNode.connect(this.delayFeedback);
      this.delayFeedback.connect(this.delayNode);
      this.delayNode.connect(this.delayGain);
      this.delayGain.connect(this.masterGain);

      this.masterGain.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  public setTimeListener(cb: (time: number, ended: boolean) => void) {
    this.onTimeUpdate = cb;
  }

  public setEffects(fx: SynthEffects) {
    this.effects = fx;
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.filter?.frequency.setTargetAtTime(Math.max(120, Math.min(14000, fx.cutoff)), now, 0.04);
    this.filter?.Q.setTargetAtTime(Math.max(0.5, Math.min(14, fx.resonance)), now, 0.04);
    this.masterGain?.gain.setTargetAtTime(fx.masterGain * 0.5, now, 0.04);
    this.reverbGain?.gain.setTargetAtTime(fx.reverb * 0.45, now, 0.05);
    this.delayGain?.gain.setTargetAtTime(fx.delay * 0.4, now, 0.05);
    if (this.activeTrack) {
      const beatSec = 60 / this.activeTrack.bpm;
      this.delayNode?.delayTime.setTargetAtTime(Math.min(0.9, beatSec * 0.75), now, 0.05);
    }
  }

  public setTrack(track: StudioTrack) {
    this.activeTrack = track;
    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl = null;
    }
    if (track.audioUrl) {
      this.audioEl = new Audio(track.audioUrl);
      this.audioEl.crossOrigin = 'anonymous';
      this.audioEl.volume = Math.min(1, this.effects.masterGain);
    }
  }

  public updateStems(stems: StemTrack[]) {
    if (this.activeTrack) {
      this.activeTrack = { ...this.activeTrack, stems };
    }
  }

  public setMetronome(enabled: boolean) {
    this.metronome = enabled;
  }

  public setRepeat(enabled: boolean) {
    this.repeat = enabled;
  }

  public seek(seconds: number) {
    if (!this.activeTrack) return;
    this.currentTime = Math.max(0, Math.min(this.activeTrack.duration, seconds));
    this.stepCount = Math.floor(this.currentTime / (60 / this.activeTrack.bpm / 4));
    if (this.audioEl && this.activeTrack.audioUrl) {
      try {
        this.audioEl.currentTime = this.currentTime;
      } catch {
        // Ignore seek error before metadata loads
      }
    }
    this.onTimeUpdate?.(this.currentTime, false);
  }

  public play(track: StudioTrack, startAt?: number) {
    const switching = this.activeTrack?.id !== track.id;
    if (switching) {
      this.setTrack(track);
      this.currentTime = startAt ?? 0;
    } else {
      this.activeTrack = track;
      if (startAt !== undefined) this.currentTime = startAt;
    }

    if (track.audioUrl && this.audioEl) {
      this.playing = true;
      this.audioEl.currentTime = this.currentTime;
      this.audioEl.volume = Math.min(1, this.effects.masterGain);
      void this.audioEl.play().catch(() => {});
      this.startProgressLoop();
      return;
    }

    this.ensureContext();
    this.playing = true;
    this.lastTick = performance.now();
    this.stepCount = Math.floor(this.currentTime / (60 / track.bpm / 4));
    this.startScheduler();
    this.startProgressLoop();
  }

  public pause() {
    this.playing = false;
    if (this.audioEl) {
      this.audioEl.pause();
    }
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
  }

  public stop() {
    this.pause();
    this.currentTime = 0;
    this.stepCount = 0;
    if (this.audioEl) {
      this.audioEl.currentTime = 0;
    }
    this.onTimeUpdate?.(0, false);
  }

  public getSpectrumData(): Uint8Array {
    if (this.analyser && this.playing && !this.activeTrack?.audioUrl) {
      this.analyser.getByteFrequencyData(this.freqBins);
      return this.freqBins;
    }
    // Gentle animated decay / idle bar floor when paused or remote audio plays
    for (let i = 0; i < this.freqBins.length; i++) {
      if (this.playing && this.activeTrack?.audioUrl) {
        const wave = Math.sin(performance.now() * 0.006 + i * 0.45) * 0.5 + 0.5;
        this.freqBins[i] = Math.floor(wave * 170 * Math.max(0.25, 1 - i / 70));
      } else {
        this.freqBins[i] = Math.max(0, Math.floor(this.freqBins[i] * 0.86));
      }
    }
    return this.freqBins;
  }

  private startProgressLoop() {
    if (this.timerId !== null) window.clearInterval(this.timerId);
    this.lastTick = performance.now();
    let accum = 0;

    this.timerId = window.setInterval(() => {
      if (!this.playing || !this.activeTrack) return;
      const now = performance.now();
      const dt = (now - this.lastTick) / 1000;
      this.lastTick = now;

      if (this.activeTrack.audioUrl && this.audioEl) {
        this.currentTime = this.audioEl.currentTime;
        if (this.audioEl.ended) {
          if (this.repeat) {
            this.audioEl.currentTime = 0;
            void this.audioEl.play();
          } else {
            this.pause();
            this.currentTime = 0;
            this.onTimeUpdate?.(0, true);
            return;
          }
        }
        this.onTimeUpdate?.(this.currentTime, false);
        return;
      }

      this.currentTime += dt;
      if (this.currentTime >= this.activeTrack.duration) {
        if (this.repeat) {
          this.currentTime = 0;
          this.stepCount = 0;
        } else {
          this.pause();
          this.currentTime = 0;
          this.onTimeUpdate?.(0, true);
          return;
        }
      }

      const sixteenthDur = 60 / this.activeTrack.bpm / 4;
      accum += dt;
      while (accum >= sixteenthDur) {
        accum -= sixteenthDur;
        this.triggerStep(this.stepCount, this.activeTrack);
        this.stepCount += 1;
      }

      this.onTimeUpdate?.(this.currentTime, false);
    }, 30);
  }

  private startScheduler() {
    // Scheduler runs seamlessly inside startProgressLoop
  }

  private triggerStep(step: number, track: StudioTrack) {
    if (!this.ctx || !this.filter) return;
    const now = this.ctx.currentTime;
    const { rootFreq, minor } = parseKey(track.keyScale);
    const bar = Math.floor(step / 16);
    const stepInBar = step % 16;
    const chordProg = minor ? [0, -4, -2, -5] : [0, -3, -7, -5];
    const chordRoot = semitone(rootFreq, chordProg[bar % 4]);
    const scale = minor ? [0, 2, 3, 5, 7, 8, 10, 12] : [0, 2, 4, 5, 7, 9, 11, 12];
    const anySolo = track.stems.some((s) => s.solo);

    if (this.metronome && stepInBar % 4 === 0) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.frequency.value = stepInBar === 0 ? 1240 : 880;
      g.gain.setValueAtTime(0.08, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
      osc.connect(g);
      g.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.05);
    }

    const byClass = (cls: AceTrackClass) =>
      track.stems
        .filter((s) => s.trackClass === cls)
        .reduce((acc, s) => Math.max(acc, buildStemGain(s, anySolo)), 0);

    // 1. Drums / Percussion
    const drumGain = Math.max(byClass('drums'), byClass('percussion'));
    if (drumGain > 0.01) {
      if (stepInBar === 0 || stepInBar === 6 || stepInBar === 8 || stepInBar === 14) {
        if (stepInBar !== 6 || bar % 2 === 1) {
          this.synthKick(this.ctx, this.filter, now, drumGain * 0.6);
        }
      }
      if (stepInBar === 4 || stepInBar === 12) {
        this.synthSnare(this.ctx, this.filter, now, drumGain * 0.3);
      }
      if (stepInBar % 2 === 0 || stepInBar === 15) {
        this.synthHat(this.ctx, this.filter, now, drumGain * (stepInBar % 4 === 2 ? 0.14 : 0.07));
      }
    }

    // 2. Bass
    const bassGain = byClass('bass');
    if (bassGain > 0.01 && (stepInBar === 0 || stepInBar === 3 || stepInBar === 8 || stepInBar === 11)) {
      this.synthTone(this.ctx, this.filter, now, chordRoot * 0.25, 'sawtooth', 0.24, bassGain * 0.28, 0.01);
    }

    // 3. Chords / Keyboard / Strings
    const padGain = Math.max(byClass('keyboard'), byClass('strings'), byClass('brass'));
    if (padGain > 0.01 && stepInBar === 0) {
      const third = minor ? 3 : 4;
      const chordNotes = [chordRoot * 0.5, semitone(chordRoot * 0.5, third), semitone(chordRoot * 0.5, 7)];
      const dur = (60 / track.bpm) * 3.8;
      chordNotes.forEach((f, idx) => {
        const detune = (idx - 1) * (this.effects.chorus * 12);
        this.synthTone(
          this.ctx!,
          this.filter!,
          now,
          f,
          'triangle',
          dur,
          padGain * 0.12,
          Math.max(0.04, this.effects.attack * 0.6),
          detune
        );
      });
    }

    // 4. Synth Lead
    const synthGain = byClass('synth');
    if (synthGain > 0.01 && [0, 2, 4, 7, 10, 12, 14].includes(stepInBar)) {
      const idx = (bar * 3 + stepInBar + track.seed) % scale.length;
      const freq = semitone(rootFreq, scale[idx]);
      this.synthTone(
        this.ctx,
        this.filter,
        now,
        freq,
        'sawtooth',
        0.16 + this.effects.release * 0.2,
        synthGain * 0.11,
        0.012,
        this.effects.chorus * 8
      );
    }

    // 5. Vocals / Backing Vocals melodic guide
    const vocalGain = Math.max(byClass('vocals'), byClass('backing vocals'));
    if (vocalGain > 0.01 && !track.instrumental && [0, 4, 6, 10, 12].includes(stepInBar)) {
      const melodyOffsets = minor ? [7, 10, 8, 7, 3] : [7, 9, 11, 7, 4];
      const mIdx = (stepInBar + bar) % melodyOffsets.length;
      const freq = semitone(rootFreq, melodyOffsets[mIdx]);
      this.synthTone(this.ctx, this.filter, now, freq, 'sine', 0.28 + this.effects.release * 0.25, vocalGain * 0.16, 0.05);
    }

    // 6. Guitar / Woodwinds pluck
    const guitarGain = Math.max(byClass('guitar'), byClass('woodwinds'));
    if (guitarGain > 0.01 && [2, 6, 10, 14].includes(stepInBar)) {
      const gFreq = semitone(chordRoot, stepInBar === 6 ? 7 : 12);
      this.synthTone(this.ctx, this.filter, now, gFreq, 'triangle', 0.22, guitarGain * 0.1, 0.006);
    }

    // 7. FX sweep on bar boundary
    const fxGain = byClass('fx');
    if (fxGain > 0.01 && stepInBar === 0 && bar % 4 === 3) {
      this.synthHat(this.ctx, this.filter, now, fxGain * 0.14, 0.65);
    }
  }

  private synthKick(ctx: BaseAudioContext, dest: AudioNode, t: number, gainVal: number) {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.frequency.setValueAtTime(145, t);
    osc.frequency.exponentialRampToValueAtTime(42, t + 0.14);
    g.gain.setValueAtTime(gainVal, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
    osc.connect(g);
    g.connect(dest);
    osc.start(t);
    osc.stop(t + 0.26);
  }

  private synthSnare(ctx: BaseAudioContext, dest: AudioNode, t: number, gainVal: number) {
    const bufferSize = Math.floor(ctx.sampleRate * 0.12);
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 1200;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gainVal, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    noise.connect(hp);
    hp.connect(g);
    g.connect(dest);
    noise.start(t);
    noise.stop(t + 0.13);
  }

  private synthHat(ctx: BaseAudioContext, dest: AudioNode, t: number, gainVal: number, dur = 0.05) {
    const bufferSize = Math.floor(ctx.sampleRate * dur);
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 6400;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gainVal, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    noise.connect(hp);
    hp.connect(g);
    g.connect(dest);
    noise.start(t);
    noise.stop(t + dur + 0.01);
  }

  private synthTone(
    ctx: BaseAudioContext,
    dest: AudioNode,
    t: number,
    freq: number,
    type: OscillatorType,
    dur: number,
    gainVal: number,
    attack = 0.02,
    detune = 0
  ) {
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    osc.detune.value = detune;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gainVal, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g);
    g.connect(dest);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  // Real OfflineAudioContext render -> downloadable stereo 16-bit WAV
  public async exportWav(track: StudioTrack, seconds = 16): Promise<Blob> {
    const sampleRate = 44100;
    const totalFrames = sampleRate * Math.min(seconds, 24);
    const off = new OfflineAudioContext(2, totalFrames, sampleRate);
    const filter = off.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = this.effects.cutoff;
    filter.Q.value = this.effects.resonance;
    const master = off.createGain();
    master.gain.value = 0.55;
    filter.connect(master);
    master.connect(off.destination);

    const { rootFreq, minor } = parseKey(track.keyScale);
    const scale = minor ? [0, 2, 3, 5, 7, 8, 10, 12] : [0, 2, 4, 5, 7, 9, 11, 12];
    const chordProg = minor ? [0, -4, -2, -5] : [0, -3, -7, -5];
    const sixteenth = 60 / track.bpm / 4;
    const totalSteps = Math.floor(seconds / sixteenth);
    const anySolo = track.stems.some((s) => s.solo);
    const byClass = (cls: AceTrackClass) =>
      track.stems
        .filter((s) => s.trackClass === cls)
        .reduce((acc, s) => Math.max(acc, buildStemGain(s, anySolo)), 0);

    for (let step = 0; step < totalSteps; step++) {
      const t = step * sixteenth;
      const bar = Math.floor(step / 16);
      const s = step % 16;
      const chordRoot = semitone(rootFreq, chordProg[bar % 4]);

      const dGain = Math.max(byClass('drums'), byClass('percussion'));
      if (dGain > 0.01) {
        if (s === 0 || s === 8) this.synthKick(off, filter, t, dGain * 0.6);
        if (s === 4 || s === 12) this.synthSnare(off, filter, t, dGain * 0.28);
        if (s % 2 === 0) this.synthHat(off, filter, t, dGain * 0.08);
      }
      const bGain = byClass('bass');
      if (bGain > 0.01 && (s === 0 || s === 8)) {
        this.synthTone(off, filter, t, chordRoot * 0.25, 'sawtooth', 0.24, bGain * 0.26, 0.01);
      }
      const pGain = byClass('keyboard');
      if (pGain > 0.01 && s === 0) {
        const third = minor ? 3 : 4;
        [0, third, 7].forEach((semi) => {
          this.synthTone(off, filter, t, semitone(chordRoot * 0.5, semi), 'triangle', sixteenth * 14, pGain * 0.11, 0.06);
        });
      }
      const syGain = byClass('synth');
      if (syGain > 0.01 && [0, 2, 4, 7, 10, 12].includes(s)) {
        this.synthTone(off, filter, t, semitone(rootFreq, scale[(bar * 2 + s) % scale.length]), 'sawtooth', 0.2, syGain * 0.1, 0.01);
      }
    }

    const buffer = await off.startRendering();
    return encodeWav(buffer);
  }
}

function encodeWav(buffer: AudioBuffer): Blob {
  const numChannels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const length = buffer.length * numChannels * 2;
  const ab = new ArrayBuffer(44 + length);
  const view = new DataView(ab);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + length, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * 2, true);
  view.setUint16(32, numChannels * 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, length, true);

  let offset = 44;
  for (let i = 0; i < buffer.length; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = Math.max(-1, Math.min(1, buffer.getChannelData(ch)[i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([ab], { type: 'audio/wav' });
}

export const audioEngine = new StudioAudioEngine();
