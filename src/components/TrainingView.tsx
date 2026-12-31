/**
 * ACE-Step 1.5 Training & Dataset Builder console.
 *
 * Wires to real REST endpoints (/v1/dataset/*, /v1/training/*) through the Rust
 * proxy. All heavy actions are explicitly user-triggered and cancellable where
 * the API supports it. No fake progress or simulated training.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Database,
  Download,
  FolderOpen,
  Loader2,
  Play,
  Save,
  Sparkles,
  Square,
  Trash2,
  Wrench,
} from 'lucide-react';
import { aceRequest, pickFolder, probeEnvironment } from '../lib/tauriBridge';
import {
  datasetApi,
  trainingApi,
  type LoraTrainingConfig,
  type LokrTrainingConfig,
} from '../lib/trainingApi';
import type { ApiConnectionConfig } from '../types/studio';

interface TrainingViewProps {
  apiConfig: ApiConnectionConfig;
  onTestApiConnection: () => Promise<boolean>;
  onNotify: (msg: string) => void;
}

type Tab = 'dataset' | 'lora' | 'lokr';

const DEFAULT_LORA: LoraTrainingConfig = {
  tensor_dir: '',
  lora_rank: 64,
  lora_alpha: 128,
  lora_dropout: 0.1,
  learning_rate: 0.0001,
  train_epochs: 10,
  train_batch_size: 1,
  gradient_accumulation: 4,
  save_every_n_epochs: 5,
  training_shift: 3.0,
  training_seed: 42,
  lora_output_dir: './lora_output',
  use_fp8: false,
  gradient_checkpointing: false,
};

const DEFAULT_LOKR: LokrTrainingConfig = {
  tensor_dir: '',
  lokr_linear_dim: 64,
  lokr_linear_alpha: 128,
  lokr_factor: -1,
  lokr_decompose_both: false,
  lokr_use_tucker: false,
  lokr_use_scalar: false,
  lokr_weight_decompose: true,
  learning_rate: 0.03,
  train_epochs: 500,
  train_batch_size: 1,
  gradient_accumulation: 4,
  save_every_n_epochs: 5,
  training_shift: 3.0,
  training_seed: 42,
  output_dir: './lokr_output',
  gradient_checkpointing: false,
};

function num(v: string, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

const Field: React.FC<{
  label: string;
  value: string | number;
  onChange: (v: string) => void;
  type?: string;
  hint?: string;
  step?: string;
}> = ({ label, value, onChange, type = 'text', hint, step }) => (
  <label className="block space-y-1">
    <span className="block text-[11px] font-mono uppercase tracking-wider text-[#94949D]">{label}</span>
    <input
      type={type}
      step={step}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="w-full bg-[#0F0F11] border border-white/[0.1] rounded-md px-3 py-2 text-xs font-mono text-[#ECECEF] focus:border-white/30 focus:outline-none"
    />
    {hint && <span className="block text-[10px] text-[#71717A]">{hint}</span>}
  </label>
);

export const TrainingView: React.FC<TrainingViewProps> = ({
  apiConfig,
  onTestApiConnection,
  onNotify,
}) => {
  const [tab, setTab] = useState<Tab>('dataset');
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<Record<string, any> | null>(null);
  const [datasetSamples, setDatasetSamples] = useState<any[]>([]);
  const [selectedSample, setSelectedSample] = useState<number>(0);
  const [sampleEdit, setSampleEdit] = useState<Record<string, any>>({});
  const [scanDir, setScanDir] = useState('');
  const [datasetPath, setDatasetPath] = useState('');
  const [savePath, setSavePath] = useState('');
  const [datasetName, setDatasetName] = useState('');
  const [customTag, setCustomTag] = useState('');
  const [allInstrumental, setAllInstrumental] = useState(false);
  const [autoLabelAsync, setAutoLabelAsync] = useState(true);
  const [autoLabelTask, setAutoLabelTask] = useState<string | null>(null);
  const [preprocessDir, setPreprocessDir] = useState('');
  const [preprocessTask, setPreprocessTask] = useState<string | null>(null);
  const [lora, setLora] = useState<LoraTrainingConfig>(DEFAULT_LORA);
  const [lokr, setLokr] = useState<LokrTrainingConfig>(DEFAULT_LOKR);
  const [tensorInfo, setTensorInfo] = useState<Record<string, any> | null>(null);
  const [exportPath, setExportPath] = useState('');
  const [jobActivity, setJobActivity] = useState<Record<string, any> | null>(null);
  const pollRef = useRef<number | null>(null);

  // Training outputs default inside the ACE/install folder (chosen drive),
  // never a bare relative path whose meaning depends on the service cwd.
  useEffect(() => {
    let alive = true;
    void probeEnvironment().then((probe) => {
      if (!alive || !probe?.ace_project_dir) return;
      const sep = probe.ace_project_dir.includes('\\') ? '\\' : '/';
      const base = `${probe.ace_project_dir}${sep}training`;
      setLora((prev) =>
        prev.lora_output_dir === './lora_output'
          ? { ...prev, lora_output_dir: `${base}${sep}lora_output` }
          : prev
      );
      setLokr((prev) =>
        prev.output_dir === './lokr_output'
          ? { ...prev, output_dir: `${base}${sep}lokr_output` }
          : prev
      );
      setPreprocessDir((prev) => prev || `${base}${sep}tensors`);
      setSavePath((prev) => prev || `${base}${sep}dataset.json`);
      setExportPath((prev) => prev || `${base}${sep}export`);
    });
    return () => {
      alive = false;
    };
  }, []);

  const live = apiConfig.status === 'connected';

  const guard = useCallback(async (): Promise<boolean> => {
    if (live) return true;
    await onTestApiConnection();
    onNotify('Connect to the local ACE-Step service first (Setup → Service Control).');
    return false;
  }, [live, onTestApiConnection, onNotify]);

  const refreshStatus = useCallback(async () => {
    if (!live) return;
    try {
      const s = await trainingApi.status(apiConfig);
      setStatus(s);
    } catch {
      // Service may be busy loading a model.
    }
  }, [apiConfig, live]);

  const refreshSamples = useCallback(async () => {
    if (!live) return;
    try {
      const r = await datasetApi.samples(apiConfig, 0, 50);
      const arr = Array.isArray(r) ? r : Array.isArray(r?.samples) ? r.samples : [];
      setDatasetSamples(arr);
      if (arr.length) setSampleEdit(arr[0] || {});
    } catch {
      setDatasetSamples([]);
    }
  }, [apiConfig, live]);

  // Poll training + async dataset jobs while any task is active (read-only).
  useEffect(() => {
    void refreshStatus();
    void refreshSamples();
    if (!live) return;
    pollRef.current = window.setInterval(async () => {
      await refreshStatus();
      if (autoLabelTask) {
        try {
          const r = await datasetApi.autoLabelStatus(apiConfig, autoLabelTask);
          setJobActivity((prev) => ({ ...prev, autoLabel: r }));
        } catch { /* ignore */ }
      }
      if (preprocessTask) {
        try {
          const r = await datasetApi.preprocessStatus(apiConfig, preprocessTask);
          setJobActivity((prev) => ({ ...prev, preprocess: r }));
        } catch { /* ignore */ }
      }
    }, 2000);
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
  }, [apiConfig, live, autoLabelTask, preprocessTask, refreshStatus, refreshSamples]);

  const run = async (label: string, fn: () => Promise<void>) => {
    if (!(await guard())) return;
    setBusy(label);
    try {
      await fn();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : `${label} failed.`);
    } finally {
      setBusy(null);
    }
  };

  const pick = async (setter: (v: string) => void) => {
    const dir = await pickFolder();
    if (dir) setter(dir);
  };

  const isTraining = Boolean(status?.is_training);

  return (
    <div className="p-5 lg:p-7 max-w-[1280px] mx-auto space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-[10px] font-mono uppercase tracking-[0.18em] text-[#71717A]">
            <Wrench className="w-3.5 h-3.5 text-[#67CE9A]" />
            ACE-Step 1.5 · Local Training Pipeline
          </div>
          <h1 className="font-display text-2xl font-bold text-white mt-1">
            Dataset &amp; Adapter Training
          </h1>
          <p className="text-[13px] text-[#94949D] mt-1 max-w-2xl">
            Scan and label your audio, preprocess tensors, then train LoRA or LoKr adapters on your
            own machine. Every action runs only on your explicit click.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-md text-[11px] font-mono border ${
            live
              ? 'bg-[#30A46C]/10 border-[#30A46C]/30 text-[#67CE9A]'
              : 'bg-[#E5484D]/10 border-[#E5484D]/30 text-[#FF9EA1]'
          }`}>
            <span className={`w-2 h-2 rounded-full ${live ? 'bg-[#30A46C]' : 'bg-[#E5484D]'}`} />
            {live ? 'Service connected' : 'Service offline'}
          </span>
          {!live && (
            <button
              type="button"
              onClick={() => void onTestApiConnection()}
              className="px-3 py-1.5 rounded-md text-xs bg-[#1B1B1E] border border-white/[0.1] text-[#ECECEF]"
            >
              Test connection
            </button>
          )}
        </div>
      </div>

      {/* Live training status strip */}
      <div className="p-4 rounded-lg bg-[#141416] border border-white/[0.08] flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Activity className={`w-5 h-5 ${isTraining ? 'text-[#30A46C]' : 'text-[#71717A]'}`} />
          <div>
            <div className="text-[13px] font-medium text-white">
              {isTraining ? `Training · epoch ${status?.current_epoch ?? 0} · step ${status?.current_step ?? 0}` : 'Idle'}
            </div>
            <div className="text-[11px] font-mono text-[#94949D]">
              {status?.status || 'No active run'} · {status?.tensor_dir || 'no tensor dir'}
              {typeof status?.current_loss === 'number' ? ` · loss ${status.current_loss.toFixed(4)}` : ''}
            </div>
          </div>
        </div>
        {isTraining && (
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={() =>
              void run('Stop training', async () => {
                await trainingApi.stop(apiConfig);
                onNotify('Stop requested.');
                await refreshStatus();
              })
            }
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-medium bg-[#E5484D]/15 border border-[#E5484D]/40 text-[#FF9EA1] hover:bg-[#E5484D]/25"
          >
            <Square className="w-3.5 h-3.5 fill-current" /> Stop training
          </button>
        )}
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-2 border-b border-white/[0.08] pb-2">
        {([
          ['dataset', 'Dataset Builder', <Database className="w-4 h-4" key="db" />],
          ['lora', 'Train LoRA', <Sparkles className="w-4 h-4" key="lo" />],
          ['lokr', 'Train LoKr', <Wrench className="w-4 h-4" key="lk" />],
        ] as [Tab, string, React.ReactNode][]).map(([id, label, icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-medium transition-colors ${
              tab === id
                ? 'bg-[#222226] text-white border border-white/[0.12]'
                : 'text-[#94949D] hover:text-white hover:bg-white/[0.04] border border-transparent'
            }`}
          >
            {icon} {label}
          </button>
        ))}
      </div>

      {/* Dataset Builder */}
      {tab === 'dataset' && (
        <div className="space-y-5">
          <div className="rounded-lg bg-[#141416] border border-white/[0.08] p-5 space-y-4">
            <h2 className="font-display text-base font-semibold text-white">Step 1 · Scan or Load</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="space-y-2">
                <div className="text-[11px] font-mono text-[#71717A]">Audio folder to scan</div>
                <div className="flex gap-2">
                  <input
                    value={scanDir}
                    onChange={(e) => setScanDir(e.target.value)}
                    placeholder="/path/to/audio"
                    className="flex-1 bg-[#0F0F11] border border-white/[0.1] rounded-md px-3 py-2 text-xs font-mono text-[#ECECEF]"
                  />
                  <button
                    type="button"
                    onClick={() => void pick(setScanDir)}
                    className="px-3 rounded-md bg-[#1B1B1E] border border-white/[0.1] text-[#ECECEF]"
                    title="Choose folder"
                  >
                    <FolderOpen className="w-4 h-4" />
                  </button>
                </div>
                <button
                  type="button"
                  disabled={Boolean(busy) || !scanDir}
                  onClick={() =>
                    void run('Scan directory', async () => {
                      const r = await datasetApi.scan(apiConfig, scanDir);
                      onNotify(`Scan complete: ${r?.count ?? 0} audio file(s).`);
                      if (r?.save_path) setDatasetPath(r.save_path);
                      await refreshSamples();
                    })
                  }
                  className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md text-xs bg-[#F4F4F5] text-[#0A0A0B] disabled:opacity-40"
                >
                  {busy === 'Scan directory' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Database className="w-3.5 h-3.5" />}
                  Scan audio folder
                </button>
              </div>
              <div className="space-y-2">
                <div className="text-[11px] font-mono text-[#71717A]">Existing dataset JSON</div>
                <div className="flex gap-2">
                  <input
                    value={datasetPath}
                    onChange={(e) => setDatasetPath(e.target.value)}
                    placeholder="/path/to/dataset.json"
                    className="flex-1 bg-[#0F0F11] border border-white/[0.1] rounded-md px-3 py-2 text-xs font-mono text-[#ECECEF]"
                  />
                  <button
                    type="button"
                    onClick={() => void pick(setDatasetPath)}
                    className="px-3 rounded-md bg-[#1B1B1E] border border-white/[0.1] text-[#ECECEF]"
                    title="Choose file"
                  >
                    <FolderOpen className="w-4 h-4" />
                  </button>
                </div>
                <button
                  type="button"
                  disabled={Boolean(busy) || !datasetPath}
                  onClick={() =>
                    void run('Load dataset', async () => {
                      const r = await datasetApi.load(apiConfig, datasetPath);
                      onNotify(`Loaded dataset: ${r?.message || datasetPath}`);
                      await refreshSamples();
                    })
                  }
                  className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md text-xs bg-[#1B1B1E] border border-white/[0.1] text-[#ECECEF] disabled:opacity-40"
                >
                  Load dataset
                </button>
              </div>
            </div>
          </div>

          <div className="rounded-lg bg-[#141416] border border-white/[0.08] p-5 space-y-4">
            <h2 className="font-display text-base font-semibold text-white">Step 2 · Auto-Label</h2>
            <label className="flex items-center gap-2 text-xs text-[#ECECEF]">
              <input
                type="checkbox"
                checked={autoLabelAsync}
                onChange={(e) => setAutoLabelAsync(e.target.checked)}
                className="accent-[#F4F4F5] w-4 h-4"
              />
              Run asynchronously (recommended, allows progress tracking)
            </label>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={Boolean(busy) || !datasetPath}
                onClick={() =>
                  void run('Auto-label', async () => {
                    const body = {
                      dataset_json_path: datasetPath,
                      save_path: savePath || undefined,
                    };
                    if (autoLabelAsync) {
                      const r = await datasetApi.autoLabelAsync(apiConfig, body);
                      if (r?.task_id) setAutoLabelTask(r.task_id);
                      onNotify(`Auto-label started: ${r?.task_id || 'ok'}`);
                    } else {
                      const res = await aceRequest('POST', '/v1/dataset/auto_label', body, apiConfig.baseUrl);
                      if (!res.ok) throw new Error(`Auto-label failed (${res.status})`);
                      const r = (res.data as any)?.data ?? res.data;
                      onNotify(`Auto-label finished: ${r?.message || 'ok'}`);
                    }
                  })
                }
                className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-medium bg-[#F4F4F5] text-[#0A0A0B] disabled:opacity-40"
              >
                {busy === 'Auto-label' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                Auto-label all
              </button>
              {autoLabelTask && (
                <span className="text-[11px] font-mono text-[#67CE9A] self-center">
                  task: {autoLabelTask}
                </span>
              )}
            </div>
            {jobActivity?.autoLabel && (
              <pre className="p-3 rounded-md bg-[#09090A] border border-white/[0.07] text-[11px] font-mono text-[#A1A1AA] overflow-x-auto">
                {JSON.stringify(jobActivity.autoLabel, null, 2)}
              </pre>
            )}
          </div>

          <div className="rounded-lg bg-[#141416] border border-white/[0.08] p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-semibold text-white">
                Step 3 · Preview &amp; Edit Samples ({datasetSamples.length})
              </h2>
              <button
                type="button"
                onClick={() => void refreshSamples()}
                className="text-[11px] text-[#94949D] hover:text-white"
              >
                Refresh
              </button>
            </div>
            {datasetSamples.length === 0 ? (
              <div className="text-xs text-[#71717A] py-4">No dataset loaded yet.</div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-[220px_1fr] gap-4">
                <div className="space-y-1 max-h-[260px] overflow-y-auto">
                  {datasetSamples.map((s: any, i: number) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => {
                        setSelectedSample(i);
                        setSampleEdit(s);
                      }}
                      className={`w-full text-left px-3 py-2 rounded-md text-xs truncate border ${
                        selectedSample === i
                          ? 'bg-[#222226] border-white/[0.14] text-white'
                          : 'text-[#94949D] border-transparent hover:bg-white/[0.04]'
                      }`}
                    >
                      #{i} · {s.filename || s.path || s.caption || 'sample'}
                    </button>
                  ))}
                </div>
                <div className="space-y-3">
                  <Field
                    label="Caption"
                    value={String(sampleEdit.caption ?? '')}
                    onChange={(v) => setSampleEdit((p) => ({ ...p, caption: v }))}
                  />
                  <Field
                    label="Lyrics"
                    value={String(sampleEdit.lyrics ?? '')}
                    onChange={(v) => setSampleEdit((p) => ({ ...p, lyrics: v }))}
                  />
                  <div className="grid grid-cols-3 gap-2">
                    <Field label="BPM" value={String(sampleEdit.bpm ?? '')} onChange={(v) => setSampleEdit((p) => ({ ...p, bpm: num(v, 0) }))} />
                    <Field label="Key" value={String(sampleEdit.keyscale ?? '')} onChange={(v) => setSampleEdit((p) => ({ ...p, keyscale: v }))} />
                    <Field label="Time sig" value={String(sampleEdit.timesignature ?? '')} onChange={(v) => setSampleEdit((p) => ({ ...p, timesignature: v }))} />
                  </div>
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() =>
                      void run('Save sample', async () => {
                        await datasetApi.updateSample(apiConfig, selectedSample, sampleEdit);
                        onNotify(`Saved sample #${selectedSample}.`);
                        await refreshSamples();
                      })
                    }
                    className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md text-xs bg-[#1B1B1E] border border-white/[0.1] text-[#ECECEF]"
                  >
                    <Save className="w-3.5 h-3.5" /> Save changes
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="rounded-lg bg-[#141416] border border-white/[0.08] p-5 space-y-4">
            <h2 className="font-display text-base font-semibold text-white">Step 4 · Save Dataset &amp; Preprocess</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <Field label="Save dataset path" value={savePath} onChange={setSavePath} />
              <Field label="Dataset name" value={datasetName} onChange={setDatasetName} />
              <Field label="Custom activation tag" value={customTag} onChange={setCustomTag} />
              <Field label="Tensor output dir" value={preprocessDir} onChange={setPreprocessDir} />
            </div>
            <label className="flex items-center gap-2 text-xs text-[#ECECEF]">
              <input
                type="checkbox"
                checked={allInstrumental}
                onChange={(e) => setAllInstrumental(e.target.checked)}
                className="accent-[#F4F4F5] w-4 h-4"
              />
              All instrumental
            </label>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={Boolean(busy) || !savePath}
                onClick={() =>
                  void run('Save dataset', async () => {
                    const r = await datasetApi.save(apiConfig, {
                      save_path: savePath,
                      dataset_name: datasetName || undefined,
                      custom_tag: customTag || undefined,
                      all_instrumental: allInstrumental,
                    });
                    onNotify(`Dataset saved: ${r?.message || savePath}`);
                  })
                }
                className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-medium bg-[#1B1B1E] border border-white/[0.1] text-[#ECECEF]"
              >
                <Save className="w-3.5 h-3.5" /> Save dataset
              </button>
              <button
                type="button"
                disabled={Boolean(busy) || !preprocessDir}
                onClick={() =>
                  void run('Preprocess tensors', async () => {
                    const r = await datasetApi.preprocessAsync(apiConfig, { output_dir: preprocessDir });
                    if (r?.task_id) setPreprocessTask(r.task_id);
                    onNotify(`Preprocess started: ${r?.task_id || 'ok'}`);
                  })
                }
                className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-medium bg-[#F4F4F5] text-[#0A0A0B]"
              >
                <Database className="w-3.5 h-3.5" /> Preprocess → tensors
              </button>
            </div>
            {jobActivity?.preprocess && (
              <pre className="p-3 rounded-md bg-[#09090A] border border-white/[0.07] text-[11px] font-mono text-[#A1A1AA] overflow-x-auto">
                {JSON.stringify(jobActivity.preprocess, null, 2)}
              </pre>
            )}
          </div>
        </div>
      )}

      {/* LoRA Training */}
      {tab === 'lora' && (
        <div className="rounded-lg bg-[#141416] border border-white/[0.08] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-semibold text-white">LoRA Training Config</h2>
            <button
              type="button"
              onClick={() => void pick((d) => setLora((p) => ({ ...p, tensor_dir: d })))}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs bg-[#1B1B1E] border border-white/[0.1] text-[#ECECEF]"
            >
              <FolderOpen className="w-3.5 h-3.5" /> Tensor dir
            </button>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Field label="Tensor dir" value={lora.tensor_dir} onChange={(v) => setLora((p) => ({ ...p, tensor_dir: v }))} />
            <Field label="Rank (r)" type="number" value={lora.lora_rank} onChange={(v) => setLora((p) => ({ ...p, lora_rank: num(v, 64) }))} />
            <Field label="Alpha" type="number" value={lora.lora_alpha} onChange={(v) => setLora((p) => ({ ...p, lora_alpha: num(v, 128) }))} />
            <Field label="Dropout" type="number" step="0.01" value={lora.lora_dropout} onChange={(v) => setLora((p) => ({ ...p, lora_dropout: num(v, 0.1) }))} />
            <Field label="Learning rate" type="number" step="0.00001" value={lora.learning_rate} onChange={(v) => setLora((p) => ({ ...p, learning_rate: num(v, 1e-4) }))} />
            <Field label="Epochs" type="number" value={lora.train_epochs} onChange={(v) => setLora((p) => ({ ...p, train_epochs: num(v, 10) }))} />
            <Field label="Batch size" type="number" value={lora.train_batch_size} onChange={(v) => setLora((p) => ({ ...p, train_batch_size: num(v, 1) }))} />
            <Field label="Grad accum" type="number" value={lora.gradient_accumulation} onChange={(v) => setLora((p) => ({ ...p, gradient_accumulation: num(v, 4) }))} />
            <Field label="Save every N" type="number" value={lora.save_every_n_epochs} onChange={(v) => setLora((p) => ({ ...p, save_every_n_epochs: num(v, 5) }))} />
            <Field label="Shift" type="number" step="0.1" value={lora.training_shift} onChange={(v) => setLora((p) => ({ ...p, training_shift: num(v, 3) }))} />
            <Field label="Seed" type="number" value={lora.training_seed} onChange={(v) => setLora((p) => ({ ...p, training_seed: num(v, 42) }))} />
            <Field label="Output dir" value={lora.lora_output_dir} onChange={(v) => setLora((p) => ({ ...p, lora_output_dir: v }))} />
          </div>
          <div className="flex flex-wrap gap-4 text-xs text-[#ECECEF]">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={lora.use_fp8} onChange={(e) => setLora((p) => ({ ...p, use_fp8: e.target.checked }))} className="accent-[#F4F4F5]" />
              Use FP8
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={lora.gradient_checkpointing} onChange={(e) => setLora((p) => ({ ...p, gradient_checkpointing: e.target.checked }))} className="accent-[#F4F4F5]" />
              Gradient checkpointing (lower VRAM)
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-2">
            <button
              type="button"
              disabled={Boolean(busy) || isTraining || !lora.tensor_dir}
              onClick={() =>
                void run('Start LoRA', async () => {
                  await trainingApi.startLora(apiConfig, lora);
                  onNotify('LoRA training started.');
                  await refreshStatus();
                })
              }
              className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-medium bg-[#F4F4F5] text-[#0A0A0B] disabled:opacity-40"
            >
              {busy === 'Start LoRA' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 fill-current" />}
              Start LoRA training
            </button>
            <button
              type="button"
              disabled={Boolean(busy) || !lora.tensor_dir}
              onClick={() =>
                void run('Load tensor info', async () => {
                  const r = await trainingApi.loadTensorInfo(apiConfig, lora.tensor_dir);
                  setTensorInfo(r);
                  onNotify('Tensor info loaded.');
                })
              }
              className="px-3 py-2 rounded-md text-xs bg-[#1B1B1E] border border-white/[0.1] text-[#ECECEF]"
            >
              Inspect tensors
            </button>
          </div>
          {tensorInfo && (
            <pre className="p-3 rounded-md bg-[#09090A] border border-white/[0.07] text-[11px] font-mono text-[#A1A1AA] overflow-x-auto">
              {JSON.stringify(tensorInfo, null, 2)}
            </pre>
          )}
        </div>
      )}

      {/* LoKr Training */}
      {tab === 'lokr' && (
        <div className="rounded-lg bg-[#141416] border border-white/[0.08] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="font-display text-base font-semibold text-white">LoKr Training Config</h2>
              <p className="text-[11px] text-[#71717A]">Kronecker-adapter alternative to LoRA.</p>
            </div>
            <button
              type="button"
              onClick={() => void pick((d) => setLokr((p) => ({ ...p, tensor_dir: d })))}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs bg-[#1B1B1E] border border-white/[0.1] text-[#ECECEF]"
            >
              <FolderOpen className="w-3.5 h-3.5" /> Tensor dir
            </button>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Field label="Tensor dir" value={lokr.tensor_dir} onChange={(v) => setLokr((p) => ({ ...p, tensor_dir: v }))} />
            <Field label="Linear dim" type="number" value={lokr.lokr_linear_dim} onChange={(v) => setLokr((p) => ({ ...p, lokr_linear_dim: num(v, 64) }))} />
            <Field label="Linear alpha" type="number" value={lokr.lokr_linear_alpha} onChange={(v) => setLokr((p) => ({ ...p, lokr_linear_alpha: num(v, 128) }))} />
            <Field label="Factor (-1 auto)" type="number" value={lokr.lokr_factor} onChange={(v) => setLokr((p) => ({ ...p, lokr_factor: num(v, -1) }))} />
            <Field label="Learning rate" type="number" step="0.001" value={lokr.learning_rate} onChange={(v) => setLokr((p) => ({ ...p, learning_rate: num(v, 0.03) }))} />
            <Field label="Epochs" type="number" value={lokr.train_epochs} onChange={(v) => setLokr((p) => ({ ...p, train_epochs: num(v, 500) }))} />
            <Field label="Batch size" type="number" value={lokr.train_batch_size} onChange={(v) => setLokr((p) => ({ ...p, train_batch_size: num(v, 1) }))} />
            <Field label="Grad accum" type="number" value={lokr.gradient_accumulation} onChange={(v) => setLokr((p) => ({ ...p, gradient_accumulation: num(v, 4) }))} />
            <Field label="Save every N" type="number" value={lokr.save_every_n_epochs} onChange={(v) => setLokr((p) => ({ ...p, save_every_n_epochs: num(v, 5) }))} />
            <Field label="Shift" type="number" step="0.1" value={lokr.training_shift} onChange={(v) => setLokr((p) => ({ ...p, training_shift: num(v, 3) }))} />
            <Field label="Seed" type="number" value={lokr.training_seed} onChange={(v) => setLokr((p) => ({ ...p, training_seed: num(v, 42) }))} />
            <Field label="Output dir" value={lokr.output_dir} onChange={(v) => setLokr((p) => ({ ...p, output_dir: v }))} />
          </div>
          <div className="flex flex-wrap gap-4 text-xs text-[#ECECEF]">
            {([
              ['lokr_decompose_both', 'Decompose both'],
              ['lokr_use_tucker', 'Tucker'],
              ['lokr_use_scalar', 'Scalar calibration'],
              ['lokr_weight_decompose', 'DoRA mode'],
              ['gradient_checkpointing', 'Gradient checkpointing'],
            ] as const).map(([key, label]) => (
              <label key={key} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={Boolean(lokr[key])}
                  onChange={(e) => setLokr((p) => ({ ...p, [key]: e.target.checked }))}
                  className="accent-[#F4F4F5]"
                />
                {label}
              </label>
            ))}
          </div>
          <button
            type="button"
            disabled={Boolean(busy) || isTraining || !lokr.tensor_dir}
            onClick={() =>
              void run('Start LoKr', async () => {
                await trainingApi.startLokr(apiConfig, lokr);
                onNotify('LoKr training started.');
                await refreshStatus();
              })
            }
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-medium bg-[#F4F4F5] text-[#0A0A0B] disabled:opacity-40"
          >
            {busy === 'Start LoKr' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 fill-current" />}
            Start LoKr training
          </button>
        </div>
      )}

      {/* Export + log (shared) */}
      <div className="rounded-lg bg-[#141416] border border-white/[0.08] p-5 space-y-3">
        <h2 className="font-display text-base font-semibold text-white">Export Adapter &amp; Training Log</h2>
        <div className="flex flex-wrap gap-2">
          <input
            value={exportPath}
            onChange={(e) => setExportPath(e.target.value)}
            placeholder="Export destination path"
            className="flex-1 min-w-[220px] bg-[#0F0F11] border border-white/[0.1] rounded-md px-3 py-2 text-xs font-mono text-[#ECECEF]"
          />
          <button
            type="button"
            disabled={Boolean(busy) || !exportPath}
            onClick={() =>
              void run('Export LoRA', async () => {
                await trainingApi.exportLora(apiConfig, exportPath, lora.lora_output_dir);
                onNotify(`Exported adapter to ${exportPath}`);
              })
            }
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs bg-[#1B1B1E] border border-white/[0.1] text-[#ECECEF] disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" /> Export LoRA
          </button>
        </div>
        {status?.training_log && (
          <pre className="h-[160px] overflow-y-auto p-3 rounded-md bg-[#09090A] border border-white/[0.07] text-[11px] font-mono text-[#A1A1AA] whitespace-pre-wrap">
            {status.training_log}
          </pre>
        )}
        {status?.error && (
          <div className="flex items-start gap-2 p-3 rounded-md bg-[#E5484D]/10 border border-[#E5484D]/30 text-[11.5px] text-[#FF9EA1]">
            <AlertTriangle className="w-4 h-4 shrink-0" /> {status.error}
          </div>
        )}
        {Array.isArray(status?.loss_history) && status.loss_history.length > 0 && (
          <div className="flex items-center gap-2 text-[11px] font-mono text-[#67CE9A]">
            <CheckCircle2 className="w-3.5 h-3.5" />
            {status.loss_history.length} loss points recorded
            {typeof status.estimated_time_remaining === 'number' && status.estimated_time_remaining > 0
              ? ` · ETA ~${Math.round(status.estimated_time_remaining)}s`
              : ''}
          </div>
        )}
      </div>
    </div>
  );
};
