/** Vocal Studio orchestration: decode -> fit/layers/pocket -> new lanes. */
import { audioEngine } from './audioEngine';
import { encodeWav } from './wavEncode';
import { localFileUrl } from './audioImport';
import { isDesktopRuntime, saveRecordingFile } from './tauriBridge';
import { peaksFromChannelData } from './waveform';
import { normalizeClip, syncClipBars } from './clipEdit';
import { newFxInsert } from './fx';
import { VOCAL_PRESETS, instantiateVocalPreset } from './vocalPresets';
import { makeupFxChain, type StyleMakeupPreset } from './styleDna';
import { analyzeAutoTune, renderAutoTuneChannels, NOTE_NAMES } from './autoTune';
import {
  analyzeSongMap, renderFittedVocal, renderHarmony, renderDouble, renderAdlibs,
  type FitReport,
} from './vocalStudio';
import type {
  FxBusSettings, MasterSettings, SongMap, StemTrack, StudioTrack,
} from '../types/studio';

export interface VocalStudioOptions {
  timingStrength: number; chordStrength: number; cleanup: boolean; sectionEnergy: boolean;
  double: boolean; harmonyUp: boolean; harmonyDown: boolean; backing: boolean; adlibs: boolean;
  pocket: boolean; presetId?: string; targetLufs: number;
  /** Autotune to the song-map key before fitting (dry RVC vocal makeup). */
  autotune?: boolean;
  /** Style DNA makeup from the selected training profile (RVC dry vocal). */
  styleMakeup?: StyleMakeupPreset;
}
export const DEFAULT_VOCAL_OPTIONS: VocalStudioOptions = {
  timingStrength: 0.8, chordStrength: 0.9, cleanup: true, sectionEnergy: true,
  double: true, harmonyUp: true, harmonyDown: false, backing: true, adlibs: true,
  pocket: true, targetLufs: -14,
};

async function laneFromChannels(args: {
  name: string; role: string; channels: Float32Array[]; sampleRate: number;
  source: StemTrack; secPerBar: number; volume: number; pan?: number;
  trackClass?: StemTrack['trackClass']; sends?: StemTrack['sends'];
  fxChain?: StemTrack['fxChain']; report?: string[];
}): Promise<StemTrack> {
  const wav = encodeWav(args.channels, args.sampleRate, 16, { title: args.name });
  let audioUrl: string; let localAudioPath: string | undefined;
  if (isDesktopRuntime()) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const saved = await saveRecordingFile(`vocal-studio-${args.role}-${stamp}.wav`, wav).catch(() => null);
    if (saved) { localAudioPath = saved.path; audioUrl = localFileUrl(saved.path); }
    else audioUrl = URL.createObjectURL(new Blob([wav.buffer as ArrayBuffer], { type: 'audio/wav' }));
  } else {
    audioUrl = URL.createObjectURL(new Blob([wav.buffer as ArrayBuffer], { type: 'audio/wav' }));
  }
  const durationSec = (args.channels[0]?.length || 0) / args.sampleRate;
  const clip = syncClipBars(normalizeClip({
    id: `vocal-clip-${Date.now()}-${args.role}`, label: args.name, startBar: 1, endBar: 2,
    waveform: peaksFromChannelData(args.channels, 96),
    sourceStartSec: 0, sourceEndSec: durationSec, timelineStartSec: 0,
  }, durationSec), args.secPerBar);
  return {
    id: `vocal-${args.role}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
    name: args.name, instrument: `Vocal Studio · ${args.role}`,
    trackClass: args.trackClass ?? 'vocals', color: args.source.color,
    volume: args.volume, pan: args.pan ?? 0, muted: false, solo: false,
    clips: [clip], customAudioUrl: audioUrl, localAudioPath,
    origin: 'vocal-studio',
    vocalStudio: { role: args.role, sourceStemId: args.source.id, report: args.report },
    fxChain: args.fxChain, sends: args.sends,
    mix: args.source.mix ? { ...args.source.mix } : undefined,
  };
}

export async function analyzeTrackSongMap(track: StudioTrack): Promise<SongMap> {
  const musicStem = track.stems.find((s) => s.customAudioUrl && s.trackClass !== 'vocals' && s.trackClass !== 'backing_vocals');
  const url = track.audioUrl || musicStem?.customAudioUrl || track.stems.find((s) => s.customAudioUrl)?.customAudioUrl;
  if (!url) throw new Error('No audio to analyze. Import or generate the music first.');
  const decoded = await audioEngine.decodeChannels(url);
  if (!decoded) throw new Error('Could not decode the track audio for analysis.');
  return analyzeSongMap(decoded.channels, decoded.sampleRate, {
    knownBpm: track.bpm > 40 ? track.bpm : undefined,
  });
}

export interface MakeItFitResult {
  stems: StemTrack[]; report: FitReport; lines: string[];
  fxBus?: FxBusSettings; master?: MasterSettings;
}

export async function runMakeItFit(args: {
  track: StudioTrack; vocal: StemTrack; map: SongMap; options: VocalStudioOptions;
  fxBus: FxBusSettings; master: MasterSettings;
}): Promise<MakeItFitResult> {
  const { track, vocal, map, options } = args;
  if (!vocal.customAudioUrl) throw new Error(`"${vocal.name}" has no audio yet. Record, import, or generate a vocal first.`);
  const decoded = await audioEngine.decodeChannels(vocal.customAudioUrl);
  if (!decoded) throw new Error(`Could not decode "${vocal.name}".`);
  const secPerBar = (60 / map.bpm) * map.beatsPerBar;
  let vocalChannels = decoded.channels;
  const makeupLines: string[] = [];
  if (options.autotune) {
    const keyName = `${NOTE_NAMES[map.keyRootPc]} ${map.keyScale === 'minor' ? 'Minor' : 'Major'}`;
    const analysis = analyzeAutoTune(vocalChannels, decoded.sampleRate,
      { ...(options.styleMakeup?.autotune ?? { strength: 0.85, retuneMs: 60, humanize: 0.25 }), keyOverride: null }, keyName, map.chords);
    vocalChannels = renderAutoTuneChannels(
      vocalChannels, analysis.frames, analysis.correction.shiftCents, decoded.sampleRate);
    makeupLines.push(
      `Autotune to song key ${keyName}: ${Math.round(analysis.correction.stats.percentCorrected)}% of voiced frames corrected.`);
  }
  const fitted = renderFittedVocal(vocalChannels, decoded.sampleRate, map, options);
  const preset = VOCAL_PRESETS.find((p) => p.id === options.presetId);
  const leadFx = options.styleMakeup ? makeupFxChain(options.styleMakeup)
    : preset ? instantiateVocalPreset(preset)
    : vocal.fxChain?.length ? vocal.fxChain.map((f) => ({ ...f, params: { ...f.params } }))
    : [
        // Dry-vocal cleanup makeup: gate -> de-ess -> EQ -> comp -> saturation.
        newFxInsert('gate', { thresholdDb: -44, releaseMs: 180 }),
        newFxInsert('deesser', { freqHz: 6500, amountDb: 4 }),
        newFxInsert('eq4', { hpfHz: 80, lowDb: -1.5, midDb: 1.5, midHz: 3000, highDb: 2 }),
        newFxInsert('compressor', { thresholdDb: -18, ratio: 3, attackMs: 8, releaseMs: 140, makeupDb: 3 }),
        newFxInsert('saturation', { drive: 0.18, mix: 0.25 }),
      ];
  if (options.styleMakeup) makeupLines.push(
      `Style DNA makeup "${options.styleMakeup.name}": EQ high ${options.styleMakeup.eq.highDb}dB, ` +
      `comp ${options.styleMakeup.comp.ratio}:1, reverb send ${options.styleMakeup.reverbSend}, ` +
      `delay send ${options.styleMakeup.delaySend}, autotune strength ${options.styleMakeup.autotune.strength}, ` +
      `sidechain amount ${options.styleMakeup.sidechainAmount}. Dry lane kept for A/B.`);
    else if (!preset) makeupLines.push('Cleanup makeup: gate, de-esser, EQ, compression, gentle saturation.');
  const leadSends = options.styleMakeup ? { reverb: options.styleMakeup.reverbSend, delay: options.styleMakeup.delaySend }
    : preset ? { ...preset.sends } : vocal.sends ? { ...vocal.sends } : { reverb: 0.3, delay: 0.18 };
  const lanes: StemTrack[] = [];
  const lead = await laneFromChannels({
    name: `${vocal.name} (Fitted)`, role: 'lead', channels: fitted.channels,
    sampleRate: decoded.sampleRate, source: vocal, secPerBar, volume: Math.max(vocal.volume, 0.85),
    fxChain: leadFx, sends: leadSends, report: fitted.report.lines,
  });
  lanes.push(lead);
  const layer = async (name: string, role: string, channels: Float32Array[], volume: number, pan = 0, cls: StemTrack['trackClass'] = 'backing_vocals') => {
    lanes.push(await laneFromChannels({
      name, role, channels, sampleRate: decoded.sampleRate, source: vocal, secPerBar,
      volume, pan, trackClass: cls, sends: { reverb: 0.42, delay: 0.22 },
    }));
  };
  if (options.double) await layer('Chorus Double', 'double', renderDouble(fitted.channels, decoded.sampleRate), options.styleMakeup ? options.styleMakeup.doubleAmount : 0.42);
  if (options.harmonyUp) await layer('Harmony Up', 'harmony-up', renderHarmony(fitted.channels, decoded.sampleRate, map, 'up'), options.styleMakeup ? options.styleMakeup.harmonyAmount : 0.38, -0.25);
  if (options.harmonyDown) await layer('Harmony Down', 'harmony-down', renderHarmony(fitted.channels, decoded.sampleRate, map, 'down'), 0.34, 0.25);
  if (options.backing) {
    const back = renderHarmony(fitted.channels, decoded.sampleRate, map, 'up');
    await layer('Backing Vocal', 'backing', back, options.styleMakeup ? options.styleMakeup.backingAmount : 0.3, 0.15);
  }
  let adlibLines: string[] = [];
  if (options.adlibs) {
    const ad = renderAdlibs(fitted.channels, decoded.sampleRate, map);
    if (ad.suggestions.length) {
      await layer('Adlibs', 'adlibs', ad.channels, 0.4, 0.2);
      adlibLines = ad.suggestions.map((s) => `${s.label} at ${s.startSec.toFixed(1)}s`);
    } else adlibLines = ['No adlib gaps found (phrases are continuous).'];
  }
  // Pocket mix: carve + duck music lanes, tempo space, loudness target.
  let stems = track.stems.map((s) => (s.id === vocal.id ? { ...s, muted: true } : s));
  let fxBus: FxBusSettings | undefined;
  let master: MasterSettings | undefined;
  const pocketLines: string[] = [];
  if (options.pocket) {
    stems = stems.map((s) => {
      if (!s.customAudioUrl || s.trackClass === 'vocals' || s.trackClass === 'backing_vocals') return s;
      const chain = [...(s.fxChain || []).filter((f) => !(f.type === 'eq4' && f.params.midHz === 2800)),
        newFxInsert('eq4', { hpfHz: 30, lowDb: 0, midDb: -3.5, midHz: 2800, highDb: -1 })];
      return {
        ...s, fxChain: chain,
        mix: {
          highPassHz: s.mix?.highPassHz ?? 40, deMudDb: -2, presenceDb: s.mix?.presenceDb ?? 0,
          compThresholdDb: s.mix?.compThresholdDb ?? -18, compRatio: s.mix?.compRatio ?? 3,
          duckDb: options.styleMakeup ? Math.round(options.styleMakeup.sidechainAmount * 8 * 10) / 10 : 4,
        },
      };
    });
    fxBus = {
      ...args.fxBus, reverbType: 'hall',
      reverbSizeSec: options.styleMakeup?.reverbSizeSec ?? Math.min(3.2, 120 / map.bpm),
      delayDivision: options.styleMakeup?.delayDivision ?? '1/8d',
      delayFeedback: 0.32, delayPingPong: true,
    };
    master = { ...args.master, enabled: true, bypass: false, targetLufs: options.styleMakeup?.targetLufs ?? options.targetLufs, ceilingDbTp: -1 };
    pocketLines.push(
      `Pocket mix: music carved at 2.8 kHz (-3.5 dB) and ducked 4 dB under the vocal; ` +
      `dotted-8th delay at ${map.bpm} BPM; master target ${options.targetLufs} LUFS.`
    );
    if (preset) pocketLines.push(`Artist style chain applied: ${preset.name} (inspired-by, not official settings).`);
  }
  const lines = [...makeupLines, ...fitted.report.lines, ...adlibLines, ...pocketLines,
    'Original vocal kept and muted for A/B. Undo in Stems Studio reverts.'];
  return { stems: [...stems, ...lanes], report: fitted.report, lines, fxBus, master };
}

export async function runHarmoniesOnly(args: {
  track: StudioTrack; vocal: StemTrack; map: SongMap;
}): Promise<{ stems: StemTrack[]; lines: string[] }> {
  const result = await runMakeItFit({
    ...args,
    options: { ...DEFAULT_VOCAL_OPTIONS, double: false, harmonyUp: true, harmonyDown: true, backing: true, adlibs: false, pocket: false },
    fxBus: { reverbType: 'hall', reverbSizeSec: 2.4, reverbDecay: 2.6, reverbPreDelayMs: 18, reverbDamping: 0.45, reverbReturn: 0.9, delayDivision: '1/8d', delayFeedback: 0.34, delayPingPong: true, delayFilterHz: 4200, delayReturn: 0.8 },
    master: { enabled: false, targetLufs: -14, ceilingDbTp: -1, warmthDb: 0, glueThresholdDb: -18, glueRatio: 2, bypass: false },
  });
  return { stems: result.stems, lines: result.lines };
}
