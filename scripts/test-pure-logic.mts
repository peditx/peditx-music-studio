// Pure-logic tests (no DOM/GPU): GPU tier caps, waveform peaks, payload codes.
import assert from 'node:assert';
import { gpuCapsForVram, clampToCaps } from '../src/lib/gpuCaps.ts';
import { downsamplePeaks, peaksFromChannelData, peaksFromWavBytes, slicePeaks, sniffAudioFormat, waveformRenderState } from '../src/lib/waveform.ts';
import { buildAceAudioUrl, buildReleaseTaskPayload, vocalLanguageCode } from '../src/lib/aceApi.ts';
import type { GenerationParams, StemTrack, StudioTrack } from '../src/types/studio.ts';
import { chatStyleOf, converseStudioChat, parseStemChatCommand, resolveRegenerate, stemChatHelp, studioChatFallback } from '../src/lib/stemChat.ts';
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
import {
  bytesToGb, diskSpaceForPath, driveLabelForPath, formatDiskSpace,
  formatFreeGb, normalizeDiskSpace, parseFreeBytesOutput,
  requiredSpaceWarning, sameDrive, sanitizeFreeGb,
} from '../src/lib/diskSpace.ts';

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
assert.equal(peaks[5], 1); // normalized to full scale (quiet masters must not flat-line)
assert.equal(peaks[0], 0);
// Tail samples land in the last bar (exact bucket boundaries, no dropped tail)
const tail = new Float32Array(1003); tail[1002] = 0.8;
assert.ok(peaksFromChannelData([tail], 10)[9] > 0.9, 'tail impulse lands in last bar');
// Downsampling max-pools so transients survive; slicing follows source time
assert.deepEqual(downsamplePeaks([0.1, 0.9, 0.2, 0.3], 2), [0.9, 0.3]);
assert.deepEqual(downsamplePeaks([], 4), []);
assert.deepEqual(slicePeaks([0.1, 0.2, 0.3, 0.4], 4, 1, 3), [0.2, 0.3]);
assert.deepEqual(slicePeaks([0.1], 0, 0, 1), []);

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




// --- Phase 1: project file serialize / version guard / migration ---
import {
  autosaveFileName, autosavesToRotate, isAutosaveFileName, parseProject,
  projectFileName, projectNameFromPath, serializeParams, serializeProject,
  shouldOfferRecovery, stripDeadBlobUrls, upsertRecentProject,
  PROJECT_VERSION, type ProjectState,
} from '../src/lib/projectFile.ts';
import {
  deriveSetupSteps, missingModels, nextSetupStep, planPrepareEverything,
  type SetupSnapshot,
} from '../src/lib/setupWizard.ts';
import {
  classifyAudioFile, importFileName, isSupportedAudioFile, localFilePath,
  localFileUrl, titleFromFileName, uniqueImportName,
} from '../src/lib/audioImport.ts';

const projectState = {
  tracks: [{
    id: 't1', title: 'Song', genre: 'Pop', mood: '—', themes: [], bpm: 120,
    keyScale: 'C Major', timeSignature: '4/4', duration: 60, language: 'Persian',
    instrumental: false, coverUrl: '', prompt: 'p', lyrics: '[Verse] la',
    waveform: [0.5], waveformReal: true, liked: false,
    createdAt: '2026-12-31T00:00:00.000Z', modelId: 'acestep-v15-turbo',
    lmModelId: 'acestep-5Hz-lm-0.6B', taskType: 'text2music',
    inferenceSteps: 8, seed: 1, source: 'imported',
    audioUrl: 'local-file:E:\\AI\\imports\\song.wav',
    localAudioPath: 'E:\\AI\\imports\\song.wav',
    stems: [{
      id: 's1', name: 'vox', instrument: 'Imported Audio', trackClass: 'vocals',
      color: '#fff', volume: 0.8, pan: 0, muted: false, solo: false,
      customAudioUrl: 'blob:http://tauri.localhost/dead',
      clips: [{ id: 'c1', label: 'vox', startBar: 1, endBar: 9, waveform: [0.4],
        sourceStartSec: 2, sourceEndSec: 30, timelineStartSec: 0, pitchSemitones: 2 }],
      fxChain: [{ id: 'f1', type: 'eq4', bypass: false, params: {} }],
      sends: { reverb: 0.3, delay: 0 },
    }],
  }],
  activeTrackId: 't1', songTitle: 'Song', notes: 'n',
  params: { ...params, sourceAudioFile: undefined },
  stemChats: { t1: [{ id: 'm1', role: 'user', text: 'سلام', at: 1 }] },
  masterByTrack: { t1: { enabled: true, targetLufs: -14, ceilingDbTp: -1,
    warmthDb: 1, glueThresholdDb: -12, glueRatio: 2, bypass: false } },
} as unknown as ProjectState;

const serialized = serializeProject('آهنگ من', projectState, null, new Date('2026-12-31T10:00:00Z'));
assert.equal(serialized.version, PROJECT_VERSION);
assert.equal(serialized.name, 'آهنگ من');
// dead blob stem URL stripped, local-file reference kept
assert.equal(serialized.state.tracks[0].stems[0].customAudioUrl, undefined);
assert.equal(serialized.state.tracks[0].audioUrl, 'local-file:E:\\AI\\imports\\song.wav');
const roundTrip = parseProject(JSON.stringify(serialized));
assert.equal(roundTrip.ok, true);
if (roundTrip.ok) {
  assert.equal(roundTrip.migratedFrom, null);
  assert.equal(roundTrip.project.state.tracks[0].stems[0].clips[0].pitchSemitones, 2);
  assert.equal(roundTrip.project.state.stemChats?.t1[0].text, 'سلام');
  assert.equal(roundTrip.project.state.masterByTrack?.t1.targetLufs, -14);
}
// future version refused, not guessed
const future = parseProject(JSON.stringify({ ...serialized, version: PROJECT_VERSION + 1 }));
assert.equal(future.ok, false);
if (!future.ok) assert.match(future.error, /newer version/);
// legacy snapshot + legacy ui-state migrate
const legacySnap = parseProject(JSON.stringify({
  title: 'Old', model: 'acestep-v15-base', lmModel: 'acestep-5Hz-lm-0.6B',
  params, activeTrack: projectState.tracks[0],
}));
assert.equal(legacySnap.ok, true);
if (legacySnap.ok) {
  assert.equal(legacySnap.migratedFrom, 'legacy snapshot');
  assert.equal(legacySnap.project.state.activeModelId, 'acestep-v15-base');
}
const legacyUi = parseProject(JSON.stringify({ tracks: projectState.tracks, songTitle: 'UI' }));
assert.equal(legacyUi.ok, true);
if (legacyUi.ok) assert.equal(legacyUi.migratedFrom, 'studio-ui-state');
assert.equal(parseProject('not json').ok, false);
assert.equal(parseProject('{"hello":1}').ok, false);
assert.equal(parseProject(JSON.stringify({ format: serialized.format, version: 1, state: {} })).ok, false);
// params serialization drops File handles + blob urls
const serParams = serializeParams({
  ...params, sourceAudioUrl: 'blob:x', sourceAudioFile: new File(['a'], 'a.wav'),
} as GenerationParams);
assert.equal(serParams.sourceAudioUrl, undefined);
assert.equal('sourceAudioFile' in serParams, false);
assert.equal(stripDeadBlobUrls(projectState.tracks)[0].stems[0].customAudioUrl, undefined);
// filenames keep Persian, strip path chars
assert.equal(projectFileName('آهنگ من'), 'آهنگ من.peditx.json');
assert.equal(projectFileName('a/b:c*?'), 'a b c.peditx.json');
assert.equal(projectFileName('  '), 'Untitled Project.peditx.json');
assert.equal(projectNameFromPath('E:\\AI\\projects\\آهنگ من.peditx.json'), 'آهنگ من');
// recents dedupe + cap
let recents = upsertRecentProject([], { name: 'A', path: '/a.json', openedAt: '1' });
recents = upsertRecentProject(recents, { name: 'B', path: '/b.json', openedAt: '2' });
recents = upsertRecentProject(recents, { name: 'A2', path: '/a.json', openedAt: '3' });
assert.deepEqual(recents.map((r) => r.path), ['/a.json', '/b.json']);
assert.equal(recents[0].name, 'A2');
// autosave rotation + recovery decision
assert.equal(isAutosaveFileName(autosaveFileName(new Date(123))), true);
assert.deepEqual(
  autosavesToRotate(['autosave-1.peditx.json', 'autosave-2.peditx.json', 'autosave-3.peditx.json', 'x.json'], 2),
  ['autosave-1.peditx.json']
);
assert.equal(shouldOfferRecovery({ previousCleanExit: false, latestAutosaveAtMs: 200, lastManualSaveAtMs: 100 }), true);
assert.equal(shouldOfferRecovery({ previousCleanExit: true, latestAutosaveAtMs: 200, lastManualSaveAtMs: 100 }), false);
assert.equal(shouldOfferRecovery({ previousCleanExit: false, latestAutosaveAtMs: 50, lastManualSaveAtMs: 100 }), false);
assert.equal(shouldOfferRecovery({ previousCleanExit: null, latestAutosaveAtMs: 200, lastManualSaveAtMs: null }), false);
assert.equal(shouldOfferRecovery({ previousCleanExit: false, latestAutosaveAtMs: null, lastManualSaveAtMs: null }), false);

// --- Phase 1: setup wizard derivation ---
const sel = { ditModelId: 'acestep-v15-turbo', ditSizeGb: 4.8, lmModelId: 'acestep-5Hz-lm-0.6B', lmSizeGb: 1.4 };
const fresh: SetupSnapshot = {
  desktop: true, pythonFound: true, pythonVersion: 'Python 3.12.4',
  venvExists: false, depsInstalled: false, downloadedModelIds: [],
  serviceRunning: false, serviceState: 'stopped', healthReachable: false,
  modelInitialized: null, llmInitialized: null, diskFreeGb: 200,
};
assert.deepEqual(missingModels(fresh, sel), ['acestep-v15-turbo', 'acestep-5Hz-lm-0.6B']);
let steps = deriveSetupSteps(fresh, sel);
assert.equal(steps[0].status, 'done'); // python
assert.equal(nextSetupStep(steps)?.id, 'venv');
let plan = planPrepareEverything(fresh, sel);
assert.deepEqual(plan.actions.map((a) => a.kind),
  ['create_venv', 'download_models', 'start_service', 'wait_health', 'init_model']);
assert.ok(Math.abs(plan.downloadGb - 6.2) < 0.01);
assert.equal(plan.blocker, null);
// no python = hard blocker, no actions
const noPy = { ...fresh, pythonFound: false, pythonVersion: null };
assert.equal(nextSetupStep(deriveSetupSteps(noPy, sel))?.status, 'blocked');
plan = planPrepareEverything(noPy, sel);
assert.equal(plan.actions.length, 0);
assert.match(plan.blocker || '', /Python 3\.11/);
// venv without deps still needs install step
const noDeps = { ...fresh, venvExists: true, depsInstalled: false,
  downloadedModelIds: ['acestep-v15-turbo', 'acestep-5Hz-lm-0.6B'] };
plan = planPrepareEverything(noDeps, sel);
assert.deepEqual(plan.actions.map((a) => a.kind),
  ['create_venv', 'start_service', 'wait_health', 'init_model']);
assert.equal(plan.downloadGb, 0);
// ready machine: no actions
const ready: SetupSnapshot = { ...fresh, venvExists: true, depsInstalled: true,
  downloadedModelIds: ['acestep-v15-turbo', 'acestep-5Hz-lm-0.6B'],
  serviceRunning: true, serviceState: 'running', healthReachable: true,
  modelInitialized: true, llmInitialized: true };
steps = deriveSetupSteps(ready, sel);
assert.ok(steps.every((s) => s.status === 'done'));
plan = planPrepareEverything(ready, sel);
assert.equal(plan.alreadyReady, true);
assert.equal(plan.actions.length, 0);
// service up but LM not initialized -> only init
const lmMissing = { ...ready, llmInitialized: false };
assert.equal(nextSetupStep(deriveSetupSteps(lmMissing, sel))?.id, 'init');
assert.deepEqual(planPrepareEverything(lmMissing, sel).actions.map((a) => a.kind), ['init_model']);
// disk too small for download -> blocker
plan = planPrepareEverything({ ...fresh, diskFreeGb: 3 }, sel);
assert.equal(plan.actions.length, 0);
assert.match(plan.blocker || '', /free/);
// browser preview: unknown steps, blocked plan
const browserSnap = { ...fresh, desktop: false };
assert.ok(deriveSetupSteps(browserSnap, sel).every((s) => s.status === 'unknown'));
assert.match(planPrepareEverything(browserSnap, sel).blocker || '', /desktop app/);

// --- Phase 1: audio import classification ---
assert.deepEqual(classifyAudioFile('song.WAV'), { ok: true, ext: 'wav', mime: 'audio/wav' });
assert.equal(classifyAudioFile('a.mp3', '').ok, true);
assert.equal(classifyAudioFile('a.flac').ok, true);
assert.equal(classifyAudioFile('a.ogg').ok, true);
assert.equal(classifyAudioFile('a.m4a').ok, true);
assert.equal(classifyAudioFile('noext', 'audio/mpeg').ok, true);
assert.equal(classifyAudioFile('a.aac').ok, false);
assert.equal(classifyAudioFile('a.txt', 'text/plain').ok, false);
assert.equal(isSupportedAudioFile('x.opus'), false);
assert.equal(titleFromFileName('my_song-final.mp3'), 'my song final');
assert.equal(importFileName('a/b:c.wav', 'wav'), 'b c.wav');
assert.equal(uniqueImportName(['song.wav'], 'song.wav'), 'song-1.wav');
assert.equal(uniqueImportName(['song.wav', 'song-1.wav'], 'song.wav'), 'song-2.wav');
assert.equal(uniqueImportName([], 'song.wav'), 'song.wav');
assert.equal(localFilePath(localFileUrl('E:\\AI\\imports\\s.wav')), 'E:\\AI\\imports\\s.wav');
assert.equal(localFilePath('blob:x'), null);

// --- Phase 2: WAV encode ---
import { encodeWav, parseWavHeader } from '../src/lib/wavEncode.ts';
import { buildId3v23Tag, prependId3, sniffCoverArt } from '../src/lib/id3.ts';
import { crc8Flac, crc16Flac, encodeFlac, md5 } from '../src/lib/flacEncode.ts';
import { encodeMp3Layer2, mp3FrameHeader } from '../src/lib/mp3Encode.ts';
import {
  addCompSegment, clampLatencyMs, compDurationSec, countInClicks,
  countInDurationSec, micErrorMessage, punchRange, renderCompChannels,
  takePlacementSec, takeToStem, type RecordedTake,
} from '../src/lib/recording.ts';
import { exportSlug, mixFileName, stemFileName } from '../src/lib/exportAudio.ts';

{
  const left = new Float32Array([0, 0.5, -0.5, 1, -1]);
  const right = new Float32Array([0.25, -0.25, 0, 0, 0]);
  const wav = encodeWav([left, right], 44100, 16, { title: 'Test', artist: 'PeDitX' });
  const header = parseWavHeader(wav);
  assert.equal(header?.channels, 2);
  assert.equal(header?.sampleRate, 44100);
  assert.equal(header?.bitDepth, 16);
  assert.equal(header?.frames, 5);
  assert.equal(String.fromCharCode(...wav.subarray(0, 4)), 'RIFF');
  // sample values: frame1 left 0.5 -> 16384 (0.5*32767 rounded)
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.equal(view.getInt16(44 + 4, true), Math.round(0.5 * 32767));
  assert.equal(view.getInt16(44 + 12, true), 32767);
  assert.equal(view.getInt16(44 + 16, true), -32767);
  // LIST/INFO present after data
  const text = new TextDecoder('latin1').decode(wav);
  assert.ok(text.includes('LIST') && text.includes('INAM') && text.includes('Test'));
  const wav24 = encodeWav([left], 48000, 24);
  assert.equal(parseWavHeader(wav24)?.bitDepth, 24);
  assert.equal(parseWavHeader(wav24)?.frames, 5);
  assert.equal(parseWavHeader(new Uint8Array(10)), null);
}

// --- Phase 2: ID3v2.3 ---
{
  const tag = buildId3v23Tag({ title: 'سلام', artist: 'Peditx', album: 'X' });
  assert.equal(String.fromCharCode(...tag.subarray(0, 3)), 'ID3');
  assert.equal(tag[3], 3);
  const size = (tag[6] << 21) | (tag[7] << 14) | (tag[8] << 7) | tag[9];
  assert.equal(size, tag.length - 10);
  const text = new TextDecoder('latin1').decode(tag);
  assert.ok(text.includes('TIT2') && text.includes('TPE1') && text.includes('TALB'));
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const cover = sniffCoverArt(jpeg);
  assert.equal(cover?.mime, 'image/jpeg');
  assert.equal(sniffCoverArt(new Uint8Array([1, 2, 3])), null);
  const withCover = buildId3v23Tag({ title: 'T' }, cover);
  assert.ok(new TextDecoder('latin1').decode(withCover).includes('APIC'));
  assert.equal(buildId3v23Tag({}).length, 0);
  const mp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x00]);
  const tagged = prependId3(mp3, { title: 'T' });
  assert.deepEqual([...tagged.subarray(tagged.length - 4)], [...mp3]);
}

// --- Phase 2: FLAC structure / CRC / MD5 ---
{
  // MD5 known vector: md5("abc")
  const digest = md5(new TextEncoder().encode('abc'));
  const hex = [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
  assert.equal(hex, '900150983cd24fb0d6963f7d28e17f72');
  assert.equal(crc8Flac(new Uint8Array([0x31, 0x32, 0x33])), crc8Flac(new Uint8Array([0x31, 0x32, 0x33])));
  assert.notEqual(crc16Flac(new Uint8Array([1, 2, 3])), crc16Flac(new Uint8Array([1, 2, 4])));

  const sr = 44100;
  const sine = new Float32Array(sr / 10);
  for (let i = 0; i < sine.length; i++) sine[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / sr);
  const flac = encodeFlac([sine, sine], sr, { title: 'T', artist: 'A' });
  assert.equal(String.fromCharCode(...flac.subarray(0, 4)), 'fLaC');
  // first metadata block: STREAMINFO (type 0), length 34
  assert.equal(flac[4] & 0x7f, 0);
  assert.equal((flac[5] << 16) | (flac[6] << 8) | flac[7], 34);
  // frame sync after metadata blocks: search for 0xFF 0xF8/0xF9 pattern
  let syncAt = -1;
  for (let i = 4; i < flac.length - 1; i++) {
    if (flac[i] === 0xff && (flac[i + 1] & 0xfe) === 0xf8) { syncAt = i; break; }
  }
  assert.ok(syncAt > 0, 'FLAC frame sync present');
  // silence compresses far below PCM size
  const silence = encodeFlac([new Float32Array(sr)], sr);
  assert.ok(silence.length < sr / 4, `silence FLAC small (${silence.length})`);
}

// --- Phase 2: MP3 (Layer II) frame header + encode shape ---
{
  const header = mp3FrameHeader(256, 2, false);
  assert.equal(header >>> 20, 0xfff); // sync
  assert.equal((header >> 19) & 1, 1); // MPEG-1
  assert.equal((header >> 17) & 3, 2); // Layer II
  assert.equal((header >> 12) & 15, 12); // 256 kbps
  assert.equal((header >> 10) & 3, 0); // 44.1 kHz
  assert.equal((header >> 6) & 3, 0); // stereo
  const monoHeader = mp3FrameHeader(128, 1, true);
  assert.equal((monoHeader >> 6) & 3, 3);
  assert.equal((monoHeader >> 9) & 1, 1); // padding

  const sr = 44100;
  const tone = new Float32Array(sr / 2);
  for (let i = 0; i < tone.length; i++) tone[i] = 0.6 * Math.sin((2 * Math.PI * 1000 * i) / sr);
  const mp3 = encodeMp3Layer2([tone, tone], sr, 256);
  // 0.5s at 256 kbps ~= 16000 bytes, frame-aligned
  assert.ok(Math.abs(mp3.length - 16000) < 2000, `mp3 size ${mp3.length}`);
  assert.equal(mp3[0], 0xff);
  assert.equal(mp3[1] & 0xe6, 0xe4); // sync + Layer II bits
  assert.throws(() => encodeMp3Layer2([tone], 48000, 128));
}

// --- Phase 2: recording / takes / comp / latency ---
{
  assert.equal(takePlacementSec(10, 120), 9.88);
  assert.equal(takePlacementSec(0.05, 200), 0);
  assert.equal(clampLatencyMs(5000), 1000);
  assert.equal(clampLatencyMs(Number.NaN), 0);
  const clicks = countInClicks(120, 4);
  assert.equal(clicks.length, 4);
  assert.equal(clicks[0].atSec, 0);
  assert.ok(Math.abs(clicks[1].atSec - 0.5) < 1e-9);
  assert.equal(clicks[0].accent, true);
  assert.equal(countInDurationSec(120, 4), 2);
  assert.deepEqual(punchRange({ start: 5, end: 9 }, 30), { start: 5, end: 9 });
  assert.equal(punchRange({ start: 5, end: 5.05 }, 30), null);
  assert.equal(punchRange(null, 30), null);
  assert.match(micErrorMessage({ name: 'NotAllowedError' }), /permission was denied/);
  assert.match(micErrorMessage({ name: 'NotFoundError' }), /No microphone/);

  const take: RecordedTake = {
    id: 'take-1', takeNumber: 2, stemId: 'rec-1', name: 'Vocals Take 2',
    trackClass: 'vocals', audioUrl: 'local-file:E:\\AI\\recordings\\t.wav',
    localAudioPath: 'E:\\AI\\recordings\\t.wav', startSec: 4, durationSec: 8,
    sampleRate: 44100, latencyMs: 80, punchInSec: 4, punchOutSec: 12,
    recordedAt: '2026-12-31T00:00:00.000Z', waveform: [0.1, 0.5],
  };
  const stem = takeToStem(take, '#F6B73C', 2);
  assert.equal(stem.origin, 'recording');
  assert.equal(stem.customAudioUrl, take.audioUrl);
  assert.equal(stem.clips[0].timelineStartSec, 4);
  assert.equal(stem.clips[0].sourceEndSec, 8);
  assert.equal(stem.recording?.latencyMs, 80);

  // Comp: overlapping segment replaces, sorted by timeline
  let segments = addCompSegment([], {
    id: 'a', takeId: 'take-1', sourceStartSec: 0, sourceEndSec: 4, timelineStartSec: 4,
  });
  segments = addCompSegment(segments, {
    id: 'b', takeId: 'take-2', sourceStartSec: 2, sourceEndSec: 6, timelineStartSec: 6,
  });
  assert.equal(segments.length, 1);
  assert.equal(segments[0].id, 'b');
  segments = addCompSegment(segments, {
    id: 'c', takeId: 'take-1', sourceStartSec: 0, sourceEndSec: 2, timelineStartSec: 4,
  });
  assert.deepEqual(segments.map((s) => s.id), ['c', 'b']);
  assert.equal(compDurationSec(segments), 10);

  // Comp render places samples at the right timeline offset
  const sr = 1000;
  const takeA = new Float32Array(4000).fill(0.5);
  const rendered = renderCompChannels(
    [{ id: 'x', takeId: 'take-1', sourceStartSec: 1, sourceEndSec: 2, timelineStartSec: 3 }],
    new Map([['take-1', [takeA]]]),
    sr,
    1
  );
  assert.equal(rendered[0].length, 4000);
  assert.equal(rendered[0][100], 0);
  assert.ok(Math.abs(rendered[0][3500] - 0.5) < 0.01);
}

// --- Phase 2: export naming ---
{
  assert.equal(exportSlug('My Song: Final!'), 'My-Song-Final');
  assert.equal(mixFileName('My Song', 'flac'), 'My-Song-mix.flac');
  assert.equal(stemFileName('My Song', 'Vocals Take 2', 'mp3', 0), '01-My-Song-Vocals-Take-2.mp3');
}


// --- Phase 3: automation envelopes ---
import {
  addAutomationPoint, buildEndRampEnvelope, buildStartRampEnvelope,
  buildSweepEnvelope, clampAutomationValue, deleteAutomationPoint,
  envelopeIsActive, formatAutomationValue, moveAutomationPoint,
  normalizeEnvelope, sampleEnvelope, sanitizeEnvelope, scheduleEnvelope,
  setEnvelopeBypass, staticParamValue, withStemEnvelope,
} from '../src/lib/automation.ts';
{
  const env = {
    points: [
      { id: 'a', timeSec: 10, value: 1 },
      { id: 'b', timeSec: 20, value: 0 },
      { id: 'c', timeSec: 30, value: 0.5 },
    ],
  };
  // hold before first / after last, linear between
  assert.equal(sampleEnvelope(env, 0, 9), 1);
  assert.equal(sampleEnvelope(env, 10, 9), 1);
  assert.equal(sampleEnvelope(env, 15, 9), 0.5);
  assert.equal(sampleEnvelope(env, 25, 9), 0.25);
  assert.equal(sampleEnvelope(env, 99, 9), 0.5);
  // bypass / empty / absent -> fallback
  assert.equal(sampleEnvelope(setEnvelopeBypass(env, true), 15, 9), 9);
  assert.equal(sampleEnvelope({ points: [] }, 15, 9), 9);
  assert.equal(sampleEnvelope(undefined, 15, 9), 9);
  assert.equal(envelopeIsActive(env), true);
  assert.equal(envelopeIsActive(setEnvelopeBypass(env, true)), false);
  // clamping per parameter
  assert.equal(clampAutomationValue('gain', 3), 1.5);
  assert.equal(clampAutomationValue('pan', -4), -1);
  assert.equal(clampAutomationValue('reverbSend', 2), 1);
  // add / move / delete points
  let e2 = addAutomationPoint(undefined, 'gain', 5, 0.5);
  assert.equal(e2.points.length, 1);
  e2 = addAutomationPoint(e2, 'gain', 15, 1);
  assert.equal(sampleEnvelope(e2, 10, 0), 0.75);
  const firstId = e2.points[0].id;
  e2 = moveAutomationPoint(e2, 'gain', firstId, 0, 0);
  assert.equal(sampleEnvelope(e2, 7.5, 9), 0.5);
  e2 = deleteAutomationPoint(e2, firstId);
  assert.equal(e2.points.length, 1);
  // normalize sorts + dedupes + clamps
  const norm = normalizeEnvelope(
    { points: [
      { id: 'x', timeSec: 20, value: 9 },
      { id: 'y', timeSec: 10, value: 0.2 },
      { id: 'z', timeSec: 10, value: 0.4 },
    ] },
    'gain'
  );
  assert.deepEqual(norm.points.map((pt) => pt.id), ['z', 'x']);
  assert.equal(norm.points[1].value, 1.5);
  // fade builders keep earlier points, anchor correctly
  const fadeOut = buildEndRampEnvelope(env, 'gain', 40, { fadeSec: 8, fromValue: 1, toValue: 0 });
  assert.equal(sampleEnvelope(fadeOut, 32, 9), 0.5); // held value at fade start
  assert.equal(sampleEnvelope(fadeOut, 36, 9), 0.25);
  assert.equal(sampleEnvelope(fadeOut, 40, 9), 0);
  assert.equal(sampleEnvelope(fadeOut, 15, 9), 0.5); // earlier curve untouched
  const fadeIn = buildStartRampEnvelope(undefined, 'gain', 60, { fadeSec: 8, fromValue: 0, toValue: 1 });
  assert.equal(sampleEnvelope(fadeIn, 0, 9), 0);
  assert.equal(sampleEnvelope(fadeIn, 4, 9), 0.5);
  assert.equal(sampleEnvelope(fadeIn, 60, 9), 1);
  const sweep = buildSweepEnvelope('pan', 60, -0.8, 0.8);
  assert.ok(Math.abs(sampleEnvelope(sweep, 30, 9)) < 1e-9);
  // scheduling: exact linearRamp segments, scale + start offset honored
  const calls: [string, number, number][] = [];
  const fakeParam = {
    setValueAtTime: (v: number, t: number) => calls.push(['set', v, t]),
    linearRampToValueAtTime: (v: number, t: number) => calls.push(['ramp', v, t]),
  };
  assert.equal(
    scheduleEnvelope(fakeParam, env, { ctxTimeAtOffset: 100, startOffsetSec: 15, scale: 0.8, fallback: 1 }),
    true
  );
  assert.deepEqual(calls, [
    ['set', 0.4, 100],       // sampled 0.5 at 15s, scaled by lane gain 0.8
    ['ramp', 0, 105],        // point b at 20s
    ['ramp', 0.4, 115],      // point c at 30s
  ]);
  assert.equal(
    scheduleEnvelope(fakeParam, setEnvelopeBypass(env, true), { ctxTimeAtOffset: 0, startOffsetSec: 0, fallback: 1 }),
    false
  );
  // stem envelope attach/detach + static values + readout
  const stem = {
    id: 's', name: 'Gtr', instrument: '', trackClass: 'guitar', color: '#fff',
    volume: 0.8, pan: -0.3, muted: false, solo: false, clips: [],
    sends: { reverb: 0.25, delay: 0.1 },
  } as StemTrack;
  assert.equal(staticParamValue(stem, 'gain'), 1);
  assert.equal(staticParamValue(stem, 'pan'), -0.3);
  assert.equal(staticParamValue(stem, 'reverbSend'), 0.25);
  const withEnv = withStemEnvelope(stem, 'gain', env);
  assert.equal(withEnv.automation?.gain?.points.length, 3);
  assert.equal(withStemEnvelope(withEnv, 'gain', { points: [] }).automation, undefined);
  assert.equal(formatAutomationValue('pan', -0.5), 'L50');
  assert.equal(formatAutomationValue('gain', 1), '+0.0 dB');
  assert.equal(formatAutomationValue('reverbSend', 0.25), '25%');
  // sanitize untrusted project JSON
  assert.equal(sanitizeEnvelope({ points: [{ timeSec: 'x', value: 1 }] }, 'gain'), undefined);
  assert.equal(sanitizeEnvelope(null, 'gain'), undefined);
  const clean = sanitizeEnvelope({ bypass: true, points: [{ timeSec: 5, value: 99 }] }, 'gain');
  assert.equal(clean?.bypass, true);
  assert.equal(clean?.points[0].value, 1.5);
}

// --- Phase 3: chord track ---
import {
  chordName, estimateKeyFromProgression, injectChordGuidance, parseChord,
  parseChordProgressionText, parseKeyScale, progressionToPrompt,
  sanitizeChordProgression, setBarChord, suggestProgression,
  transposeProgression,
} from '../src/lib/chords.ts';
{
  assert.deepEqual(parseChord('Am'), { root: 'A', quality: 'min' });
  assert.deepEqual(parseChord('F#m7'), { root: 'F#', quality: 'min7' });
  assert.deepEqual(parseChord('Eb'), { root: 'Eb', quality: 'maj' });
  assert.deepEqual(parseChord('G7'), { root: 'G', quality: '7' });
  assert.deepEqual(parseChord('Bdim'), { root: 'B', quality: 'dim' });
  assert.deepEqual(parseChord('Dsus4'), { root: 'D', quality: 'sus4' });
  assert.deepEqual(parseChord('Cmaj7'), { root: 'C', quality: 'maj7' });
  assert.equal(parseChord('H7'), null);
  assert.equal(parseChord('Amxyz'), null);
  assert.equal(chordName({ root: 'A', quality: 'min7' }), 'Am7');
  const prog = parseChordProgressionText('Am F C G')!;
  assert.equal(prog?.bars.length, 4);
  assert.deepEqual(prog?.bars.map(chordName), ['Am', 'F', 'C', 'G']);
  assert.equal(parseChordProgressionText('Am F H G'), null);
  assert.deepEqual(
    parseChordProgressionText('| C | G | Am | F |')?.bars.map(chordName),
    ['C', 'G', 'Am', 'F']
  );
  // transpose keeps spelling family
  assert.deepEqual(transposeProgression(prog, 2).bars.map(chordName), ['Bm', 'G', 'D', 'A']);
  assert.deepEqual(transposeProgression(prog, -2).bars.map(chordName), ['Gm', 'Eb', 'Bb', 'F']);
  const flatProg = parseChordProgressionText('Eb Bb Cm Ab')!;
  assert.deepEqual(transposeProgression(flatProg, 1).bars.map(chordName), ['E', 'B', 'C#m', 'A']);
  // set / clear a bar
  const edited = setBarChord(prog, 2, { root: 'D', quality: 'min' });
  assert.equal(edited.bars.length, 4);
  assert.equal(setBarChord(prog, 2, null).bars.length, 3);
  // key parsing + suggestion from track metadata
  assert.deepEqual(parseKeyScale('C Major'), { root: 'C', pitchClass: 0, minor: false, label: 'C Major' });
  assert.equal(parseKeyScale('A minor')?.minor, true);
  assert.equal(parseKeyScale('F# Minor')?.pitchClass, 6);
  assert.equal(parseKeyScale(''), null);
  assert.deepEqual(suggestProgression('C Major')?.bars.map(chordName), ['C', 'G', 'Am', 'F']);
  assert.deepEqual(suggestProgression('A Minor')?.bars.map(chordName), ['Am', 'F', 'C', 'G']);
  assert.deepEqual(suggestProgression('Eb Major')?.bars.map(chordName), ['Eb', 'Bb', 'Cm', 'Ab']);
  assert.equal(suggestProgression(undefined), null);
  assert.equal(estimateKeyFromProgression(prog)?.label, 'A Minor');
  assert.equal(estimateKeyFromProgression(parseChordProgressionText('C G Am F')!)?.label, 'C Major');
  // prompt text + idempotent injection + disabled = untouched
  const guidance = progressionToPrompt(prog, { keyScale: 'A Minor', bpm: 120 });
  assert.match(guidance, /\| Am \| F \| C \| G \|/);
  assert.match(guidance, /A Minor/);
  assert.match(guidance, /120 BPM/);
  const injected = injectChordGuidance('warm guitar', prog, { keyScale: 'A Minor', bpm: 120 });
  assert.match(injected, /^warm guitar, chord progression/);
  assert.equal(injectChordGuidance(injected, prog, {}), injected);
  assert.equal(injectChordGuidance('warm guitar', { enabled: false, bars: prog.bars }, {}), 'warm guitar');
  assert.equal(progressionToPrompt(undefined), '');
  // payload carries the guidance in prompt + caption
  const chordPayload = buildReleaseTaskPayload(
    { ...params, prompt: 'pop', globalCaption: 'full song', chordProgression: prog },
    'acestep-v15-base'
  );
  assert.match(chordPayload.prompt, /chord progression, one chord per bar: \| Am/);
  assert.match(chordPayload.global_caption || '', /chord progression/);
  // sanitize untrusted JSON
  assert.equal(sanitizeChordProgression({ bars: [{ bar: 1, root: 'H', quality: 'maj' }] }), undefined);
  assert.equal(
    sanitizeChordProgression({ enabled: false, bars: [{ bar: 2, root: 'C', quality: 'bogus' }] })?.bars[0].quality,
    'maj'
  );
}

// --- Phase 3: project format v2 + v1 migration guard ---
{
  assert.equal(PROJECT_VERSION, 2);
  const v2State = {
    ...projectState,
    masterAutomationByTrack: {
      t1: { points: [{ id: 'm1', timeSec: 0, value: 1 }, { id: 'm2', timeSec: 60, value: 0 }] },
    },
    chordProgression: { enabled: true, bars: [{ bar: 1, root: 'A', quality: 'min' }] },
    chordByTrack: { t1: { enabled: true, bars: [{ bar: 1, root: 'C', quality: 'maj' }] } },
  } as unknown as ProjectState;
  const v2 = parseProject(JSON.stringify(serializeProject('V2', v2State)));
  assert.equal(v2.ok, true);
  if (v2.ok) {
    assert.equal(v2.migratedFrom, null);
    assert.equal(v2.project.state.masterAutomationByTrack?.t1.points[1].value, 0);
    assert.equal(v2.project.state.chordProgression?.bars[0].root, 'A');
    assert.equal(v2.project.state.chordByTrack?.t1.bars[0].root, 'C');
  }
  // a v1 file (Phase 1/2) still loads, fields absent, migration reported
  const v1File = { ...serializeProject('V1', projectState), version: 1 };
  const v1 = parseProject(JSON.stringify(v1File));
  assert.equal(v1.ok, true);
  if (v1.ok) {
    assert.equal(v1.migratedFrom, 'v1');
    assert.equal(v1.project.version, 2);
    assert.equal(v1.project.state.masterAutomationByTrack, undefined);
    assert.equal(v1.project.state.tracks[0].id, 't1');
  }
  // malformed Phase 3 fields are sanitized away, project still opens
  const dirty = parseProject(JSON.stringify({
    ...serializeProject('Dirty', projectState),
    state: {
      ...projectState,
      masterAutomationByTrack: { t1: { points: [{ timeSec: 'x', value: 1 }] }, t2: 'nope' },
      chordProgression: { bars: 'nope' },
    },
  }));
  assert.equal(dirty.ok, true);
  if (dirty.ok) {
    assert.equal(dirty.project.state.masterAutomationByTrack, undefined);
    assert.equal(dirty.project.state.chordProgression, undefined);
  }
}

// --- Phase 3: Stem Chat automation commands (FA/EN) ---
{
  const faFade = parseStemChatCommand('صدای گیتار رو آخرش کم کن');
  assert.equal(faFade.kind, 'automation');
  if (faFade.kind === 'automation') {
    assert.equal(faFade.action, 'fade_out_end');
    assert.equal(faFade.param, 'gain');
    assert.equal(faFade.instruments[0].trackClass, 'guitar');
  }
  const enFade = parseStemChatCommand('fade the guitar out at the end');
  assert.equal(enFade.kind, 'automation');
  if (enFade.kind === 'automation') assert.equal(enFade.action, 'fade_out_end');
  const faFadeIn = parseStemChatCommand('وکال رو اولش فید این کن');
  assert.equal(faFadeIn.kind, 'automation');
  if (faFadeIn.kind === 'automation') assert.equal(faFadeIn.action, 'fade_in_start');
  const faReverbRamp = parseStemChatCommand('ریورب وکال رو آخرش زیاد کن');
  assert.equal(faReverbRamp.kind, 'automation');
  if (faReverbRamp.kind === 'automation') {
    assert.equal(faReverbRamp.action, 'ramp_up_end');
    assert.equal(faReverbRamp.param, 'reverbSend');
  }
  const faPan = parseStemChatCommand('پن گیتار رو از چپ به راست ببر');
  assert.equal(faPan.kind, 'automation');
  if (faPan.kind === 'automation') assert.equal(faPan.action, 'pan_sweep');
  const faClear = parseStemChatCommand('اتومیشن گیتار رو حذف کن');
  assert.equal(faClear.kind, 'automation');
  if (faClear.kind === 'automation') assert.equal(faClear.action, 'clear_automation');
  const enClear = parseStemChatCommand('clear guitar automation');
  assert.equal(enClear.kind, 'automation');
  // plain commands keep their old meaning (no automation hijack)
  assert.equal(parseStemChatCommand('گیتار رو کمتر کن').kind, 'mixer');
  const clipFade = parseStemChatCommand('فید اوت');
  assert.equal(clipFade.kind, 'edit');
  assert.equal(parseStemChatCommand('به وکال ریورب سالن بده').kind, 'fx');
  assert.equal(parseStemChatCommand('ریورب رو کمتر کن').kind, 'fx');
}



// --- Phase 4: Persian lyrics (syllables / meter / rhyme) ---
import {
  analyzeLyrics, countPersianLineSyllables, normalizePersian,
  rhymeKeyOfLine, rhymeSuggestions,
} from '../src/lib/persianLyrics.ts';
{
  // known lines, exact counts under the documented heuristic
  assert.equal(countPersianLineSyllables('من تو را دوست دارم'), 6); // man to râ dust dâ-ram
  assert.equal(countPersianLineSyllables('شب آمد و ستاره درخشید'), 10);
  assert.equal(countPersianLineSyllables('نمی‌دانم چرا'), 6); // ZWNJ morphemes
  assert.equal(countPersianLineSyllables('دل به تو دادم'), 5);
  assert.equal(countPersianLineSyllables('باران آمد'), 4);
  assert.equal(countPersianLineSyllables('خورشید و ماه'), 4);
  assert.equal(countPersianLineSyllables('زندگی زیباست'), 5);
  assert.equal(countPersianLineSyllables('خانه‌ها'), 3);
  assert.equal(countPersianLineSyllables('می‌خواهم'), 3);
  // final ه: /e/ nucleus vs /h/ coda; diphthongs; silent خوا
  assert.equal(countPersianLineSyllables('خانه'), 2);
  assert.equal(countPersianLineSyllables('بچه'), 2);
  assert.equal(countPersianLineSyllables('ماه'), 1);
  assert.equal(countPersianLineSyllables('کوه'), 1);
  assert.equal(countPersianLineSyllables('جای من'), 2); // ای diphthong
  assert.equal(countPersianLineSyllables('ایمان'), 2);
  assert.equal(countPersianLineSyllables('اوج'), 1); // او diphthong
  assert.equal(countPersianLineSyllables('موی تو'), 2);
  assert.equal(countPersianLineSyllables('خواب'), 1); // silent و
  assert.equal(countPersianLineSyllables('خواهر'), 2);
  assert.equal(countPersianLineSyllables('دنیا'), 2); // ی glide before ا
  assert.equal(countPersianLineSyllables('بیا'), 2); // ی stays vocalic
  assert.equal(countPersianLineSyllables('نوشته'), 3);
  assert.equal(countPersianLineSyllables('دختر'), 2); // no written vowel
  // Arabic ي/ك normalization + written short vowels count exactly
  assert.equal(normalizePersian('كتاب يار'), 'کتاب یار');
  assert.equal(countPersianLineSyllables('كتاب يار'), countPersianLineSyllables('کتاب یار'));
  assert.equal(countPersianLineSyllables('کِتابِ من'), 4); // ke-tâ-be man
  assert.equal(countPersianLineSyllables('[Verse 1]'), 0);
  assert.equal(countPersianLineSyllables(''), 0);
  assert.equal(countPersianLineSyllables('hello دنیا'), 4); // mixed line

  // rhyme keys: pairs that rhyme share a key, non-rhymes differ
  const key = rhymeKeyOfLine;
  assert.equal(key('دلم پر از باران'), key('تو جان منی جان'));
  assert.equal(key('رفتم به خانه'), key('دلم بهانه'));
  assert.equal(key('نگاه به ماه'), key('رفتم به راه'));
  assert.equal(key('دلم پر از نور'), key('رفتم به دور'));
  assert.equal(key('شکست دلم دل'), key('چیدم یک گل'));
  assert.equal(key('در این شب'), key('دارم تب'));
  assert.equal(key('آمدم'), key('شدم'));
  assert.equal(key('دوست دارم'), key('این کارم'));
  assert.equal(key('خورشید'), key('امید'));
  assert.equal(key('دوست'), key('راست'));
  assert.equal(key('درد'), key('مرد'));
  assert.notEqual(key('باران'), key('ماه'));
  assert.notEqual(key('خانه'), key('نور'));

  // suggestions come from the starter dictionary, own word excluded
  const sug = rhymeSuggestions('دلم پر از باران');
  assert.ok(sug.includes('جان') && sug.includes('آسمان') && !sug.includes('باران'));
  assert.ok(rhymeSuggestions('نگاه به ماه').includes('راه'));
  assert.ok(rhymeSuggestions('رفتم به خانه').includes('بهانه'));
  assert.deepEqual(rhymeSuggestions('[Chorus]'), []);

  // section parsing + meter deviation + rhyme pattern + warnings
  const a = analyzeLyrics(
    '[Verse 1]\nمن تو را دوست دارم\nدل به تو دادم\nباران آمد و ماه آمد و ستاره درخشید\nدل به تو دادم\n\n[Chorus]\nدلم پر از باران\nنگاه به ماه\nتو جان منی جان\nرفتم به راه'
  );
  assert.equal(a.sections.length, 2);
  assert.equal(a.sections[0].label, 'Verse 1');
  assert.equal(a.sections[1].label, 'Chorus');
  assert.equal(a.sections[1].rhymePattern, 'ABAB');
  assert.equal(a.lines[3].flagged, true); // the long line deviates >= 2
  assert.equal(a.lines[1].flagged, false);
  assert.ok(a.warnings.some((w) => w.type === 'meter' && w.lineIndices[0] === 3));
  assert.ok(a.warnings.some((w) => w.type === 'length' && w.lineIndices[0] === 3));
  assert.ok(a.warnings.some((w) => w.type === 'repeat' && w.lineIndices.join(',') === '2,4'));
  assert.equal(a.persianLyricLines, 8);
  // AA pattern + Persian header + opening block without header
  const b = analyzeLyrics('دلم پر از باران\nتو جان منی جان\n[ترجیع‌بند]\nزندگی زیباست\nدنیا زیباست');
  assert.equal(b.sections.length, 2);
  assert.equal(b.sections[0].label, '');
  assert.equal(b.sections[0].rhymePattern, 'AA');
  assert.equal(b.sections[1].label, 'ترجیع‌بند');
  // cue lines neither break sections nor count
  const c = analyzeLyrics('[Verse]\nدل به تو دادم\n[whisper]\nمن تو را دوست دارم');
  assert.equal(c.sections.length, 1);
  assert.equal(c.lines[2].kind, 'cue');
  assert.equal(c.sections[0].lyricLineIndices.length, 2);
}

// --- Free-disk-space probe parsing/formatting ---
// Strict plain-integer bytes: grouped/decimal/exponent/signed = unknown
assert.equal(parseFreeBytesOutput('1073741824'), 1073741824);
assert.equal(parseFreeBytesOutput(' 214748364800\n'), 214748364800);
assert.equal(parseFreeBytesOutput('0'), 0); // genuinely full drive
assert.equal(parseFreeBytesOutput(''), null);
assert.equal(parseFreeBytesOutput('12.5'), null);
assert.equal(parseFreeBytesOutput('1,234,567'), null);
assert.equal(parseFreeBytesOutput('-5'), null);
assert.equal(parseFreeBytesOutput('1e11'), null);
assert.equal(parseFreeBytesOutput('99999999999999999999'), null); // absurd/huge
assert.equal(parseFreeBytesOutput(null), null);
// bytes -> GB (GiB) one-decimal display, never NaN/huge-wrong
assert.equal(bytesToGb(1073741824), 1);
assert.equal(bytesToGb(1610612736), 1.5);
assert.equal(bytesToGb(-1), null);
assert.equal(bytesToGb(NaN), null);
assert.equal(bytesToGb(Infinity), null);
assert.equal(bytesToGb(2 ** 60), null);
assert.equal(sanitizeFreeGb(123.44), 123.44);
assert.equal(sanitizeFreeGb(-0.1), null);
assert.equal(sanitizeFreeGb(1e9), null);
assert.equal(formatFreeGb(123.44), '123.4 GB');
assert.equal(formatFreeGb(0), '0.0 GB');
assert.equal(formatFreeGb(null), 'Unknown');
assert.equal(formatFreeGb(NaN), 'Unknown');
assert.equal(formatFreeGb(-5), 'Unknown');
assert.equal(formatFreeGb(1e9), 'Unknown');
// Drive label from the folder actually chosen; never guess C:
assert.equal(driveLabelForPath('E:\\AI\\checkpoints'), 'E:');
assert.equal(driveLabelForPath('e:/AI'), 'E:');
assert.equal(driveLabelForPath('\\\\?\\E:\\AI'), 'E:');
assert.equal(driveLabelForPath('\\\\server\\share\\models'), '\\\\server\\share');
assert.equal(driveLabelForPath('relative\\path'), null);
assert.equal(driveLabelForPath('E:relative'), null);
assert.equal(driveLabelForPath('/home/user/models'), null);
assert.equal(driveLabelForPath(''), null);
assert.equal(driveLabelForPath(null), null);
assert.equal(sameDrive('E:', 'e:'), true);
assert.equal(sameDrive('E:', 'F:'), false);
assert.equal(sameDrive(null, 'E:'), false);
// Payload normalization: free_bytes authoritative over a wrong free_gb
const normDisk = normalizeDiskSpace(
  { drive: 'E:', path: 'E:\\AI', free_bytes: 214748364800, free_gb: 99999 },
  'E:\\AI'
);
assert.equal(normDisk.free_gb, 200);
assert.equal(formatDiskSpace(normDisk), 'E: · 200.0 GB free');
const normUnknownDisk = normalizeDiskSpace(
  { drive: null, path: 'F:\\models', free_bytes: null, free_gb: NaN },
  'F:\\models'
);
assert.equal(normUnknownDisk.drive, 'F:');
assert.equal(normUnknownDisk.free_gb, null);
assert.equal(formatDiskSpace(normUnknownDisk), 'F: · free space unknown');
assert.equal(formatDiskSpace(null), 'Unknown');
// Picking a folder on another drive invalidates the old drive's figure
const movedDisk = diskSpaceForPath(normDisk, 'F:\\models');
assert.equal(movedDisk.drive, 'F:');
assert.equal(movedDisk.free_gb, null);
assert.equal(diskSpaceForPath(normDisk, 'E:\\other').free_gb, 200);
// Required-space warning uses the checkpoints drive figure
const warnDisk = requiredSpaceWarning(12.3, {
  drive: 'F:', path: 'F:\\models', free_bytes: null, free_gb: 4.5,
});
assert.match(warnDisk || '', /Needs 12\.3 GB but only 4\.5 GB is free on F:/);
assert.equal(requiredSpaceWarning(4.5, normDisk), null); // fits
assert.equal(requiredSpaceWarning(0, normUnknownDisk), null);
assert.equal(requiredSpaceWarning(12.3, normUnknownDisk), null); // unknown != block

// --- Bundled-track removal: saved state must not resurrect them ---
import {
  isLegacyBundledTitle, isLegacyBundledTrack, pruneTrackRecords,
  sanitizeSavedTracks,
} from '../src/lib/trackMigration.ts';
{
  const base = {
    title: 'Song', genre: 'Pop', mood: 'Calm', themes: [], bpm: 120,
    keyScale: 'C Major', timeSignature: '4/4', duration: 60,
    language: 'English', instrumental: false, coverUrl: '', prompt: 'p',
    lyrics: '', waveform: [0.5, 0.6], stems: [], liked: false,
    createdAt: '2026-12-31T00:00:00.000Z', modelId: 'acestep-v15-turbo',
    lmModelId: 'acestep-5Hz-lm-0.6B', taskType: 'text2music',
    inferenceSteps: 8, seed: 1,
  };
  const bundled = [
    { ...base, id: 'track-chasing-light', title: 'Chasing the Light', source: 'demo' },
    { ...base, id: 'track-midnight-drive', title: 'Midnight Drive', source: 'preview' },
    { ...base, id: 'anything-else', title: 'Old Preview', source: 'demo' },
  ] as unknown as StudioTrack[];
  // A library that held only bundled tracks comes back empty.
  assert.deepEqual(sanitizeSavedTracks(bundled), []);
  assert.deepEqual(sanitizeSavedTracks(undefined), []);
  assert.deepEqual(sanitizeSavedTracks([]), []);
  assert.equal(isLegacyBundledTrack(bundled[0]), true);
  assert.equal(isLegacyBundledTitle('Chasing the Light'), true);
  assert.equal(isLegacyBundledTitle('My Own Song'), false);

  const realStem = {
    id: 's-real', name: 'Vocals', instrument: 'Lead Vocal', trackClass: 'vocals',
    color: '#fff', volume: 0.8, pan: 0, muted: false, solo: false,
    customAudioUrl: 'local-file:E:\\AI\\imports\\vox.wav',
    automationPoints: [{ bar: 1, value: 0.5 }],
    clips: [{ id: 'c1', label: 'vox', startBar: 1, endBar: 9, waveform: [0.4] }],
  };
  const mixed = sanitizeSavedTracks([
    ...bundled,
    {
      ...base, id: 'gen-1', title: 'Generated', source: 'api',
      audioUrl: '/v1/audio?path=x.wav', parentId: 'track-chasing-light',
      waveformReal: false,
      stems: [
        { ...realStem, id: 's-fake', customAudioUrl: undefined },
        { ...realStem, id: 's-blob', customAudioUrl: 'blob:dead' },
        realStem,
      ],
    },
    {
      ...base, id: 'imp-1', title: 'Imported', source: 'imported',
      audioUrl: 'local-file:E:\\AI\\imports\\song.wav', waveformReal: true,
    },
  ] as unknown as StudioTrack[]);
  assert.deepEqual(mixed.map((x) => x.id), ['gen-1', 'imp-1']);
  // Dangling parent link to a removed bundled track is cleared.
  assert.equal(mixed[0].parentId, undefined);
  // Decorative waveform cleared; real decoded peaks kept.
  assert.deepEqual(mixed[0].waveform, []);
  assert.deepEqual(mixed[1].waveform, [0.5, 0.6]);
  // Only the stem with real audio survives, legacy lane field stripped.
  assert.deepEqual(mixed[0].stems.map((s) => s.id), ['s-real']);
  assert.equal('automationPoints' in mixed[0].stems[0], false);
  // Per-track records for removed tracks are pruned.
  assert.deepEqual(
    pruneTrackRecords({ 'track-chasing-light': 1, 'gen-1': 2 }, mixed),
    { 'gen-1': 2 }
  );
  // Old project files cannot bring bundled tracks back either.
  const oldProject = parseProject(JSON.stringify({
    format: 'peditx-music-studio-project', version: PROJECT_VERSION,
    name: 'Old', createdAt: '2026-12-31T00:00:00.000Z',
    updatedAt: '2026-12-31T00:00:00.000Z',
    state: {
      tracks: [...bundled, { ...base, id: 'gen-1', source: 'api', audioUrl: '/v1/audio?path=x.wav' }],
      activeTrackId: 'track-chasing-light', songTitle: 'Chasing the Light',
      notes: '', params: {},
    },
  }));
  assert.equal(oldProject.ok, true);
  if (oldProject.ok) {
    assert.deepEqual(oldProject.project.state.tracks.map((x) => x.id), ['gen-1']);
    assert.equal(oldProject.project.state.activeTrackId, 'gen-1');
  }
  const oldSnapshot = parseProject(JSON.stringify({
    title: 'Chasing the Light', params, activeTrack: bundled[0],
  }));
  assert.equal(oldSnapshot.ok, true);
  if (oldSnapshot.ok) assert.deepEqual(oldSnapshot.project.state.tracks, []);
}


// --- Backend chain state machine + venv repair decision ---
import {
  classifyVenv, decideVenvAction, deriveBackendSteps,
  type BackendSnapshot, type VenvFacts,
} from '../src/lib/backendState.ts';

const venvFacts = (patch: Partial<VenvFacts>): VenvFacts => ({
  dirExists: true, pythonExists: true, pythonRuns: true,
  version: 'Python 3.11.9', pyvenvCfgExists: true, ...patch,
});
// missing -> create
assert.equal(classifyVenv(venvFacts({ dirExists: false, pythonExists: false, pythonRuns: false, version: null, pyvenvCfgExists: false })).health, 'missing');
assert.equal(decideVenvAction(venvFacts({ dirExists: false })).action, 'create');
// healthy -> reuse, never recreate over live python.exe (Errno 13 root cause)
assert.equal(classifyVenv(venvFacts({})).health, 'healthy');
assert.equal(classifyVenv(venvFacts({ version: 'Python 3.12.4' })).health, 'healthy');
assert.equal(decideVenvAction(venvFacts({})).action, 'reuse');
// broken variants -> rename aside, never delete
for (const patch of [
  { pythonExists: false, pythonRuns: false, version: null },
  { pythonRuns: false, version: null, probeError: 'python.exe --version exited with exit code: 1' },
  { version: 'Python 3.13.0' },
  { pyvenvCfgExists: false },
]) {
  assert.equal(classifyVenv(venvFacts(patch)).health, 'broken', JSON.stringify(patch));
  assert.equal(decideVenvAction(venvFacts(patch)).action, 'repair_rename_aside');
  assert.ok(classifyVenv(venvFacts(patch)).error);
}
// locked rename -> named blocker, nothing deleted
const locked = decideVenvAction({ ...venvFacts({ pythonRuns: false, version: null }), renameLocked: true });
assert.equal(locked.action, 'blocked_locked');
assert.match(locked.reason, /Close any python\.exe/);
assert.match(locked.reason, /Nothing was deleted/);

const backendBase: BackendSnapshot = {
  desktop: true,
  python: { found: true, version: 'Python 3.11.9 (py -3.11)', path: 'C:\\Windows\\py.exe' },
  venv: { health: 'missing', dir: 'E:\\AI\\ace-step\\.venv', pythonPath: 'E:\\AI\\ace-step\\.venv\\Scripts\\python.exe', version: null, error: null },
  deps: { installed: false, sitePackagesPath: 'E:\\AI\\ace-step\\.venv\\Lib\\site-packages', requirementsPath: 'E:\\AI\\ace-step\\requirements.txt' },
  models: {
    destinations: [
      { id: 'acestep-v15-turbo', path: 'E:\\AI\\checkpoints\\acestep-v15-turbo', downloaded: false },
      { id: 'acestep-5Hz-lm-0.6B', path: 'E:\\AI\\checkpoints\\acestep-5Hz-lm-0.6B', downloaded: false },
    ],
    checkpointsDir: 'E:\\AI\\checkpoints',
  },
  service: { state: 'stopped', pid: null, message: 'Service not running.', exitCode: null, port: 8001, portOwner: null, portListening: false },
  health: { reachable: false, modelsInitialized: null, llmInitialized: null, lmRequired: true },
  runningOpKind: null,
  lastFailure: null,
};
const stepOf = (snap: BackendSnapshot, id: string) =>
  deriveBackendSteps(snap).find((x) => x.id === id)!;
// fresh machine: honest not-started chain with exact paths
let bSteps = deriveBackendSteps(backendBase);
assert.deepEqual(bSteps.map((x) => x.id),
  ['python', 'venv', 'dependencies', 'models', 'service', 'health', 'init']);
assert.equal(stepOf(backendBase, 'python').state, 'healthy');
assert.equal(stepOf(backendBase, 'venv').state, 'not_started');
assert.equal(stepOf(backendBase, 'venv').path, 'E:\\AI\\ace-step\\.venv');
assert.equal(stepOf(backendBase, 'models').state, 'not_started');
assert.match(stepOf(backendBase, 'models').path, /checkpoints\\acestep-v15-turbo/);
assert.equal(stepOf(backendBase, 'service').state, 'not_started');
assert.equal(stepOf(backendBase, 'init').state, 'not_started');
// broken venv surfaces broken + exact error
const brokenVenv: BackendSnapshot = { ...backendBase,
  venv: { ...backendBase.venv, health: 'broken', error: 'python.exe does not run' } };
assert.equal(stepOf(brokenVenv, 'venv').state, 'broken');
assert.equal(stepOf(brokenVenv, 'venv').error, 'python.exe does not run');
assert.equal(stepOf(brokenVenv, 'dependencies').state, 'broken');
// partial download = broken, naming the missing model
const partial: BackendSnapshot = { ...backendBase, models: { ...backendBase.models,
  destinations: backendBase.models.destinations.map((d, i) => ({ ...d, downloaded: i === 0 })) } };
assert.equal(stepOf(partial, 'models').state, 'broken');
assert.match(stepOf(partial, 'models').error || '', /acestep-5Hz-lm-0\.6B/);
// running operation outranks static state; failure sticks until healthy
const downloading: BackendSnapshot = { ...backendBase, runningOpKind: 'download_models' };
assert.equal(stepOf(downloading, 'models').state, 'running');
const downloadFailed: BackendSnapshot = { ...backendBase,
  lastFailure: { kind: 'download_models', message: 'Download acestep-v15-turbo failed: HTTP 403' } };
assert.equal(stepOf(downloadFailed, 'models').state, 'failed');
assert.match(stepOf(downloadFailed, 'models').error || '', /HTTP 403/);
// foreign port owner: broken, named, never killed
const foreign: BackendSnapshot = { ...backendBase, service: { ...backendBase.service,
  portListening: true,
  portOwner: { pid: 999, processName: 'other.exe', executablePath: 'C:\\Other\\other.exe', ours: false } } };
assert.equal(stepOf(foreign, 'service').state, 'broken');
assert.match(stepOf(foreign, 'service').error || '', /other\.exe \(PID 999/);
assert.match(stepOf(foreign, 'service').error || '', /will not kill/);
// our orphan: broken but repairable by Prepare/Start
const orphan: BackendSnapshot = { ...backendBase, service: { ...backendBase.service,
  portListening: true,
  portOwner: { pid: 4242, processName: 'python.exe', executablePath: 'E:\\AI\\ace-step\\.venv\\Scripts\\python.exe', ours: true } } };
assert.equal(stepOf(orphan, 'service').state, 'broken');
assert.match(stepOf(orphan, 'service').detail, /orphan/);
// dead service: failed with exit code; wedged pid: broken
const dead: BackendSnapshot = { ...backendBase, service: { ...backendBase.service,
  state: 'error', exitCode: 1, message: 'ACE-Step service exited with code 1 (PID 4242). Last log: CUDA out of memory' } };
assert.equal(stepOf(dead, 'service').state, 'failed');
assert.match(stepOf(dead, 'service').detail, /code 1/);
assert.match(stepOf(dead, 'service').error || '', /CUDA out of memory/);
const wedged: BackendSnapshot = { ...backendBase, service: { ...backendBase.service,
  state: 'error', pid: 4242, message: 'did not answer /health' } };
assert.equal(stepOf(wedged, 'service').state, 'broken');
// fully healthy chain
const healthyBackend: BackendSnapshot = {
  ...backendBase,
  venv: { ...backendBase.venv, health: 'healthy', version: 'Python 3.11.9' },
  deps: { ...backendBase.deps, installed: true },
  models: { ...backendBase.models,
    destinations: backendBase.models.destinations.map((d) => ({ ...d, downloaded: true })) },
  service: { ...backendBase.service, state: 'running', pid: 4242, portListening: true,
    portOwner: { pid: 4242, processName: 'python.exe', executablePath: 'E:\\AI\\ace-step\\.venv\\Scripts\\python.exe', ours: true } },
  health: { reachable: true, modelsInitialized: true, llmInitialized: true, lmRequired: true },
};
assert.ok(deriveBackendSteps(healthyBackend).every((x) => x.state === 'healthy'));
// service pid without /health is running, never healthy
const starting: BackendSnapshot = { ...healthyBackend,
  service: { ...healthyBackend.service, state: 'starting' },
  health: { reachable: false, modelsInitialized: null, llmInitialized: null, lmRequired: true } };
assert.equal(stepOf(starting, 'service').state, 'running');
assert.equal(stepOf(starting, 'health').state, 'broken');
// prepare plan: broken venv + wedged service + foreign port
const brokenSnap: SetupSnapshot = { ...ready, venvHealth: 'broken', venvError: 'python does not run',
  depsInstalled: false, serviceRunning: false, serviceState: 'error', servicePid: 4242,
  healthReachable: false, modelInitialized: null, llmInitialized: null };
plan = planPrepareEverything(brokenSnap, sel);
assert.deepEqual(plan.actions.map((a) => a.kind),
  ['create_venv', 'restart_service', 'wait_health', 'init_model']);
const foreignSnap: SetupSnapshot = { ...fresh, foreignPortOwner: { pid: 999, processName: 'other.exe', port: 8001 } };
plan = planPrepareEverything(foreignSnap, sel);
assert.equal(plan.actions.length, 0);
assert.match(plan.blocker || '', /other\.exe \(PID 999\)/);


// Catalog <-> engine downloader registry consistency: every catalog entry
// must resolve to a download name the bundled downloader actually accepts
// (main-bundle components download via "main", never their catalog id).
{
  const { ACE_MODELS } = await import('../src/data/aceCatalog.ts');
  const reg = await import('../src/lib/modelRegistry.ts');
  for (const m of ACE_MODELS) {
    if (m.category === 'poster') continue; // optional image model, own downloader
    assert.ok(
      reg.ENGINE_DOWNLOAD_NAMES.includes(reg.engineDownloadName(m.id)),
      `catalog ${m.id} -> ${reg.engineDownloadName(m.id)} not in engine registry`
    );
  }
  assert.equal(reg.engineDownloadName('acestep-v15-turbo'), 'main');
  assert.equal(reg.engineDownloadName('acestep-5Hz-lm-1.7B'), 'main');
  assert.equal(reg.engineDownloadName('Qwen3-Embedding-0.6B'), 'main');
  assert.equal(reg.engineDownloadName('acestep-v15-vae'), 'main');
  assert.equal(reg.engineDownloadName('acestep-v15-base'), 'acestep-v15-base');
  assert.equal(reg.engineDownloadName('acestep-5Hz-lm-0.6B'), 'acestep-5Hz-lm-0.6B');
  assert.equal(reg.checkpointDirName('acestep-v15-vae'), 'vae');
  assert.equal(reg.catalogIdForCheckpointDir('vae'), 'acestep-v15-vae');
  assert.equal(reg.displayPath('\\\\?\\E:\\AI\\checkpoints'), 'E:\\AI\\checkpoints');
  assert.equal(reg.displayText(String.raw`to \\?\E:\AI`), String.raw`to E:\AI`);
}

// Stems Studio gating: every state yields a reason + one next action.
{
  const { evaluateStemsGate, stemsStudioSummary } = await import('../src/lib/stemsGate.ts');
  const base = { hasTrack: true, hasAudio: true, apiStatus: 'connected' as const,
    activeModelId: 'acestep-v15-base', activeModelSupportsTask: true,
    baseDownloaded: true, jobRunning: false, task: 'extract' as const };
  assert.equal(evaluateStemsGate(base).ready, true);
  // empty library -> import (works without generation)
  let g = evaluateStemsGate({ ...base, hasTrack: false, hasAudio: false });
  assert.equal(g.ready, false); assert.equal(g.nextAction.kind, 'import_track');
  assert.match(g.blockers[0], /imported audio/i);
  // track without audio -> import
  g = evaluateStemsGate({ ...base, hasAudio: false });
  assert.equal(g.nextAction.kind, 'import_track');
  // turbo + base downloaded -> one-click switch; not downloaded -> download
  g = evaluateStemsGate({ ...base, activeModelId: 'acestep-v15-turbo', activeModelSupportsTask: false });
  assert.equal(g.nextAction.kind, 'switch_base');
  g = evaluateStemsGate({ ...base, activeModelId: 'acestep-v15-turbo', activeModelSupportsTask: false, baseDownloaded: false });
  assert.equal(g.nextAction.kind, 'download_base');
  // repaint works on turbo
  assert.equal(evaluateStemsGate({ ...base, task: 'repaint', activeModelId: 'acestep-v15-turbo', activeModelSupportsTask: true }).ready, true);
  // backend down -> start backend; job running -> wait
  g = evaluateStemsGate({ ...base, apiStatus: 'disconnected' });
  assert.equal(g.nextAction.kind, 'start_backend');
  g = evaluateStemsGate({ ...base, jobRunning: true });
  assert.equal(g.nextAction.kind, 'wait_job');
  const sum = stemsStudioSummary({ hasTrack: false, hasAudio: false, apiStatus: 'disconnected',
    activeModelId: 'acestep-v15-turbo', activeModelSupportsStems: false,
    baseDownloaded: false, jobRunning: false, realStemCount: 0 });
  assert.equal(sum.nextAction.kind, 'import_track');
}

// Auto-tune: F0 tracking, scale snapping, key estimation, retune curve.
{
  const AT = await import('../src/lib/autoTune.ts');
  const sr = 44100;
  const tone = (freq: number, sec = 1, vibratoCents = 0) => {
    const x = new Float32Array(Math.round(sr * sec));
    let phase = 0;
    for (let i = 0; i < x.length; i += 1) {
      const f = freq * Math.pow(2, (vibratoCents * Math.sin((2 * Math.PI * 5 * i) / sr)) / 1200);
      phase += (2 * Math.PI * f) / sr;
      x[i] = 0.5 * Math.sin(phase) + 0.2 * Math.sin(2 * phase);
    }
    return x;
  };
  const medianMidi = (frames: { voiced: boolean; midi: number }[]) => {
    const v = frames.filter((f) => f.voiced).map((f) => f.midi).sort((a, b) => a - b);
    return v[Math.floor(v.length / 2)];
  };
  // In-tune A4 and 40-cents-sharp A4.
  assert.ok(Math.abs(medianMidi(AT.trackPitch(tone(440), sr)) - 69) < 0.05);
  assert.ok(Math.abs(medianMidi(AT.trackPitch(tone(440 * Math.pow(2, 40 / 1200)), sr)) - 69.4) < 0.06);
  // Vibrato +/-50 cents is tracked, not flattened by the tracker.
  const vib = AT.trackPitch(tone(440, 2, 50), sr).filter((f) => f.voiced);
  assert.ok(Math.max(...vib.map((f) => f.midi)) - Math.min(...vib.map((f) => f.midi)) > 0.6);
  // Silence is unvoiced.
  assert.equal(AT.trackPitch(new Float32Array(sr), sr).filter((f) => f.voiced).length, 0);
  // Scale snapping: F# in C major snaps to F or G; in G major stays.
  assert.ok([65, 67].includes(AT.snapToScale(66, { rootPc: 0, scale: 'major' })));
  assert.equal(AT.snapToScale(66, { rootPc: 7, scale: 'major' }), 66);
  assert.equal(AT.snapToScale(66.4, { rootPc: 0, scale: 'chromatic' }), 66);
  // Key parsing + estimation from a C-major melody.
  assert.deepEqual(AT.parseKeyScale('F# minor'), { rootPc: 6, scale: 'minor' });
  assert.deepEqual(AT.parseKeyScale('Eb Major'), { rootPc: 3, scale: 'major' });
  const parts = [60, 62, 64, 65, 67, 69, 71, 72, 67, 64].map((m) => tone(AT.midiToFreq(m), 0.4));
  const melody = new Float32Array(parts.reduce((a, p) => a + p.length, 0));
  let off = 0;
  for (const part of parts) { melody.set(part, off); off += part.length; }
  const est = AT.analyzeAutoTune([melody], sr, { strength: 1, retuneMs: 0, humanize: 0, keyOverride: null });
  assert.equal(AT.keyLabel(est.key), 'C Major');
  assert.equal(est.keySource, 'vocal');
  // Track key wins over estimation; chord track is next.
  const fromTrack = AT.analyzeAutoTune([melody], sr, { strength: 1, retuneMs: 0, humanize: 0, keyOverride: null }, 'A minor');
  assert.equal(AT.keyLabel(fromTrack.key), 'A Minor');
  assert.equal(fromTrack.keySource, 'track');
  // Correction: 40-cents-sharp note, hard tune -> about -40 cents shift.
  const sharp = AT.analyzeAutoTune([tone(440 * Math.pow(2, 40 / 1200))], sr,
    { strength: 1, retuneMs: 0, humanize: 0, keyOverride: { rootPc: 9, scale: 'minor' } });
  const shifts = sharp.correction.shiftCents.filter((_, i) => sharp.frames[i].voiced);
  const midShift = shifts[Math.floor(shifts.length / 2)];
  assert.ok(Math.abs(midShift + 40) < 8, `hard shift ${midShift}`);
  assert.ok(sharp.correction.stats.avgCentsAfter < sharp.correction.stats.avgCentsBefore);
  assert.ok(sharp.correction.stats.percentCorrected > 90);
  // Retune speed: slow retune glides (smaller early shift than instant).
  const stepFrames = Array.from({ length: 100 }, (_, i) => ({
    timeSec: i * 0.0116, freq: 440, midi: i < 50 ? 69 : 69.4, confidence: 1, voiced: true,
  }));
  const instant = AT.computeCorrection(stepFrames, { strength: 1, retuneMs: 0, humanize: 0, keyOverride: null }, { rootPc: 9, scale: 'minor' });
  const slow = AT.computeCorrection(stepFrames, { strength: 1, retuneMs: 120, humanize: 0, keyOverride: null }, { rootPc: 9, scale: 'minor' });
  assert.ok(Math.abs(instant.shiftCents[55]) > Math.abs(slow.shiftCents[55]) + 5);
  // Render: +100 cents on A4 lands near A#4, duration preserved.
  const frames440 = AT.trackPitch(tone(440), sr);
  const rendered = AT.renderAutoTuneChannels([tone(440)], frames440, frames440.map(() => 100), sr);
  assert.equal(rendered[0].length, sr);
  assert.ok(Math.abs(medianMidi(AT.trackPitch(rendered[0], sr)) - 70) < 0.15);
  // Presets are sane.
  for (const preset of AT.AUTOTUNE_PRESETS) {
    assert.ok(preset.settings.strength >= 0 && preset.settings.strength <= 1);
    assert.ok(preset.settings.retuneMs >= 0 && preset.settings.retuneMs <= 150);
    assert.ok(preset.settings.humanize >= 0 && preset.settings.humanize <= 1);
  }
}

// Artist vocal presets: every preset resolves to valid tune + FX params.
{
  const { VOCAL_PRESETS, VOCAL_PRESET_CATEGORIES, findVocalPreset, instantiateVocalPreset } =
    await import('../src/lib/vocalPresets.ts');
  const { FX_DEFS } = await import('../src/lib/fx.ts');
  assert.ok(VOCAL_PRESETS.length >= 24, `only ${VOCAL_PRESETS.length} vocal presets`);
  for (const artist of ['A$AP Rocky', 'Juice WRLD', 'XXXTentacion', 'Travis Scott', 'Future',
    'Lil Uzi Vert', 'Playboi Carti', 'Drake', 'The Weeknd', 'Post Malone', 'Billie Eilish',
    'Ariana Grande', 'Dua Lipa', 'Bruno Mars', 'Ed Sheeran', 'Adele', 'Eminem',
    'Kendrick Lamar', 'Kanye West', 'T-Pain', 'Justin Bieber', 'Selena Gomez', 'Halsey', 'Khalid']) {
    assert.ok(VOCAL_PRESETS.some((p) => p.artist === artist), `missing preset ${artist}`);
  }
  const ids = new Set<string>();
  for (const preset of VOCAL_PRESETS) {
    assert.ok(!ids.has(preset.id), `duplicate preset ${preset.id}`);
    ids.add(preset.id);
    assert.ok(VOCAL_PRESET_CATEGORIES.includes(preset.category));
    assert.ok(preset.description.length > 10);
    assert.ok(preset.tune.strength >= 0 && preset.tune.strength <= 1);
    assert.ok(preset.tune.retuneMs >= 0 && preset.tune.retuneMs <= 150);
    assert.ok(preset.tune.humanize >= 0 && preset.tune.humanize <= 1);
    assert.ok(preset.sends.reverb >= 0 && preset.sends.reverb <= 1);
    assert.ok(preset.sends.delay >= 0 && preset.sends.delay <= 1);
    assert.ok(preset.chain.length >= 2);
    for (const insert of instantiateVocalPreset(preset)) {
      const def = FX_DEFS[insert.type];
      assert.ok(def, `unknown fx ${insert.type}`);
      for (const param of def.params) {
        const value = insert.params[param.key];
        assert.ok(value >= param.min && value <= param.max,
          `${preset.id} ${insert.type}.${param.key}=${value} outside ${param.min}..${param.max}`);
      }
    }
  }
  assert.equal(findVocalPreset('apply the Travis Scott preset')?.id, 'travis-scott');
  assert.equal(findVocalPreset('پریست جویس ورلد رو بزن')?.id, 'juice-wrld');
  // Chat parsing for auto-tune commands FA/EN.
  const { parseStemChatCommand } = await import('../src/lib/stemChat.ts');
  assert.equal(parseStemChatCommand('اتوتیون بزن').kind, 'autotune');
  assert.equal(parseStemChatCommand('auto tune the vocal').kind, 'autotune');
  const hard = parseStemChatCommand('hard tune');
  assert.ok(hard.kind === 'autotune' && hard.action === 'harder');
  const presetCmd = parseStemChatCommand('پریست جویس ورلد رو بزن');
  assert.ok(presetCmd.kind === 'autotune' && presetCmd.action === 'preset' && presetCmd.presetId === 'juice-wrld');
  const presetEn = parseStemChatCommand('apply the Travis Scott preset');
  assert.ok(presetEn.kind === 'autotune' && presetEn.presetId === 'travis-scott');
}

// --- Vocal Studio: song analysis + fit-to-music (synthetic audio) ---
{
  const vs = await import('../src/lib/vocalStudio.ts');
  const sr = 22050;
  // Synthetic music: 120 BPM clicks + C major chord tones (C4 E4 G4).
  const dur = 16;
  const music = new Float32Array(sr * dur);
  for (let i = 0; i < music.length; i++) {
    const t = i / sr;
    music[i] = 0.18 * Math.sin(2 * Math.PI * 261.63 * t)
      + 0.15 * Math.sin(2 * Math.PI * 329.63 * t)
      + 0.15 * Math.sin(2 * Math.PI * 392 * t);
  }
  for (let beat = 0; beat < dur * 2; beat++) {
    const start = Math.floor(beat * 0.5 * sr);
    for (let i = 0; i < 900 && start + i < music.length; i++) {
      music[start + i] += 0.9 * Math.exp(-i / 140) * (((i * 1103515245 + 12345) % 2000) / 1000 - 1); // drum-like noise burst
    }
  }
  const tempo = vs.estimateTempo(music, sr);
  assert.ok(Math.abs(tempo.bpm - 120) <= 3, `tempo ${tempo.bpm} != ~120`);
  const key = vs.estimateKeyFromChroma(vs.chromaOf(music, sr));
  assert.equal(key.rootPc, 0, `key root ${key.rootPc} != C`);
  assert.equal(key.scale, 'major');
  const chord = vs.estimateChordFromChroma(vs.chromaOf(music, sr));
  assert.equal(chord.root, 'C');
  const map = vs.analyzeSongMap([music], sr);
  assert.ok(map.chords.length >= 7);
  assert.ok(map.sections.length >= 1);
  assert.ok(vs.buildVocalGenerationPrompt(map, 'pop').includes('BPM'));

  // Phrase alignment: phrase starting 120ms late snaps toward grid.
  const moves = vs.planPhraseAlignment(
    [{ startSec: map.firstBeatSec + 0.62, endSec: map.firstBeatSec + 1.4, peakDb: -6 }], map, 1);
  assert.ok(Math.abs(moves[0].shiftMs) > 50, `shift ${moves[0].shiftMs}`);
  assert.ok(vs.timingErrorMs([{ startSec: map.firstBeatSec + 0.62, endSec: 2, peakDb: -6 }], map) > 80);

  // Chord-tone snapping: D (62) over C major chord -> C(60) or E(64).
  const snapped = vs.snapToChordTones(62, { bar: 1, root: 'C', quality: 'maj' });
  assert.ok([60, 64].includes(snapped));
  assert.equal(vs.snapToChordTones(64.2, { bar: 1, root: 'C', quality: 'maj' }), 64);
  // Harmony: above E over C chord is G (67); below is C (60).
  assert.equal(vs.harmonyTargetMidi(64, { bar: 1, root: 'C', quality: 'maj' }, 'up'), 67);
  assert.equal(vs.harmonyTargetMidi(64, { bar: 1, root: 'C', quality: 'maj' }, 'down'), 60);

  // Ducking envelope dips under vocal, recovers in silence.
  const vocalSig = new Float32Array(sr * 2);
  for (let i = 0; i < sr; i++) vocalSig[i] = 0.5 * Math.sin(2 * Math.PI * 220 * (i / sr));
  const env = vs.duckingEnvelope(vocalSig, sr, 6);
  assert.ok(Math.min(...env.slice(10, 90)) < 0.6, 'ducking did not dip');
  assert.ok(env[env.length - 1] > 0.9, 'ducking did not recover');

  // Fit render: off-grid vocal phrase, report improves timing/chord %.
  const vocal = new Float32Array(sr * 8);
  for (let i = Math.floor(0.63 * sr); i < Math.floor(2.4 * sr); i++) {
    vocal[i] = 0.4 * Math.sin(2 * Math.PI * 293.66 * (i / sr)); // D4, not a C-chord tone
  }
  const fitted = vs.renderFittedVocal([vocal], sr, { ...map, firstBeatSec: 0, bpm: 120 },
    { timingStrength: 1, chordStrength: 1, cleanup: true, sectionEnergy: true });
  assert.equal(fitted.channels[0].length, vocal.length);
  assert.ok(fitted.report.phrases >= 1);
  assert.ok(fitted.report.percentInChordAfter >= fitted.report.percentInChordBefore);
  const harmony = vs.renderHarmony([vocal], sr, { ...map, firstBeatSec: 0, bpm: 120 }, 'up');
  assert.equal(harmony[0].length, vocal.length);
  const dbl = vs.renderDouble([vocal], sr);
  assert.equal(dbl[0].length, vocal.length);
  const suggestions = vs.adlibSuggestions(
    [{ startSec: 0, endSec: 1, peakDb: -6 }, { startSec: 3, endSec: 4, peakDb: -6 }], map);
  assert.equal(suggestions.length, 1);

  // Chat commands FA/EN.
  const fitFa = parseStemChatCommand('وکال رو به خورد موزیک بده');
  assert.ok(fitFa.kind === 'vocal' && fitFa.action === 'fit');
  const fitEn = parseStemChatCommand('make the vocal fit');
  assert.ok(fitEn.kind === 'vocal' && fitEn.action === 'fit');
  const harmFa = parseStemChatCommand('هارمونی بساز');
  assert.ok(harmFa.kind === 'vocal' && harmFa.action === 'harmonies');
  const harmEn = parseStemChatCommand('add harmonies');
  assert.ok(harmEn.kind === 'vocal' && harmEn.action === 'harmonies');
}



// ---- Waveform fixtures: synthetic WAV/MP3 + render state ----
{
  // Build a 1s stereo 16-bit WAV: loud second half, silent first half.
  const sr = 8000;
  const frames = sr;
  const buf = new ArrayBuffer(44 + frames * 4);
  const v = new DataView(buf);
  const tag = (o: number, t: string) => { for (let i = 0; i < 4; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  tag(0, 'RIFF'); v.setUint32(4, 36 + frames * 4, true); tag(8, 'WAVE');
  tag(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, 2, true); v.setUint32(24, sr, true); v.setUint32(28, sr * 4, true);
  v.setUint16(32, 4, true); v.setUint16(34, 16, true);
  tag(36, 'data'); v.setUint32(40, frames * 4, true);
  for (let i = Math.floor(frames / 2); i < frames; i++) {
    const sample = Math.round(0.8 * 32767 * Math.sin(i / 10));
    v.setInt16(44 + i * 4, sample, true);
    v.setInt16(44 + i * 4 + 2, sample, true);
  }
  assert.equal(sniffAudioFormat(buf), 'wav');
  const wav = peaksFromWavBytes(buf, 100);
  assert.equal(wav.peaks.length, 100);
  assert.ok(Math.abs(wav.duration - 1) < 0.01);
  assert.ok(wav.peaks.slice(0, 40).every((x) => x < 0.05), 'silent half stays silent');
  assert.ok(wav.peaks.slice(60).some((x) => x > 0.5), 'loud half has real peaks');
  // MP3 fixture header is sniffed; undecodable bytes throw visibly.
  const mp3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0, 0, 0, 0, 0, 0, 0xff, 0xfb]);
  assert.equal(sniffAudioFormat(mp3.buffer as ArrayBuffer), 'mp3');
  assert.throws(() => peaksFromWavBytes(mp3.buffer as ArrayBuffer), /Not a WAV/);
  // Render state: never silent empty.
  assert.equal(waveformRenderState([0.5], true, 'idle'), 'ready');
  assert.equal(waveformRenderState([], true, 'loading'), 'loading');
  assert.equal(waveformRenderState([], true, 'error'), 'error');
  assert.equal(waveformRenderState([], false, 'idle'), 'no-audio');
}

// ---- Conversational Studio chat ----
{
  const ctx = {
    trackTitle: 'Midnight Test', hasAudio: true, durationSec: 123, bpm: 96,
    keyScale: 'A minor', laneNames: ['Vocals', 'Drums'], realLaneCount: 2,
    selectedLaneName: 'Vocals', backendStatus: 'connected' as const,
    modelId: 'acestep-v15-base', lastCommand: undefined,
  };
  // Greetings in three styles, answered in kind.
  assert.equal(chatStyleOf('سلام خوبی؟'), 'fa');
  assert.equal(chatStyleOf('salam khoobi?'), 'finglish');
  assert.equal(chatStyleOf('hello there'), 'en');
  assert.ok(converseStudioChat('سلام خوبی؟', ctx)?.text.includes('سلام'));
  assert.ok(/salam/i.test(converseStudioChat('salam khoobi?', ctx)?.text || ''));
  assert.ok(/hey/i.test(converseStudioChat('hello there', ctx)?.text || ''));
  // Questions about the song answered from state.
  assert.ok(converseStudioChat('تمپو و گام آهنگ چیه؟', ctx)?.text.includes('96'));
  assert.ok(converseStudioChat('what lanes do we have?', ctx)?.text.includes('Vocals'));
  assert.ok(converseStudioChat('backend وصله؟ مدل چیه؟', ctx)?.text.includes('acestep-v15-base'));
  // Vague wishes become a one-tap plan.
  const sad = converseStudioChat('یه حس غمگین‌تر می‌خوام', ctx);
  assert.ok(sad?.plan && sad.planLabel);
  const lost = converseStudioChat('وکالم تو موزیک گمه', ctx);
  assert.ok(lost?.plan?.kind === 'mix' && lost.plan.action === 'vocal_front');
  const idea = converseStudioChat('چی پیشنهاد می‌دی؟', ctx);
  assert.ok(idea?.plan);
  const ideaFinglish = converseStudioChat('chi pishnahad midi?', ctx);
  assert.ok(ideaFinglish?.plan);
  // Follow-ups use last command context.
  const fxCtx = { ...ctx, lastCommand: parseStemChatCommand('add reverb to the vocal') };
  const less = converseStudioChat('همونو کمتر کن', fxCtx);
  assert.ok(less?.plan?.kind === 'fx');
  const lessFinglish = converseStudioChat('hamuno kamtar kon', fxCtx);
  assert.ok(lessFinglish?.plan?.kind === 'fx');
  const noCtx = converseStudioChat('همونو کمتر کن', ctx);
  assert.ok(noCtx && !noCtx.plan && noCtx.text.length > 0);
  const gpuCtx = { ...ctx, lastCommand: parseStemChatCommand('add warm guitar') };
  const again = converseStudioChat('دوباره ولی گرم‌تر', gpuCtx);
  assert.ok(again?.plan?.kind === 'gpu');
  // Finglish deterministic command still parses.
  assert.ok(parseStemChatCommand('ye gitar e garm ezafe kon').kind === 'gpu');
  // No canned refusal / command dump anywhere.
  const fallback = studioChatFallback('یه چیزی که نمی‌فهمی xyz', ctx).text;
  assert.ok(!/not a general chatbot/i.test(fallback));
  assert.ok(!/not a general chatbot/i.test(stemChatHelp('en')));
  assert.ok(stemChatHelp('fa').length < 400);
}


// ---- Generation panel decisions: honest progress, never fake % ----
{
  const { jobProgressView, jobHeadline, formatElapsed } = await import('../src/lib/jobPanel.ts');
  const base = {
    id: 'j1', title: 'Test Song', taskType: 'text2music' as const,
    status: 'generating' as const, progress: 0, message: '', startedAt: 1000,
    modelId: 'acestep-v15-turbo', progressReal: null, etaSec: 42,
  };
  const coarse = jobProgressView(base, 61000);
  assert.equal(coarse.mode, 'indeterminate');
  assert.equal(coarse.percent, null);
  assert.equal(coarse.elapsedSec, 60);
  assert.equal(coarse.etaSec, 42);
  assert.ok(/no fake/i.test(coarse.honestNote));
  const real = jobProgressView({ ...base, progressReal: 37 }, 61000);
  assert.equal(real.mode, 'determinate');
  assert.equal(real.percent, 37);
  const done = jobProgressView({ ...base, status: 'completed' as const }, 61000);
  assert.equal(done.mode, 'done');
  assert.equal(done.percent, 100);
  const cancelled = jobProgressView({ ...base, status: 'cancelled' as const, message: 'changed mind' }, 61000);
  assert.equal(cancelled.mode, 'cancelled');
  assert.equal(cancelled.percent, null);
  assert.ok(jobHeadline(base).includes('song'));
  assert.equal(formatElapsed(65), '1:05');
}


// ---- Note detection end-to-end: synthetic melody WAV -> decode -> F0 -> notes ----
{
  const { channelsFromWavBytes } = await import('../src/lib/waveform.ts');
  const { trackPitch, segmentNotes, midiNoteName } = await import('../src/lib/autoTune.ts');
  const sr = 22050;
  const melody = [261.63, 329.63, 392.0]; // C4 E4 G4
  const noteSec = 0.5;
  const frames = Math.floor(sr * noteSec * melody.length);
  const buf = new ArrayBuffer(44 + frames * 2);
  const v = new DataView(buf);
  const tag = (o: number, t: string) => { for (let i = 0; i < 4; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  tag(0, 'RIFF'); v.setUint32(4, 36 + frames * 2, true); tag(8, 'WAVE');
  tag(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, 1, true); v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  tag(36, 'data'); v.setUint32(40, frames * 2, true);
  for (let i = 0; i < frames; i++) {
    const freq = melody[Math.min(melody.length - 1, Math.floor(i / (sr * noteSec)))];
    const sample = 0.6 * Math.sin(2 * Math.PI * freq * (i / sr))
      + 0.2 * Math.sin(4 * Math.PI * freq * (i / sr));
    v.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, sample)) * 32767), true);
  }
  const decoded = channelsFromWavBytes(buf);
  assert.equal(decoded.sampleRate, sr);
  const pitchFrames = trackPitch(decoded.channels[0], decoded.sampleRate);
  assert.ok(pitchFrames.some((f) => f.voiced), 'voiced frames detected');
  const notes = segmentNotes(pitchFrames);
  const names = notes.map((n) => n.name);
  assert.ok(names.includes('C4'), `C4 in ${names.join(',')}`);
  assert.ok(names.includes('E4'), `E4 in ${names.join(',')}`);
  assert.ok(names.includes('G4'), `G4 in ${names.join(',')}`);
  assert.ok(notes.every((n) => n.confidence > 0.5));
  assert.equal(midiNoteName(69), 'A4');
}

// Poster: template decisions, prompt building, catalog consistency.
{
  const poster = await import('../src/lib/poster.ts');
  const { ACE_MODELS } = await import('../src/data/aceCatalog.ts');
  const entry = ACE_MODELS.find((m) => m.id === poster.POSTER_MODEL.id);
  assert.ok(entry, 'poster model in catalog');
  assert.equal(entry!.category, 'poster');
  assert.equal(entry!.sizeGb, poster.POSTER_MODEL.sizeGb);
  assert.equal(entry!.vramMinGb, poster.POSTER_MODEL.vramMinGb);
  assert.ok(poster.POSTER_MODEL.allowPatterns.every((p) => !p.includes('onnx')));
  assert.deepEqual(poster.POSTER_SIZES.map((x) => [x.width, x.height]),
    [[3000, 3000], [1080, 1920], [1920, 1080]]);
  assert.deepEqual(poster.wrapTitle('Midnight Drive Home Tonight'), ['Midnight Drive', 'Home Tonight']);
  assert.deepEqual(poster.wrapTitle(''), ['Untitled']);
  assert.ok(poster.titleFontScale(['Short']) > poster.titleFontScale(['A very long title line here']));
  assert.equal(poster.posterFileName('My Song!', 'square', 'png'), 'my-song-poster-square.png');
  assert.equal(poster.paletteFor('EDM', 'Energetic').accent, '#22D3EE');
  const prompt = poster.buildPosterPrompt({
    title: 'Rain', genre: 'Lo-Fi', mood: 'Melancholic', themes: ['Night Drive'],
    lyrics: '[Verse] rain on the window', style: 'oil painting',
  });
  assert.match(prompt, /no text/);
  assert.match(prompt, /Lo-Fi/);
  assert.match(prompt, /oil painting/);
  assert.match(prompt, /rain on the window/);
  assert.equal(poster.posterVramGate(10).ok, true);
  assert.equal(poster.posterVramGate(2).ok, false);
  assert.equal(poster.posterVramGate(0).ok, true); // unknown never blocks
  assert.equal(parseStemChatCommand('پوستر بساز').kind, 'poster');
  assert.equal(parseStemChatCommand('make a poster').kind, 'poster');
  assert.equal(parseStemChatCommand('poster besaz').kind, 'poster');
  // GPU mutual exclusion: poster and music never run together.
  assert.equal(poster.gpuJobDecision('poster', { musicRunning: false, posterRunning: false }).ok, true);
  assert.equal(poster.gpuJobDecision('music', { musicRunning: false, posterRunning: false }).ok, true);
  const blockedPoster = poster.gpuJobDecision('poster', { musicRunning: true, posterRunning: false });
  assert.equal(blockedPoster.ok, false);
  assert.match(blockedPoster.message, /never steals VRAM/);
  const blockedMusic = poster.gpuJobDecision('music', { musicRunning: false, posterRunning: true });
  assert.equal(blockedMusic.ok, false);
  assert.match(blockedMusic.message, /Poster art is generating/);
  assert.equal(poster.gpuJobDecision('poster', { musicRunning: false, posterRunning: true }).ok, false);
  assert.equal(poster.gpuJobDecision('music', { musicRunning: true, posterRunning: false }).ok, false);
  // Generation size capped at model-native <=768 long side.
  for (const size of poster.POSTER_SIZES) {
    assert.ok(Math.max(size.aiWidth, size.aiHeight) <= 768, `${size.id} ai size capped`);
  }
  assert.deepEqual(poster.capPosterAiSize(3000, 3000), { width: 768, height: 768 });
  assert.deepEqual(poster.capPosterAiSize(512, 896), { width: 440, height: 768 });
  assert.deepEqual(poster.capPosterAiSize(768, 432), { width: 768, height: 432 });
  // Auto-poster sequencing: music first, poster after, then shut off.
  assert.deepEqual([...poster.AUTO_POSTER_STAGES],
    ['Generating music', 'Music done', 'Making poster', 'Poster done']);
  assert.equal(poster.autoPosterPlan({ enabled: true, modelDownloaded: true, musicStatus: 'running' }).run, false);
  assert.equal(poster.autoPosterPlan({ enabled: true, modelDownloaded: true, musicStatus: 'failed' }).run, false);
  assert.equal(poster.autoPosterPlan({ enabled: true, modelDownloaded: true, musicStatus: 'cancelled' }).run, false);
  assert.equal(poster.autoPosterPlan({ enabled: false, modelDownloaded: true, musicStatus: 'completed' }).run, false);
  assert.equal(poster.autoPosterPlan({ enabled: true, modelDownloaded: true, musicStatus: 'completed' }).mode, 'ai');
  const templatePlan = poster.autoPosterPlan({ enabled: true, modelDownloaded: false, musicStatus: 'completed' });
  assert.equal(templatePlan.mode, 'template');
  assert.match(templatePlan.reason, /never auto-downloaded/);
  const autoPrompt = poster.buildAutoPosterPrompt({
    title: 'Rain', genre: 'Lo-Fi', mood: 'Melancholic', themes: ['Night'],
    lyrics: '[Verse] rain on the window', bpm: 82, keyScale: 'A minor',
  });
  assert.match(autoPrompt, /82 BPM/);
  assert.match(autoPrompt, /A minor/);
  assert.match(autoPrompt, /rain on the window/);
}


// ─── Training profiles ────────────────────────────────────────────────────
{
  const profiles = await import('../src/lib/profiles.ts');
  const poster = await import('../src/lib/poster.ts');
  assert.equal(profiles.profileSlug('My Santur!'), 'my-santur');
  assert.match(profiles.triggerPhrase('My Santur', 'instrument'), /my santur instrument/);
  const item = (min: number, extra: object = {}) => ({
    file: 'a.wav', caption: '', lyrics: '', tags: '', language: 'fa', instrument: '',
    durationSec: min * 60, peak: 0.8, silenceRatio: 0.05, hash: 'h1', ...extra,
  });
  assert.equal(profiles.datasetReadiness('instrument', []).level, 'empty');
  assert.equal(profiles.datasetReadiness('instrument', [item(2)]).level, 'low');
  assert.equal(profiles.datasetReadiness('instrument', [item(10)]).level, 'ready');
  assert.equal(profiles.datasetReadiness('language', [item(30)]).level, 'ready');
  assert.equal(profiles.datasetReadiness('language', [item(130)]).level, 'strong');
  const dup = profiles.itemQuality(item(1), [item(1), item(1)]);
  assert.ok(dup.warnings.some((w: string) => /Duplicate/.test(w)));
  assert.ok(profiles.itemQuality(item(1, { peak: 1 }), [item(1)]).warnings.some((w: string) => /Clipping/.test(w)));
  const plan10 = profiles.trainingPlan(10, 'instrument', 15);
  assert.equal(plan10.rank, 32); assert.equal(plan10.batch, 1); assert.equal(plan10.gradientCheckpointing, true);
  assert.equal(profiles.trainingPlan(24, 'style', 60).rank, 64);
  assert.equal(profiles.trainingPlan(6, 'voice', 10).useFp8, true);
  const sel = [{ id: 'my-santur', name: 'My Santur', trigger: 'my santur instrument', adapterPath: '/x', strength: 0.8 }];
  assert.match(profiles.injectTriggers('warm ballad', sel), /my santur instrument/);
  assert.equal(profiles.injectTriggers('my santur instrument ballad', sel), 'my santur instrument ballad');
  const list = [{ id: 'my-santur', name: 'My Santur' }, { id: 'santur-man', name: 'سنتور من' }];
  assert.equal(profiles.matchProfileInText('use my santur profile', list)?.id, 'my-santur');
  assert.equal(profiles.matchProfileInText('با پروفایل سنتور من بساز', list)?.id, 'santur-man');
  assert.equal(profiles.matchProfileInText('make a song', list), null);
  assert.equal(parseStemChatCommand('با پروفایل سنتور من بساز').kind, 'profile');
  assert.equal(parseStemChatCommand('use my santur profile').kind, 'profile');
  assert.equal(profiles.trainingEta(10, 110, 100), 1000);
  assert.equal(profiles.trainingEta(1, 110, 100), null);
  // Training locks the GPU against music/poster and vice versa.
  assert.equal(poster.gpuJobDecision('music', { musicRunning: false, posterRunning: false, trainingRunning: true }).ok, false);
  assert.equal(poster.gpuJobDecision('poster', { musicRunning: false, posterRunning: false, trainingRunning: true }).ok, false);
  assert.equal(poster.gpuJobDecision('training', { musicRunning: true, posterRunning: false }).ok, false);
  assert.equal(poster.gpuJobDecision('training', { musicRunning: false, posterRunning: false }).ok, true);
}


{
  const profiles = await import('../src/lib/profiles.ts');
  assert.equal(profiles.presetForMinutes(10).id, 'pilot');
  assert.equal(profiles.presetForMinutes(60).id, 'style');
  assert.equal(profiles.presetForMinutes(300).id, 'deep');
  assert.ok(profiles.LANGUAGE_CODES.includes('uz' as never));
  const sum = profiles.styleSummary([
    { file: 'a.wav', caption: '', lyrics: 'line', tags: '', language: 'uz', instrument: 'dutar', durationSec: 3600, peak: 0.8, silenceRatio: 0, hash: '1', bpm: 90, keyScale: 'D minor', vocalLowHz: 110, vocalHighHz: 440 },
    { file: 'b.wav', caption: '', lyrics: '[Instrumental]', tags: '', language: 'uz', instrument: 'dutar', durationSec: 3600, peak: 0.8, silenceRatio: 0, hash: '2', bpm: 100, keyScale: 'D minor' },
  ]);
  assert.equal(sum.minutes, 120); assert.equal(sum.labeledLyrics, 1);
  assert.deepEqual(sum.vocalRangeHz, [110, 440]);
  assert.match(profiles.datasetReadiness('language', []).message, /aligned lyrics matter most/);
  assert.match(profiles.datasetReadiness('style', []).message, /dilute/);
}
console.log('pure-logic tests: all passed');

// --- Unified caps / preflight (never unusable) ---
{
  const capsMod = await import('../src/lib/caps.ts');
  const tiers = [0, 4, 6, 8, 10, 16, 24].map((v) => capsMod.capsForHardware({ vramGb: v }));
  assert.equal(tiers[0].hasGpu, false);
  assert.equal(tiers[4].trainingRank, 32); // his 10GB card
  assert.equal(tiers[4].maxProfiles, 2);
  assert.equal(tiers[4].maxDurationSec, 480);
  assert.ok(tiers.every((c, i) => i === 0 || c.maxDurationSec >= tiers[i - 1].maxDurationSec));
  // No GPU: GPU jobs blocked with alternative, autotune allowed
  const noGpu = capsMod.preflightJob('music', { durationSec: 120 }, { vramGb: 0 });
  assert.equal(noGpu.ok, false); assert.ok(noGpu.alternative);
  assert.equal(capsMod.preflightJob('autotune', { durationSec: 120 }, { vramGb: 0 }).ok, true);
  // 10GB: oversize request capped, not crashed
  const capped = capsMod.preflightJob('music', { durationSec: 900, batch: 8, steps: 200 }, { vramGb: 10 });
  assert.equal(capped.ok, true);
  assert.equal(capped.effective.durationSec, 480);
  assert.equal(capped.effective.batch, 2);
  assert.equal(capped.effective.steps, 60);
  assert.ok(capped.applied.length >= 3);
  // Deep training rank 64 capped to 32 on 10GB so profile always loads
  const train = capsMod.preflightJob('training', { trainingRank: 64 }, { vramGb: 10 });
  assert.equal(train.effective.trainingRank, 32);
  // Too many profiles / strength blocked
  assert.equal(capsMod.preflightJob('music', { profileCount: 3 }, { vramGb: 10 }).ok, false);
  assert.equal(capsMod.preflightJob('music', { profileCount: 2, totalStrength: 2 }, { vramGb: 10 }).ok, false);
  assert.equal(capsMod.preflightJob('music', { profileCount: 2, totalStrength: 1.6 }, { vramGb: 10 }).ok, true);
  // Disk preflight with reserve
  assert.equal(capsMod.preflightJob('download', { downloadGb: 20 }, { vramGb: 10, freeDiskGb: 22 }).ok, false);
  assert.equal(capsMod.preflightJob('download', { downloadGb: 20 }, { vramGb: 10, freeDiskGb: 40 }).ok, true);
  // Poster capped per tier
  assert.equal(capsMod.preflightJob('poster', { posterLongSide: 1024 }, { vramGb: 10 }).effective.posterLongSide, 768);
  assert.equal(capsMod.preflightJob('poster', {}, { vramGb: 0 }).ok, false);
  // Profile import validation
  assert.equal(capsMod.validateProfileImport({ baseModel: 'acestep-v15-base', adapterMb: 900 }, 'acestep-v15-base', { vramGb: 10 }).ok, false);
  assert.equal(capsMod.validateProfileImport({ baseModel: 'other', adapterMb: 100 }, 'acestep-v15-base', { vramGb: 10 }).ok, false);
  assert.equal(capsMod.validateProfileImport({ baseModel: 'acestep-v15-base', adapterMb: 100 }, 'acestep-v15-base', { vramGb: 10 }).ok, true);
  // OOM recovery, never dead end
  assert.ok(capsMod.oomRecovery('CUDA out of memory')?.includes('retry smaller'));
  assert.equal(capsMod.oomRecovery('file not found'), null);
  assert.ok(capsMod.capsSummaryLine({ vramGb: 10 }).includes('max 480s'));
}

// --- PeDitX RVC Studio isolated bridge ---
{
  const rvc = await import('../src/lib/rvc.ts');
  // Suspend/resume state machine: music locked only while RVC owns GPU
  assert.equal(rvc.rvcTransition('idle', 'enter'), 'entering');
  assert.equal(rvc.rvcTransition('entering', 'entered'), 'active');
  assert.equal(rvc.rvcTransition('active', 'convert'), 'converting');
  assert.equal(rvc.rvcTransition('converting', 'converted'), 'active');
  assert.equal(rvc.rvcTransition('active', 'exit'), 'exiting');
  assert.equal(rvc.rvcTransition('exiting', 'exited'), 'idle');
  assert.equal(rvc.rvcTransition('idle', 'convert'), 'idle'); // illegal stays
  assert.equal(rvc.musicSuspended('active'), true);
  assert.equal(rvc.musicSuspended('converting'), true);
  assert.equal(rvc.musicSuspended('idle'), false);
  assert.equal(rvc.musicSuspended('setup'), false);
  // Detection candidates: saved first, deduped
  const cands = rvc.rvcCandidateDirs({ saved: 'E:\\AI\\PeDitX RVC Studio', localAppData: 'C:\\Users\\x\\AppData\\Local', drives: ['E'] });
  assert.equal(cands[0], 'E:\\AI\\PeDitX RVC Studio');
  assert.equal(cands.filter((c) => c.toLowerCase() === 'e:\\ai\\peditx rvc studio').length, 1);
  // Model inventory parsing (envelope shape verified in rvc-studio)
  const models = rvc.parseRvcModels({ data: { models: [
    { id: 'a', name: 'My Voice', filePath: 'E:\\rvc\\my.pth', associatedIndexPath: 'E:\\rvc\\my.index', speakerInfo: [{ id: 0, name: 'Me' }] },
    { id: 'bad', name: 'No path' },
  ] } });
  assert.equal(models.length, 1);
  assert.equal(models[0].associatedIndexPath, 'E:\\rvc\\my.index');
  // Convert body matches RVC schema, settings clamped
  const body = rvc.buildRvcConvertBody({
    model: models[0], speakerId: 0, inputAudioPath: 'E:\\music\\handoff\\in\\v.wav',
    outputDir: 'E:\\music\\handoff\\out',
    settings: { pitchSemitones: 99, indexRate: 2, protect: 9 },
  });
  assert.equal(body.f0UpKey, 24);
  assert.equal(body.indexRate, 1);
  assert.equal(body.protect, 0.5);
  assert.equal(body.outputFormat, 'wav');
  // Task parsing
  const done = rvc.parseRvcTask({ data: { tasks: { 'inference.single': {
    state: 'completed', progress: { percent: 100, detail: 'done' },
    result: { outputPath: 'E:\\music\\handoff\\out\\v_rvc.wav' },
  } } } });
  assert.equal(done.state, 'done');
  assert.equal(done.outputPath, 'E:\\music\\handoff\\out\\v_rvc.wav');
  assert.equal(rvc.parseRvcTask({ data: { tasks: {} } }).state, 'unknown');
  // Handoff import: only inside handoff/out, only audio
  assert.equal(rvc.handoffImportDecision('E:\\music\\handoff\\out\\v_rvc.wav', 'E:\\music\\handoff\\out').ok, true);
  assert.equal(rvc.handoffImportDecision('E:\\elsewhere\\v.wav', 'E:\\music\\handoff\\out').ok, false);
  assert.equal(rvc.handoffImportDecision('E:\\music\\handoff\\out\\evil.exe', 'E:\\music\\handoff\\out').ok, false);
  assert.equal(rvc.handoffImportDecision(null, 'E:\\music\\handoff\\out').ok, false);
  // Caps: RVC blocked without GPU, fits 10GB with music suspended
  const capsMod = await import('../src/lib/caps.ts');
  assert.equal(capsMod.preflightJob('rvc', { modelVramMinGb: 3 }, { vramGb: 0 }).ok, false);
  const rvcPre = capsMod.preflightJob('rvc', { modelVramMinGb: 3 }, { vramGb: 10 });
  assert.equal(rvcPre.ok, true);
  assert.equal(rvcPre.estimatedPeakGb, 3.5);
}

// --- Optional NVIDIA NIM connector ---
{
  const nim = await import('../src/lib/nim.ts');
  assert.equal(nim.normalizeNimEndpoint(' http://127.0.0.1:9000/ '), 'http://127.0.0.1:9000');
  assert.equal(nim.normalizeNimEndpoint('ftp://x'), null);
  assert.equal(nim.normalizeNimEndpoint(''), null);
  const base = { config: { endpoint: 'http://127.0.0.1:9000', enabled: true }, vramGb: 10, hasApiKey: false };
  assert.equal(nim.nimDecision({ ...base, healthy: true }).use, true);
  assert.equal(nim.nimDecision({ ...base, healthy: false }).use, false); // DSP fallback
  assert.equal(nim.nimDecision({ ...base, healthy: null }).use, false);
  assert.equal(nim.nimDecision({ ...base, healthy: true, vramGb: 2 }).use, false); // over caps
  assert.equal(nim.nimDecision({ ...base, healthy: true, config: { endpoint: 'https://integrate.api.nvidia.com', enabled: true } }).use, false); // no key
  assert.equal(nim.nimDecision({ ...base, healthy: true, hasApiKey: true, config: { endpoint: 'https://integrate.api.nvidia.com', enabled: true } }).use, true);
  assert.ok(nim.NIM_EXPLANATION.includes('does not run natively on Windows'));
}

// --- MIDI system + sidechain + expanded automation (measured audio) ---
{
  const midi = await import('../src/lib/midi.ts');
  const sc = await import('../src/lib/sidechain.ts');
  const auto = await import('../src/lib/automation.ts');
  const sr = 44100;
  const tone = (freq: number, sec: number, amp = 0.5) => {
    const out = new Float32Array(Math.floor(sec * sr));
    for (let i = 0; i < out.length; i += 1) out[i] = Math.sin((2 * Math.PI * freq * i) / sr) * amp;
    return out;
  };
  const rmsDb = (data: Float32Array, fromSec: number, toSec: number) => {
    const a = Math.floor(fromSec * sr);
    const b = Math.min(data.length, Math.floor(toSec * sr));
    let sum = 0;
    for (let i = a; i < b; i += 1) sum += data[i] * data[i];
    return 10 * Math.log10(sum / Math.max(1, b - a) + 1e-12);
  };

  // Audio→MIDI: synthetic melody C4 E4 G4 must come back as those notes
  const melody = new Float32Array(sr * 3);
  [261.63, 329.63, 392].forEach((freq, idx) => {
    melody.set(tone(freq, 0.9, 0.45), Math.floor(idx * sr));
  });
  const transcribed = midi.audioToMidi([melody], sr, 'melodic');
  const pitches = transcribed.notes.map((n) => n.pitch);
  assert.ok(pitches.includes(60) && pitches.includes(64) && pitches.includes(67),
    `melody notes detected: ${pitches.join(',')}`);
  assert.ok(transcribed.confidence > 0.5, `confidence ${transcribed.confidence}`);

  // Drums: kick bursts at 0s/1s + hat bursts at 0.5s/1.5s
  const drumAudio = new Float32Array(sr * 2);
  const burst = (atSec: number, freq: number, amp: number, decay: number) => {
    const start = Math.floor(atSec * sr);
    for (let i = 0; i < sr * 0.25 && start + i < drumAudio.length; i += 1) {
      const t = i / sr;
      drumAudio[start + i] += Math.sin(2 * Math.PI * freq * t) * amp * Math.exp(-t * decay)
        + (freq > 3000 ? (Math.random() * 2 - 1) * amp * 0.7 * Math.exp(-t * decay) : 0);
    }
  };
  burst(0.05, 55, 0.95, 18); burst(1.05, 55, 0.95, 18);
  burst(0.55, 8000, 0.5, 60); burst(1.55, 8000, 0.5, 60);
  const drumNotes = midi.audioToMidi([drumAudio], sr, 'drums').notes;
  assert.ok(drumNotes.some((n) => n.pitch === 36), `kick detected: ${drumNotes.map((n) => n.pitch)}`);
  assert.ok(drumNotes.some((n) => n.pitch === 42 || n.pitch === 46), 'hat detected');

  // Polyphonic: C major triad held 1.5s
  const triad = new Float32Array(sr * 2);
  for (const freq of [261.63, 329.63, 392]) {
    const t = tone(freq, 1.5, 0.3);
    for (let i = 0; i < t.length; i += 1) triad[i] += t[i];
  }
  const poly = midi.audioToMidi([triad], sr, 'polyphonic').notes.map((n) => n.pitch);
  assert.ok(poly.includes(60) && poly.includes(67), `triad partials: ${poly.join(',')}`);

  // SMF roundtrip preserves pitch/time/velocity/tempo
  const original = [
    { id: 'a', pitch: 60, startSec: 0, durationSec: 0.5, velocity: 100 },
    { id: 'b', pitch: 64, startSec: 0.5, durationSec: 0.25, velocity: 80 },
    { id: 'c', pitch: 36, startSec: 1, durationSec: 0.12, velocity: 120, channel: 9 },
  ];
  const parsed = midi.parseSmf(midi.writeSmf(original, { bpm: 120, instrument: 'piano', name: 'Test' }));
  assert.equal(parsed.notes.length, 3);
  assert.equal(parsed.bpm, 120);
  assert.equal(parsed.name, 'Test');
  assert.ok(Math.abs(parsed.notes[1].startSec - 0.5) < 0.01);
  assert.equal(parsed.notes[2].channel, 9);
  assert.equal(parsed.notes[0].velocity, 100);

  // Quantize snaps to 1/16 at 120 BPM (grid 0.125s)
  const q = midi.quantizeNotes([{ id: 'x', pitch: 60, startSec: 0.13, durationSec: 0.2, velocity: 90 }], 120, 4);
  assert.ok(Math.abs(q[0].startSec - 0.125) < 1e-9, `quantized ${q[0].startSec}`);

  // MIDI lane renders audible, non-silent audio with energy at note time
  const rendered = midi.renderMidiToChannels(
    [{ id: 'n', pitch: 69, startSec: 0.25, durationSec: 0.75, velocity: 110 }],
    'piano',
    { sampleRate: sr, durationSec: 1.5 }
  );
  const beforeDb = rmsDb(rendered.channels[0], 0, 0.2);
  const duringDb = rmsDb(rendered.channels[0], 0.3, 0.9);
  assert.ok(duringDb > beforeDb + 30, `midi render audible: before ${beforeDb.toFixed(1)}dB during ${duringDb.toFixed(1)}dB`);
  assert.ok(duringDb > -30, `midi render level ${duringDb.toFixed(1)}dB`);
  const drumRender = midi.renderMidiToChannels(
    [{ id: 'k', pitch: 36, startSec: 0, durationSec: 0.2, velocity: 127, channel: 9 }],
    'drums', { sampleRate: sr, durationSec: 0.5 }
  );
  assert.ok(rmsDb(drumRender.channels[0], 0, 0.2) > -25, 'kick render audible');

  // Guide summary names chords/key
  const guide = midi.midiGuideSummary(original.slice(0, 2), 120);
  assert.ok(guide.text.includes('MIDI guide') && guide.chords.length >= 1);

  // Controller mapping: learn CC7 -> lane volume, apply scaled; note -> play
  const learned = midi.learnMapping([], 'laneVolume', midi.parseMidiMessage([0xb0, 7, 64]));
  assert.ok(learned && learned[0].control === 7);
  const action = midi.controllerAction(learned!, midi.parseMidiMessage([0xb0, 7, 127]));
  assert.equal(action?.target, 'laneVolume');
  assert.equal(action?.value, 1);
  const panAction = midi.controllerAction(
    midi.learnMapping([], 'lanePan', midi.parseMidiMessage([0xb2, 10, 0]))!,
    midi.parseMidiMessage([0xb2, 10, 0])
  );
  assert.equal(panAction?.value, -1);
  assert.equal(midi.parseMidiMessage([0xe0, 0, 64]).bend, 0);
  assert.equal(midi.webMidiState(false).ok, false);

  // Sidechain measured: kick hits duck a constant bass tone by real dB
  const bass = tone(55, 2, 0.6);
  const kick = new Float32Array(sr * 2);
  for (const at of [0.1, 1.1]) {
    const start = Math.floor(at * sr);
    for (let i = 0; i < sr * 0.3; i += 1) {
      const t = i / sr;
      kick[start + i] = Math.sin(2 * Math.PI * (110 * Math.exp(-t * 25) + 45) * t) * 0.98 * Math.exp(-t * 14);
    }
  }
  const preset = sc.SIDECHAIN_PRESETS.find((p) => p.id === 'kick-bass')!;
  const curve = sc.sidechainCurve([kick], sr, { ...preset.settings, sourceStemId: 'drums' });
  assert.ok(curve.maxReductionDb > 4, `max GR ${curve.maxReductionDb.toFixed(1)}dB`);
  const ducked = new Float32Array(bass.length);
  for (let i = 0; i < bass.length; i += 1) {
    const idx = Math.min(curve.gains.length - 1, Math.floor(i / sr / curve.hopSec));
    ducked[i] = bass[i] * curve.gains[idx];
  }
  const duckDbAtKick = rmsDb(bass, 0.12, 0.3) - rmsDb(ducked, 0.12, 0.3);
  const duckDbBetween = rmsDb(bass, 0.75, 0.95) - rmsDb(ducked, 0.75, 0.95);
  assert.ok(duckDbAtKick > 3.5, `bass ducked ${duckDbAtKick.toFixed(1)}dB on kick`);
  assert.ok(duckDbBetween < duckDbAtKick - 2, `recovery between kicks: ${duckDbBetween.toFixed(1)}dB`);
  // Amount automation scales depth: amount 0 = no ducking
  const noDuck = sc.sidechainCurve([kick], sr, { ...preset.settings, sourceStemId: 'drums' },
    { amountAt: () => 0 });
  assert.equal(noDuck.maxReductionDb, 0);
  // Vocal detector ignores pure low kick rumble more than low detector
  const vocalCurve = sc.sidechainCurve([kick], sr,
    { ...preset.settings, sourceStemId: 'x', detectorBand: 'vocal' });
  assert.ok(vocalCurve.maxReductionDb < curve.maxReductionDb,
    `vocal band GR ${vocalCurve.maxReductionDb.toFixed(1)} < low band ${curve.maxReductionDb.toFixed(1)}`);

  // Automation curves change rendered output measurably
  const env = {
    bypass: false,
    points: [
      { id: 'p1', timeSec: 0, value: 1, curve: 'smooth' as const },
      { id: 'p2', timeSec: 1, value: 0.1 },
      { id: 'p3', timeSec: 2, value: 1, curve: 'step' as const },
      { id: 'p4', timeSec: 3, value: 0.2 },
    ],
  };
  assert.equal(auto.sampleEnvelope(env, 0, 1), 1);
  assert.ok(Math.abs(auto.sampleEnvelope(env, 0.5, 1) - 0.55) < 0.02, 'smooth midpoint');
  assert.equal(auto.sampleEnvelope(env, 2.5, 1), 1, 'step holds');
  assert.equal(auto.sampleEnvelope(env, 3, 1), 0.2);
  const autoSignal = tone(220, 2, 0.5);
  const autoRendered = new Float32Array(autoSignal.length);
  for (let i = 0; i < autoSignal.length; i += 1) {
    autoRendered[i] = autoSignal[i] * auto.sampleEnvelope(env, i / sr, 1);
  }
  const autoDropDb = rmsDb(autoSignal, 0.85, 1.0) - rmsDb(autoRendered, 0.85, 1.0);
  assert.ok(autoDropDb > 12, `automation rendered drop ${autoDropDb.toFixed(1)}dB`);
  // Copy/paste range rebases and replaces
  const copied = auto.copyAutomationRange(env, 0, 1);
  const pasted = auto.pasteAutomationRange(env, 'gain', copied, 5);
  assert.ok(pasted.points.some((p) => Math.abs(p.timeSec - 5) < 1e-9 && p.value === 1));
  assert.ok(pasted.points.some((p) => Math.abs(p.timeSec - 6) < 1e-9 && p.value === 0.1));
  // Sidechain amount is a first-class automation param
  assert.ok(auto.AUTOMATION_PARAMS.includes('sidechainAmount'));

  // Chat: «سایدچین کیک روی بیس بزن» parses source=drums target=bass
  const chatCmd = parseStemChatCommand('سایدچین کیک روی بیس بزن');
  assert.equal(chatCmd.kind, 'sidechain');
  if (chatCmd.kind === 'sidechain') {
    assert.equal(chatCmd.instruments[0]?.trackClass, 'drums');
    assert.equal(chatCmd.instruments[1]?.trackClass, 'bass');
    assert.equal(chatCmd.presetId, 'kick-bass');
  }
  const vocalCmd = parseStemChatCommand('sidechain the vocal over the music');
  assert.equal(vocalCmd.kind, 'sidechain');

  // Live playback and export share the same sidechain/FX scheduling path
  const fs = await import('node:fs');
  const engineSrc = fs.readFileSync(new URL('../src/lib/audioEngine.ts', import.meta.url), 'utf8');
  const scheduleCalls = engineSrc.match(/scheduleSidechainAndFx\(stem, chain/g) || [];
  assert.equal(scheduleCalls.length, 2, 'sidechain scheduled in BOTH live and export paths');
  assert.ok(engineSrc.includes('scSourceIds'), 'export decodes sidechain sources pre-fader');
}

// --- Style DNA: instrumentation/rhythm/structure/production + makeup ---
{
  const dnaLib = await import('../src/lib/styleDna.ts');
  const sr2 = 22050;
  // Synthetic style sample: 120 BPM kick+bass+vocal-ish melody, stereo, 16 s.
  const secs = 16;
  const left = new Float32Array(sr2 * secs); const right = new Float32Array(sr2 * secs);
  const notes = [261.63, 329.63, 392, 523.25];
  for (let i = 0; i < left.length; i += 1) {
    const t = i / sr2;
    const beatPhase = (t * 2) % 1; // 120 BPM
    const kick = beatPhase < 0.09 ? Math.sin(2 * Math.PI * 55 * t) * Math.exp(-beatPhase * 40) * 0.9 : 0;
    const bass = Math.sin(2 * Math.PI * 110 * t) * 0.25;
    const note = notes[Math.floor(t / 2) % 4];
    const vocal = t % 4 < 3 ? Math.sin(2 * Math.PI * note * t) * 0.3 : 0;
    const hat = ((t * 4) % 1) < 0.03 ? (Math.random() - 0.5) * 0.15 : 0;
    left[i] = kick + bass + vocal + hat;
    right[i] = kick + bass * 0.9 + vocal * 0.7 - hat;
  }
  const sampleDna = dnaLib.analyzeSampleDna([left, right], sr2);
  assert.ok(Math.abs(sampleDna.bpm - 120) <= 6, `DNA bpm ${sampleDna.bpm}`);
  assert.ok(sampleDna.onsetPerBeat > 0.5, `onsets/beat ${sampleDna.onsetPerBeat}`);
  assert.ok(sampleDna.stereoWidth > 0.05, `width ${sampleDna.stereoWidth}`);
  assert.ok(sampleDna.sections.length >= 1, 'sections detected');
  assert.ok(Number.isFinite(sampleDna.lufs), 'lufs measured');
  const item = (file: string, instrument: string, tags: string) => ({
    file, caption: `${instrument} persian pop`, lyrics: 'امشب دلم هوای تو را دارد\nبرگرد که شهر بی تو خاموش است\n'.repeat(4),
    tags, language: 'fa', instrument, durationSec: secs, peak: 0.8, silenceRatio: 0.1,
    hash: file, dna: sampleDna,
  });
  const items = [item('a.wav', 'santur', 'persian pop santur drums bass vocals'),
    item('b.wav', 'tar', 'persian pop tar drums bass vocals')];
  const dna = dnaLib.aggregateStyleDna(items as any);
  assert.ok(dna, 'DNA aggregated');
  assert.ok(dna!.instrumentation.some((i) => i.name === 'santur' && i.presence >= 0.4), 'santur fingerprint');
  assert.ok(dna!.instrumentation.some((i) => i.name === 'drums'), 'drums fingerprint');
  assert.equal(dna!.structure.energyCurve.length, 8);
  assert.ok(dna!.confidence > 0, 'confidence');
  const guidance = dnaLib.dnaGuidancePrompt(dna!, 'Persian Rock');
  assert.ok(/BPM/.test(guidance) && /instrumentation/.test(guidance), guidance);
  // Makeup derived + rendered measurably different from dry.
  const makeup = dnaLib.makeupFromDna(dna!, 'Persian Rock');
  assert.ok(makeup.reverbSend > 0 && makeup.autotune.strength > 0.4 && makeup.sidechainAmount > 0);
  const dryTone = [new Float32Array(sr2 * 2), new Float32Array(sr2 * 2)];
  for (let i = 0; i < dryTone[0].length; i += 1) {
    const v = i > sr2 * 0.2 && i < sr2 * 0.7 ? Math.sin(2 * Math.PI * 440 * i / sr2) * 0.4 : 0;
    dryTone[0][i] = v; dryTone[1][i] = v;
  }
  const wet = dnaLib.renderStyleMakeupChannels(dryTone, sr2, makeup);
  const tailRms = (ch: Float32Array) => {
    let sum = 0; let n = 0;
    for (let i = Math.floor(sr2 * 1.2); i < ch.length; i += 1) { sum += ch[i] * ch[i]; n += 1; }
    return Math.sqrt(sum / n);
  };
  assert.ok(tailRms(dryTone[0]) < 1e-6, 'dry tail silent');
  assert.ok(tailRms(wet[0]) > 0.002, `makeup reverb/delay tail ${tailRms(wet[0])}`);
  const chain = dnaLib.makeupFxChain(makeup);
  assert.ok(chain.length >= 5 && chain.some((f) => f.type === 'compressor'), 'fx chain');
  // Language alignment: aligned Persian scores high, wrong script low.
  const good = dnaLib.lyricsAlignmentScore(items[0] as any);
  assert.ok(good.score >= 70, `fa alignment ${good.score} ${good.warnings}`);
  const bad = dnaLib.lyricsAlignmentScore({ ...items[0], lyrics: 'hello world this is english only lyrics here now' } as any);
  assert.ok(bad.score < good.score, 'script mismatch penalized');
  const uz = dnaLib.checkpointEvalPlan('Uzbek Pop', 'uz', dna);
  assert.ok(uz.lyrics.includes('yuragim') && uz.checklist.length >= 4 && uz.seed === 42);
  assert.ok(/oʻ/.test(dnaLib.languageGuidance('uz')), 'uzbek guidance');
  const balance = dnaLib.datasetBalance(items as any);
  assert.ok(balance.avgAlignment >= 70, `avg alignment ${balance.avgAlignment}`);
  console.log(`Style DNA: bpm=${sampleDna.bpm} onsets/beat=${sampleDna.onsetPerBeat} width=${sampleDna.stereoWidth} `
    + `lufs=${sampleDna.lufs} pumping=${sampleDna.sidechainPumping} makeupTail=${tailRms(wet[0]).toFixed(4)} faAlign=${good.score}`);
}

// ─── URL ingestion / replace mode / coverage / TinyASR ─────────────────────
{
  const ing = await import('../src/lib/ingestion.ts');
  const tasr = await import('../src/lib/tinyasr.ts');
  // URL parse + queue dedupe
  assert.equal(ing.parseSourceUrl('https://www.youtube.com/watch?v=abc123XYZ').videoId, 'abc123XYZ');
  assert.equal(ing.parseSourceUrl('https://youtu.be/abc123XYZ').kind, 'youtube');
  assert.ok(ing.parseSourceUrl('https://www.youtube.com/playlist?list=PLx').isPlaylist);
  assert.equal(ing.parseSourceUrl('not a url').ok, false);
  assert.equal(ing.parseSourceUrl('file:///etc/passwd').ok, false);
  const q = ing.enqueueUrls([], ['https://youtu.be/abc123XYZ', 'https://youtu.be/abc123XYZ', 'junk']);
  assert.equal(q.jobs.length, 1); assert.equal(q.rejected.length, 2);
  assert.equal(ing.ingestDiskCheck(600, 20).ok, true);
  assert.equal(ing.ingestDiskCheck(600, 8).ok, false);
  // Slicing synthetic long file: 5 min tone with quiet gaps each minute
  const sr3 = 8000; const long = new Float32Array(sr3 * 300);
  for (let i = 0; i < long.length; i += 1) {
    const t = i / sr3; const inGap = t % 60 > 58;
    long[i] = inGap ? 0 : Math.sin(2 * Math.PI * 220 * t) * 0.05; // quiet: normalize must lift
  }
  const slices = ing.planSlices(long, sr3);
  assert.ok(slices.length >= 4 && slices.length <= 7, `slices ${slices.length}`);
  assert.ok(slices.every((s) => s.endSec - s.startSec <= 121), 'max slice length');
  assert.ok(slices.slice(0, -1).every((s) => Math.abs((s.endSec % 60) - 59) < 3 || s.endSec % 60 > 57), 'cuts near quiet gaps');
  assert.ok(slices.every((s) => ing.sliceQuality(s).keep), 'tone slices kept');
  assert.equal(ing.sliceQuality({ startSec: 0, endSec: 60, rmsDb: -80, silenceRatio: 0.9 }).keep, false);
  // Normalize: quiet slice lifted toward -18 dB RMS, peak capped
  const gain = ing.normalizeGain(long.slice(0, sr3 * 30));
  const lifted = ing.applyGain([long.slice(0, sr3 * 30)], gain)[0];
  let peak = 0; let sum = 0;
  for (const v of lifted) { peak = Math.max(peak, Math.abs(v)); sum += v * v; }
  const rmsDb = 20 * Math.log10(Math.sqrt(sum / lifted.length));
  assert.ok(gain > 2, `gain ${gain}`); assert.ok(peak <= 0.9, `peak ${peak}`);
  assert.ok(Math.abs(rmsDb + 18) < 3, `rmsDb ${rmsDb}`);
  // Dedupe fingerprint: same contour at different loudness matches, other differs
  const fpA = ing.audioFingerprint(long.slice(0, sr3 * 60), sr3);
  const louder = ing.applyGain([long.slice(0, sr3 * 60)], 3)[0];
  assert.equal(ing.audioFingerprint(louder, sr3), fpA);
  const other = new Float32Array(sr3 * 60);
  for (let i = 0; i < other.length; i += 1) other[i] = i < sr3 * 30 ? 0.4 : 0.01;
  assert.notEqual(ing.audioFingerprint(other, sr3), fpA);
  // Subtitles → per-slice lyrics
  const vtt = 'WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nامشب دلم هوای تو را دارد\n\n00:01:05.000 --> 00:01:09.000\nبرگرد که شهر خاموش است\n';
  const cues = ing.parseSubtitles(vtt);
  assert.equal(cues.length, 2);
  assert.ok(ing.lyricsForSlice(cues, { startSec: 0, endSec: 60, rmsDb: -20, silenceRatio: 0 }).includes('امشب'));
  assert.ok(!ing.lyricsForSlice(cues, { startSec: 0, endSec: 60, rmsDb: -20, silenceRatio: 0 }).includes('برگرد'));
  // Replace default on identity switch; continue/blend explicit
  const sw = ing.decideTrainingMode({ profileType: 'language', previousLabel: 'Uzbek', newLabel: 'Persian', hasPreviousTraining: true });
  assert.equal(sw.mode, 'replace'); assert.ok(sw.archivePrevious && sw.freshFromBase && sw.datasetScope === 'new-only');
  const metal = ing.decideTrainingMode({ profileType: 'style', previousLabel: 'Persian pop', newLabel: 'Metal', hasPreviousTraining: true });
  assert.equal(metal.mode, 'replace');
  assert.equal(ing.decideTrainingMode({ profileType: 'style', previousLabel: 'Metal', newLabel: 'Metal', hasPreviousTraining: true }).mode, 'continue');
  assert.equal(ing.decideTrainingMode({ requested: 'blend', profileType: 'style', hasPreviousTraining: true }).datasetScope, 'weighted');
  assert.ok(Math.abs(ing.blendWeights(120, 60).newShare - 0.7) < 1e-9);
  // Coverage math
  const mkItem = (file: string, lyrics: string, tags: string) => ({
    file, caption: tags, lyrics, tags, language: 'fa', instrument: 'santur',
    durationSec: 1800, peak: 0.8, silenceRatio: 0.1, hash: file,
  });
  const covItems = [mkItem('a.wav', 'امشب دلم هوای تو را دارد برگرد شهر خاموش', 'santur drums chorus'),
    mkItem('b.wav', 'دل من بی تو خاموش است امشب برگرد', 'tar bass verse')] as any;
  const cov = ing.coverageReport(covItems, 'language', 'fa');
  assert.equal(cov.minutes, 60); assert.ok(cov.scriptCoverage > 0.2, `script ${cov.scriptCoverage}`);
  assert.ok(cov.instrumentation.santur >= 30); assert.ok(cov.gaps.length >= 1);
  const ordered = ing.curriculumOrder(covItems);
  assert.equal(ordered.length, 2);
  // Evaluation gate
  const ev = (score: number, seed = 42) => ({ checkpoint: 'c', seed, score, checklist: [], evaluatedAt: '' });
  assert.equal(ing.evaluationGate(null, ev(50)).promote, true);
  assert.equal(ing.evaluationGate(ev(70), ev(85)).promote, true);
  assert.equal(ing.evaluationGate(ev(85), ev(70)).promote, false);
  assert.equal(ing.evaluationGate(ev(85), ev(70), true).promote, true);
  assert.equal(ing.evaluationGate(ev(85), ev(95, 7)).promote, false);
  // TinyASR parse + alignment + fallback
  const tr = tasr.parseTranscriptOutput(JSON.stringify({ words: [
    { word: 'امشب', start: 0, end: 0.5, confidence: 0.9 },
    { word: 'دلم', start: 0.5, end: 1, confidence: 0.8 },
  ] }));
  assert.equal(tr.text, 'امشب دلم'); assert.ok(Math.abs(tr.confidence - 0.85) < 1e-9);
  assert.equal(tr.confidenceIsEstimate, false);
  const plain = tasr.parseTranscriptOutput('امشب دلم هوای تو را دارد');
  assert.ok(plain.confidence > 0.5 && plain.confidenceIsEstimate);
  assert.ok(tasr.transcriptAlignmentScore(tr, 'امشب دلم هوای تو').score >= 50);
  assert.ok(tasr.transcriptAlignmentScore(tr, '').note.includes('becomes'));
  assert.equal(tasr.transcriptSourceFor({ lyrics: 'متن' } as any, true), 'subtitles');
  assert.equal(tasr.transcriptSourceFor({ lyrics: '' } as any, true), 'tinyasr');
  assert.equal(tasr.transcriptSourceFor({ lyrics: '' } as any, false), 'manual');
  assert.ok(tasr.TINYASR_FA.licenseNote.includes('GPL-3.0'));
  // Word/phoneme frequency
  const freq = tasr.frequencyCoverage(covItems, 'fa');
  assert.ok(freq.totalWords >= 12 && freq.distinctWords >= 8, `${freq.totalWords}/${freq.distinctWords}`);
  assert.ok(freq.wordEntropy > 2, `entropy ${freq.wordEntropy}`);
  assert.ok(freq.phonemeShares.m > 0, 'phoneme m present');
  assert.ok(freq.guidance.length >= 1);
  console.log(`Ingestion: slices=${slices.length} gain=${gain.toFixed(2)} rmsDb=${rmsDb.toFixed(1)} scriptCov=${cov.scriptCoverage.toFixed(2)} freqWords=${freq.totalWords} entropy=${freq.wordEntropy}`);
}

// ─── Ferdowsi engine + Shahnameh epic tools ────────────────────────────────
{
  const ferd = await import('../src/lib/ferdowsi.ts');
  const epic = await import('../src/lib/ferdowsiEpic.ts');
  // Known Shahnameh opening couplet: motaqareb, 11 syllables, masnavi rhyme.
  const couplet = ['به نام خداوند جان و خرد', 'کزین برتر اندیشه برنگذرد'];
  const c1 = epic.checkEpicLine(couplet[0]);
  const c2 = epic.checkEpicLine(couplet[1]);
  assert.ok(c1.fits && c1.syllables <= 11 && c1.syllableMax >= 11, `line1 ${c1.syllables}-${c1.syllableMax}`);
  assert.ok(c2.fits, `line2 ${c2.syllables}-${c2.syllableMax}`);
  const pairs = epic.checkMasnavi(couplet);
  assert.equal(pairs.length, 1);
  assert.ok(pairs[0].rhymes, `rhyme keys ${pairs[0].keyA}/${pairs[0].keyB}`);
  const sing = epic.epicSingability(couplet);
  assert.ok(sing.score >= 70, `singability ${sing.score}`);
  // Second known couplet rhymes on -an.
  const couplet2 = ['توانا بود هر که دانا بود', 'ز دانش دل پیر برنا بود'];
  assert.ok(epic.checkMasnavi(couplet2)[0].rhymes, 'بود/بود rhyme');
  // Diction + same-syllable rewrite
  const diction = epic.epicDictionSuggestions('قهرمان با شمشیر به جنگ دشمن رفت');
  assert.ok(diction.some((d) => d.word === 'قهرمان'));
  const rewrites = epic.epicRewriteSuggestions('دل من پر از غم است');
  assert.ok(Array.isArray(rewrites));
  assert.ok(epic.HEROIC_TEMPLATES.length === 3);
  // Engine caps/lock/prompt/clean
  const m2 = ferd.FERDOWSI_MODELS[0];
  assert.equal(m2.id, '2b-q4');
  assert.equal(ferd.ferdowsiPreflight(m2, { vramGb: 10, musicRunning: false, posterRunning: false, trainingRunning: false }).ok, true);
  assert.equal(ferd.ferdowsiPreflight(m2, { vramGb: 10, musicRunning: true, posterRunning: false, trainingRunning: false }).ok, false);
  assert.equal(ferd.ferdowsiPreflight(ferd.FERDOWSI_MODELS[2], { vramGb: 4, musicRunning: false, posterRunning: false, trainingRunning: false }).ok, false);
  assert.ok(ferd.ferdowsiPrompt('repair-meter-rhyme', { lyrics: 'متن', syllablesPerLine: 11 }).includes('۱۱'));
  assert.equal(ferd.cleanFerdowsiOutput('<think>x</think>\n```\nترانه\n```'), 'ترانه');
  console.log(`Ferdowsi epic: syllables=${c1.syllables}/${c2.syllables} rhyme=${pairs[0].keyA} singability=${sing.score}`);
}

// ─── Auto-detect + guided Training flow (build #22 feedback) ──────────────
{
  const ad = await import('../src/lib/autoDetect.ts');
  const tf = await import('../src/lib/trainingFlow.ts');
  // Regression: failed first probe must keep retrying automatically.
  assert.equal(ad.shouldRetryDetect(false, 1), true);
  assert.equal(ad.shouldRetryDetect(true, 1), false);
  assert.ok(ad.autoDetectDelayMs(1) > 0 && ad.autoDetectDelayMs(99) <= 15000);
  assert.equal(ad.detectPhase(false, null), 'detecting');
  assert.equal(ad.detectPhase(true, true), 'ready');
  assert.ok(ad.detectStatusLine('detecting', 3).includes('no action needed'));
  const base = { hasProfile: false, samples: 0, minutes: 0, readinessPercent: 0, connected: false, isTraining: false, trained: false, hasEval: false, selectedForGeneration: false };
  assert.equal(tf.deriveTrainingFlow(base).current.id, 1);
  assert.equal(tf.deriveTrainingFlow({ ...base, hasProfile: true, profileName: 'Persian' }).current.id, 2);
  assert.equal(tf.deriveTrainingFlow({ ...base, hasProfile: true, samples: 10, minutes: 5, readinessPercent: 20 }).current.id, 3);
  const blocked = tf.deriveTrainingFlow({ ...base, hasProfile: true, samples: 10, minutes: 30, readinessPercent: 80 });
  assert.equal(blocked.current.id, 4); assert.equal(blocked.current.state, 'blocked');
  assert.ok(blocked.current.nextAction.includes('automatic'));
  assert.equal(tf.deriveTrainingFlow({ ...base, hasProfile: true, samples: 10, minutes: 30, readinessPercent: 80, connected: true }).current.id, 4);
  assert.equal(tf.deriveTrainingFlow({ ...base, hasProfile: true, samples: 10, minutes: 30, readinessPercent: 80, connected: true, trained: true }).current.id, 5);
  assert.equal(tf.deriveTrainingFlow({ ...base, hasProfile: true, samples: 10, minutes: 30, readinessPercent: 80, connected: true, trained: true, hasEval: true }).current.id, 6);
  console.log('Auto-detect retry + Training flow steps 1-6 OK');
}

// ─── Build #23 feedback: waveform/state/poster/nav regressions ──────────
{
  const fs = await import('node:fs');
  const rust = fs.readFileSync('src-tauri/src/lib.rs', 'utf8');
  // Waveform root cause: blocking reqwest inside async command panics.
  assert.ok(rust.includes('spawn_blocking(move || ace_fetch_binary_inner'));
  assert.ok(rust.includes('spawn_blocking(move || ace_request_multipart_inner'));
  assert.ok(!rust.includes('#[tauri::command]\nfn ace_fetch_binary_inner'));
  // State memory: atomic write + .bak fallback load.
  assert.ok(rust.includes('json.bak') && rust.includes('json.tmp') && rust.includes('fs::rename'));
  const app = fs.readFileSync('src/App.tsx', 'utf8');
  assert.ok(app.includes('parsed.route') && app.includes('studioDockTab,') && app.includes('autoPoster,'));
  assert.ok(app.includes('lastFetchDiagnostic'));
  const poster = fs.readFileSync('src/components/PosterPanel.tsx', 'utf8');
  assert.ok(poster.includes('Make poster now') && poster.includes('posterStatus'));
  const rvc = fs.readFileSync('src/components/RvcPanel.tsx', 'utf8');
  assert.ok(rvc.includes('Voice training, step by step'));
  // Peaks persist with track through migration (backend state irrelevant).
  const tm = await import('../src/lib/trackMigration.ts');
  const kept = tm.sanitizeSavedTracks([{ id: 't1', title: 'Untitled Track V2', source: 'api', audioUrl: 'http://127.0.0.1:8001/v1/audio?path=x.wav', waveform: [0.1, 0.9, 0.4], waveformReal: true, stems: [] } as never]);
  assert.deepEqual(kept[0].waveform, [0.1, 0.9, 0.4]);
  console.log('Build23 regressions: waveform spawn_blocking, atomic state+bak, route persist, poster/rvc visible OK');
}
{
  const fs = await import('node:fs');
  const stems = fs.readFileSync('src/components/StemsStudioView.tsx','utf8');
  assert.ok(stems.includes('Main track') && stems.includes('Decoding main-track waveform'));
  const app = fs.readFileSync('src/App.tsx','utf8');
  assert.ok(app.includes('not a general chatbot')); // migration filter present
  const ace = await import('../src/lib/aceApi.ts');
  const d = ace.vocalDecision({ lyrics: 'سلام دنیا', instrumental: true, language: 'Persian' });
  assert.equal(d.instrumental, false); assert.ok(d.status.includes('Vocal ON'));
  assert.equal(ace.vocalDecision({ lyrics: '', instrumental: true, language: 'Persian' }).instrumental, true);
  const sc = await import('../src/lib/stemChat.ts');
  const parsed = JSON.stringify(sc.parseStemChatCommand ? sc.parseStemChatCommand('make strings') : sc);
  assert.ok(/strings/i.test(parsed), parsed.slice(0,200));
  console.log('Main lane + canned-chat migration + vocal-on + make-strings parse OK');
}
{
  const fs = await import('node:fs');
  const rust = fs.readFileSync('src-tauri/src/lib.rs','utf8');
  assert.ok(rust.includes('load_saved_checkpoints_dir') && rust.includes('has_weights'));
  const app = fs.readFileSync('src/App.tsx','utf8');
  assert.ok(app.includes('downloaded_models') && app.includes('onDisk.has(m.id)'));
  console.log('Inventory from disk across reinstall OK');
}

// ─── Engine auto-start + context-aware activation ─────────────────────
{
  const es = await import('../src/lib/engineAutoStart.ts');
  const act = await import('../src/lib/activation.ts');
  const base = {
    desktop: true, venvHealth: 'healthy' as const, depsInstalled: true,
    downloadedModelIds: ['acestep-v15-turbo', 'acestep-5Hz-lm-0.6B', 'acestep-v15-base'],
    ditModelId: 'acestep-v15-turbo', lmModelId: 'acestep-5Hz-lm-0.6B',
    serviceRunning: false, serviceState: 'stopped', servicePid: null,
    healthReachable: false, modelsInitialized: null, llmInitialized: null,
    vramGb: 10, ditVramMinGb: 6, lmAllowed: true,
  };
  // Prepared install: starts itself, loads model, no manual step.
  assert.equal(es.decideAutoStart(base).kind, 'start_then_load');
  assert.equal(es.decideAutoStart({ ...base, serviceRunning: true, healthReachable: true }).kind, 'load_only');
  assert.equal(es.decideAutoStart({ ...base, serviceRunning: true, healthReachable: true, modelsInitialized: true, llmInitialized: true }).kind, 'ready');
  assert.equal(es.decideAutoStart({ ...base, servicePid: 42, serviceState: 'error' }).kind, 'restart_then_load');
  // Missing pieces: one Prepare step, never auto download/install.
  assert.equal(es.decideAutoStart({ ...base, venvHealth: 'missing' }).kind, 'needs_prepare');
  assert.equal(es.decideAutoStart({ ...base, depsInstalled: false }).kind, 'needs_prepare');
  const missingModel = es.decideAutoStart({ ...base, downloadedModelIds: [] });
  assert.equal(missingModel.kind, 'needs_prepare');
  assert.ok(missingModel.kind === 'needs_prepare' && /never downloaded automatically/.test(missingModel.reason));
  // Caps: XL on 10 GB and LM above tier never auto-load.
  assert.equal(es.decideAutoStart({ ...base, ditVramMinGb: 12 }).kind, 'needs_prepare');
  assert.equal(es.decideAutoStart({ ...base, lmAllowed: false }).kind, 'needs_prepare');
  assert.equal(es.decideAutoStart({ ...base, vramGb: 0 }).kind, 'needs_prepare');
  // Foreign port: named, not killed.
  const foreign = es.decideAutoStart({ ...base, foreignPortOwner: { pid: 7, processName: 'other.exe', port: 8001 } });
  assert.equal(foreign.kind, 'blocked');

  // Launch sequence end-to-end with injected I/O: checking → starting →
  // waiting → loading → ready, exact commands, no download/install kinds.
  const commands: string[] = [];
  const phases: string[] = [];
  let healthCalls = 0;
  const final = await es.runEngineAutoStart({
    probe: async () => ({
      desktop: true, venvHealth: 'healthy', depsInstalled: true,
      downloadedModelIds: base.downloadedModelIds,
      ditModelId: base.ditModelId, lmModelId: base.lmModelId,
      vramGb: 10, ditVramMinGb: 6, lmAllowed: true,
    }),
    serviceStatus: async () => ({ running: false, state: 'stopped', pid: null }),
    health: async () => {
      healthCalls++;
      // unreachable at first, reachable after start, initialized after init
      if (commands.includes('init_model')) return { reachable: true, modelsInitialized: true, llmInitialized: true };
      if (commands.includes('start_service')) return { reachable: true, modelsInitialized: false, llmInitialized: false };
      return { reachable: false, modelsInitialized: null, llmInitialized: null };
    },
    runCommand: async (a) => { commands.push(a.kind); return { ok: true, message: 'ok' }; },
    sleep: async () => undefined,
    onStatus: (st) => phases.push(st.phase),
    healthPollMs: 0,
  });
  assert.equal(final.phase, 'ready');
  assert.deepEqual(commands, ['start_service', 'init_model']);
  assert.ok(phases.includes('starting_engine') && phases.includes('loading_model') && phases[phases.length - 1] === 'ready', phases.join(','));
  assert.ok(healthCalls >= 3);

  // Retry/backoff: first start fails, second succeeds.
  let starts = 0;
  const retried = await es.runEngineAutoStart({
    probe: async () => ({
      desktop: true, venvHealth: 'healthy', depsInstalled: true,
      downloadedModelIds: base.downloadedModelIds,
      ditModelId: base.ditModelId, lmModelId: null,
      vramGb: 10, ditVramMinGb: 6, lmAllowed: true,
    }),
    serviceStatus: async () => ({ running: false, state: 'stopped', pid: null }),
    health: async () => starts > 1
      ? { reachable: true, modelsInitialized: true, llmInitialized: null }
      : { reachable: false, modelsInitialized: null, llmInitialized: null },
    runCommand: async (a) => {
      if (a.kind === 'start_service') { starts++; if (starts === 1) return { ok: false, message: 'boom' }; }
      return { ok: true, message: 'ok' };
    },
    sleep: async () => undefined,
    onStatus: () => undefined,
    healthPollMs: 0,
  });
  assert.equal(retried.phase, 'ready');
  assert.equal(starts, 2);

  // Needs-prepare launch runs zero commands.
  const noCmds: string[] = [];
  const prep = await es.runEngineAutoStart({
    probe: async () => ({
      desktop: true, venvHealth: 'missing', depsInstalled: false,
      downloadedModelIds: [], ditModelId: base.ditModelId, lmModelId: null,
      vramGb: 10, ditVramMinGb: 6, lmAllowed: true,
    }),
    serviceStatus: async () => null,
    health: async () => ({ reachable: false, modelsInitialized: null, llmInitialized: null }),
    runCommand: async (a) => { noCmds.push(a.kind); return { ok: true, message: 'ok' }; },
    sleep: async () => undefined,
    onStatus: () => undefined,
  });
  assert.equal(prep.phase, 'needs_prepare');
  assert.deepEqual(noCmds, []);

  // Context-aware activation plans.
  const inp = {
    selectedModelId: 'acestep-v15-turbo', selectedModelSupportsStems: false,
    baseModelId: 'acestep-v15-base', baseDownloaded: true, selectedDownloaded: true,
    engineReady: false, musicJobRunning: false, posterModelDownloaded: true,
    ferdowsiDownloaded: true, rvcReady: true, currentOwner: 'none' as const,
  };
  assert.equal(act.planActivation({ ...inp, context: 'create' }).actions[0].kind, 'ensure_engine');
  const stemPlan = act.planActivation({ ...inp, context: 'stems_task', stemTask: 'extract' });
  assert.deepEqual(stemPlan.actions.map((a) => a.kind), ['switch_model', 'ensure_engine']);
  assert.equal(act.planActivation({ ...inp, context: 'stems_task', stemTask: 'extract', baseDownloaded: false }).needsPrepare, true);
  assert.equal(act.planActivation({ ...inp, context: 'stems_task', stemTask: 'repaint' }).actions[0].kind, 'ensure_engine');
  assert.equal(act.planActivation({ ...inp, context: 'training' }).ownerAfter, 'training');
  const posterPlan = act.planActivation({ ...inp, context: 'poster' });
  assert.equal(posterPlan.actions[0].kind, 'run_poster_ai');
  assert.equal(posterPlan.ownerAfter, 'none'); // VRAM freed after
  assert.equal(act.planActivation({ ...inp, context: 'poster', musicJobRunning: true }).actions[0].kind, 'wait');
  assert.equal(act.planActivation({ ...inp, context: 'poster', posterModelDownloaded: false }).actions[0].kind, 'run_poster_template');
  assert.deepEqual(act.planActivation({ ...inp, context: 'my_voice' }).actions.map((a) => a.kind), ['suspend_music', 'start_rvc']);
  assert.equal(act.planActivation({ ...inp, context: 'lyrics_ferdowsi' }).actions[0].kind, 'run_ferdowsi');
  assert.equal(act.contextForRoute('lyrics'), 'idle'); // Ferdowsi only when used
  assert.equal(act.contextForRoute('training'), 'training');
  assert.equal(act.canTakeVram('music', 'poster'), false);
  assert.equal(act.canTakeVram('music', 'training'), true);
  assert.equal(act.canTakeVram('poster', 'none'), true);

  // Wiring: launch effect + banner + generate/stem activation present.
  const fs = await import('node:fs');
  const app = fs.readFileSync('src/App.tsx', 'utf8');
  assert.ok(app.includes('runEngineAutoStart') && app.includes('ensureEngine(genModel)') && app.includes('ensureEngine(stemModel)'));
  assert.ok(app.includes('engineStatus.message') && app.includes('Prepare') && app.includes('Retry'));
  assert.ok(!app.includes('Start it from Setup'));
  console.log('Engine auto-start launch sequence + context activation OK');
}

// ─── Flat-line waveform: quiet normalize, zero-peak invalidation, Rust path ──
{
  const wf = await import('../src/lib/waveform.ts');
  const tm = await import('../src/lib/trackMigration.ts');
  const fs = await import('node:fs');
  // Loud, quiet, very quiet synthetic masters all render full-scale.
  for (const amp of [0.9, 0.004, 0.0001]) {
    const data = new Float32Array(44100);
    for (let i = 0; i < data.length; i++) data[i] = amp * Math.sin(i * 0.1);
    const peaks = wf.peaksFromChannelData([data], 512);
    assert.ok(Math.max(...peaks) > 0.9, `amp ${amp} must not flat-line`);
    assert.ok(wf.hasUsablePeaks(peaks));
  }
  // True silence stays zero and unusable (error upstream, never stored).
  const silent = wf.peaksFromChannelData([new Float32Array(4410)], 64);
  assert.ok(silent.every((p) => p === 0) && !wf.hasUsablePeaks(silent));
  assert.ok(!wf.hasUsablePeaks(new Array(512).fill(0)));
  // Stored all-zero "real" peaks are invalidated on load -> re-decode.
  const kept = tm.sanitizeSavedTracks([{ id: 't9', title: 'Flat', source: 'api', audioUrl: 'http://127.0.0.1:8001/v1/audio?path=x.wav', waveform: new Array(512).fill(0), waveformReal: true, stems: [] } as never]);
  assert.deepEqual(kept[0].waveform, []);
  assert.equal(kept[0].waveformReal, false);
  // Wiring: Rust peaks first, usable-peak gate, visible diagnostic.
  const app = fs.readFileSync('src/App.tsx', 'utf8');
  const rust = fs.readFileSync('src-tauri/src/lib.rs', 'utf8');
  const create = fs.readFileSync('src/components/CreateView.tsx', 'utf8');
  assert.ok(app.includes('rustWaveformPeaks') && app.includes('hasUsablePeaks(track.waveform)'));
  assert.ok(rust.includes('fn wav_peaks') && rust.includes('waveform_peaks,'));
  assert.ok(create.includes('waveformDiag') && create.includes('hasUsablePeaks(p.activeTrack.waveform)'));
  console.log('Flat-line waveform: quiet normalize + zero invalidation + Rust peaks OK');
}
