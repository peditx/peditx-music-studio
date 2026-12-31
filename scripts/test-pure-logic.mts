// Pure-logic tests (no DOM/GPU): GPU tier caps, waveform peaks, payload codes.
import assert from 'node:assert';
import { gpuCapsForVram, clampToCaps } from '../src/lib/gpuCaps.ts';
import { peaksFromChannelData } from '../src/lib/waveform.ts';
import { buildAceAudioUrl, buildReleaseTaskPayload, vocalLanguageCode } from '../src/lib/aceApi.ts';
import type { GenerationParams, StemTrack } from '../src/types/studio.ts';
import { parseStemChatCommand, resolveRegenerate } from '../src/lib/stemChat.ts';
import {
  copyRange, deleteRange, duplicateRange, moveClip, normalizeClips,
  pasteClips, silenceRange, splitClipsAt, timelineDuration, trimClipEdge,
} from '../src/lib/clipEdit.ts';
import {
  analyzeChannels, applyLookaheadLimiter, pitchShiftChannel, timeStretchChannel,
} from '../src/lib/dsp.ts';
import { masterNormalizationGainDb, planAutoMix } from '../src/lib/autoMix.ts';
import {
  BUILTIN_FX_PRESETS, delayTimeSec, generateImpulseResponseChannels,
  instantiatePreset, moveFxInsert, newFxInsert, toggleFxBypass,
} from '../src/lib/fx.ts';

// RTX 3080 10 GiB = tier4: 0.6B LM only, batch<=2 with LM, duration<=480 with LM
const tier4 = gpuCapsForVram(10);
assert.equal(tier4?.tier, 'tier4');
assert.deepEqual(tier4?.availableLmModels, ['acestep-5Hz-lm-0.6B']);
assert.equal(clampToCaps(tier4!, true, 600, 8).duration, 480);
assert.equal(clampToCaps(tier4!, true, 600, 8).batchSize, 2);
assert.equal(clampToCaps(tier4!, false, 600, 8).batchSize, 4);
assert.equal(gpuCapsForVram(0), null);
assert.equal(gpuCapsForVram(24)?.tier, 'tier6b');
assert.equal(gpuCapsForVram(32)?.tier, 'unlimited');

// Waveform peaks come from the samples: silence flat, impulse located
assert.deepEqual(peaksFromChannelData([new Float32Array(1000)], 10), new Array(10).fill(0));
const impulse = new Float32Array(1000);
impulse[550] = 0.9;
const peaks = peaksFromChannelData([impulse], 10);
assert.equal(peaks[5], 0.9);
assert.equal(peaks[0], 0);

// Language codes the server accepts
assert.equal(vocalLanguageCode('Persian'), 'fa');
assert.equal(vocalLanguageCode('English'), 'en');
assert.equal(vocalLanguageCode('Instrumental'), 'unknown');

const params = {
  creationMode: 'custom', simpleDescription: '', taskType: 'complete',
  prompt: 'pop', lyrics: 'la', genres: [], moods: [], themes: [], bpm: 120,
  keyScale: 'C Major', timeSignature: '4/4', duration: 150, instrumental: false,
  language: 'Persian', batchSize: 2, inferenceSteps: 8, guidanceScale: 7,
  shift: 3, inferMethod: 'ode', adg: false, cfgIntervalStart: 0, cfgIntervalEnd: 1,
  thinking: true, lmTemperature: 0.85, lmTopK: 0, lmTopP: 0.9, lmCfgScale: 2,
  audioFormat: 'wav', seed: 1, useRandomSeed: true, targetTrackClass: 'backing_vocals',
  audioCoverStrength: 0.65, repaintStart: 15, repaintEnd: 45,
} as GenerationParams;
const payload = buildReleaseTaskPayload(params, 'acestep-v15-base');
assert.equal(payload.vocal_language, 'fa');
assert.equal(payload.key_scale, 'C major');
assert.deepEqual(payload.track_classes, ['backing_vocals']);

// Audio URL must not double-wrap the server's /v1/audio?path= value
assert.equal(
  buildAceAudioUrl('http://127.0.0.1:8001', '/v1/audio?path=E%3A%5CAI%5Cx.wav'),
  'http://127.0.0.1:8001/v1/audio?path=E%3A%5CAI%5Cx.wav'
);
assert.equal(
  buildAceAudioUrl('http://127.0.0.1:8001/', 'E:\\AI\\x.wav'),
  'http://127.0.0.1:8001/v1/audio?path=E%3A%5CAI%5Cx.wav'
);

// --- Stem Chat parser ---
const faGuitar = parseStemChatCommand('یه گیتار آکوستیک گرم اضافه کن');
assert.equal(faGuitar.kind, 'gpu');
if (faGuitar.kind === 'gpu') {
  assert.equal(faGuitar.task, 'lego');
  assert.equal(faGuitar.instruments[0].trackClass, 'guitar');
  assert.match(faGuitar.stylePrompt, /acoustic guitar/);
  assert.match(faGuitar.stylePrompt, /warm/);
}
const enGuitar = parseStemChatCommand('add warm acoustic guitar');
assert.equal(enGuitar.kind, 'gpu');
const multi = parseStemChatCommand('درامز و بیس اضافه کن');
assert.equal(multi.kind, 'gpu');
if (multi.kind === 'gpu') {
  assert.equal(multi.task, 'complete');
  assert.deepEqual(multi.instruments.map((i) => i.trackClass), ['drums', 'bass']);
}
const extract = parseStemChatCommand('وکال رو جدا کن');
assert.equal(extract.kind, 'gpu');
if (extract.kind === 'gpu') assert.equal(extract.task, 'extract');
const gainDown = parseStemChatCommand('گیتار رو کمتر کن');
assert.equal(gainDown.kind, 'mixer');
if (gainDown.kind === 'mixer') assert.equal(gainDown.action, 'gain_down');
const removeStem = parseStemChatCommand('گیتار رو حذف کن');
assert.equal(removeStem.kind, 'mixer');
if (removeStem.kind === 'mixer') assert.equal(removeStem.action, 'remove');
const regen = parseStemChatCommand('غمگین‌ترش کن');
assert.equal(regen.kind, 'regenerate');
if (regen.kind === 'regenerate' && faGuitar.kind === 'gpu') {
  const resolved = resolveRegenerate(regen, faGuitar);
  assert.equal(resolved?.regenerate, true);
  assert.match(resolved?.stylePrompt || '', /melancholic/);
}
assert.equal(parseStemChatCommand('سلام خوبی؟').kind, 'unknown');
const santur = parseStemChatCommand('یه سنتور سنتی اضافه کن');
assert.equal(santur.kind, 'gpu');
if (santur.kind === 'gpu') {
  assert.equal(santur.instruments[0].trackClass, 'strings');
  assert.equal(santur.instruments[0].mapped, true);
  assert.match(santur.stylePrompt, /santur/);
}
const timed = parseStemChatCommand('از ثانیه ۳۰ یه پیانو ملایم اضافه کن');
assert.equal(timed.kind, 'gpu');
if (timed.kind === 'gpu') {
  assert.equal(timed.timingStartSec, 30);
  assert.equal(timed.timingNote, true);
}
// Edit commands
const delRange = parseStemChatCommand('از ثانیه ۱۰ تا ۲۰ رو حذف کن');
assert.equal(delRange.kind, 'edit');
if (delRange.kind === 'edit') {
  assert.equal(delRange.action, 'delete_range');
  assert.equal(delRange.startSec, 10);
  assert.equal(delRange.endSec, 20);
}
const splitCmd = parseStemChatCommand('اینجا رو ببر');
assert.equal(splitCmd.kind, 'edit');
if (splitCmd.kind === 'edit') assert.equal(splitCmd.action, 'split');
const copyPaste = parseStemChatCommand('کپی کن و آخرش بچسبون');
assert.equal(copyPaste.kind, 'edit');
if (copyPaste.kind === 'edit') assert.equal(copyPaste.action, 'paste_end');
const pitchFa = parseStemChatCommand('پیچ گیتار رو دو نیم‌پرده بالا ببر');
assert.equal(pitchFa.kind, 'edit');
if (pitchFa.kind === 'edit') assert.equal(pitchFa.pitchSemitones, 2);
const pitchEn = parseStemChatCommand('pitch the guitar down 2 semitones');
assert.equal(pitchEn.kind, 'edit');
if (pitchEn.kind === 'edit') assert.equal(pitchEn.pitchSemitones, -2);
const reverseCmd = parseStemChatCommand('برعکسش کن');
assert.equal(reverseCmd.kind, 'edit');
if (reverseCmd.kind === 'edit') assert.equal(reverseCmd.action, 'reverse');
const undoCmd = parseStemChatCommand('برگردون');
assert.equal(undoCmd.kind, 'edit');
if (undoCmd.kind === 'edit') assert.equal(undoCmd.action, 'undo');
// Mix/master commands
for (const [text, action] of [
  ['میکس و مستر خودکار بزن', 'auto_mix_master'],
  ['فقط مستر کن', 'auto_master'],
  ['وکال رو جلوتر بیار', 'vocal_front'],
  ['صدا رو گرم‌تر کن', 'warm'],
  ['بلندترش کن ولی خراب نشه', 'louder'],
  ['میکس رو برگردون', 'undo_mix'],
] as const) {
  const cmd = parseStemChatCommand(text);
  assert.equal(cmd.kind, 'mix', text);
  if (cmd.kind === 'mix') assert.equal(cmd.action, action, text);
}
// FX commands
const hallVerb = parseStemChatCommand('به وکال ریورب سالن بده');
assert.equal(hallVerb.kind, 'fx');
if (hallVerb.kind === 'fx') {
  assert.equal(hallVerb.action, 'reverb_send');
  assert.equal(hallVerb.reverbType, 'hall');
  assert.equal(hallVerb.instruments[0].trackClass, 'vocals');
}
const delayCmd = parseStemChatCommand('دیلی گیتار رو هم‌ضرب کن');
assert.equal(delayCmd.kind, 'fx');
if (delayCmd.kind === 'fx') assert.equal(delayCmd.action, 'delay_send');
const phoneCmd = parseStemChatCommand('صدای وکال رو تلفنی کن');
assert.equal(phoneCmd.kind, 'fx');
if (phoneCmd.kind === 'fx') assert.equal(phoneCmd.action, 'telephone');
const lessVerb = parseStemChatCommand('ریورب رو کمتر کن');
assert.equal(lessVerb.kind, 'fx');
if (lessVerb.kind === 'fx') assert.equal(lessVerb.action, 'reverb_less');
const plateVerb = parseStemChatCommand('add plate reverb to the vocal');
assert.equal(plateVerb.kind, 'fx');
if (plateVerb.kind === 'fx') assert.equal(plateVerb.reverbType, 'plate');
const clearFx = parseStemChatCommand('افکت‌های گیتار رو حذف کن');
assert.equal(clearFx.kind, 'fx');
if (clearFx.kind === 'fx') assert.equal(clearFx.action, 'clear_fx');

// --- Clip editing segment ops ---
const whole = normalizeClips([], 60);
assert.equal(whole.length, 1);
const split = splitClipsAt(whole, 20);
assert.equal(split.length, 2);
assert.equal(split[0].sourceEndSec, 20);
assert.equal(split[1].timelineStartSec, 20);
const lifted = deleteRange(whole, 10, 20, false);
assert.equal(timelineDuration(lifted), 60); // gap kept
assert.equal(lifted[lifted.length - 1].timelineStartSec, 20);
const rippled = deleteRange(whole, 10, 20, true);
assert.equal(timelineDuration(rippled), 50); // gap closed
const copied = copyRange(whole, 10, 20);
assert.equal(timelineDuration(copied), 10);
const pasted = pasteClips(whole, copied, 30, true);
assert.equal(timelineDuration(pasted), 70);
const duplicated = duplicateRange(whole, 0, 10);
assert.equal(timelineDuration(duplicated), 70);
const trimmed = trimClipEdge(split, split[1].id, 'left', 5); // delta seconds
assert.equal(trimmed[1].timelineStartSec, 25);
assert.equal(trimmed[1].sourceStartSec, 25);
const moved = moveClip(split, split[1].id, 30);
assert.equal(moved[1].timelineStartSec, 30);
const silenced = silenceRange(whole, 10, 20);
assert.equal(silenced.filter((c) => c.muted).length, 1);

// --- DSP: pitch/time/analysis/limiter ---
const sr = 44100;
const sine = new Float32Array(sr);
for (let i = 0; i < sr; i++) sine[i] = 0.5 * Math.sin((2 * Math.PI * 1000 * i) / sr);
const analysis = analyzeChannels([sine, sine], sr);
assert.ok(Math.abs(analysis.lufs - -6.27) < 0.6, `LUFS ${analysis.lufs}`);
assert.ok(Math.abs(analysis.samplePeakDb - -6.02) < 0.1);
assert.ok(analysis.truePeakDb >= analysis.samplePeakDb - 0.01);
assert.ok(Math.abs(analysis.rmsDb - -9.03) < 0.2);
assert.equal(analysis.bands.mid, 0);
const shifted = pitchShiftChannel(sine, 12, 0, sr);
assert.equal(shifted.length, sine.length); // duration preserved
let crossings = 0;
for (let i = 1; i < shifted.length; i++) if (shifted[i - 1] <= 0 && shifted[i] > 0) crossings++;
assert.ok(crossings > 1800 && crossings < 2200, `shifted crossings ${crossings}`);
const stretched = timeStretchChannel(sine, 1.5, sr);
assert.ok(Math.abs(stretched.length - sr * 1.5) < sr * 0.02);
const hot = [new Float32Array(sr).fill(1.4), new Float32Array(sr).fill(-1.4)];
const limited = applyLookaheadLimiter(hot, -1, sr);
const limitedPeak = Math.max(...limited[0].map(Math.abs));
assert.ok(limitedPeak <= Math.pow(10, -1 / 20) + 0.01, `limited peak ${limitedPeak}`);

// --- Auto mix planning ---
const mkStem = (id: string, trackClass: StemTrack['trackClass'], pan = 0): StemTrack => ({
  id, name: id, instrument: id, trackClass, color: '#fff', volume: 0.8, pan,
  muted: false, solo: false, customAudioUrl: 'x.wav', clips: [],
});
const fakeAnalysis = (lufs: number, low = -20, mid = 0, high = -10) => ({
  lufs, samplePeakDb: -3, truePeakDb: -2.8, rmsDb: lufs - 3, crestDb: 8,
  bands: { sub: -30, low, mid, high, air: -25 }, durationSec: 60,
});
const mixStems = [mkStem('voc', 'vocals'), mkStem('gtr', 'guitar', 0.6), mkStem('bas', 'bass')];
const changes = planAutoMix(mixStems, [
  { stemId: 'voc', analysis: fakeAnalysis(-25) },
  { stemId: 'gtr', analysis: fakeAnalysis(-10, 0, 0) },
  { stemId: 'bas', analysis: fakeAnalysis(-17) },
]);
const vocChange = changes.find((c) => c.stemId === 'voc')!;
assert.ok(vocChange.gainDb > 0); // quiet vocal raised toward front
assert.equal(vocChange.panAfter, 0);
const gtrChange = changes.find((c) => c.stemId === 'gtr')!;
assert.equal(gtrChange.panKeptManual, true); // manual pan respected
assert.equal(gtrChange.panAfter, 0.6);
assert.ok(gtrChange.mix.deMudDb < 0); // measured mud -> de-mud
assert.ok(gtrChange.mix.highPassHz > 0);
const basChange = changes.find((c) => c.stemId === 'bas')!;
assert.equal(basChange.mix.highPassHz, 0); // bass never high-passed
// Normalization respects ceiling + limiter allowance
assert.ok(masterNormalizationGainDb(-20, -12, -14, -1) <= 14);
assert.ok(masterNormalizationGainDb(-8, -0.5, -14, -1) < 0);

// --- FX rack pure logic ---
const ir = generateImpulseResponseChannels(44100, 1.5, 2.6, 0.45, 20);
const irEnergy = (ch: Float32Array, from: number, to: number) =>
  ch.slice(from, to).reduce((acc, v) => acc + v * v, 0);
assert.ok(irEnergy(ir[0], 1000, 8000) > irEnergy(ir[0], ir[0].length - 8000, ir[0].length));
assert.equal(delayTimeSec(120, '1/4'), 0.5);
assert.equal(delayTimeSec(120, '1/8d'), 0.375);
assert.equal(delayTimeSec(60, '1/16'), 0.25);
const chain = [newFxInsert('eq4'), newFxInsert('compressor'), newFxInsert('chorus')];
const reordered = moveFxInsert(chain, chain[2].id, -1);
assert.equal(reordered[1].type, 'chorus');
const bypassed = toggleFxBypass(chain, chain[0].id);
assert.equal(bypassed[0].bypass, true);
const popVocal = BUILTIN_FX_PRESETS.find((x) => x.id === 'pop-vocal')!;
const applied = instantiatePreset(popVocal);
assert.equal(applied.chain.length, popVocal.chain.length);
assert.notEqual(applied.chain[0].id, popVocal.chain[0].id); // fresh ids
assert.ok(applied.sends.reverb > 0);


console.log('pure-logic tests: all passed');
