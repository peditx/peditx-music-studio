/**
 * Training Profiles: teach the existing ACE-Step base model your language,
 * style, instrument or voice style as a named LoRA profile.
 * Real path: dataset scan/save -> preprocess tensors -> engine LoRA trainer
 * (/v1/training/start, resume_from checkpoint) -> export adapter ->
 * recall by name via multi-adapter /v1/lora/load + trigger phrase.
 * Everything lives in install/profiles/<slug>. No fake training.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { pickFolder, profileFs, readLocalAudio } from '../lib/tauriBridge';
import { encodeWav } from '../lib/wavEncode';
import {
  audioFingerprint, checklistScore, coverageReport, curriculumOrder, decideTrainingMode,
  enqueueUrls, evaluationGate, ingestDiskCheck, lyricsForSlice, normalizeGain, applyGain,
  nuanceTagsFor, parseSourceUrl, parseSubtitles, planSlices, sliceQuality,
  type IngestJob, type TrainingMode,
} from '../lib/ingestion';
import {
  TINYASR_FA, frequencyCoverage, parseTranscriptOutput, transcriptAlignmentScore, transcriptSourceFor,
} from '../lib/tinyasr';
import { datasetApi, trainingApi } from '../lib/trainingApi';
import {
  LANGUAGE_CODES, PROFILE_TYPES, TRAINING_PRESETS, datasetReadiness, itemQuality, presetForMinutes,
  profileSlug, styleSummary, trainingEta, trainingPlan,
  triggerPhrase, type ProfileDatasetItem, type ProfileType, type SelectedProfile,
  type TrainingProfile,
} from '../lib/profiles';
import type { ApiConnectionConfig } from '../types/studio';
import { capsForHardware, capsSummaryLine, preflightJob } from '../lib/caps';
import { deriveTrainingFlow } from '../lib/trainingFlow';
import {
  aggregateStyleDna, analyzeSampleDna, checkpointEvalPlan, datasetBalance,
  dnaGuidancePrompt, dnaSummaryLine, languageGuidance, lyricsAlignmentScore,
  makeupFromDna, type StyleMakeupPreset,
} from '../lib/styleDna';

import { Sidebar as KaryaSidebar } from './karya/Sidebar';
import { TopBar as KaryaTopBar } from './karya/TopBar';
import { OverviewView as KaryaOverview } from './karya/OverviewView';
import { SourcesView as KaryaSources } from './karya/SourcesView';
import { RecordingStudioView as KaryaRecording } from './karya/RecordingStudioView';
import { DatasetView as KaryaDataset } from './karya/DatasetView';
import { TrainingView as KaryaTraining } from './karya/TrainingView';
import { ExportSettingsView as KaryaExport } from './karya/ExportSettingsView';
import { AudioDockBar as KaryaDock } from './karya/AudioDockBar';
import { NewProjectModal as KaryaNewProject } from './karya/NewProjectModal';

interface Props {
  apiConfig: ApiConnectionConfig;
  vramGb: number;
  gpuBusy: boolean; // music or poster running
  onTrainingRunningChange: (running: boolean) => void;
  selected: SelectedProfile[];
  onSelectedChange: (s: SelectedProfile[]) => void;
  onNotify: (msg: string) => void;
}

type ProfileRow = TrainingProfile & { dir?: string; datasetDir?: string; tensorsDir?: string; checkpointsDir?: string };

const inputCls = 'w-full bg-[#0F0F11] border border-white/[0.1] rounded-md px-3 py-2 text-xs text-[#ECECEF] focus:border-white/30 focus:outline-none';
const btnCls = 'px-3 py-2 rounded-md bg-white/[0.07] hover:bg-white/[0.12] text-xs text-white disabled:opacity-40';

async function analyzeFile(file: File): Promise<Omit<ProfileDatasetItem, 'caption' | 'lyrics' | 'tags' | 'language' | 'instrument'>> {
  const bytes = await file.arrayBuffer();
  let hash = 0;
  const view = new Uint8Array(bytes);
  for (let i = 0; i < view.length; i += 4096) hash = (hash * 31 + view[i]) >>> 0;
  let durationSec = 0; let peak = 0; let silenceRatio = 0;
  let dna: ProfileDatasetItem['dna'];
  try {
    const ctx = new OfflineAudioContext(2, 44100, 44100);
    const buf = await ctx.decodeAudioData(bytes.slice(0));
    durationSec = buf.duration;
    const ch = buf.getChannelData(0);
    try {
      const chans = [buf.getChannelData(0), ...(buf.numberOfChannels > 1 ? [buf.getChannelData(1)] : [])];
      dna = analyzeSampleDna(chans, buf.sampleRate);
    } catch { /* DNA stays unset; labels still train */ }
    let silent = 0;
    for (let i = 0; i < ch.length; i += 16) {
      const a = Math.abs(ch[i]);
      if (a > peak) peak = a;
      if (a < 0.001) silent++;
    }
    silenceRatio = silent / Math.max(1, Math.ceil(ch.length / 16));
  } catch { /* quality stays unknown; engine scan is the real gate */ }
  return { file: file.name, durationSec, peak, silenceRatio, hash: `${file.size}-${hash}`, dna, bpm: dna?.bpm };
}

function toBase64(bytes: ArrayBuffer): string {
  const arr = new Uint8Array(bytes);
  let out = '';
  for (let i = 0; i < arr.length; i += 32768) out += String.fromCharCode(...arr.subarray(i, i + 32768));
  return btoa(out);
}

export const ProfilesView: React.FC<Props> = ({ apiConfig, vramGb, gpuBusy, onTrainingRunningChange, selected, onSelectedChange, onNotify }) => {
  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  const [activeId, setActiveId] = useState<string>('');
  const [name, setName] = useState('');
  const [type, setType] = useState<ProfileType>('instrument');
  const [busy, setBusy] = useState<string | null>(null);
  const [trainStatus, setTrainStatus] = useState<Record<string, any> | null>(null);
  const [trainStartedAt, setTrainStartedAt] = useState<number>(0);
  const [recording, setRecording] = useState(false);
  const [presetId, setPresetId] = useState<string>('');
  const recorderRef = useRef<MediaRecorder | null>(null);
  const pollRef = useRef<number | null>(null);
  const [urlText, setUrlText] = useState('');
  const [urlTool, setUrlTool] = useState<{ available: boolean; message?: string; version?: string } | null>(null);
  const [identity, setIdentity] = useState('');
  const [modeChoice, setModeChoice] = useState<string>('');
  const [evalChecks, setEvalChecks] = useState<Record<string, boolean>>({});
  const ingestCancelRef = useRef(false);
  const [tinyasr, setTinyasr] = useState<any>(null);
  const [karyaView, setKaryaView] = useState<'overview'|'sources'|'record'|'dataset'|'training'|'export'>('overview');
  const [karyaTrack, setKaryaTrack] = useState<'music'|'voice'>('music');

  const active = profiles.find((p) => p.id === activeId) || profiles[0];
  const connected = apiConfig.status === 'connected';

  const refresh = useCallback(async () => {
    try {
      const res = await profileFs('list', {});
      const list: ProfileRow[] = res.profiles || [];
      setProfiles(list);
      if (list.length && !list.some((p) => p.id === activeId)) setActiveId(list[0].id);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not list profiles.');
    }
  }, [activeId, onNotify]);

  useEffect(() => { void refresh(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const saveMeta = useCallback(async (p: ProfileRow) => {
    const { dir, datasetDir, tensorsDir, checkpointsDir, ...meta } = p;
    void dir; void datasetDir; void tensorsDir; void checkpointsDir;
    await profileFs('save', { id: p.id, meta });
    await refresh();
  }, [refresh]);

  const create = async () => {
    if (!name.trim()) { onNotify('Give the profile a name first — you will call it by this name.'); return; }
    const id = profileSlug(name);
    if (profiles.some((p) => p.id === id)) { onNotify('A profile with that name already exists.'); return; }
    const meta: TrainingProfile = {
      id, name: name.trim(), type, trigger: triggerPhrase(name, type), description: '',
      baseModel: 'acestep-v15-base', createdAt: new Date().toISOString(), items: [],
      trained: false, adapterPath: '', checkpoints: [],
    };
    await profileFs('save', { id, meta });
    setName('');
    await refresh();
    setActiveId(id);
    onNotify(`Profile "${meta.name}" created. Add samples, label them, then train.`);
  };

  const addFiles = async (files: FileList | null) => {
    if (!active || !files?.length) return;
    setBusy('import');
    try {
      const payload = [];
      const items: ProfileDatasetItem[] = [];
      for (const file of Array.from(files)) {
        const stats = await analyzeFile(file);
        payload.push({ filename: file.name, data_base64: toBase64(await file.arrayBuffer()) });
        items.push({
          ...stats, caption: '', lyrics: active.type === 'instrument' || active.type === 'style' ? '[Instrumental]' : '',
          tags: '', language: active.type === 'language' ? 'fa' : 'unknown',
          instrument: active.type === 'instrument' ? active.name : '',
        });
      }
      const res = await profileFs('add_files', { id: active.id, files: payload });
      const saved: string[] = res.saved || [];
      const merged = [...active.items, ...items.map((it, i) => ({ ...it, file: saved[i] || it.file }))];
      await saveMeta({ ...active, items: merged });
      onNotify(`${saved.length} sample(s) copied into the profile dataset. Label each one below.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Import failed.');
    } finally { setBusy(null); }
  };

  const addFolder = async () => {
    if (!active) return;
    const folder = await pickFolder();
    if (!folder) return;
    setBusy('import');
    try {
      const res = await profileFs('add_folder', { id: active.id, path: folder });
      const saved: string[] = res.saved || [];
      const items = saved.map((file) => ({
        file, caption: '', lyrics: '[Instrumental]', tags: '', language: 'unknown',
        instrument: active.type === 'instrument' ? active.name : '',
        durationSec: 0, peak: 0, silenceRatio: 0, hash: '',
      }));
      await saveMeta({ ...active, items: [...active.items, ...items] });
      onNotify(`${saved.length} audio file(s) copied from the folder. Duration/quality is checked by the engine scan at training time.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Folder import failed.');
    } finally { setBusy(null); }
  };

  const toggleRecord = async () => {
    if (recording) { recorderRef.current?.stop(); return; }
    if (!active) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => chunks.push(e.data);
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        setRecording(false);
        const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
        const file = new File([blob], `take-${Date.now()}.webm`, { type: blob.type });
        await addFiles([file] as unknown as FileList);
      };
      recorderRef.current = rec;
      rec.start();
      setRecording(true);
    } catch {
      onNotify('Microphone unavailable. Check Windows mic permission for the app.');
    }
  };

  const updateItem = (idx: number, patch: Partial<ProfileDatasetItem>) => {
    if (!active) return;
    const items = active.items.map((it, i) => (i === idx ? { ...it, ...patch } : it));
    setProfiles((prev) => prev.map((p) => (p.id === active.id ? { ...p, items } : p)));
  };

  const pollTraining = useCallback((profile: ProfileRow) => {
    if (pollRef.current) window.clearInterval(pollRef.current);
    pollRef.current = window.setInterval(async () => {
      try {
        const s = await trainingApi.status(apiConfig);
        setTrainStatus(s);
        if (!s.is_training) {
          if (pollRef.current) window.clearInterval(pollRef.current);
          onTrainingRunningChange(false);
          setBusy(null);
          if (s.error) { onNotify(`Training failed: ${s.error}`); return; }
          // Export the finished adapter into the profile folder.
          try {
            await trainingApi.exportLora(apiConfig, `${profile.dir}/adapter`, profile.checkpointsDir || '');
            await saveMeta({ ...profile, lastTrainedAt: new Date().toISOString() });
            onNotify(`Profile "${profile.name}" trained and exported. Call it by name in Create, Studio or chat.`);
          } catch (err) {
            onNotify(`Training finished but adapter export failed: ${err instanceof Error ? err.message : err}. Checkpoints are kept in the profile folder.`);
          }
          await refresh();
        }
      } catch { /* engine busy */ }
    }, 3000);
  }, [apiConfig, onNotify, onTrainingRunningChange, refresh, saveMeta]);

  const train = async (resume: boolean) => {
    if (!active) return;
    if (!connected) { onNotify('Engine is activating by itself — watch the status banner, then press Train again.'); return; }
    if (gpuBusy) { onNotify('Music/poster is using the GPU. Training starts only when the GPU is free.'); return; }
    const readiness = datasetReadiness(active.type, active.items);
    if (readiness.level === 'empty') { onNotify(readiness.message); return; }
    const basePlan = trainingPlan(vramGb, active.type, readiness.minutes);
    const preset = TRAINING_PRESETS.find((x) => x.id === presetId) || presetForMinutes(readiness.minutes);
    const wantedRank = basePlan.rank + preset.rankBoost;
    const pre = preflightJob('training', { trainingRank: wantedRank, datasetGb: readiness.minutes * 0.02 }, { vramGb });
    if (!pre.ok) { onNotify(`${pre.blockedReason} ${pre.alternative ?? ''}`); return; }
    if (pre.applied.length) onNotify(`Card caps applied: ${pre.applied.join(', ')}.`);
    const cappedRank = pre.effective.trainingRank;
    const plan = { ...basePlan, epochs: preset.epochs, rank: cappedRank, alpha: cappedRank * 2, batch: Math.min(basePlan.batch, pre.caps.trainingBatch) };
    setBusy('train');
    onTrainingRunningChange(true);
    setTrainStartedAt(Date.now());
    try {
      await saveMeta(active);
      onNotify('Scanning dataset in the engine…');
      await datasetApi.scan(apiConfig, active.datasetDir || '');
      const samplesRes = await datasetApi.samples(apiConfig, 0, 500);
      const samples: any[] = Array.isArray(samplesRes) ? samplesRes : samplesRes?.samples || [];
      for (let i = 0; i < samples.length; i++) {
        const item = active.items.find((it) => samples[i]?.audio_path?.endsWith(it.file) || samples[i]?.filename === it.file);
        if (!item) continue;
        await datasetApi.updateSample(apiConfig, i, {
          caption: item.caption || `${active.name} ${active.type}`,
          genre: item.tags, lyrics: item.lyrics || '[Instrumental]',
          language: item.language || 'unknown',
          is_instrumental: active.type === 'instrument' || active.type === 'style',
        });
      }
      await datasetApi.save(apiConfig, {
        save_path: `${active.dir}/dataset.json`, dataset_name: active.id,
        custom_tag: active.trigger, tag_position: 'prepend',
        all_instrumental: active.type === 'instrument' || active.type === 'style', genre_ratio: 30,
      });
      onNotify('Preprocessing samples into training tensors…');
      const pre = await datasetApi.preprocessAsync(apiConfig, { output_dir: active.tensorsDir || '', skip_existing: active.trainingMode === 'continue' });
      const taskId = pre?.task_id || pre?.id;
      for (let i = 0; i < 600; i++) {
        const s = await datasetApi.preprocessStatus(apiConfig, taskId);
        if (s?.status === 'completed' || s?.done || s?.progress >= 100) break;
        if (s?.status === 'failed' || s?.error) throw new Error(`Preprocess failed: ${s.error || s.status}`);
        await new Promise((r) => setTimeout(r, 3000));
      }
      const latestCheckpoint = resume && active.checkpoints.length ? active.checkpoints[active.checkpoints.length - 1] : undefined;
      await trainingApi.startLora(apiConfig, {
        tensor_dir: active.tensorsDir || '', lora_rank: plan.rank, lora_alpha: plan.alpha,
        lora_dropout: 0.1, learning_rate: plan.learningRate, train_epochs: plan.epochs,
        train_batch_size: plan.batch, gradient_accumulation: plan.gradAccum,
        save_every_n_epochs: plan.saveEvery, training_shift: 3.0, training_seed: 42,
        lora_output_dir: active.checkpointsDir || '', use_fp8: plan.useFp8,
        gradient_checkpointing: plan.gradientCheckpointing,
        ...(latestCheckpoint ? { resume_from: latestCheckpoint } : {}),
      } as any);
      onNotify(`Training "${active.name}" started (${plan.note}) Music/poster jobs are locked until it finishes or you cancel.`);
      pollTraining(active);
    } catch (err) {
      onTrainingRunningChange(false);
      setBusy(null);
      onNotify(err instanceof Error ? err.message : 'Training failed to start.');
    }
  };

  const cancelTraining = async () => {
    try { await trainingApi.stop(apiConfig); } catch { /* already stopped */ }
    onNotify('Stopping training — checkpoints so far are kept, GPU is freed when the trainer exits.');
  };


  const checkUrlTool = async () => {
    try { setUrlTool(await profileFs('url_status', { id: active?.id || '' })); }
    catch (err) { setUrlTool({ available: false, message: err instanceof Error ? err.message : 'Check failed.' }); }
  };

  /** Replace: archive previous dataset/adapter as a version, start empty.
   *  The new language/style is learned entirely from new data. */
  const archiveAndReset = async (profile: ProfileRow, newIdentity: string): Promise<ProfileRow> => {
    const versions = profile.versions || [];
    const nextVersion = versions.length + 1;
    const minutes = profile.items.reduce((sum, i) => sum + i.durationSec, 0) / 60;
    await profileFs('archive_version', { id: profile.id, version: nextVersion });
    const reset: ProfileRow = {
      ...profile, items: [], styleDna: undefined, makeup: undefined, trained: false,
      adapterPath: '', checkpoints: [], identityLabel: newIdentity || profile.identityLabel,
      trainingMode: 'replace',
      versions: [...versions, {
        version: nextVersion, archivedAt: new Date().toISOString(), mode: 'replace' as TrainingMode,
        label: profile.identityLabel || profile.name, minutes, samples: profile.items.length,
        evalScore: profile.evals?.[profile.evals.length - 1]?.score,
      }],
    };
    await saveMeta(reset);
    return reset;
  };

  const processIngestQueue = async () => {
    if (!active) return;
    ingestCancelRef.current = false;
    let profile = active;
    const newIdentity = identity.trim() || profile.identityLabel || '';
    const decision = decideTrainingMode({
      requested: (modeChoice || undefined) as TrainingMode | undefined,
      profileType: profile.type, previousLabel: profile.identityLabel,
      newLabel: newIdentity, hasPreviousTraining: profile.trained || profile.items.length > 0,
    });
    onNotify(decision.explanation);
    if (decision.mode === 'replace' && decision.archivePrevious && profile.items.length) {
      try { profile = await archiveAndReset(profile, newIdentity); }
      catch (err) { onNotify(err instanceof Error ? err.message : 'Archive failed.'); return; }
    } else if (newIdentity && newIdentity !== profile.identityLabel) {
      profile = { ...profile, identityLabel: newIdentity, trainingMode: decision.mode };
      await saveMeta(profile);
    }
    const queued = (profile.ingestJobs || []).filter((j) => j.status === 'queued' || j.status === 'failed');
    if (!queued.length) { onNotify('Queue is empty — paste URLs first.'); return; }
    const disk = ingestDiskCheck(queued.length * 4, null);
    onNotify(disk.message);
    setBusy('ingest');
    let items = [...profile.items];
    let jobs: IngestJob[] = [...(profile.ingestJobs || [])];
    const fingerprints = new Set(items.map((i) => i.fingerprint).filter(Boolean));
    for (const job of queued) {
      if (ingestCancelRef.current) {
        jobs = jobs.map((j) => j.id === job.id ? { ...j, status: 'cancelled' as const } : j);
        break;
      }
      jobs = jobs.map((j) => j.id === job.id ? { ...j, status: 'downloading' as const, startedAt: new Date().toISOString() } : j);
      await saveMeta({ ...profile, items, ingestJobs: jobs });
      try {
        const lang = profile.type === 'language' ? (items.find((i) => i.language)?.language || 'fa') : 'fa';
        const res = await profileFs('url_fetch', {
          id: profile.id, url: job.url, jobId: job.id,
          language: lang, playlist: parseSourceUrl(job.url).isPlaylist,
        });
        const cues = parseSubtitles(res.subtitles || '');
        let added = 0; let addedMin = 0;
        for (const audio of res.audio || []) {
          const local = await readLocalAudio(audio.path);
          if (!local) continue;
          const ctx = new OfflineAudioContext(2, 44100, 44100);
          const buf = await ctx.decodeAudioData(local.bytes.slice(0));
          const chans = [buf.getChannelData(0), ...(buf.numberOfChannels > 1 ? [buf.getChannelData(1)] : [])];
          const slices = planSlices(chans[0], buf.sampleRate);
          const payload: { filename: string; data_base64: string }[] = [];
          const newItems: ProfileDatasetItem[] = [];
          slices.forEach((slice, si) => {
            if (!sliceQuality(slice).keep) return;
            const from = Math.floor(slice.startSec * buf.sampleRate);
            const to = Math.floor(slice.endSec * buf.sampleRate);
            const cut = chans.map((c) => c.slice(from, to));
            const fp = audioFingerprint(cut[0], buf.sampleRate);
            if (fingerprints.has(fp)) return; // same song again — dedupe
            fingerprints.add(fp);
            const gain = normalizeGain(cut[0]);
            const wav = encodeWav(applyGain(cut, gain), buf.sampleRate, 16);
            const filename = `${profile.id}-${job.id.slice(-6)}-${si + 1}.wav`;
            payload.push({ filename, data_base64: toBase64(wav.buffer as ArrayBuffer) });
            let dna: ProfileDatasetItem['dna'];
            try { dna = analyzeSampleDna(cut, buf.sampleRate); } catch { /* labels still train */ }
            const lyrics = lyricsForSlice(cues, slice);
            newItems.push({
              file: filename, caption: `${res.title || newIdentity || profile.name} ${profile.type}`,
              lyrics: lyrics || (profile.type === 'language' || profile.type === 'voice' ? '' : '[Instrumental]'),
              tags: [newIdentity, profile.type].filter(Boolean).join(' '),
              language: profile.type === 'language' ? lang : 'unknown',
              instrument: profile.type === 'instrument' ? profile.name : '',
              durationSec: slice.endSec - slice.startSec, bpm: dna?.bpm,
              peak: 0.89, silenceRatio: slice.silenceRatio,
              hash: fp, fingerprint: fp, sourceUrl: job.url, startSec: slice.startSec, dna,
            });
          });
          if (payload.length) {
            const savedRes = await profileFs('add_files', { id: profile.id, files: payload });
            const saved: string[] = savedRes.saved || [];
            items = [...items, ...newItems.map((it, i) => ({ ...it, file: saved[i] || it.file }))];
            added += newItems.length;
            addedMin += newItems.reduce((sum, i) => sum + i.durationSec, 0) / 60;
          }
        }
        jobs = jobs.map((j) => j.id === job.id ? {
          ...j, status: 'done' as const, title: res.title || j.title,
          slicesAdded: added, minutesAdded: addedMin, finishedAt: new Date().toISOString(), error: undefined,
        } : j);
        onNotify(`"${res.title || job.url}": ${added} slice(s), ${addedMin.toFixed(1)} min added${cues.length ? `, lyrics aligned from subtitles (${cues.length} cues)` : ', no subtitles found — add lyrics per slice or auto-label'}.`);
      } catch (err) {
        jobs = jobs.map((j) => j.id === job.id ? {
          ...j, status: 'failed' as const, error: err instanceof Error ? err.message : 'Download failed.',
        } : j);
        onNotify(`Failed: ${job.url} — ${err instanceof Error ? err.message : err}. It stays in the queue for resume.`);
      }
      await saveMeta({ ...profile, items, ingestJobs: jobs });
    }
    setBusy(null);
    await refresh();
  };

  const toggleSelected = (p: ProfileRow) => {
    if (selected.some((s) => s.id === p.id)) {
      onSelectedChange(selected.filter((s) => s.id !== p.id));
    } else if (p.trained && p.adapterPath) {
      const caps = capsForHardware({ vramGb });
      if (selected.length >= caps.maxProfiles) {
        onNotify(`This card runs at most ${caps.maxProfiles} profile(s) at once. Turn one off first — more would risk out-of-memory.`);
        return;
      }
      onSelectedChange([...selected, { id: p.id, name: p.name, trigger: p.trigger, adapterPath: p.adapterPath, strength: Math.min(0.8, caps.maxTotalStrength - selected.reduce((s, x) => s + x.strength, 0)), guidance: p.styleDna ? dnaGuidancePrompt(p.styleDna, p.name) : undefined }]);
    } else {
      onNotify(`"${p.name}" is not trained yet — train it first, then it can be called by name.`);
    }
  };

  const readiness = active ? datasetReadiness(active.type, active.items) : null;
  const plan = active && readiness ? trainingPlan(vramGb, active.type, readiness.minutes) : null;
  const elapsed = trainStartedAt ? Math.round((Date.now() - trainStartedAt) / 1000) : 0;
  const eta = trainStatus ? trainingEta(trainStatus.current_step || 0, (trainStatus.config?.epochs || plan?.epochs || 0) * Math.max(1, active?.items.length || 1), elapsed) : null;


  // ---- Karya design shell: real profiles mapped to Karya projects ----
  const [searchQuery, setSearchQuery] = useState('');
  const [playingSample, setPlayingSample] = useState<any>(null);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [pendingSource, setPendingSource] = useState<any>(null);
  const [lossHistory, setLossHistory] = useState<any[]>([]);
  useEffect(() => {
    if (trainStatus?.is_training && typeof trainStatus.current_loss === 'number') {
      setLossHistory((h) => {
        const epoch = trainStatus.current_epoch || h.length + 1;
        if (h[h.length - 1]?.epoch === epoch) return h;
        return [...h, { epoch, trainLoss: trainStatus.current_loss, valLoss: trainStatus.current_loss, accuracy: active?.evals?.[active.evals.length - 1]?.score ?? 0, learningRate: plan?.learningRate ?? 0 }].slice(-120);
      });
    }
  }, [trainStatus]); // eslint-disable-line react-hooks/exhaustive-deps
  const trackOf = (p: ProfileRow) => (p.type === 'voice' || p.type === 'language' ? 'spoken' as const : 'music' as const);
  const toProject = (p: ProfileRow): any => {
    const r = datasetReadiness(p.type, p.items);
    const pl = trainingPlan(vramGb, p.type, r.minutes);
    const isActiveProfile = active?.id === p.id;
    const running = isActiveProfile && Boolean(trainStatus?.is_training);
    const progressPct = running && trainStatus?.current_epoch
      ? Math.min(99, Math.round((trainStatus.current_epoch / Math.max(1, trainStatus.config?.epochs || pl.epochs)) * 100))
      : p.trained ? 100 : Math.round(r.percent / 2);
    return {
      id: p.id, track: trackOf(p), name: p.name,
      description: p.description || `${PROFILE_TYPES.find((t) => t.id === p.type)?.hint ?? ''} Trigger: "${p.trigger}".`,
      targetLabel: p.identityLabel || PROFILE_TYPES.find((t) => t.id === p.type)?.label || p.type,
      createdAt: p.createdAt, updatedAt: p.lastTrainedAt || p.createdAt,
      sources: (p.ingestJobs || []).map((j) => ({
        id: j.id, url: j.url, title: j.title || j.url, platform: j.url.includes('youtu') ? 'youtube' : 'direct_audio',
        status: j.status === 'done' ? 'verified' : j.status === 'failed' ? 'error' : j.status === 'downloading' ? 'processing' : 'queued',
        clipStart: '0:00', clipEnd: '', durationSec: Math.round((j.minutesAdded || 0) * 60),
        targetLabel: p.identityLabel || p.name, notes: j.error || `${j.slicesAdded} slice(s) added`, addedAt: j.startedAt || p.createdAt,
      })),
      samples: p.items.map((it, idx) => {
        const q = itemQuality(it, p.items);
        const labeled = Boolean(it.lyrics && it.lyrics !== '[Instrumental]') || Boolean(it.caption);
        return {
          id: it.file, title: it.caption || it.file,
          origin: it.sourceUrl ? 'video_extracted' : 'uploaded',
          durationSec: it.durationSec, sampleRate: 44100, channels: 2, fileSizeBytes: 0,
          trimStartSec: 0, trimEndSec: it.durationSec,
          split: idx % 10 === 8 ? 'val' : idx % 10 === 9 ? 'test' : 'train',
          quality: q.ok ? 4 : 2, status: q.ok && labeled ? 'verified' : 'review',
          tags: it.tags ? it.tags.split(/\s+/) : [], createdAt: p.createdAt,
          audioBlobKey: p.datasetDir ? `${p.datasetDir}/${it.file}` : undefined,
          sourceUrl: it.sourceUrl, waveformPeaks: [],
          spokenMeta: { transcript: it.lyrics === '[Instrumental]' ? '' : it.lyrics, formalEquivalent: '', dialect: it.language, speaker: p.name, register: 'conversational', emotion: 'neutral', languageCode: it.language },
          musicMeta: { genre: it.tags || p.type, subgenre: '', bpm: Math.round(it.bpm || it.dna?.bpm || 0), musicalKey: it.keyScale || '', mood: '', energy: 50, instruments: it.instrument ? [it.instrument] : [], arrangementNotes: it.caption, vocalPresence: 'mixed' },
        };
      }),
      spokenParams: { baseModel: p.baseModel, learningRate: pl.learningRate, batchSize: pl.batch, epochs: pl.epochs, trainRatio: 80, valRatio: 10, testRatio: 10, noiseAugmentation: 0, prosodyWeight: 1, colloquialFocus: 50, languageTarget: p.identityLabel || 'fa' },
      musicParams: { baseModel: p.baseModel, learningRate: pl.learningRate, batchSize: pl.batch, epochs: pl.epochs, trainRatio: 80, valRatio: 10, testRatio: 10, segmentWindowSec: 60, stemIsolationWeight: 1, spectralBalance: 50, tempoConditioning: true, keyConditioning: true },
      training: {
        status: running ? 'running' : p.trained ? 'completed' : 'idle',
        progressPct, currentEpoch: running ? (trainStatus?.current_epoch || 0) : p.trained ? pl.epochs : 0,
        totalEpochs: pl.epochs, elapsedSec: isActiveProfile ? elapsed : 0,
        etaSec: isActiveProfile && eta ? eta : 0,
        stage: running ? 'training' : p.trained ? 'export' : p.items.length ? 'preprocessing' : 'collection',
        trainLoss: isActiveProfile && typeof trainStatus?.current_loss === 'number' ? trainStatus.current_loss : 0,
        valLoss: isActiveProfile && typeof trainStatus?.current_loss === 'number' ? trainStatus.current_loss : 0,
        accuracy: p.evals?.[p.evals.length - 1]?.score ?? 0,
        bestAccuracy: Math.max(0, ...(p.evals || []).map((e) => e.score)),
        speedMultiplier: 1, lastUpdatedAt: p.lastTrainedAt || p.createdAt,
        history: isActiveProfile ? lossHistory : [],
        checkpoints: p.checkpoints.map((cp, i) => ({ id: cp, label: `checkpoint ${i + 1}`, epoch: i + 1, progressPct: 100, trainLoss: 0, valLoss: 0, accuracy: p.evals?.[i]?.score ?? 0, createdAt: p.lastTrainedAt || p.createdAt, isActive: i === p.checkpoints.length - 1, note: cp })),
        logMessages: [],
      },
    };
  };
  const karyaProjects = profiles.map(toProject);
  const activeProject = karyaProjects.find((x) => x.id === active?.id) || karyaProjects[0];
  const activeTrack = active ? trackOf(active) : karyaTrack === 'voice' ? 'spoken' as const : 'music' as const;
  const avg = (t: string) => { const l = karyaProjects.filter((x) => x.track === t); return l.length ? Math.round(l.reduce((a, x) => a + x.training.progressPct, 0) / l.length) : 0; };
  const createFromModal = async (payload: { track: string; name: string; description: string; targetLabel: string }) => {
    const id = profileSlug(payload.name);
    if (profiles.some((x) => x.id === id)) { onNotify('A profile with that name already exists.'); return; }
    const t: ProfileType = payload.track === 'spoken' ? 'language' : 'style';
    await profileFs('save', { id, meta: { id, name: payload.name, type: t, trigger: triggerPhrase(payload.name, t), description: payload.description, baseModel: 'acestep-v15-base', createdAt: new Date().toISOString(), items: [], trained: false, adapterPath: '', checkpoints: [], identityLabel: payload.targetLabel } });
    await refresh(); setActiveId(id); setKaryaView('overview');
    onNotify(`Profile "${payload.name}" created. Add sources or record, then train.`);
  };
  const saveSample = async (sample: any) => {
    if (!active) { onNotify('Create a profile first.'); return; }
    if (sample.blob) {
      const ext = sample.blob.type.includes('webm') ? 'webm' : sample.blob.type.includes('wav') ? 'wav' : 'audio';
      const file = new File([sample.blob], `${profileSlug(sample.title) || 'take'}-${Date.now()}.${ext}`, { type: sample.blob.type });
      await addFiles([file] as unknown as FileList);
      onNotify(`"${sample.title}" saved into the ${active.name} dataset. Label it in Dataset Library.`);
    } else onNotify('No audio attached to that sample yet — record or upload first.');
  };
  const updateSample = async (sample: any) => {
    if (!active) return;
    const idx = active.items.findIndex((i) => i.file === sample.id);
    if (idx < 0) { await saveSample(sample); return; }
    const items2 = active.items.map((it, i) => i === idx ? { ...it,
      caption: sample.title, tags: (sample.tags || []).join(' '),
      lyrics: sample.spokenMeta?.transcript || it.lyrics,
      language: sample.spokenMeta?.languageCode || it.language,
      instrument: sample.musicMeta?.instruments?.[0] || it.instrument,
      bpm: sample.musicMeta?.bpm || it.bpm, keyScale: sample.musicMeta?.musicalKey || it.keyScale } : it);
    await saveMeta({ ...active, items: items2 });
  };
  const deleteSample = async (id: string) => {
    if (!active) return;
    await profileFs('remove_file', { id: active.id, filename: id }).catch(() => undefined);
    await saveMeta({ ...active, items: active.items.filter((i) => i.file !== id) });
  };
  const addSources = async (links: any[]) => {
    if (!active) return;
    const { jobs: next, rejected } = enqueueUrls(active.ingestJobs || [], links.map((l) => l.url));
    rejected.forEach((r) => onNotify(r));
    if (next.length !== (active.ingestJobs || []).length) {
      await saveMeta({ ...active, ingestJobs: next });
      onNotify(`${next.length - (active.ingestJobs || []).length} source(s) queued. Process them below — hours can keep being added.`);
    }
  };
  const toggleTraining = () => {
    if (!active) { setNewProjectOpen(true); return; }
    if (trainStatus?.is_training) void cancelTraining();
    else void train(active.checkpoints.length > 0 && active.trained);
  };

  return (
    <div className="karya-training flex items-stretch h-full min-h-0 text-[#F1F2F4]">
      <KaryaSidebar activeTrack={activeTrack} activeView={karyaView} language="en"
        projects={karyaProjects} activeProjectId={active?.id || ''}
        spokenAvgProgress={avg('spoken')} musicAvgProgress={avg('music')}
        onSelectTrack={(t) => { setKaryaTrack(t === 'spoken' ? 'voice' : 'music'); const first = profiles.find((x) => trackOf(x) === t); if (first) setActiveId(first.id); }}
        onSelectView={setKaryaView}
        onSelectProject={(id) => setActiveId(id)}
        onOpenNewProject={() => setNewProjectOpen(true)}
        onToggleLanguage={() => onNotify(`${capsSummaryLine({ vramGb })} · ${connected ? 'Engine connected' : 'Engine activating by itself…'}`)} />
      <div className="flex-1 min-w-0 flex flex-col min-h-0 overflow-y-auto">
        {activeProject && (
          <KaryaTopBar activeTrack={activeTrack} activeView={karyaView} project={activeProject} language="en"
            searchQuery={searchQuery} onSearchChange={setSearchQuery} onToggleTraining={toggleTraining} />
        )}
        <main className={`flex-1 w-full max-w-[1440px] mx-auto px-6 lg:px-8 py-7 ${playingSample ? 'pb-24' : 'pb-12'}`}>
          {!activeProject && (
            <section className="relative rounded-xl border border-white/[0.08] overflow-hidden min-h-[236px] flex items-stretch bg-[#0D0D0F]">
              <div aria-hidden="true" className="absolute inset-0 opacity-60" style={{ background: 'radial-gradient(ellipse 70% 90% at 85% 20%, rgba(244,244,245,0.20), transparent 60%), repeating-linear-gradient(90deg, rgba(255,255,255,0.05) 0 2px, transparent 2px 26px), linear-gradient(135deg,#141417,#08080A)' }} />
              <div className="absolute inset-0 bg-gradient-to-r from-[#08080A] via-[#08080A]/90 to-[#08080A]/35" />
              <div className="relative z-10 w-full p-7 lg:p-8 space-y-3">
                <div className="text-[12.5px] text-[#A1A8B6]">Training Studio · {capsSummaryLine({ vramGb })}</div>
                <h1 className="font-display text-[clamp(1.65rem,2.6vw,2.35rem)] font-semibold tracking-tight leading-[1.15]">Teach the model your language, style or voice</h1>
                <p className="text-[14.5px] text-[#A9B0BE] leading-relaxed max-w-[60ch]">Create a named profile, add hours of sources or recordings, train once on your own card, then call it by name in Create, Studio or chat.</p>
                <button type="button" onClick={() => setNewProjectOpen(true)} className="px-4 py-2 rounded-lg text-[13px] font-medium bg-[#F4F4F5] text-[#050506]">New Project</button>
              </div>
            </section>
          )}
          {activeProject && karyaView === 'overview' && (
            <KaryaOverview project={activeProject} allProjects={karyaProjects} language="en"
              onNavigate={setKaryaView}
              onSwitchTrack={(t) => { const first = profiles.find((x) => trackOf(x) === t); if (first) setActiveId(first.id); }}
              onPlaySample={setPlayingSample} />
          )}
          {activeProject && karyaView === 'sources' && (<>
            <KaryaSources project={activeProject} language="en" searchQuery={searchQuery}
              onAddSources={(links) => void addSources(links)}
              onUpdateSourceStatus={() => onNotify('Source status comes from the real ingestion queue below.')}
              onDeleteSource={(id) => { if (active) void saveMeta({ ...active, ingestJobs: (active.ingestJobs || []).filter((j) => j.id !== id) }); }}
              onConvertToSample={() => { void processIngestQueue(); }}
              onSendToStudio={(src) => { setPendingSource(src); setKaryaView('record'); }} />
            {active && readiness && plan && (() => {
            const lang = active.items.find((i) => i.language && i.language !== 'unknown')?.language
              || (active.type === 'language' ? 'fa' : 'en');
            const coverage = coverageReport(active.items, active.type, lang);
            const decision = decideTrainingMode({
              requested: (modeChoice || undefined) as TrainingMode | undefined,
              profileType: active.type, previousLabel: active.identityLabel,
              newLabel: identity.trim() || active.identityLabel,
              hasPreviousTraining: active.trained || active.items.length > 0,
            });
            const jobs = active.ingestJobs || [];
            const evalPlan2 = checkpointEvalPlan(active.name, lang, active.styleDna || null);
            const checklist = evalPlan2.checklist.map((label) => ({ label, pass: !!evalChecks[label] }));
            const candidate = {
              checkpoint: active.checkpoints[active.checkpoints.length - 1] || 'adapter',
              seed: evalPlan2.seed, score: checklistScore(checklist), checklist,
              evaluatedAt: new Date().toISOString(),
            };
            const previousEval = active.evals?.[active.evals.length - 1] || null;
            const gate = evaluationGate(previousEval, candidate);
            return (
              <div className="rounded-xl border border-white/[0.08] bg-[#0D0D0F] p-6 space-y-2 mt-6">{karyaView==='sources' && (<>
                <h4 className="text-xs font-semibold text-white">Add hours from YouTube / video URLs</h4>
                <p className="text-[11px] text-[#94949D]">
                  Paste links to your own or rights-cleared content — one per line, playlists included.
                  Audio + subtitles are downloaded inside the install folder, auto-sliced at quiet points,
                  loudness-normalized, deduplicated, and lyrics aligned per slice from subtitles.
                  Hours can keep being added; the queue survives restarts and failed items resume.
                </p>
                <div className="flex flex-wrap gap-2 items-end">
                  <label className="space-y-1">
                    <span className="text-[11px] text-[#94949D]">This profile is (language / style identity)</span>
                    <input className={inputCls} value={identity} placeholder={active.identityLabel || 'Persian / Metal / Uzbek…'}
                      onChange={(e) => setIdentity(e.target.value)} />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-[#94949D]">Training mode</span>
                    <select className={inputCls} value={modeChoice} onChange={(e) => setModeChoice(e.target.value)}>
                      <option value="">Auto (switch = Replace)</option>
                      <option value="replace">Replace — previous set aside, learn new entirely</option>
                      <option value="continue">Continue — keep adding hours</option>
                      <option value="blend">Blend — old + new weighted</option>
                    </select>
                  </label>
                </div>
                <p className="text-[11px] text-amber-300">{decision.explanation}</p>
                <textarea className={inputCls} rows={3} value={urlText} onChange={(e) => setUrlText(e.target.value)}
                  placeholder={'https://www.youtube.com/watch?v=…\nhttps://www.youtube.com/playlist?list=…'} />
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={btnCls} onClick={async () => {
                    const { jobs: next, rejected } = enqueueUrls(jobs, urlText.split('\n'));
                    rejected.forEach((r) => onNotify(r));
                    if (next.length !== jobs.length) {
                      await saveMeta({ ...active, ingestJobs: next });
                      setUrlText('');
                      onNotify(`${next.length - jobs.length} URL(s) queued.`);
                    }
                  }}>Queue URLs</button>
                  <button type="button" className={btnCls} onClick={() => void checkUrlTool()}>Check downloader</button>
                  {urlTool && !urlTool.available && (
                    <button type="button" className={btnCls} disabled={busy === 'urlinstall'} onClick={async () => {
                      setBusy('urlinstall');
                      try {
                        const r = await profileFs('url_install', { id: active.id });
                        onNotify(r.message || 'Installed.');
                        await checkUrlTool();
                      } catch (err) { onNotify(err instanceof Error ? err.message : 'Install failed.'); }
                      setBusy(null);
                    }}>{busy === 'urlinstall' ? 'Installing inside install folder…' : 'Install yt-dlp (inside install folder)'}</button>
                  )}
                  <button type="button" className={btnCls} disabled={busy === 'ingest'}
                    onClick={() => void processIngestQueue()}>
                    {busy === 'ingest' ? 'Downloading + slicing…' : 'Process queue (download, slice, align)'}
                  </button>
                  {busy === 'ingest' && (
                    <button type="button" className={btnCls} onClick={() => { ingestCancelRef.current = true; }}>
                      Cancel — I changed my mind
                    </button>
                  )}
                </div>
                {urlTool && <p className="text-[11px] text-[#94949D]">{urlTool.available ? `Downloader ready (yt-dlp ${urlTool.version || ''}).` : urlTool.message}</p>}
                {jobs.map((j) => (
                  <p key={j.id} className="text-[11px] text-[#94949D]">
                    {j.status} · {j.title || j.url}
                    {j.status === 'done' ? ` · +${j.slicesAdded} slices, ${j.minutesAdded.toFixed(1)} min` : ''}
                    {j.error ? ` · ${j.error}` : ''}
                  </p>
                ))}
                <h4 className="text-xs font-semibold text-white pt-1">Nuance coverage — what to add next</h4>
                <p className="text-[11px] text-[#94949D]">
                  {coverage.samples} slices · {coverage.minutes.toFixed(1)} min · script coverage {Math.round(coverage.scriptCoverage * 100)}%
                  {' · '}instruments {Object.entries(coverage.instrumentation).map(([k, v]) => `${k} ${v.toFixed(0)}m`).join(', ') || '—'}
                  {' · '}rhythm {Object.entries(coverage.rhythmBuckets).map(([k, v]) => `${k} ${v.toFixed(0)}m`).join(', ') || '—'}
                  {' · '}sections {Object.entries(coverage.sections).map(([k, v]) => `${k} ${v.toFixed(0)}m`).join(', ') || '—'}
                  {' · '}vocal {Object.entries(coverage.vocalTechniques).map(([k, v]) => `${k} ${v.toFixed(0)}m`).join(', ') || '—'}
                </p>
                {coverage.gaps.map((g) => <p key={g} className="text-[11px] text-amber-300">{g}</p>)}
                <p className="text-[11px] text-[#71717A]">
                  Curriculum order (clean → complex) is applied at training scan; first slices: {
                    curriculumOrder(active.items).slice(0, 3).map((i) => `${i.file} [${nuanceTagsFor(i).section}/${nuanceTagsFor(i).rhythm}/${nuanceTagsFor(i).vocalTechnique}]`).join(' · ') || '—'}
                </p>
                {!!active.versions?.length && (
                  <div className="space-y-1">
                    <h4 className="text-xs font-semibold text-white">Archived versions (set aside, rollback anytime)</h4>
                    {active.versions.map((v) => (
                      <p key={v.version} className="text-[11px] text-[#94949D]">
                        v{v.version} · {v.label} · {v.minutes.toFixed(1)} min · {v.samples} samples
                        {v.evalScore != null ? ` · eval ${v.evalScore}/100` : ''}
                        {' '}<button type="button" className="underline text-white" onClick={async () => {
                          try {
                            await profileFs('rollback_version', { id: active.id, version: v.version });
                            await refresh();
                            onNotify(`Rolled back to v${v.version} (${v.label}). Current data was swapped into that version slot.`);
                          } catch (err) { onNotify(err instanceof Error ? err.message : 'Rollback failed.'); }
                        }}>Rollback</button>
                      </p>
                    ))}
                  </div>
                )}

                <h4 className="text-xs font-semibold text-white pt-1">TinyASR Persian transcription (optional, CPU offline)</h4>
                <p className="text-[11px] text-[#94949D]">
                  Telegram TinyASR Persian pack (~{TINYASR_FA.approxMb} MB) transcribes slices without subtitles,
                  with per-slice confidence and lyrics-alignment scoring. Fallback: subtitles → TinyASR → manual.
                  {` ${TINYASR_FA.licenseNote}`}
                </p>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={btnCls} onClick={async () => {
                    try { setTinyasr(await profileFs('tinyasr_status', { id: active.id })); }
                    catch (err) { onNotify(err instanceof Error ? err.message : 'Status failed.'); }
                  }}>Check TinyASR</button>
                  {tinyasr && !tinyasr.modelReady && (
                    <button type="button" className={btnCls} disabled={busy === 'tinyasr-dl'} onClick={async () => {
                      setBusy('tinyasr-dl');
                      try {
                        const r = await profileFs('tinyasr_download', { id: active.id });
                        onNotify(r.message || 'Downloaded.');
                        setTinyasr(await profileFs('tinyasr_status', { id: active.id }));
                      } catch (err) { onNotify(err instanceof Error ? err.message : 'Download failed.'); }
                      setBusy(null);
                    }}>{busy === 'tinyasr-dl' ? 'Downloading into checkpoints…' : 'Download TinyASR Persian (~38 MB, into checkpoints)'}</button>
                  )}
                  <button type="button" className={btnCls} disabled={busy === 'tinyasr'} onClick={async () => {
                    setBusy('tinyasr');
                    let items = [...active.items];
                    let done = 0;
                    for (let i = 0; i < items.length; i += 1) {
                      if (transcriptSourceFor(items[i], true) !== 'tinyasr') continue;
                      try {
                        const res = await profileFs('tinyasr_transcribe', { id: active.id, filename: items[i].file });
                        const transcript = parseTranscriptOutput(res.output || '');
                        const alignment = transcriptAlignmentScore(transcript, items[i].lyrics);
                        items[i] = {
                          ...items[i],
                          transcript: transcript.text,
                          transcriptConfidence: transcript.confidence,
                          transcriptSource: 'tinyasr',
                          lyrics: items[i].lyrics && items[i].lyrics !== '[Instrumental]' ? items[i].lyrics : transcript.text,
                        };
                        done += 1;
                        onNotify(`${items[i].file}: confidence ${Math.round(transcript.confidence * 100)}%${transcript.confidenceIsEstimate ? ' (estimate)' : ''}, alignment ${alignment.score}/100 — ${alignment.note}`);
                      } catch (err) {
                        onNotify(err instanceof Error ? err.message : 'Transcription failed.');
                        break;
                      }
                    }
                    await saveMeta({ ...active, items });
                    setBusy(null);
                    if (done) onNotify(`${done} slice(s) transcribed offline on CPU.`);
                    else onNotify('No slices needed TinyASR (subtitles/manual already cover them), or the runner is missing.');
                  }}>{busy === 'tinyasr' ? 'Transcribing on CPU…' : 'Transcribe slices without lyrics'}</button>
                </div>
                {tinyasr && <p className="text-[11px] text-[#94949D]">{tinyasr.message}</p>}
                {active.items.filter((i) => i.transcript).slice(0, 5).map((i) => (
                  <p key={i.file} className="text-[11px] text-[#94949D]">
                    {i.file} · {Math.round((i.transcriptConfidence || 0) * 100)}% · {i.transcript}
                  </p>
                ))}
                {(() => {
                  const freq = frequencyCoverage(active.items, lang);
                  return (
                    <>
                      <h4 className="text-xs font-semibold text-white pt-1">Word / sound frequency — nuance probability</h4>
                      <p className="text-[11px] text-[#94949D]">
                        {freq.totalWords} lyric words · {freq.distinctWords} distinct · entropy {freq.wordEntropy} bits
                        {freq.topWords.length ? ` · top: ${freq.topWords.slice(0, 6).map((w) => `${w.word} ${Math.round(w.share * 100)}%`).join(', ')}` : ''}
                      </p>
                      {!!Object.keys(freq.phonemeShares).length && (
                        <p className="text-[11px] text-[#94949D]">
                          Sounds: {Object.entries(freq.phonemeShares).sort((a, b) => b[1] - a[1])
                            .map(([ph, share]) => `${ph} ${(share * 100).toFixed(1)}%`).join(' · ')}
                        </p>
                      )}
                      {freq.guidance.map((g) => <p key={g} className="text-[11px] text-amber-300">{g}</p>)}
                    </>
                  );
                })()}
                </>)}</div>
            );
          })()}
          </>)}
          {activeProject && karyaView === 'record' && (
            <KaryaRecording project={activeProject} language="en" pendingSource={pendingSource}
              onClearPendingSource={() => setPendingSource(null)}
              onSaveSample={(s) => void saveSample(s)} />
          )}
          {activeProject && karyaView === 'dataset' && (<>
            <KaryaDataset project={activeProject} language="en" searchQuery={searchQuery}
              onUpdateSample={(s) => void updateSample(s)}
              onDeleteSample={(id) => void deleteSample(id)}
              onAddSample={(s) => void saveSample(s)}
              onPlaySample={setPlayingSample} />
            {active && readiness && plan && (
              <div className="rounded-xl border border-white/[0.08] bg-[#0D0D0F] p-6 space-y-4 mt-6">
                <div className="flex flex-wrap gap-2">
                  <label className="px-3 py-2 rounded-md bg-white/[0.07] hover:bg-white/[0.12] text-xs text-white cursor-pointer">
                    Add audio files
                    <input type="file" accept="audio/*" multiple className="hidden" onChange={(e) => void addFiles(e.target.files)} />
                  </label>
                  <button type="button" className={btnCls} disabled={busy === 'import'} onClick={() => void addFolder()}>Add folder</button>
                  <span className="text-[11px] text-[#71717A] self-center">Files are copied into the profile dataset inside the install folder and analyzed for Style DNA.</span>
                </div>
                          <div id="training-step-3" className="scroll-mt-4">
            <div className="text-xs font-semibold text-white mb-1">Step 3 · Review slices &amp; coverage</div>
            <div className="flex justify-between text-[11px] text-[#94949D]"><span>Dataset readiness</span><span>{readiness.percent}%</span></div>
            <div className="h-2 rounded bg-white/[0.08] overflow-hidden"><div className="h-full bg-emerald-400" style={{ width: `${readiness.percent}%` }} /></div>
            <p className="text-[11px] text-[#94949D] mt-1">{readiness.message}</p>
          </div>

          <div id="training-step-2" className="flex flex-wrap gap-2 scroll-mt-4">
            <span className="w-full text-xs font-semibold text-white">Step 2 · Add data — files, folder, YouTube links below, or record</span>
            <label className={`${btnCls} cursor-pointer`}>
              Add audio files
              <input type="file" accept="audio/*" multiple className="hidden" onChange={(e) => void addFiles(e.target.files)} />
            </label>
            <button type="button" className={btnCls} disabled={busy === 'import'} onClick={() => void addFolder()}>Add folder</button>
            <button type="button" className={btnCls} onClick={() => void toggleRecord()}>{recording ? 'Stop recording' : 'Record a take'}</button>
            <span className="text-[11px] text-[#71717A] self-center">Long files: slice into 30s–2min pieces before adding for best results; the engine preprocesses each file as one sample.</span>
          </div>

          <datalist id="profile-languages">{LANGUAGE_CODES.map((c) => <option key={c} value={c} />)}</datalist>
          <div className="space-y-2 max-h-[320px] overflow-y-auto">
            {active.items.map((item, idx) => {
              const q = itemQuality(item, active.items);
              return (
                <div key={`${item.file}-${idx}`} className="border border-white/[0.06] rounded-md p-2 space-y-1">
                  <div className="flex gap-2 items-center text-[11px]">
                    <span className="text-white">{item.file}</span>
                    <span className="text-[#94949D]">{item.durationSec ? `${item.durationSec.toFixed(0)}s` : 'duration checked at scan'}</span>
                    {q.warnings.map((w) => <span key={w} className="text-amber-300">{w}</span>)}
                    <span className="flex-1" />
                    <button type="button" className="text-[#94949D] hover:text-white" onClick={async () => {
                      await profileFs('remove_file', { id: active.id, filename: item.file });
                      await saveMeta({ ...active, items: active.items.filter((_, i) => i !== idx) });
                    }}>Remove</button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <input className={inputCls} placeholder="Caption (what this sounds like)" value={item.caption} onChange={(e) => updateItem(idx, { caption: e.target.value })} onBlur={() => void saveMeta(active)} />
                    <input className={inputCls} placeholder="Tags / genre" value={item.tags} onChange={(e) => updateItem(idx, { tags: e.target.value })} onBlur={() => void saveMeta(active)} />
                    <input className={inputCls} list="profile-languages" placeholder="Language code (fa, uz, en… or custom)" value={item.language} onChange={(e) => updateItem(idx, { language: e.target.value })} onBlur={() => void saveMeta(active)} />
                    <input className={inputCls} placeholder="Instrument" value={item.instrument} onChange={(e) => updateItem(idx, { instrument: e.target.value })} onBlur={() => void saveMeta(active)} />
                    <input className={inputCls} placeholder="BPM (optional)" type="number" value={item.bpm || ''} onChange={(e) => updateItem(idx, { bpm: Number(e.target.value) || undefined })} onBlur={() => void saveMeta(active)} />
                    <input className={inputCls} placeholder="Key (optional, e.g. D minor)" value={item.keyScale || ''} onChange={(e) => updateItem(idx, { keyScale: e.target.value })} onBlur={() => void saveMeta(active)} />
                  </div>
                  {(active.type === 'language' || active.type === 'voice') && (
                    <textarea className={inputCls} placeholder="Exact lyrics sung in this sample (line-matched)" value={item.lyrics} onChange={(e) => updateItem(idx, { lyrics: e.target.value })} onBlur={() => void saveMeta(active)} />
                  )}
                </div>
              );
            })}
            {!active.items.length && <p className="text-xs text-[#94949D]">No samples yet.</p>}
          </div>


              </div>
            )}
          </>)}
          {activeProject && karyaView === 'training' && (<>
            <KaryaTraining project={activeProject} language="en"
              onStart={() => void train(false)} onPause={() => void cancelTraining()}
              onReset={() => onNotify('Checkpoints are kept. Retrain or resume from a checkpoint below.')}
              onSetSpeed={() => onNotify('Training speed is set by your GPU caps, not a multiplier.')}
              onUpdateSpokenParams={(p) => onNotify(`Epochs follow the training preset below (plan: ${plan?.epochs} epochs, rank ${plan?.rank}, batch ${plan?.batch}).`)}
              onUpdateMusicParams={(p) => onNotify(`Epochs follow the training preset below (plan: ${plan?.epochs} epochs, rank ${plan?.rank}, batch ${plan?.batch}).`)}
              onSelectCheckpoint={(id) => { if (active) { onSelectedChange([{ id: active.id, name: active.name, trigger: active.trigger, adapterPath: id, strength: 0.8 }]); onNotify('Checkpoint loaded for generation. Compare with the same seed.'); } }}
              onUpdateSampleEval={(s) => void updateSample(s)} />
            {active && readiness && plan && (
              <div className="rounded-xl border border-white/[0.08] bg-[#0D0D0F] p-6 space-y-2 mt-6">          <div id="training-step-4" className="border-t border-white/[0.08] pt-3 space-y-2 scroll-mt-4">
            <h4 className="text-xs font-semibold text-white">Step 4 · Train (preset from your GPU caps)</h4>
            {(() => { const sum = styleSummary(active.items); return (
              <p className="text-[11px] text-[#94949D]">
                Style analysis: {sum.samples} samples · {sum.minutes.toFixed(1)} min
                {sum.bpmMedian ? ` · median ${sum.bpmMedian} BPM` : ''}
                {sum.keys.length ? ` · keys ${sum.keys.join(', ')}` : ''}
                {sum.instruments.length ? ` · instruments ${sum.instruments.join(', ')}` : ''}
                {sum.languages.length ? ` · languages ${sum.languages.join(', ')}` : ''}
                {sum.vocalRangeHz ? ` · vocal range ${sum.vocalRangeHz[0]}–${sum.vocalRangeHz[1]} Hz` : ''}
                {` · ${sum.labeledLyrics} with aligned lyrics`}
              </p> ); })()}
            <div className="flex flex-wrap gap-2 items-center">
              <label className="text-[11px] text-[#94949D]">Training preset
                <select className={`${inputCls} ml-2 w-auto inline-block`} value={presetId || presetForMinutes(readiness.minutes).id}
                  onChange={(e) => setPresetId(e.target.value)}>
                  {TRAINING_PRESETS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
                </select>
              </label>
              <span className="text-[11px] text-[#71717A]">
                {(TRAINING_PRESETS.find((x) => x.id === presetId) || presetForMinutes(readiness.minutes)).note}{' '}
                Time: {(TRAINING_PRESETS.find((x) => x.id === presetId) || presetForMinutes(readiness.minutes)).estimate10Gb}.
              </span>
              <button type="button" className={btnCls} disabled={!connected} onClick={async () => {
                try {
                  await datasetApi.scan(apiConfig, active.datasetDir || '');
                  await datasetApi.autoLabelAsync(apiConfig, {
                    dataset_json_path: `${active.dir}/dataset.json`, save_path: `${active.dir}/dataset.json`,
                    format_lyrics: true, transcribe_lyrics: active.type === 'language' || active.type === 'voice',
                    only_unlabeled: true,
                  });
                  onNotify('Auto-labeling started in the engine (caption + lyrics alignment). Check labels afterwards — aligned lyrics matter most for language profiles.');
                } catch (err) { onNotify(err instanceof Error ? err.message : 'Auto-label failed.'); }
              }}>Auto-label captions/lyrics (engine)</button>
            </div>
            <p className="text-[11px] text-[#94949D]">Training plan for your GPU: rank {plan.rank}, batch {plan.batch}, {plan.epochs} epochs, checkpoint every {plan.saveEvery} epochs. {plan.note} Base model must be loaded in the engine; training offloads the other parts and locks music/poster jobs.</p>
            {trainStatus?.is_training ? (
              <div className="space-y-1">
                <p className="text-xs text-white">{trainStatus.status || 'Training…'} · step {trainStatus.current_step} · epoch {trainStatus.current_epoch} · loss {trainStatus.current_loss ?? '—'} · elapsed {elapsed}s{eta ? ` · ~${Math.ceil(eta / 60)} min left (estimate)` : ''}</p>
                <button type="button" className={btnCls} onClick={() => void cancelTraining()}>Cancel training — I changed my mind</button>
              </div>
            ) : (
              <div className="flex gap-2">
                {!connected && <span className="text-[11px] text-amber-300 self-center">Engine activating by itself — see the status banner above.</span>}
                <button type="button" className={btnCls} disabled={busy === 'train' || !connected || !active.items.length} onClick={() => void train(false)}>
                  {busy === 'train' ? 'Preparing…' : active.trained ? 'Retrain profile' : 'Train profile'}
                </button>
                {active.checkpoints.length > 0 && (
                  <button type="button" className={btnCls} disabled={busy === 'train'} onClick={() => void train(true)}>
                    Resume from checkpoint ({active.checkpoints.length})
                  </button>
                )}
              </div>
            )}
            {active.checkpoints.length > 0 && (
              <div className="flex flex-wrap gap-2 items-center">
                <span className="text-[11px] text-[#94949D]">Judge vocal-line learning per checkpoint:</span>
                {active.checkpoints.map((cp, i) => (
                  <button key={cp} type="button" className={btnCls} onClick={() => {
                    onSelectedChange([{ id: active.id, name: `${active.name} (checkpoint ${i + 1})`, trigger: active.trigger, adapterPath: cp, strength: 0.8 }]);
                    onNotify(`Checkpoint ${i + 1} loaded for generation. Make the same song/seed per checkpoint and compare vocal phrasing.`);
                  }}>Use checkpoint {i + 1}</button>
                ))}
              </div>
            )}
            {active.trained && <p className="text-[11px] text-emerald-300">Trained{active.lastTrainedAt ? ` · ${new Date(active.lastTrainedAt).toLocaleString()}` : ''}. A/B it: generate once with the profile at strength 0, once at 0.8, same seed.</p>}
          </div>
</div>
            )}
            {active && readiness && plan && (() => {
            const lang = active.items.find((i) => i.language && i.language !== 'unknown')?.language
              || (active.type === 'language' ? 'fa' : 'en');
            const coverage = coverageReport(active.items, active.type, lang);
            const decision = decideTrainingMode({
              requested: (modeChoice || undefined) as TrainingMode | undefined,
              profileType: active.type, previousLabel: active.identityLabel,
              newLabel: identity.trim() || active.identityLabel,
              hasPreviousTraining: active.trained || active.items.length > 0,
            });
            const jobs = active.ingestJobs || [];
            const evalPlan2 = checkpointEvalPlan(active.name, lang, active.styleDna || null);
            const checklist = evalPlan2.checklist.map((label) => ({ label, pass: !!evalChecks[label] }));
            const candidate = {
              checkpoint: active.checkpoints[active.checkpoints.length - 1] || 'adapter',
              seed: evalPlan2.seed, score: checklistScore(checklist), checklist,
              evaluatedAt: new Date().toISOString(),
            };
            const previousEval = active.evals?.[active.evals.length - 1] || null;
            const gate = evaluationGate(previousEval, candidate);
            return (
              <div className="rounded-xl border border-white/[0.08] bg-[#0D0D0F] p-6 space-y-2 mt-6">{karyaView==='training' && (<>
                <h4 id="training-step-5" className="text-xs font-semibold text-white pt-1 scroll-mt-4">Step 5 · Evaluation gate (fixed seed {evalPlan2.seed})</h4>
                <p className="text-[11px] text-[#94949D]">Generate the fixed sample, tick what you hear. A new version is promoted only if it beats the previous score — or override.</p>
                {checklist.map((c) => (
                  <label key={c.label} className="flex gap-2 items-center text-[11px] text-[#94949D]">
                    <input type="checkbox" checked={c.pass}
                      onChange={(e) => setEvalChecks((prev) => ({ ...prev, [c.label]: e.target.checked }))} />
                    {c.label}
                  </label>
                ))}
                <p className="text-[11px] text-[#94949D]">Score {candidate.score}/100{previousEval ? ` · previous ${previousEval.score}/100` : ''} — {gate.reason}</p>
                <div className="flex gap-2">
                  <button type="button" className={btnCls} disabled={!gate.promote} onClick={async () => {
                    await saveMeta({ ...active, evals: [...(active.evals || []), candidate] });
                    onNotify('Evaluation recorded and version promoted.');
                  }}>Record + promote</button>
                  <button type="button" className={btnCls} onClick={async () => {
                    await saveMeta({ ...active, evals: [...(active.evals || []), candidate] });
                    onNotify('Evaluation recorded with your override.');
                  }}>Override + promote anyway</button>
                </div>
          {(() => {
            const dna = aggregateStyleDna(active.items) || active.styleDna || null;
            const makeup: StyleMakeupPreset | null = active.makeup || (dna ? makeupFromDna(dna, active.name) : null);
            const balance = datasetBalance(active.items);
            const lang = active.items.find((i) => i.language && i.language !== 'unknown')?.language
              || (active.type === 'language' ? 'fa' : 'en');
            const evalPlan = checkpointEvalPlan(active.name, lang, dna);
            const setMakeup = (patch: Partial<StyleMakeupPreset>) => {
              if (!makeup || !dna) return;
              void saveMeta({ ...active, styleDna: dna, makeup: { ...makeup, ...patch } });
            };
            return (
              <div className="border-t border-white/[0.08] pt-3 space-y-2">
                <h4 className="text-xs font-semibold text-white">Style DNA — instrumentation · rhythm · structure · production</h4>
                {dna ? (
                  <>
                    <p className="text-[11px] text-[#94949D]">{dnaSummaryLine(dna)} · {dna.samplesAnalyzed} sample(s), {dna.minutesAnalyzed.toFixed(1)} min analyzed</p>
                    <p className="text-[11px] text-[#94949D]">
                      Instrumentation: {dna.instrumentation.map((i) => `${i.name} ${Math.round(i.presence * 100)}%`).join(', ') || 'label instruments/tags to fingerprint the band'}
                      {' · '}Structure: {dna.structure.order.join(' → ') || '—'}
                      {' · '}Energy curve: {dna.structure.energyCurve.map((e) => e.toFixed(2)).join(' ')}
                      {' · '}Vocal: {dna.vocal.lowMidi != null ? `MIDI ${dna.vocal.lowMidi}–${dna.vocal.highMidi}` : 'range unknown'},
                      {' '}{dna.vocal.phrasesPerMin.toFixed(1)} phrases/min, melisma {dna.vocal.melisma.toFixed(1)} notes/phrase
                      {' · '}Production: width {dna.production.stereoWidth.toFixed(2)}, brightness {dna.production.brightnessDb.toFixed(1)} dB,
                      vocal vs music {dna.production.vocalVsMusicDb.toFixed(1)} dB (proxy), pumping {Math.round(dna.rhythm.sidechainPumping * 100)}%
                    </p>
                    <p className="text-[11px] text-[#71717A]">Generation guidance injected with the LoRA: {dnaGuidancePrompt(dna, active.name)}</p>
                    {makeup && (
                      <div className="space-y-1">
                        <p className="text-[11px] text-white">Makeup from DNA (applied to the dry RVC clone vocal + mix): {makeup.name}</p>
                        {([
                          ['Reverb send', makeup.reverbSend, (v: number) => setMakeup({ reverbSend: v })],
                          ['Delay send', makeup.delaySend, (v: number) => setMakeup({ delaySend: v })],
                          ['Autotune strength', makeup.autotune.strength, (v: number) => setMakeup({ autotune: { ...makeup.autotune, strength: v } })],
                          ['Sidechain amount', makeup.sidechainAmount, (v: number) => setMakeup({ sidechainAmount: v })],
                          ['Double amount', makeup.doubleAmount, (v: number) => setMakeup({ doubleAmount: v })],
                        ] as [string, number, (v: number) => void][]).map(([label, value, apply]) => (
                          <label key={label} className="flex items-center gap-2 text-[11px] text-[#94949D]">
                            <span className="w-32">{label}</span>
                            <input type="range" min={0} max={1} step={0.05} value={value} className="w-40"
                              onChange={(e) => apply(Number(e.target.value))} />
                            <span>{value.toFixed(2)}</span>
                          </label>
                        ))}
                        <button type="button" className={btnCls}
                          onClick={() => void saveMeta({ ...active, styleDna: dna, makeup })}>
                          Save DNA + makeup with profile
                        </button>
                        <span className="text-[11px] text-[#71717A]"> Singer voice comes from RVC; this makeup is the style. Select the profile in generation and My Voice applies it, dry lane kept for A/B.</span>
                      </div>
                    )}
                  </>
                ) : (
                  <p className="text-[11px] text-[#94949D]">No DNA yet — add audio files (not folder import) so samples are analyzed for instrumentation, rhythm, structure and production.</p>
                )}
                <h4 className="text-xs font-semibold text-white pt-1">Language training</h4>
                <p className="text-[11px] text-[#94949D]">{languageGuidance(lang)}</p>
                <p className="text-[11px] text-[#94949D]">
                  Average lyrics alignment: {balance.avgAlignment}/100
                  {active.items.filter((i) => i.lyrics && i.lyrics !== '[Instrumental]').slice(0, 3).map((i) =>
                    ` · ${i.file} ${lyricsAlignmentScore(i).score}/100`).join('')}
                </p>
                {balance.warnings.map((w) => <p key={w} className="text-[11px] text-amber-300">{w}</p>)}
                <details className="text-[11px] text-[#94949D]">
                  <summary className="cursor-pointer text-white">Checkpoint evaluation (same seed {evalPlan.seed} every time)</summary>
                  <p className="mt-1">Prompt: {evalPlan.prompt}</p>
                  <p>Lyrics: {evalPlan.lyrics}</p>
                  {evalPlan.checklist.map((c) => <p key={c}>• {c}</p>)}
                </details>
              </div>
            );
          })()}
                </>)}</div>
            );
          })()}
          </>)}
          {activeProject && karyaView === 'export' && (<>
            <KaryaExport workspace={{ activeTrack, activeView: karyaView, activeProjectIdByTrack: { spoken: active?.id || '', music: active?.id || '' }, language: 'en', projects: karyaProjects } as any}
              activeProject={activeProject} language="en"
              onToggleLanguage={() => onNotify('Interface language is English.')}
              onImportWorkspace={() => onNotify('Import a profile package below — workspace import is not used, profiles live in the install folder.')}
              onResetWorkspace={() => onNotify('Profiles are never wiped from here. Delete a single profile below if you mean it.')} />
            {active && readiness && plan && (
              <div className="rounded-xl border border-white/[0.08] bg-[#0D0D0F] p-6 space-y-4 mt-6">
                          <div className="flex flex-wrap gap-2 items-center">
            <h3 className="text-sm font-semibold text-white">{active.name}</h3>
            <span className="text-[11px] text-[#94949D]">trigger: “{active.trigger}”</span>
            <span className="flex-1" />
            <span id="training-step-6" className="scroll-mt-4" />
            <button type="button" className={btnCls} onClick={() => toggleSelected(active)}>
              {selected.some((s) => s.id === active.id) ? 'Remove from generation' : 'Use in generation'}
            </button>
            <button type="button" className={btnCls} onClick={async () => {
              const newName = window.prompt('New profile name', active.name);
              if (!newName) return;
              const newId = profileSlug(newName);
              try {
                await profileFs('rename', { id: active.id, newId });
                const res = await profileFs('list', {});
                const row = (res.profiles || []).find((p: ProfileRow) => p.id === newId);
                if (row) await saveMeta({ ...row, id: newId, name: newName, trigger: triggerPhrase(newName, active.type) });
                setActiveId(newId);
              } catch (err) { onNotify(err instanceof Error ? err.message : 'Rename failed.'); }
            }}>Rename</button>
            <button type="button" className={btnCls} onClick={async () => {
              try { await profileFs('duplicate', { id: active.id, newId: `${active.id}-copy-${Date.now() % 10000}` }); await refresh(); }
              catch (err) { onNotify(err instanceof Error ? err.message : 'Duplicate failed.'); }
            }}>Duplicate</button>
            <button type="button" className={btnCls} onClick={async () => {
              const folder = await pickFolder();
              if (!folder) return;
              try { const r = await profileFs('export', { id: active.id, path: folder }); onNotify(`Profile package exported to ${r.path}`); }
              catch (err) { onNotify(err instanceof Error ? err.message : 'Export failed.'); }
            }}>Export package</button>
            <button type="button" className={btnCls} onClick={async () => {
              const folder = await pickFolder();
              if (!folder) return;
              const id = profileSlug(folder.split(/[\\/]/).pop()?.replace(/-profile$/, '') || 'imported');
              try { await profileFs('import', { id, path: folder }); await refresh(); onNotify('Profile imported.'); }
              catch (err) { onNotify(err instanceof Error ? err.message : 'Import failed.'); }
            }}>Import package</button>
            <button type="button" className={btnCls} onClick={async () => {
              if (!window.confirm(`Delete profile "${active.name}" with its dataset and checkpoints?`)) return;
              await profileFs('delete', { id: active.id });
              onSelectedChange(selected.filter((s) => s.id !== active.id));
              await refresh();
            }}>Delete</button>
          </div>

                <p className="text-[11px] text-[#94949D]">{capsSummaryLine({ vramGb })} · {connected ? 'Engine connected' : 'Engine activating by itself…'} · Profiles live inside the install folder.</p>
              </div>
            )}
          </>)}
        </main>
      </div>
      <KaryaDock sample={playingSample} accentColor={activeTrack === 'spoken' ? '#F4F4F5' : '#B4B8C0'} onClose={() => setPlayingSample(null)} />
      <KaryaNewProject open={newProjectOpen} defaultTrack={activeTrack} language="en"
        onClose={() => setNewProjectOpen(false)} onCreate={(p) => { setNewProjectOpen(false); void createFromModal(p); }} />
    </div>
  );
};

/** Compact profile picker shown in Create and Studio. */
export const ProfilePicker: React.FC<{
  profiles: TrainingProfile[];
  selected: SelectedProfile[];
  onSelectedChange: (s: SelectedProfile[]) => void;
  onOpenProfiles: () => void;
}> = ({ profiles, selected, onSelectedChange, onOpenProfiles }) => {
  const trained = profiles.filter((p) => p.trained && p.adapterPath);
  if (!profiles.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 px-4 py-2 border-b border-white/[0.06]">
      <span className="text-[11px] text-[#94949D]">My profiles:</span>
      {trained.map((p) => {
        const sel = selected.find((s) => s.id === p.id);
        return (
          <span key={p.id} className="flex items-center gap-1">
            <button type="button"
              className={`px-2 py-1 rounded text-[11px] ${sel ? 'bg-white text-black' : 'bg-white/[0.07] text-white'}`}
              onClick={() => onSelectedChange(sel ? selected.filter((s) => s.id !== p.id)
                : [...selected, { id: p.id, name: p.name, trigger: p.trigger, adapterPath: p.adapterPath, strength: 0.8, guidance: p.styleDna ? dnaGuidancePrompt(p.styleDna, p.name) : undefined }])}>
              {p.name}
            </button>
            {sel && (
              <input type="range" min={0} max={1} step={0.05} value={sel.strength} className="w-16"
                aria-label={`${p.name} strength`}
                onChange={(e) => onSelectedChange(selected.map((s) => s.id === p.id ? { ...s, strength: Number(e.target.value) } : s))} />
            )}
          </span>
        );
      })}
      {!trained.length && <span className="text-[11px] text-[#71717A]">none trained yet</span>}
      <button type="button" className="text-[11px] text-[#94949D] underline" onClick={onOpenProfiles}>Train / manage</button>
    </div>
  );
};
