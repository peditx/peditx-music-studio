import type {
  AceTrackClass,
  AutomationEnvelope,
  FxBusSettings,
  MasterSettings,
  StemTrack,
  StudioTrack,
  SynthEffects,
} from '../types/studio';
import { aceFetchBinary, readLocalAudio } from './tauriBridge';
import { localFilePath } from './audioImport';
import {
  clipTimelineDuration,
  clipTimelineEnd,
  normalizeClips,
  timelineDuration,
  type NormalizedClip,
} from './clipEdit';
import {
  analyzeChannels,
  applyLookaheadLimiter,
  pitchShiftChannels,
  reverseChannel,
  rmsEnvelopeDb,
  timeStretchChannels,
  type AudioAnalysis,
} from './dsp';
import { masterNormalizationGainDb } from './autoMix';
import { buildInsertChain, buildMasterChain, buildSendBuses, type SendBuses } from './fxGraph';
import { defaultFxBusSettings } from './fx';
import {
  envelopeIsActive,
  scheduleEnvelope,
  stemHasActiveAutomation,
} from './automation';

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

  private masterEqLow: BiquadFilterNode | null = null;
  private masterEqHigh: BiquadFilterNode | null = null;
  private glueComp: DynamicsCompressorNode | null = null;
  private limiterComp: DynamicsCompressorNode | null = null;
  private masterSettings: MasterSettings | null = null;
  /** Master-gain breakpoint envelope for the active track (Phase 3). */
  private masterAutomation: AutomationEnvelope | null = null;
  private masterAutoGain: GainNode | null = null;
  private fxBusSettings: FxBusSettings = defaultFxBusSettings();
  private liveBuses: SendBuses | null = null;

  private audioEl: HTMLAudioElement | null = null;
  private stemEls = new Map<string, { el: HTMLAudioElement; gain: GainNode; pan: StereoPannerNode }>();
  private scheduledSources: AudioBufferSourceNode[] = [];
  private stemGainNodes = new Map<string, { gain: GainNode; pan: StereoPannerNode }>();
  private decodedCache = new Map<string, AudioBuffer>();
  private processedCache = new Map<string, AudioBuffer>();
  private playbackStartedAtCtx = 0;
  private playbackStartOffset = 0;
  private timelineEndSec = 0;
  private stemSignature = '';
  private routedEls = new WeakSet<HTMLAudioElement>();
  private blobCache = new Map<string, string>();
  private stemMode = false;
  private onError?: (message: string) => void;
  private apiKey = '';
  private onDuration?: (trackId: string, duration: number) => void;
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

      // Master chain: tonal EQ -> glue compression -> limiter -> gain.
      // Neutral until auto master enables it (app-side DSP, not the model).
      this.masterEqLow = this.ctx.createBiquadFilter();
      this.masterEqLow.type = 'lowshelf';
      this.masterEqLow.frequency.value = 180;
      this.masterEqHigh = this.ctx.createBiquadFilter();
      this.masterEqHigh.type = 'highshelf';
      this.masterEqHigh.frequency.value = 8000;
      this.glueComp = this.ctx.createDynamicsCompressor();
      this.limiterComp = this.ctx.createDynamicsCompressor();
      this.masterEqLow.connect(this.masterEqHigh);
      this.masterEqHigh.connect(this.glueComp);
      this.glueComp.connect(this.limiterComp);
      // Dedicated node so master automation never fights the user's
      // master level / normalization gain on masterGain.
      this.masterAutoGain = this.ctx.createGain();
      this.limiterComp.connect(this.masterAutoGain);
      this.masterAutoGain.connect(this.masterGain);
      this.applyMasterSettingsToNodes();

      this.filter.connect(this.masterEqLow);
      this.filter.connect(this.reverbNode);
      this.reverbNode.connect(this.reverbGain);
      this.reverbGain.connect(this.masterEqLow);

      this.filter.connect(this.delayNode);
      this.delayNode.connect(this.delayFeedback);
      this.delayFeedback.connect(this.delayNode);
      this.delayNode.connect(this.delayGain);
      this.delayGain.connect(this.masterEqLow);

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

  public setErrorListener(cb: (message: string) => void) {
    this.onError = cb;
  }

  public setDurationListener(cb: (trackId: string, duration: number) => void) {
    this.onDuration = cb;
  }

  /** In Stems Studio, real stem audio plays; elsewhere the full mix does. */
  public setApiKey(key: string) {
    this.apiKey = key || '';
  }

  public setStemMode(enabled: boolean) {
    this.stemMode = enabled;
  }

  public setMasterSettings(settings: MasterSettings | null) {
    this.masterSettings = settings;
    this.applyMasterSettingsToNodes();
  }

  public setMasterAutomation(envelope: AutomationEnvelope | null) {
    this.masterAutomation = envelope;
    if (this.playing && this.stemMode && this.activeTrack) {
      void this.scheduleStemPlayback(this.activeTrack, this.currentTime);
    } else if (this.playing && this.ctx) {
      this.scheduleMasterAutomationAt(this.ctx.currentTime, this.currentTime);
    }
  }

  /** (Re)schedule the master envelope from a timeline offset. */
  private scheduleMasterAutomationAt(ctxTime: number, startOffsetSec: number) {
    if (!this.ctx || !this.masterAutoGain) return;
    const param = this.masterAutoGain.gain;
    param.cancelScheduledValues(this.ctx.currentTime);
    if (
      !scheduleEnvelope(param, this.masterAutomation || undefined, {
        ctxTimeAtOffset: ctxTime,
        startOffsetSec,
        fallback: 1,
      })
    ) {
      param.setValueAtTime(1, this.ctx.currentTime);
    }
  }

  public setFxBusSettings(settings: FxBusSettings) {
    this.fxBusSettings = settings;
    if (this.playing && this.stemMode && this.activeTrack) {
      void this.scheduleStemPlayback(this.activeTrack, this.currentTime);
    }
  }

  private applyMasterSettingsToNodes() {
    const s = this.masterSettings;
    const active = Boolean(s?.enabled && !s.bypass);
    if (this.masterEqLow) this.masterEqLow.gain.value = active ? s!.warmthDb : 0;
    if (this.masterEqHigh) this.masterEqHigh.gain.value = active ? -s!.warmthDb / 2 : 0;
    if (this.glueComp) {
      this.glueComp.threshold.value = active ? s!.glueThresholdDb : 0;
      this.glueComp.ratio.value = active ? s!.glueRatio : 1;
      this.glueComp.attack.value = 0.01;
      this.glueComp.release.value = 0.18;
      this.glueComp.knee.value = 12;
    }
    if (this.limiterComp) {
      this.limiterComp.threshold.value = active ? s!.ceilingDbTp : 0;
      this.limiterComp.ratio.value = active ? 20 : 1;
      this.limiterComp.attack.value = 0.001;
      this.limiterComp.release.value = 0.08;
      this.limiterComp.knee.value = 0;
    }
    if (this.masterGain) {
      const norm = active ? Math.pow(10, (s!.normalizationGainDb || 0) / 20) : 1;
      this.masterGain.gain.value = this.effects.masterGain * 0.5 * norm;
    }
  }

  private routeElement(el: HTMLAudioElement): MediaElementAudioSourceNode | null {
    if (this.routedEls.has(el)) return null;
    const ctx = this.ensureContext();
    if (!this.filter) return null;
    try {
      const src = ctx.createMediaElementSource(el);
      src.connect(this.filter);
      this.routedEls.add(el);
      return src;
    } catch {
      return null;
    }
  }

  /**
   * Resolve a backend audio URL to a blob: URL via Rust (CORS-free).
   * Retries once — the backend file can lag a beat behind the job result.
   */
  public async resolveAudioUrl(url: string): Promise<string> {
    if (url.startsWith('blob:') || url.startsWith('data:')) return url;
    const cached = this.blobCache.get(url);
    if (cached) return cached;
    // Imported audio copied into <install>/imports (local-file:<path>):
    // read the bytes through Rust, restricted to the install folder.
    const localPath = localFilePath(url);
    if (localPath) {
      const fetched = await readLocalAudio(localPath).catch(() => null);
      if (!fetched) return url;
      const blobUrl = URL.createObjectURL(
        new Blob([fetched.bytes], { type: fetched.contentType })
      );
      this.blobCache.set(url, blobUrl);
      return blobUrl;
    }
    try {
      const parsed = new URL(url);
      const path = `${parsed.pathname}${parsed.search}`;
      for (let attempt = 0; attempt < 2; attempt++) {
        const fetched = await aceFetchBinary(path, parsed.origin, this.apiKey).catch(() => null);
        if (fetched) {
          const blobUrl = URL.createObjectURL(
            new Blob([fetched.bytes], { type: fetched.contentType })
          );
          this.blobCache.set(url, blobUrl);
          return blobUrl;
        }
        await new Promise((r) => window.setTimeout(r, 900));
      }
    } catch {
      // Not a parseable URL; fall through to direct playback attempt.
    }
    return url;
  }

  public async fetchAudioBytes(url: string): Promise<ArrayBuffer | null> {
    const resolved = await this.resolveAudioUrl(url);
    try {
      const res = await fetch(resolved);
      if (!res.ok) return null;
      return await res.arrayBuffer();
    } catch {
      return null;
    }
  }

  public setEffects(fx: SynthEffects) {
    this.effects = fx;
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.filter?.frequency.setTargetAtTime(Math.max(120, Math.min(14000, fx.cutoff)), now, 0.04);
    this.filter?.Q.setTargetAtTime(Math.max(0.5, Math.min(14, fx.resonance)), now, 0.04);
    this.applyMasterSettingsToNodes();
    this.reverbGain?.gain.setTargetAtTime(fx.reverb * 0.45, now, 0.05);
    this.delayGain?.gain.setTargetAtTime(fx.delay * 0.4, now, 0.05);
    if (this.audioEl && !this.routedEls.has(this.audioEl)) {
      this.audioEl.volume = Math.min(1, fx.masterGain);
    }
    this.applyStemGains();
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
    this.clearStemElements();
    if (track.audioUrl) {
      this.audioEl = new Audio();
      this.audioEl.preload = 'auto';
      this.audioEl.volume = Math.min(1, this.effects.masterGain);
      this.audioEl.addEventListener('loadedmetadata', () => {
        if (this.audioEl && Number.isFinite(this.audioEl.duration)) {
          this.onDuration?.(track.id, this.audioEl.duration);
        }
      });
      this.audioEl.addEventListener('error', () => {
        if (this.playing) {
          this.playing = false;
          this.onError?.('Audio failed to load from the local backend. Is the service still running?');
          this.onTimeUpdate?.(this.currentTime, true);
        }
      });
    }
  }

  private clearStemElements() {
    for (const { el } of this.stemEls.values()) el.pause();
    this.stemEls.clear();
    this.stopScheduledSources();
  }

  private stopScheduledSources() {
    for (const src of this.scheduledSources) {
      try { src.stop(); } catch { /* already stopped */ }
      try { src.disconnect(); } catch { /* noop */ }
    }
    this.scheduledSources = [];
    this.stemGainNodes.clear();
  }

  private applyStemGains() {
    if (!this.activeTrack) return;
    const anySolo = this.activeTrack.stems.some((s) => s.solo);
    for (const stem of this.activeTrack.stems) {
      const node = this.stemGainNodes.get(stem.id) || this.stemEls.get(stem.id);
      if (!node) continue;
      // Automated params are owned by their scheduled ramps; a volume/pan
      // change on such a lane reschedules instead (see updateStems).
      if (!envelopeIsActive(stem.automation?.gain)) {
        node.gain.gain.value = buildStemGain(stem, anySolo);
      }
      if (!envelopeIsActive(stem.automation?.pan)) {
        node.pan.pan.value = Math.max(-1, Math.min(1, stem.pan));
      }
    }
  }

  public updateStems(stems: StemTrack[]) {
    if (!this.activeTrack) return;
    const signature = JSON.stringify(
      stems.map((s) => [
        s.id, s.customAudioUrl, s.clips, s.mix, s.fxChain, s.sends, s.automation,
        // Static values feed the automation scale/fallback, so changing
        // them on an automated lane must reschedule the ramps.
        stemHasActiveAutomation(s) ? [s.volume, s.pan, s.muted, s.solo] : null,
      ])
    );
    const structuralChange = signature !== this.stemSignature;
    this.activeTrack = { ...this.activeTrack, stems };
    this.stemSignature = signature;
    if (structuralChange && this.playing && this.stemMode) {
      // Edit/mix change mid-playback: reschedule segments from here so the
      // change is audible immediately.
      const at = this.currentTime;
      void this.scheduleStemPlayback(this.activeTrack, at);
    } else {
      this.applyStemGains();
    }
  }

  private async decodeStemBuffer(stem: StemTrack): Promise<AudioBuffer | null> {
    const url = stem.customAudioUrl;
    if (!url) return null;
    const cached = this.decodedCache.get(url);
    if (cached) return cached;
    const bytes = await this.fetchAudioBytes(url);
    if (!bytes) return null;
    const ctx = this.ensureContext();
    try {
      const buffer = await ctx.decodeAudioData(bytes.slice(0));
      this.decodedCache.set(url, buffer);
      return buffer;
    } catch {
      return null;
    }
  }

  /** Render one edit segment (reverse/stretch/pitch) to a buffer. Cached. */
  private processedSegmentBuffer(
    ctx: BaseAudioContext,
    stem: StemTrack,
    clip: NormalizedClip,
    source: AudioBuffer
  ): AudioBuffer {
    const key = [
      stem.customAudioUrl, clip.sourceStartSec, clip.sourceEndSec,
      clip.reverse, clip.timeStretch, clip.pitchSemitones, clip.pitchCents,
      ctx.sampleRate,
    ].join('|');
    const cached = this.processedCache.get(key);
    if (cached && cached.sampleRate === ctx.sampleRate) return cached;
    const sampleRate = source.sampleRate;
    const startFrame = Math.max(0, Math.floor(clip.sourceStartSec * sampleRate));
    const endFrame = Math.min(source.length, Math.ceil(clip.sourceEndSec * sampleRate));
    let channels: Float32Array[] = [];
    for (let ch = 0; ch < source.numberOfChannels; ch += 1) {
      channels.push(source.getChannelData(ch).slice(startFrame, Math.max(startFrame, endFrame)));
    }
    if (clip.reverse) channels = channels.map(reverseChannel);
    if (Math.abs(clip.timeStretch - 1) > 0.001) {
      channels = timeStretchChannels(channels, clip.timeStretch, sampleRate);
    }
    if (Math.abs(clip.pitchSemitones) > 0.001 || Math.abs(clip.pitchCents) > 0.5) {
      channels = pitchShiftChannels(channels, clip.pitchSemitones, clip.pitchCents, sampleRate);
    }
    const length = Math.max(1, channels[0]?.length || 1);
    const buffer = ctx.createBuffer(Math.max(1, channels.length), length, sampleRate);
    channels.forEach((data, ch) => buffer.copyToChannel(new Float32Array(data.subarray(0, length)), ch));
    this.processedCache.set(key, buffer);
    return buffer;
  }

  private laneChain(ctx: BaseAudioContext, stem: StemTrack, destination: AudioNode, buses?: SendBuses, withFx = true) {
    const gain = ctx.createGain();
    const pan = ctx.createStereoPanner();
    pan.pan.value = withFx ? Math.max(-1, Math.min(1, stem.pan)) : 0;
    let head: AudioNode = gain;
    const mix = withFx ? stem.mix : undefined;
    if (mix && !this.masterSettings?.bypass) {
      if (mix.highPassHz > 0) {
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = mix.highPassHz;
        head.connect(hp);
        head = hp;
      }
      if (mix.deMudDb) {
        const mud = ctx.createBiquadFilter();
        mud.type = 'peaking';
        mud.frequency.value = 300;
        mud.Q.value = 0.9;
        mud.gain.value = mix.deMudDb;
        head.connect(mud);
        head = mud;
      }
      if (mix.presenceDb) {
        const presence = ctx.createBiquadFilter();
        presence.type = 'highshelf';
        presence.frequency.value = 6000;
        presence.gain.value = mix.presenceDb;
        head.connect(presence);
        head = presence;
      }
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = mix.compThresholdDb;
      comp.ratio.value = mix.compRatio;
      comp.attack.value = 0.008;
      comp.release.value = 0.16;
      comp.knee.value = 18;
      head.connect(comp);
      head = comp;
    }
    // Per-lane insert rack (reorderable, bypassable) after auto-mix EQ/comp.
    const inserts = buildInsertChain(ctx, withFx ? stem.fxChain || [] : []);
    head.connect(inserts.input);
    head = inserts.output;
    // Send nodes always exist when buses do, so send automation can
    // raise a send from a static 0. Without FX there are no sends at all.
    const sendGains: { reverb?: GainNode; delay?: GainNode } = {};
    if (buses && withFx) {
      const reverbSend = ctx.createGain();
      reverbSend.gain.value = stem.sends?.reverb ?? 0;
      head.connect(reverbSend);
      reverbSend.connect(buses.reverbInput);
      sendGains.reverb = reverbSend;
      const delaySend = ctx.createGain();
      delaySend.gain.value = stem.sends?.delay ?? 0;
      head.connect(delaySend);
      delaySend.connect(buses.delayInput);
      sendGains.delay = delaySend;
    }
    head.connect(pan);
    pan.connect(destination);
    return { gain, pan, gateGains: inserts.gateGains, sendGains };
  }

  /**
   * Schedule edited stem segments from `startOffset` on the timeline.
   * Returns false when no real stem audio could be decoded.
   */
  private async scheduleStemPlayback(track: StudioTrack, startOffset: number): Promise<boolean> {
    const ctx = this.ensureContext();
    if (!this.filter) return false;
    const realStems = track.stems.filter((s) => s.customAudioUrl);
    if (!realStems.length) return false;
    const decoded = new Map<string, AudioBuffer>();
    for (const stem of realStems) {
      const buffer = await this.decodeStemBuffer(stem);
      if (buffer) decoded.set(stem.id, buffer);
    }
    if (!decoded.size) return false;

    this.stopScheduledSources();
    const anySolo = track.stems.some((s) => s.solo);
    const vocalStem = realStems.find(
      (s) => (s.trackClass === 'vocals') && decoded.has(s.id) && buildStemGain(s, anySolo) > 0
    );
    const vocalEnvelope = vocalStem
      ? rmsEnvelopeDb(
          Array.from({ length: decoded.get(vocalStem.id)!.numberOfChannels }, (_, ch) =>
            decoded.get(vocalStem.id)!.getChannelData(ch)
          ),
          decoded.get(vocalStem.id)!.sampleRate,
          0.1
        )
      : [];
    this.liveBuses?.disconnect();
    const buses = buildSendBuses(ctx, this.fxBusSettings, track.bpm, this.filter);
    this.liveBuses = buses;
    const startCtx = ctx.currentTime + 0.06;
    this.playbackStartedAtCtx = startCtx;
    this.playbackStartOffset = startOffset;
    let end = track.duration || 0;

    for (const stem of realStems) {
      const source = decoded.get(stem.id);
      if (!source) continue;
      const clips = normalizeClips(stem.clips, source.duration);
      end = Math.max(end, timelineDuration(clips));
      const { gain, pan, gateGains, sendGains } = this.laneChain(ctx, stem, this.filter, buses);
      const laneGain = buildStemGain(stem, anySolo);
      gain.gain.value = laneGain;
      // Breakpoint automation, same scheduleEnvelope math as export.
      const autoOpts = { ctxTimeAtOffset: startCtx, startOffsetSec: startOffset };
      scheduleEnvelope(gain.gain, stem.automation?.gain, { ...autoOpts, scale: laneGain, fallback: 1 });
      scheduleEnvelope(pan.pan, stem.automation?.pan, { ...autoOpts, fallback: stem.pan });
      if (sendGains.reverb) {
        scheduleEnvelope(sendGains.reverb.gain, stem.automation?.reverbSend, {
          ...autoOpts, fallback: stem.sends?.reverb ?? 0,
        });
      }
      if (sendGains.delay) {
        scheduleEnvelope(sendGains.delay.gain, stem.automation?.delaySend, {
          ...autoOpts, fallback: stem.sends?.delay ?? 0,
        });
      }
      this.stemGainNodes.set(stem.id, { gain, pan });
      for (const clip of clips) {
        if (clip.muted) continue;
        const clipEnd = clipTimelineEnd(clip);
        if (clipEnd <= startOffset) continue;
        const buffer = this.processedSegmentBuffer(ctx, stem, clip, source);
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        const clipGain = ctx.createGain();
        const baseGain = clip.gain;
        const when = startCtx + Math.max(0, clip.timelineStartSec - startOffset);
        const offsetIntoClip = Math.max(0, startOffset - clip.timelineStartSec);
        const remaining = Math.max(0, clipTimelineDuration(clip) - offsetIntoClip);
        if (remaining <= 0) continue;
        // Fades (accounting for starting mid-clip).
        const fadeIn = clip.fadeInSec;
        const fadeOut = clip.fadeOutSec;
        const t0 = when;
        const clipStartOnTimeline = clip.timelineStartSec;
        const gainAt = (timelineSec: number) => {
          let g = baseGain;
          if (fadeIn > 0) g *= Math.max(0, Math.min(1, (timelineSec - clipStartOnTimeline) / fadeIn));
          if (fadeOut > 0) g *= Math.max(0, Math.min(1, (clipEnd - timelineSec) / fadeOut));
          return g;
        };
        clipGain.gain.setValueAtTime(gainAt(startOffset + (when - startCtx)), t0);
        if (fadeIn > 0 && offsetIntoClip < fadeIn) {
          clipGain.gain.linearRampToValueAtTime(baseGain, t0 + (fadeIn - offsetIntoClip));
        }
        if (fadeOut > 0 && remaining > fadeOut) {
          clipGain.gain.setValueAtTime(baseGain, t0 + remaining - fadeOut);
          clipGain.gain.linearRampToValueAtTime(0, t0 + remaining);
        }
        // Vocal ducking for accompaniment lanes (offline-style envelope,
        // computed from the vocal stem level; honest app-side DSP).
        const duckDb = stem.mix?.duckDb || 0;
        if (duckDb > 0 && vocalEnvelope.length && stem.trackClass !== 'vocals') {
          for (let i = 0; i < vocalEnvelope.length; i += 1) {
            const timelineSec = i * 0.1;
            if (timelineSec < startOffset || timelineSec > clipEnd) continue;
            const level = vocalEnvelope[i];
            const reduction = level > -28 ? Math.min(duckDb, (level + 28) / 4) : 0;
            const duckGain = Math.pow(10, -reduction / 20);
            clipGain.gain.setTargetAtTime(
              gainAt(timelineSec) * duckGain,
              startCtx + (timelineSec - startOffset),
              0.05
            );
          }
        }
        // Gate envelope from the segment's measured level.
        for (const gate of gateGains) {
          const envelope = rmsEnvelopeDb(
            Array.from({ length: buffer.numberOfChannels }, (_, ch) => buffer.getChannelData(ch)),
            buffer.sampleRate,
            0.05
          );
          envelope.forEach((levelDb, i) => {
            const timelineSec = clip.timelineStartSec + i * 0.05;
            if (timelineSec < startOffset) return;
            const open = levelDb > gate.thresholdDb ? 1 : 0.08;
            gate.gain.gain.setTargetAtTime(
              open,
              startCtx + (timelineSec - startOffset),
              Math.max(0.01, gate.releaseMs / 3000)
            );
          });
        }
        src.connect(clipGain);
        clipGain.connect(gain);
        src.start(when, offsetIntoClip, remaining + 0.05);
        this.scheduledSources.push(src);
      }
    }
    this.scheduleMasterAutomationAt(startCtx, startOffset);
    this.timelineEndSec = end;
    this.stemSignature = JSON.stringify(
      track.stems.map((s) => [
        s.id, s.customAudioUrl, s.clips, s.mix, s.fxChain, s.sends, s.automation,
        stemHasActiveAutomation(s) ? [s.volume, s.pan, s.muted, s.solo] : null,
      ])
    );
    return true;
  }

  public setMetronome(enabled: boolean) {
    this.metronome = enabled;
  }

  public setRepeat(enabled: boolean) {
    this.repeat = enabled;
  }

  public seek(seconds: number) {
    if (!this.activeTrack) return;
    const limit = Math.max(this.activeTrack.duration, this.timelineEndSec);
    this.currentTime = Math.max(0, Math.min(limit || seconds, seconds));
    this.stepCount = Math.floor(this.currentTime / (60 / this.activeTrack.bpm / 4));
    if (this.playing && this.stemMode && this.activeTrack.stems.some((x) => x.customAudioUrl)) {
      void this.scheduleStemPlayback(this.activeTrack, this.currentTime);
    } else if (this.audioEl && this.activeTrack.audioUrl) {
      try {
        this.audioEl.currentTime = this.currentTime;
      } catch {
        // Ignore seek error before metadata loads
      }
      if (this.playing && this.ctx) {
        this.scheduleMasterAutomationAt(this.ctx.currentTime, this.currentTime);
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
    void this.playInternal(track);
  }

  private async playInternal(track: StudioTrack) {
    // Real stems in Stems Studio: edited segments scheduled as buffers,
    // mute/solo/gain/pan/EQ/comp/ducking live in the graph.
    if (this.stemMode && track.stems.some((s) => s.customAudioUrl)) {
      const ready = await this.scheduleStemPlayback(track, this.currentTime);
      if (ready) {
        this.playing = true;
        this.startProgressLoop();
        return;
      }
      this.onError?.('Stem audio could not be loaded from the local backend.');
    }

    if (track.audioUrl && this.audioEl) {
      const el = this.audioEl;
      const resolved = await this.resolveAudioUrl(track.audioUrl);
      if (this.activeTrack?.id !== track.id) return; // user switched meanwhile
      if (!el.src) el.src = resolved;
      // Route blob audio through the FX graph so cutoff/reverb/delay and
      // the spectrum analyser are real for generated tracks too.
      if (resolved.startsWith('blob:')) this.routeElement(el);
      el.volume = this.routedEls.has(el) ? 1 : Math.min(1, this.effects.masterGain);
      try {
        el.currentTime = this.currentTime;
      } catch {
        // Metadata not loaded yet; playback starts from 0.
      }
      this.playing = true;
      try {
        await el.play();
      } catch {
        // One retry after reload: backend file may not be flushed yet.
        el.load();
        try {
          await el.play();
        } catch {
          this.playing = false;
          this.onError?.('Playback failed. The audio file could not be loaded from the local backend.');
          this.onTimeUpdate?.(this.currentTime, true);
          return;
        }
      }
      if (this.ctx && this.routedEls.has(el)) {
        this.scheduleMasterAutomationAt(this.ctx.currentTime, this.currentTime);
      }
      this.startProgressLoop();
      return;
    }

    if (track.source !== 'demo' && track.source !== 'preview') {
      // No fake synthesis for real tracks without audio.
      this.playing = false;
      this.onError?.('This track has no audio yet. Generate it with the local engine first.');
      this.onTimeUpdate?.(0, true);
      return;
    }

    // Demo tracks only: internal synth preview, labeled as demo in the UI.
    this.ensureContext();
    this.playing = true;
    this.lastTick = performance.now();
    this.stepCount = Math.floor(this.currentTime / (60 / track.bpm / 4));
    this.startScheduler();
    this.startProgressLoop();
  }

  public pause() {
    this.playing = false;
    if (this.ctx && this.masterAutoGain) {
      this.masterAutoGain.gain.cancelScheduledValues(this.ctx.currentTime);
      this.masterAutoGain.gain.setValueAtTime(1, this.ctx.currentTime);
    }
    if (this.audioEl) {
      this.audioEl.pause();
    }
    for (const { el } of this.stemEls.values()) el.pause();
    this.stopScheduledSources();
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
    for (const { el } of this.stemEls.values()) el.currentTime = 0;
    this.onTimeUpdate?.(0, false);
  }

  public getSpectrumData(): Uint8Array {
    if (this.analyser && this.playing) {
      this.analyser.getByteFrequencyData(this.freqBins);
      return this.freqBins;
    }
    for (let i = 0; i < this.freqBins.length; i++) {
      this.freqBins[i] = Math.max(0, Math.floor(this.freqBins[i] * 0.86));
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

      if (this.stemMode && this.scheduledSources.length && this.ctx) {
        this.currentTime =
          this.playbackStartOffset + Math.max(0, this.ctx.currentTime - this.playbackStartedAtCtx);
        const endAt = Math.max(this.timelineEndSec, this.activeTrack.duration || 0);
        if (endAt > 0 && this.currentTime >= endAt) {
          if (this.repeat) {
            this.currentTime = 0;
            void this.scheduleStemPlayback(this.activeTrack, 0);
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
    const vocalGain = Math.max(byClass('vocals'), byClass('backing_vocals'));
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

  /** Decode a stem file (cached) for analysis/auto-mix. */
  public async analyzeStem(stem: StemTrack): Promise<AudioAnalysis | null> {
    const buffer = await this.decodeStemBuffer(stem);
    if (!buffer) return null;
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, ch) =>
      buffer.getChannelData(ch)
    );
    return analyzeChannels(channels, buffer.sampleRate);
  }

  /**
   * Render the edited stem timeline offline: segments, pitch/stretch,
   * fades, lane gain/pan, auto-mix EQ/comp, insert FX, sends, ducking and
   * (optionally) the master chain. Returns raw channels for analysis.
   */
  public async renderMixChannels(
    track: StudioTrack,
    master: MasterSettings | null,
    includeMasterNormalization = true,
    options?: { withFx?: boolean; stems?: StemTrack[]; forceGain?: boolean; masterAutomation?: boolean }
  ): Promise<{ channels: Float32Array[]; sampleRate: number; analysis: AudioAnalysis }> {
    const withFx = options?.withFx !== false;
    const anySolo = track.stems.some((s) => s.solo);
    const audible = (options?.stems || track.stems).filter(
      (s) =>
        s.customAudioUrl &&
        (options?.forceGain || buildStemGain(s, anySolo) > 0)
    );
    if (!audible.length) {
      throw new Error('No real stem audio to mix. Extract or import stems first.');
    }
    const sampleRate = 44100;
    const decoded = new Map<string, AudioBuffer>();
    let duration = track.duration || 0;
    for (const stem of audible) {
      const bytes = await this.fetchAudioBytes(stem.customAudioUrl as string);
      if (!bytes) throw new Error(`Could not load stem audio: ${stem.name}`);
      const decodeCtx = new OfflineAudioContext(2, sampleRate, sampleRate);
      const buffer = await decodeCtx.decodeAudioData(bytes.slice(0));
      decoded.set(stem.id, buffer);
      duration = Math.max(duration, timelineDuration(normalizeClips(stem.clips, buffer.duration)));
    }
    // Tail for reverb/delay returns.
    const tailSec = 2.5;
    const frames = Math.ceil((duration + tailSec) * sampleRate);
    const off = new OfflineAudioContext(2, frames, sampleRate);
    // Master-gain automation sits after the master chain, exactly like
    // live playback. Single-stem exports opt out (mix-level move).
    const masterAuto = off.createGain();
    masterAuto.connect(off.destination);
    if (options?.masterAutomation !== false) {
      scheduleEnvelope(masterAuto.gain, this.masterAutomation || undefined, {
        ctxTimeAtOffset: 0, startOffsetSec: 0, fallback: 1,
      });
    }
    const masterInput = buildMasterChain(off, master, masterAuto);
    const buses = buildSendBuses(off, this.fxBusSettings, track.bpm, masterInput);
    const vocalStem = audible.find((s) => s.trackClass === 'vocals' && decoded.has(s.id));
    const vocalEnvelope = vocalStem
      ? rmsEnvelopeDb(
          Array.from({ length: decoded.get(vocalStem.id)!.numberOfChannels }, (_, ch) =>
            decoded.get(vocalStem.id)!.getChannelData(ch)
          ),
          decoded.get(vocalStem.id)!.sampleRate,
          0.1
        )
      : [];

    for (const stem of audible) {
      const source = decoded.get(stem.id)!;
      const clips = normalizeClips(stem.clips, source.duration);
      const { gain, pan, gateGains, sendGains } = this.laneChain(off, stem, masterInput, buses, withFx);
      const laneGain = options?.forceGain && !withFx ? 1 : buildStemGain(stem, anySolo);
      gain.gain.value = laneGain;
      if (withFx) {
        const autoOpts = { ctxTimeAtOffset: 0, startOffsetSec: 0 };
        scheduleEnvelope(gain.gain, stem.automation?.gain, { ...autoOpts, scale: laneGain, fallback: 1 });
        scheduleEnvelope(pan.pan, stem.automation?.pan, { ...autoOpts, fallback: stem.pan });
        if (sendGains.reverb) {
          scheduleEnvelope(sendGains.reverb.gain, stem.automation?.reverbSend, {
            ...autoOpts, fallback: stem.sends?.reverb ?? 0,
          });
        }
        if (sendGains.delay) {
          scheduleEnvelope(sendGains.delay.gain, stem.automation?.delaySend, {
            ...autoOpts, fallback: stem.sends?.delay ?? 0,
          });
        }
      }
      for (const clip of clips) {
        if (clip.muted) continue;
        const buffer = this.processedSegmentBuffer(off, stem, clip, source);
        const src = off.createBufferSource();
        src.buffer = buffer;
        const clipGain = off.createGain();
        const clipEnd = clipTimelineEnd(clip);
        const clipDur = clipTimelineDuration(clip);
        clipGain.gain.setValueAtTime(clip.fadeInSec > 0 ? 0 : clip.gain, clip.timelineStartSec);
        if (clip.fadeInSec > 0) {
          clipGain.gain.linearRampToValueAtTime(
            clip.gain,
            clip.timelineStartSec + Math.min(clip.fadeInSec, clipDur)
          );
        }
        if (clip.fadeOutSec > 0 && clipDur > clip.fadeOutSec) {
          clipGain.gain.setValueAtTime(clip.gain, clipEnd - clip.fadeOutSec);
          clipGain.gain.linearRampToValueAtTime(0, clipEnd);
        }
        const duckDb = withFx ? stem.mix?.duckDb || 0 : 0;
        if (duckDb > 0 && vocalEnvelope.length && stem.trackClass !== 'vocals') {
          vocalEnvelope.forEach((level, i) => {
            const timelineSec = i * 0.1;
            if (timelineSec < clip.timelineStartSec || timelineSec > clipEnd) return;
            const reduction = level > -28 ? Math.min(duckDb, (level + 28) / 4) : 0;
            clipGain.gain.setTargetAtTime(
              clip.gain * Math.pow(10, -reduction / 20),
              timelineSec,
              0.05
            );
          });
        }
        for (const gate of gateGains) {
          const envelope = rmsEnvelopeDb(
            Array.from({ length: buffer.numberOfChannels }, (_, ch) => buffer.getChannelData(ch)),
            buffer.sampleRate,
            0.05
          );
          envelope.forEach((levelDb, i) => {
            const open = levelDb > gate.thresholdDb ? 1 : 0.08;
            gate.gain.gain.setTargetAtTime(
              open,
              clip.timelineStartSec + i * 0.05,
              Math.max(0.01, gate.releaseMs / 3000)
            );
          });
        }
        src.connect(clipGain);
        clipGain.connect(gain);
        src.start(clip.timelineStartSec, 0, clipDur + 0.05);
      }
    }
    const rendered = await off.startRendering();
    let channels = Array.from({ length: rendered.numberOfChannels }, (_, ch) =>
      new Float32Array(rendered.getChannelData(ch))
    );
    if (master?.enabled && !master.bypass && includeMasterNormalization) {
      const measured = analyzeChannels(channels, sampleRate);
      const gainDb = masterNormalizationGainDb(
        measured.lufs,
        measured.truePeakDb,
        master.targetLufs,
        master.ceilingDbTp
      );
      const linear = Math.pow(10, gainDb / 20);
      channels = channels.map((ch) => ch.map((v) => v * linear));
      channels = applyLookaheadLimiter(channels, master.ceilingDbTp, sampleRate).map((ch) => new Float32Array(ch));
    }
    return { channels, sampleRate, analysis: analyzeChannels(channels, sampleRate) };
  }

  /**
   * Render one stem lane's edited timeline for stem export.
   * withFx: lane gain/pan, auto-mix, inserts and sends applied.
   * Without FX: edited clips only, unity gain, centered.
   */
  public async renderStemChannels(
    track: StudioTrack,
    stem: StemTrack,
    withFx: boolean
  ): Promise<{ channels: Float32Array[]; sampleRate: number }> {
    if (!stem.customAudioUrl) {
      throw new Error(`Stem "${stem.name}" has no audio to export.`);
    }
    const { channels, sampleRate } = await this.renderMixChannels(
      track,
      null,
      false,
      { withFx, stems: [stem], forceGain: true, masterAutomation: false }
    );
    return { channels, sampleRate };
  }

  /** Decode any stem/track audio reference to channels (comp render). */
  public async decodeChannels(
    url: string
  ): Promise<{ channels: Float32Array[]; sampleRate: number } | null> {
    const bytes = await this.fetchAudioBytes(url);
    if (!bytes) return null;
    const ctx = this.ensureContext();
    try {
      const buffer = await ctx.decodeAudioData(bytes.slice(0));
      return {
        channels: Array.from({ length: buffer.numberOfChannels }, (_, ch) =>
          new Float32Array(buffer.getChannelData(ch))
        ),
        sampleRate: buffer.sampleRate,
      };
    } catch {
      return null;
    }
  }

  public async analyzeMix(
    track: StudioTrack,
    master: MasterSettings | null
  ): Promise<AudioAnalysis> {
    const { analysis } = await this.renderMixChannels(track, master, false);
    return analysis;
  }

  /**
   * Real mixdown of the edited stem timeline. Throws when the track has
   * no real stem audio — never substitutes a synth render.
   */
  public async exportMix(
    track: StudioTrack,
    master: MasterSettings | null = null
  ): Promise<{ blob: Blob; analysis: AudioAnalysis }> {
    const { channels, sampleRate, analysis } = await this.renderMixChannels(track, master, true);
    return { blob: encodeWavChannels(channels, sampleRate), analysis };
  }

  // Demo-only synth render -> downloadable stereo 16-bit WAV.
  // Callers must label this as a demo preview render, never a mix.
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

function encodeWavChannels(channels: Float32Array[], sampleRate: number): Blob {
  const numChannels = channels.length;
  const length = (channels[0]?.length || 0) * numChannels * 2;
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
  const frames = channels[0]?.length || 0;
  for (let i = 0; i < frames; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = Math.max(-1, Math.min(1, channels[ch][i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([ab], { type: 'audio/wav' });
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
