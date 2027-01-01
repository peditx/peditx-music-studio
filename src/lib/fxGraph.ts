import type { FxBusSettings, FxInsert, MasterSettings } from '../types/studio';
import { delayTimeSec, generateImpulseResponseChannels } from './fx';

/**
 * WebAudio graph builders shared by live playback and offline Export Mix,
 * so what he hears is what renders. Gate and de-esser are approximations
 * (envelope gain / band-split compression), stated honestly in the UI.
 */

export interface BuiltChain {
  input: GainNode;
  output: GainNode;
  gateGains: { gain: GainNode; thresholdDb: number; releaseMs: number }[];
  /** Automatable AudioParams keyed `${insertId}:${paramKey}`. */
  paramNodes: Map<string, AudioParam>;
}

function saturationCurve(drive: number): Float32Array<ArrayBuffer> {
  const n = 1024;
  const curve = new Float32Array(n);
  const k = 1 + drive / 12;
  for (let i = 0; i < n; i += 1) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = Math.tanh(k * x) / Math.tanh(k);
  }
  return curve;
}

function lfo(ctx: BaseAudioContext, rateHz: number, depth: number, target: AudioParam, center: number) {
  const osc = ctx.createOscillator();
  osc.frequency.value = rateHz;
  const gain = ctx.createGain();
  gain.gain.value = depth;
  target.value = center;
  osc.connect(gain);
  gain.connect(target);
  osc.start();
  return osc;
}

function buildInsert(
  ctx: BaseAudioContext,
  insert: FxInsert,
  gateGains: BuiltChain['gateGains'],
  paramNodes: Map<string, AudioParam>
): { input: AudioNode; output: AudioNode } {
  const reg = (key: string, param: AudioParam) => paramNodes.set(`${insert.id}:${key}`, param);
  const input = ctx.createGain();
  const output = ctx.createGain();
  const p = insert.params;
  const wetDry = (wetNode: AudioNode, mix: number) => {
    const dry = ctx.createGain();
    dry.gain.value = 1 - mix;
    const wet = ctx.createGain();
    wet.gain.value = mix;
    input.connect(dry);
    dry.connect(output);
    input.connect(wetNode);
    wetNode.connect(wet);
    wet.connect(output);
    reg('mix', wet.gain);
  };

  switch (insert.type) {
    case 'eq4': {
      let head: AudioNode = input;
      if (p.hpfHz > 0) {
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = p.hpfHz;
        head.connect(hp);
        head = hp;
      }
      const low = ctx.createBiquadFilter();
      low.type = 'lowshelf';
      low.frequency.value = 180;
      low.gain.value = p.lowDb || 0;
      const mid = ctx.createBiquadFilter();
      mid.type = 'peaking';
      mid.frequency.value = p.midHz || 1000;
      mid.Q.value = 0.9;
      mid.gain.value = p.midDb || 0;
      const high = ctx.createBiquadFilter();
      high.type = 'highshelf';
      high.frequency.value = 8000;
      high.gain.value = p.highDb || 0;
      reg('lowDb', low.gain);
      reg('midDb', mid.gain);
      reg('highDb', high.gain);
      head.connect(low);
      low.connect(mid);
      mid.connect(high);
      high.connect(output);
      break;
    }
    case 'compressor': {
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = p.thresholdDb ?? -18;
      comp.ratio.value = p.ratio ?? 3;
      comp.attack.value = (p.attackMs ?? 8) / 1000;
      comp.release.value = (p.releaseMs ?? 160) / 1000;
      comp.knee.value = 18;
      reg('thresholdDb', comp.threshold);
      reg('ratio', comp.ratio);
      const makeup = ctx.createGain();
      reg('makeupDb', makeup.gain);
      makeup.gain.value = Math.pow(10, (p.makeupDb || 0) / 20);
      input.connect(comp);
      comp.connect(makeup);
      makeup.connect(output);
      break;
    }
    case 'gate': {
      // Envelope gate: gain automation is scheduled by the caller from the
      // segment's measured level (works identically offline and live).
      const gate = ctx.createGain();
      gate.gain.value = 1;
      gateGains.push({
        gain: gate,
        thresholdDb: p.thresholdDb ?? -42,
        releaseMs: p.releaseMs ?? 180,
      });
      input.connect(gate);
      gate.connect(output);
      break;
    }
    case 'deesser': {
      // Band-split approximation: highs through a compressor, lows untouched.
      const lowpass = ctx.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = p.freqHz || 6500;
      const highpass = ctx.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = p.freqHz || 6500;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -24;
      comp.ratio.value = 6;
      comp.attack.value = 0.002;
      comp.release.value = 0.06;
      const highGain = ctx.createGain();
      highGain.gain.value = Math.pow(10, -(p.amountDb || 0) / 40);
      reg('amountDb', highGain.gain);
      input.connect(lowpass);
      lowpass.connect(output);
      input.connect(highpass);
      highpass.connect(comp);
      comp.connect(highGain);
      highGain.connect(output);
      break;
    }
    case 'saturation': {
      const shaper = ctx.createWaveShaper();
      shaper.curve = saturationCurve(p.drive ?? 28);
      shaper.oversample = '4x';
      wetDry(shaper, p.mix ?? 0.65);
      break;
    }
    case 'chorus':
    case 'flanger': {
      const delay = ctx.createDelay(0.05);
      const baseMs = insert.type === 'chorus' ? 14 : 3.5;
      lfo(ctx, p.rateHz ?? 0.6, (p.depthMs ?? 3) / 1000, delay.delayTime, baseMs / 1000);
      if (insert.type === 'flanger' && p.feedback) {
        const fb = ctx.createGain();
        fb.gain.value = Math.min(0.85, p.feedback);
        delay.connect(fb);
        fb.connect(delay);
      }
      wetDry(delay, p.mix ?? 0.4);
      break;
    }
    case 'phaser': {
      let head: AudioNode = input;
      const depth = p.depth ?? 0.65;
      for (let i = 0; i < 4; i += 1) {
        const allpass = ctx.createBiquadFilter();
        allpass.type = 'allpass';
        allpass.Q.value = 6;
        lfo(ctx, p.rateHz ?? 0.5, 900 * depth, allpass.frequency, 900 + i * 350);
        head.connect(allpass);
        head = allpass;
      }
      const dry = ctx.createGain();
      dry.gain.value = 1 - (p.mix ?? 0.45);
      const wet = ctx.createGain();
      wet.gain.value = p.mix ?? 0.45;
      input.connect(dry);
      dry.connect(output);
      head.connect(wet);
      wet.connect(output);
      break;
    }
    case 'tremolo': {
      const gain = ctx.createGain();
      const depth = p.depth ?? 0.45;
      lfo(ctx, p.rateHz ?? 4, depth / 2, gain.gain, 1 - depth / 2);
      input.connect(gain);
      gain.connect(output);
      break;
    }
    case 'widener': {
      // Mid/side: L' = mid + width*side, R' = mid - width*side.
      const width = p.width ?? 1.35;
      const splitter = ctx.createChannelSplitter(2);
      const merger = ctx.createChannelMerger(2);
      const midGainL = ctx.createGain();
      midGainL.gain.value = 0.5;
      const midGainR = ctx.createGain();
      midGainR.gain.value = 0.5;
      const sideGainL = ctx.createGain();
      sideGainL.gain.value = width / 2;
      reg('width', sideGainL.gain);
      const sideGainR = ctx.createGain();
      sideGainR.gain.value = -width / 2;
      const mid = ctx.createGain();
      const side = ctx.createGain();
      input.connect(splitter);
      splitter.connect(midGainL, 0);
      splitter.connect(midGainR, 1);
      midGainL.connect(mid);
      midGainR.connect(mid);
      splitter.connect(sideGainL, 0);
      splitter.connect(sideGainR, 1);
      sideGainL.connect(side);
      sideGainR.connect(side);
      const invSide = ctx.createGain();
      invSide.gain.value = -1;
      mid.connect(merger, 0, 0);
      side.connect(merger, 0, 0);
      mid.connect(merger, 0, 1);
      side.connect(invSide);
      invSide.connect(merger, 0, 1);
      merger.connect(output);
      break;
    }
    case 'telephone': {
      const amount = p.amount ?? 1;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 300 + amount * 250;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 6000 - amount * 2800;
      const peak = ctx.createBiquadFilter();
      peak.type = 'peaking';
      peak.frequency.value = 1600;
      peak.Q.value = 1.1;
      peak.gain.value = amount * 5;
      reg('amount', peak.gain);
      const shaper = ctx.createWaveShaper();
      shaper.curve = saturationCurve(p.drive ?? 18);
      shaper.oversample = '2x';
      input.connect(hp);
      hp.connect(lp);
      lp.connect(peak);
      peak.connect(shaper);
      shaper.connect(output);
      break;
    }
  }
  return { input, output };
}

export function buildInsertChain(ctx: BaseAudioContext, inserts: FxInsert[]): BuiltChain {
  const input = ctx.createGain();
  const output = ctx.createGain();
  const gateGains: BuiltChain['gateGains'] = [];
  const paramNodes = new Map<string, AudioParam>();
  let head: AudioNode = input;
  for (const insert of inserts) {
    if (insert.bypass) continue;
    const built = buildInsert(ctx, insert, gateGains, paramNodes);
    head.connect(built.input);
    head = built.output;
  }
  head.connect(output);
  return { input, output, gateGains, paramNodes };
}

export interface SendBuses {
  reverbInput: GainNode;
  delayInput: GainNode;
  disconnect: () => void;
}

export function buildSendBuses(
  ctx: BaseAudioContext,
  settings: FxBusSettings,
  bpm: number,
  destination: AudioNode
): SendBuses {
  // Reverb bus: generated IR convolver.
  const reverbInput = ctx.createGain();
  const convolver = ctx.createConvolver();
  const irChannels = generateImpulseResponseChannels(
    ctx.sampleRate,
    settings.reverbSizeSec,
    settings.reverbDecay,
    settings.reverbDamping,
    settings.reverbPreDelayMs
  );
  const irBuffer = ctx.createBuffer(2, irChannels[0].length, ctx.sampleRate);
  irBuffer.copyToChannel(new Float32Array(irChannels[0]), 0);
  irBuffer.copyToChannel(new Float32Array(irChannels[1]), 1);
  convolver.buffer = irBuffer;
  const reverbReturn = ctx.createGain();
  reverbReturn.gain.value = settings.reverbReturn;
  reverbInput.connect(convolver);
  convolver.connect(reverbReturn);
  reverbReturn.connect(destination);

  // Delay bus: tempo-synced, optional ping-pong cross-feedback.
  const delayInput = ctx.createGain();
  const delayReturn = ctx.createGain();
  delayReturn.gain.value = settings.delayReturn;
  delayReturn.connect(destination);
  const time = delayTimeSec(bpm, settings.delayDivision);
  const feedbackFilter = ctx.createBiquadFilter();
  feedbackFilter.type = 'lowpass';
  feedbackFilter.frequency.value = settings.delayFilterHz;
  if (settings.delayPingPong) {
    const splitter = ctx.createChannelSplitter(2);
    const merger = ctx.createChannelMerger(2);
    const delayL = ctx.createDelay(2);
    const delayR = ctx.createDelay(2);
    delayL.delayTime.value = time;
    delayR.delayTime.value = time;
    const fbL = ctx.createGain();
    fbL.gain.value = settings.delayFeedback;
    const fbR = ctx.createGain();
    fbR.gain.value = settings.delayFeedback;
    delayInput.connect(splitter);
    splitter.connect(delayL, 0);
    splitter.connect(delayR, 1);
    delayL.connect(merger, 0, 0);
    delayR.connect(merger, 0, 1);
    delayL.connect(fbL);
    fbL.connect(feedbackFilter);
    feedbackFilter.connect(delayR);
    delayR.connect(fbR);
    fbR.connect(delayL);
    merger.connect(delayReturn);
  } else {
    const delay = ctx.createDelay(2);
    delay.delayTime.value = time;
    const fb = ctx.createGain();
    fb.gain.value = settings.delayFeedback;
    delayInput.connect(delay);
    delay.connect(delayReturn);
    delay.connect(fb);
    fb.connect(feedbackFilter);
    feedbackFilter.connect(delay);
  }
  return {
    reverbInput,
    delayInput,
    disconnect: () => {
      try { reverbInput.disconnect(); } catch { /* noop */ }
      try { delayInput.disconnect(); } catch { /* noop */ }
      try { reverbReturn.disconnect(); } catch { /* noop */ }
      try { delayReturn.disconnect(); } catch { /* noop */ }
    },
  };
}

export function buildMasterChain(
  ctx: BaseAudioContext,
  settings: MasterSettings | null,
  destination: AudioNode
): GainNode {
  const input = ctx.createGain();
  const active = Boolean(settings?.enabled && !settings.bypass);
  if (!active || !settings) {
    input.connect(destination);
    return input;
  }
  const low = ctx.createBiquadFilter();
  low.type = 'lowshelf';
  low.frequency.value = 180;
  low.gain.value = settings.warmthDb;
  const high = ctx.createBiquadFilter();
  high.type = 'highshelf';
  high.frequency.value = 8000;
  high.gain.value = -settings.warmthDb / 2;
  const glue = ctx.createDynamicsCompressor();
  glue.threshold.value = settings.glueThresholdDb;
  glue.ratio.value = settings.glueRatio;
  glue.attack.value = 0.01;
  glue.release.value = 0.18;
  glue.knee.value = 12;
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = settings.ceilingDbTp;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.001;
  limiter.release.value = 0.08;
  limiter.knee.value = 0;
  input.connect(low);
  low.connect(high);
  high.connect(glue);
  glue.connect(limiter);
  limiter.connect(destination);
  return input;
}
