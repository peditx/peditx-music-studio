import React, { useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Download,
  HardDrive,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Server,
  Sliders,
  Sparkles,
  Star,
  Trash2,
} from 'lucide-react';
import type {
  AceModelSpec,
  ApiConnectionConfig,
  LoraAdapter,
} from '../types/studio';

interface ModelsViewProps {
  models: AceModelSpec[];
  loras: LoraAdapter[];
  activeModelId: string;
  activeLmId: string;
  vramGb: number;
  apiConfig: ApiConnectionConfig;
  initialSection?: SettingsSection;
  onSelectVram: (gb: number) => void;
  onLoadModel: (model: AceModelSpec) => void;
  onDownloadModel: (modelId: string) => void;
  onRemoveModel: (modelId: string) => void;
  onToggleLora: (id: string) => void;
  onUpdateLoraScale: (id: string, scale: number) => void;
  onAddLora: (name: string, path: string, baseModel: string) => void;
  onUpdateApiConfig: (patch: Partial<ApiConnectionConfig>) => void;
  onTestApiConnection: () => Promise<boolean>;
  onRefreshModels: () => Promise<void>;
  onScanDataset: (dir: string) => Promise<{ count: number; samples: string[] }>;
  onOpenTraining: () => void;
  onNotify: (msg: string) => void;
}

export type SettingsSection =
  | 'all'
  | 'dit'
  | 'dit-xl'
  | 'lm'
  | 'core'
  | 'api'
  | 'loras'
  | 'training'
  | 'hardware';

function getFitStatus(model: AceModelSpec, vramGb: number): {
  label: string;
  color: string;
  bg: string;
} {
  if (!vramGb || vramGb <= 0) {
    return { label: 'VRAM unknown', color: '#A1A1AA', bg: 'rgba(161,161,170,0.12)' };
  }
  if (vramGb >= model.vramRecommendedGb) {
    return { label: 'Runs Well', color: '#30A46C', bg: 'rgba(48,164,108,0.12)' };
  }
  if (vramGb >= model.vramMinGb) {
    return { label: 'Tight Fit', color: '#FBBF24', bg: 'rgba(251,191,36,0.12)' };
  }
  if (vramGb >= model.vramMinGb - 2) {
    return { label: 'Needs Offload', color: '#FB923C', bg: 'rgba(251,146,60,0.12)' };
  }
  return { label: 'Too Large', color: '#F87171', bg: 'rgba(248,113,113,0.12)' };
}

function getHfCommand(modelId: string): string {
  return `huggingface-cli download ACE-Step/${modelId} --local-dir ./checkpoints/${modelId}`;
}

export const ModelsView: React.FC<ModelsViewProps> = ({
  models,
  loras,
  activeModelId,
  activeLmId,
  vramGb,
  apiConfig,
  initialSection = 'all',
  onSelectVram,
  onLoadModel,
  onDownloadModel,
  onRemoveModel,
  onToggleLora,
  onUpdateLoraScale,
  onAddLora,
  onUpdateApiConfig,
  onTestApiConnection,
  onRefreshModels,
  onScanDataset,
  onOpenTraining,
  onNotify,
}) => {
  const [section, setSection] = useState<SettingsSection>(initialSection);

  React.useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  const [filterTab, setFilterTab] = useState<'all' | 'downloaded' | 'available'>('all');
  const [search, setSearch] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [downloading, setDownloading] = useState<Record<string, number>>({});

  // LoRA & Training state
  const [newLoraName, setNewLoraName] = useState('');
  const [newLoraPath, setNewLoraPath] = useState('');
  const [datasetDir, setDatasetDir] = useState('./datasets/my_songs');
  const [scanningDataset, setScanningDataset] = useState(false);
  const [datasetResult, setDatasetResult] = useState<{ count: number; samples: string[] } | null>(null);
  const [trainType, setTrainType] = useState<'sound' | 'planner'>('sound');
  const [loraRank, setLoraRank] = useState(16);
  const [loraAlpha, setLoraAlpha] = useState(32);
  const [trainEpochs, setTrainEpochs] = useState(40);
  const [trainLr, setTrainLr] = useState('1e-4');
  const [lmBackend, setLmBackend] = useState<'vllm' | 'pt' | 'mlx'>('pt');

  const downloadedModels = useMemo(() => models.filter((m) => m.downloaded), [models]);
  const totalDownloadedGb = useMemo(
    () => downloadedModels.reduce((sum, m) => sum + m.sizeGb, 0),
    [downloadedModels]
  );

  const ditModels = useMemo(
    () => models.filter((m) => m.category === 'dit' || m.category === 'dit-xl'),
    [models]
  );
  const lmModels = useMemo(() => models.filter((m) => m.category === 'lm'), [models]);

  const activeDit = models.find((m) => m.id === activeModelId) || ditModels[0];
  const activeLm = models.find((m) => m.id === activeLmId) || lmModels[0];
  const usedVramGb = Number(
    ((activeDit?.vramMinGb || 0) * 0.72 + (activeLm?.vramMinGb || 0) * 0.65).toFixed(1)
  );
  const freeVramGb = Math.max(0, Number((vramGb - usedVramGb).toFixed(1)));

  const filterList = (list: AceModelSpec[]) => {
    const q = search.trim().toLowerCase();
    return list.filter((m) => {
      if (filterTab === 'downloaded' && !m.downloaded) return false;
      if (filterTab === 'available' && m.downloaded) return false;
      if (q) {
        const hay = `${m.name} ${m.id} ${m.architecture} ${m.description}`.toLowerCase();
        return hay.includes(q);
      }
      return true;
    });
  };

  const groups = useMemo(() => {
    const allGroups: {
      id: SettingsSection;
      title: string;
      subtitle: string;
      items: AceModelSpec[];
    }[] = [
      {
        id: 'dit',
        title: 'DiT Audio Decoders (2B)',
        subtitle: 'Standard diffusion transformers for fast generation, SFT quality, and Base stem editing.',
        items: filterList(models.filter((m) => m.category === 'dit')),
      },
      {
        id: 'dit-xl',
        title: 'XL High-Fidelity Decoders (4B)',
        subtitle: 'Larger 4B-parameter models with deeper low-end and stereo imaging (12GB+ VRAM).',
        items: filterList(models.filter((m) => m.category === 'dit-xl')),
      },
      {
        id: 'lm',
        title: '5Hz LM Planners (Qwen3)',
        subtitle: 'Plans song structure, BPM, key, and Chain-of-Thought captions before diffusion.',
        items: filterList(models.filter((m) => m.category === 'lm')),
      },
      {
        id: 'core',
        title: 'Core Checkpoints (VAE & Text Encoder)',
        subtitle: 'Shared multilingual embeddings and 48kHz stereo codec required by all pipelines.',
        items: filterList(models.filter((m) => m.category === 'core')),
      },
    ];

    if (section === 'all') return allGroups.filter((g) => g.items.length > 0);
    return allGroups.filter((g) => g.id === section);
  }, [models, section, filterTab, search]);

  const startDownload = (model: AceModelSpec) => {
    if (downloading[model.id] !== undefined) return;
    setDownloading((prev) => ({ ...prev, [model.id]: 6 }));
    onNotify(`Preparing ${model.name} (${model.sizeGb} GB)...`);

    let pct = 6;
    const timer = window.setInterval(() => {
      pct = Math.min(100, pct + Math.floor(Math.random() * 20) + 14);
      setDownloading((prev) => ({ ...prev, [model.id]: pct }));
      if (pct >= 100) {
        window.clearInterval(timer);
        window.setTimeout(() => {
          onDownloadModel(model.id);
          setDownloading((prev) => {
            const copy = { ...prev };
            delete copy[model.id];
            return copy;
          });
          onNotify(`${model.name} is ready to activate.`);
        }, 250);
      }
    }, 260);
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefreshModels();
    } finally {
      setRefreshing(false);
    }
  };

  const modelNav: { id: SettingsSection; label: string; count: number; icon: React.ReactNode }[] = [
    { id: 'all', label: 'All Models', count: models.length, icon: <Sparkles className="w-4 h-4" /> },
    {
      id: 'dit',
      label: 'DiT Decoders (2B)',
      count: models.filter((m) => m.category === 'dit').length,
      icon: <Cpu className="w-4 h-4" />,
    },
    {
      id: 'dit-xl',
      label: 'XL Series (4B)',
      count: models.filter((m) => m.category === 'dit-xl').length,
      icon: <Star className="w-4 h-4" />,
    },
    {
      id: 'lm',
      label: '5Hz LM Planners',
      count: models.filter((m) => m.category === 'lm').length,
      icon: <Sliders className="w-4 h-4" />,
    },
    {
      id: 'core',
      label: 'Core (VAE / Embed)',
      count: models.filter((m) => m.category === 'core').length,
      icon: <HardDrive className="w-4 h-4" />,
    },
  ];

  const settingsNav: { id: SettingsSection; label: string; count?: number; icon: React.ReactNode }[] = [
    { id: 'api', label: 'API Server', icon: <Server className="w-4 h-4" /> },
    { id: 'hardware', label: 'VRAM & Backends', icon: <HardDrive className="w-4 h-4" /> },
    { id: 'loras', label: 'LoRA Adapters', count: loras.length, icon: <Link2 className="w-4 h-4" /> },
    { id: 'training', label: 'LoRA Training', icon: <Sparkles className="w-4 h-4" /> },
  ];

  const isModelView =
    section === 'all' || section === 'dit' || section === 'dit-xl' || section === 'lm' || section === 'core';

  return (
    <div className="flex flex-col lg:flex-row h-full min-h-0 bg-[#0F0F11] overflow-hidden">
      {/* Separated Left Navigation Rail: Models vs Settings */}
      <aside className="lg:w-[248px] shrink-0 bg-[#0F0F11] border-b lg:border-b-0 lg:border-r border-white/[0.08] p-3.5 flex lg:flex-col gap-4 overflow-x-auto lg:overflow-y-auto">
        <div className="flex lg:flex-col gap-1 shrink-0">
          <p className="hidden lg:block px-3 pb-1.5 text-[11px] font-semibold text-[#71717A]">
            Model Library
          </p>
          {modelNav.map((item) => {
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={`flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-lg text-[13px] font-medium transition-colors whitespace-nowrap shrink-0 border ${
                  active
                    ? 'bg-[#F4F4F5]/22 text-white border-white/22'
                    : 'text-[#A1A1AA] hover:text-white hover:bg-white/[0.04] border-transparent'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  {item.icon}
                  {item.label}
                </span>
                <span className="font-mono text-xs text-[#71717A]">{item.count}</span>
              </button>
            );
          })}
        </div>

        <div className="hidden lg:block border-t border-white/[0.08]" />

        <div className="flex lg:flex-col gap-1 shrink-0">
          <p className="hidden lg:block px-3 pb-1.5 text-[11px] font-semibold text-[#71717A]">
            Engine Settings
          </p>
          {settingsNav.map((item) => {
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={`flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-lg text-[13px] font-medium transition-colors whitespace-nowrap shrink-0 border ${
                  active
                    ? 'bg-[#F4F4F5]/22 text-white border-white/22'
                    : 'text-[#A1A1AA] hover:text-white hover:bg-white/[0.04] border-transparent'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  {item.icon}
                  {item.label}
                </span>
                {item.count !== undefined && (
                  <span className="font-mono text-xs text-[#71717A]">{item.count}</span>
                )}
              </button>
            );
          })}
        </div>
      </aside>

      {/* Main Content Scroll Viewport */}
      <div className="flex-1 min-w-0 overflow-y-auto p-6 lg:p-8 space-y-7">
        {/* ALWAYS-VISIBLE Active Model Stack Selector Bar */}
        <section className="bg-[#141416] border border-white/[0.09] rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-white">Active ACE-Step 1.5 Pipeline</h2>
              <p className="text-xs text-[#7E7E87] mt-0.5">
                Pick which DiT Decoder and 5Hz LM Planner are active across Create, Stems, and Lyrics Lab.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  void handleRefresh();
                }}
                disabled={refreshing}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium bg-[#222226] hover:bg-[#323238] border border-white/[0.09] text-white transition-colors whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                Sync Server
              </button>
              <button
                type="button"
                onClick={() => setSection('api')}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md text-xs font-semibold bg-[#F4F4F5] hover:bg-white text-[#09090B] transition-colors whitespace-nowrap"
              >
                <Server className="w-3.5 h-3.5" />
                {apiConfig.status === 'connected' ? 'API Connected' : 'Connect API'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Active DiT Selector */}
            <div className="space-y-1.5">
              <label
                htmlFor="active-dit-select"
                className="text-xs font-medium text-[#B8B8C0] block"
              >
                DiT Audio Decoder
              </label>
              <select
                id="active-dit-select"
                value={activeModelId}
                onChange={(e) => {
                  const found = models.find((m) => m.id === e.target.value);
                  if (found) {
                    if (!found.downloaded) onDownloadModel(found.id);
                    onLoadModel(found);
                  }
                }}
                className="w-full bg-[#09090A] border border-white/[0.12] rounded-xl px-3.5 py-2.5 text-[13px] font-medium text-white focus:border-white/45"
              >
                {ditModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.downloaded ? 'Downloaded' : `${m.sizeGb} GB`})
                  </option>
                ))}
              </select>
            </div>

            {/* Active 5Hz LM Selector */}
            <div className="space-y-1.5">
              <label
                htmlFor="active-lm-select"
                className="text-xs font-medium text-[#B8B8C0] block"
              >
                5Hz LM Planner
              </label>
              <select
                id="active-lm-select"
                value={activeLmId}
                onChange={(e) => {
                  const found = models.find((m) => m.id === e.target.value);
                  if (found) {
                    if (!found.downloaded) onDownloadModel(found.id);
                    onLoadModel(found);
                  }
                }}
                className="w-full bg-[#09090A] border border-white/[0.12] rounded-xl px-3.5 py-2.5 text-[13px] font-medium text-white focus:border-white/45"
              >
                {lmModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.downloaded ? 'Downloaded' : `${m.sizeGb} GB`})
                  </option>
                ))}
              </select>
            </div>

            {/* VRAM Tier Selector */}
            <div className="space-y-1.5">
              <label
                htmlFor="quick-vram-select"
                className="text-xs font-medium text-[#B8B8C0] block"
              >
                GPU VRAM & Backend
              </label>
              <div className="grid grid-cols-2 gap-2">
                <select
                  id="quick-vram-select"
                  value={vramGb}
                  onChange={(e) => onSelectVram(Number(e.target.value))}
                  className="bg-[#09090A] border border-white/[0.12] rounded-xl px-3 py-2.5 text-[13px] font-mono text-white"
                >
                  {Array.from(new Set([6, 8, 10, 12, 16, 24, 48, ...(vramGb > 0 ? [Math.round(vramGb)] : [])]))
                    .sort((a, b) => a - b)
                    .map((gb) => (
                      <option key={gb} value={gb}>
                        {gb} GB VRAM
                      </option>
                    ))}
                </select>
                <select
                  aria-label="Execution backend"
                  value={lmBackend}
                  onChange={(e) => setLmBackend(e.target.value as 'vllm' | 'pt' | 'mlx')}
                  className="bg-[#09090A] border border-white/[0.12] rounded-xl px-3 py-2.5 text-[13px] font-mono text-white"
                >
                  <option value="vllm" disabled>vLLM (not installed)</option>
                  <option value="pt">PyTorch</option>
                  <option value="mlx" disabled>MLX (macOS only)</option>
                </select>
              </div>
            </div>
          </div>

          {/* VRAM & Storage Bars */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5 pt-2 border-t border-white/[0.07]">
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-[#B8B8C0] font-medium">Rough VRAM estimate (not measured)</span>
                <span className="font-mono tabular-nums text-[#30A46C]">
                  {freeVramGb} GB free / {vramGb} GB
                </span>
              </div>
              <div className="h-2.5 rounded-full bg-white/[0.08] overflow-hidden">
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${vramGb > 0 ? Math.min(100, (usedVramGb / vramGb) * 100) : 0}%`,
                    background:
                      usedVramGb > vramGb * 0.88
                        ? '#F87171'
                        : 'linear-gradient(90deg, #30A46C, #4CC38A)',
                  }}
                />
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-[#B8B8C0] font-medium">Checkpoint Disk Storage</span>
                <span className="font-mono tabular-nums text-[#30A46C]">
                  {totalDownloadedGb.toFixed(1)} GB downloaded (disk free: see Setup)
                </span>
              </div>
              <div className="h-2.5 rounded-full bg-white/[0.08] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[#F4F4F5] transition-all duration-300"
                  style={{
                    width: `${Math.min(100, totalDownloadedGb * 2)}%`,
                  }}
                />
              </div>
            </div>
          </div>
        </section>

        {/* MODELS VIEW WITH CLEAR CATEGORY SEPARATION */}
        {isModelView && (
          <div className="space-y-7">
            {/* Filter Tabs + Search Row */}
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-1.5 p-1 rounded-xl bg-[#141416] border border-white/[0.08]">
                {(
                  [
                    { id: 'all', label: `All (${models.length})` },
                    { id: 'downloaded', label: `Downloaded (${downloadedModels.length})` },
                    { id: 'available', label: `Not Downloaded (${models.length - downloadedModels.length})` },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setFilterTab(t.id)}
                    className={`px-3.5 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                      filterTab === t.id
                        ? 'bg-[#36363D] text-white'
                        : 'text-[#8B8B94] hover:text-white'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              <div className="relative w-full sm:w-80">
                <Search className="w-4 h-4 text-[#71717A] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search models, variants, architectures..."
                  className="w-full bg-[#141416] border border-white/[0.09] rounded-xl pl-10 pr-4 py-2.5 text-[13px] text-white placeholder-[#63636C] focus:border-white/45"
                />
              </div>
            </div>

            {groups.length === 0 ? (
              <div className="p-10 rounded-lg bg-[#141416] border border-white/[0.08] text-center space-y-2">
                <p className="text-sm font-semibold text-white">No matching models</p>
                <p className="text-xs text-[#7E7E87]">
                  Try clearing your search or switching back to the All tab.
                </p>
              </div>
            ) : (
              groups.map((group) => (
                <section key={group.id} className="space-y-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-2 pb-2.5 border-b border-white/[0.08]">
                    <div>
                      <h2 className="text-lg font-display font-bold text-white">
                        {group.title}
                      </h2>
                      <p className="text-xs text-[#7E7E87] mt-0.5">{group.subtitle}</p>
                    </div>
                    <span className="text-xs font-mono text-[#7E7E87]">
                      {group.items.length} checkpoint{group.items.length === 1 ? '' : 's'}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-5">
                    {group.items.map((model) => {
                      const isSelected =
                        model.id === activeModelId ||
                        model.id === activeLmId ||
                        model.category === 'core';
                      const fit = getFitStatus(model, vramGb);
                      const dlPct = downloading[model.id];
                      const isDl = dlPct !== undefined;

                      return (
                        <article
                          key={model.id}
                          className={`flex flex-col rounded-lg overflow-hidden bg-[#141416] border transition-all ${
                            isSelected && model.category !== 'core'
                              ? 'border-white/35'
                              : 'border-white/[0.09] hover:border-white/25'
                          }`}
                        >
                          {/* Bold Gradient Card Header */}
                          <div
                            className="relative h-28 px-5 py-4 flex flex-col justify-between"
                            style={{ background: model.gradient }}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-mono text-white/95 font-medium">
                                {model.familyLabel}
                              </span>
                              <div className="flex items-center gap-2">
                                {model.topPick && (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-black/35 text-white">
                                    <Star className="w-3 h-3 fill-current" />
                                    Top Pick
                                  </span>
                                )}
                                {model.id === activeModelId || model.id === activeLmId ? (
                                  <CheckCircle2 className="w-5 h-5 text-white drop-shadow" />
                                ) : null}
                              </div>
                            </div>
                            <h3 className="text-lg font-display font-bold text-white leading-tight truncate">
                              {model.name}
                            </h3>
                          </div>

                          {/* Card Body */}
                          <div className="flex-1 flex flex-col p-5 gap-3.5">
                            <div className="flex flex-wrap items-center gap-2 text-xs font-mono tabular-nums">
                              <span className="text-white font-semibold">{model.sizeGb} GB</span>
                              <span className="text-[#4A4A52]">·</span>
                              <span
                                className="px-2 py-0.5 rounded-md font-semibold"
                                style={{ color: fit.color, backgroundColor: fit.bg }}
                              >
                                {fit.label}
                              </span>
                              <span className="text-[#4A4A52]">·</span>
                              <span className="text-[#A1A1AA]">{model.architecture}</span>
                            </div>

                            <p className="text-[13px] leading-relaxed text-[#A1A1AA] flex-1">
                              {model.description}
                            </p>

                            <div className="text-xs text-[#75757E]">
                              Tasks: {model.supportsTasks.join(', ')}
                            </div>

                            {/* Download progress bar when active */}
                            {isDl && (
                              <div className="space-y-1.5 pt-1">
                                <div className="flex justify-between text-xs font-mono tabular-nums text-[#E4E4E7]">
                                  <span className="flex items-center gap-1.5">
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    Downloading...
                                  </span>
                                  <span>{dlPct}%</span>
                                </div>
                                <div className="h-2 rounded-full bg-white/[0.08] overflow-hidden">
                                  <div
                                    className="h-full rounded-full bg-[#F4F4F5] transition-all duration-200"
                                    style={{ width: `${dlPct}%` }}
                                  />
                                </div>
                              </div>
                            )}

                            {/* Action Row */}
                            <div className="pt-2 flex items-center gap-2">
                              {model.category === 'core' ? (
                                <span className="flex-1 inline-flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-xs font-semibold bg-[#30A46C]/12 text-[#67CE9A] border border-[#30A46C]/25">
                                  <Check className="w-3.5 h-3.5" />
                                  {model.downloaded ? 'Required · Downloaded' : 'Required · Not downloaded'}
                                </span>
                              ) : model.downloaded ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => onLoadModel(model)}
                                    disabled={model.id === activeModelId || model.id === activeLmId}
                                    className={`flex-1 py-2.5 px-4 rounded-xl text-xs font-semibold transition-colors ${
                                      model.id === activeModelId || model.id === activeLmId
                                        ? 'bg-[#F4F4F5]/22 text-[#F4F4F5] border border-white/25 cursor-default'
                                        : 'bg-[#F4F4F5] hover:bg-white text-[#09090B]'
                                    }`}
                                  >
                                    {model.id === activeModelId || model.id === activeLmId
                                      ? 'Active Model'
                                      : 'Select for Session'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => onRemoveModel(model.id)}
                                    title="Open Setup → Model Loading to initialize this model in the service"
                                    className="px-2.5 py-2.5 rounded-xl text-[11px] bg-white/[0.05] hover:bg-white/[0.1] text-[#D4D4D8] border border-white/[0.08]"
                                  >
                                    Init
                                  </button>
                                  {model.id !== activeModelId && model.id !== activeLmId && (
                                    <button
                                      type="button"
                                      onClick={() => onRemoveModel(model.id)}
                                      title="Remove downloaded checkpoint"
                                      aria-label={`Remove ${model.name}`}
                                      className="p-2.5 rounded-xl bg-white/[0.05] hover:bg-[#F87171]/20 text-[#94949D] hover:text-[#FCA5A5] border border-white/[0.08] transition-colors"
                                    >
                                      <Trash2 className="w-4 h-4" />
                                    </button>
                                  )}
                                </>
                              ) : (
                                <button
                                  type="button"
                                  disabled={isDl}
                                  onClick={() => startDownload(model)}
                                  className="flex-1 inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-md text-xs font-semibold bg-white/[0.09] hover:bg-[#F4F4F5] text-white hover:text-[#09090B] transition-colors disabled:opacity-60"
                                >
                                  <Download className="w-4 h-4" />
                                  Download ({model.sizeGb} GB)
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={() => {
                                  const cmd = getHfCommand(model.id);
                                  navigator.clipboard?.writeText(cmd).catch(() => {});
                                  onNotify('Copied huggingface-cli download command.');
                                }}
                                title="Copy Hugging Face CLI download command"
                                aria-label={`Copy download command for ${model.name}`}
                                className="p-2.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.12] text-[#A1A1AA] hover:text-white border border-white/[0.08] transition-colors"
                              >
                                <Copy className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </section>
              ))
            )}
          </div>
        )}

        {/* API Server Settings */}
        {section === 'api' && (
          <div className="max-w-3xl space-y-6">
            <div>
              <h1 className="text-2xl font-display font-bold text-white">ACE-Step 1.5 API Server</h1>
              <p className="text-sm text-[#7E7E87] mt-1">
                Connect directly to your running <code className="font-mono text-[#E4E4E7]">api_server.py</code> backend for real GPU generation and live audio streaming.
              </p>
            </div>

            <div className="bg-[#141416] border border-white/[0.09] rounded-lg p-6 space-y-5">
              <div className="space-y-2">
                <label className="text-xs font-medium text-[#CFCFD4] block" htmlFor="api-base-url">
                  Server Base URL
                </label>
                <input
                  id="api-base-url"
                  type="url"
                  value={apiConfig.baseUrl}
                  onChange={(e) => onUpdateApiConfig({ baseUrl: e.target.value })}
                  placeholder="http://localhost:8001"
                  className="w-full bg-[#09090A] border border-white/[0.12] rounded-xl px-4 py-2.5 text-sm font-mono text-white focus:border-white/45"
                />
              </div>

              <div className="space-y-2">
                <label className="text-xs font-medium text-[#CFCFD4] block" htmlFor="api-key-opt">
                  API Key (Optional)
                </label>
                <input
                  id="api-key-opt"
                  type="password"
                  value={apiConfig.apiKey}
                  onChange={(e) => onUpdateApiConfig({ apiKey: e.target.value })}
                  placeholder="Leave blank for unauthenticated local server"
                  className="w-full bg-[#09090A] border border-white/[0.12] rounded-xl px-4 py-2.5 text-sm font-mono text-white focus:border-white/45"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
                <label className="flex items-center gap-2.5 text-sm text-[#CFCFD4]">
                  <input
                    type="checkbox"
                    checked={apiConfig.enabled}
                    onChange={(e) => onUpdateApiConfig({ enabled: e.target.checked })}
                    className="accent-[#F4F4F5] w-4 h-4"
                  />
                  Use live API server for song generation
                </label>

                <button
                  type="button"
                  onClick={() => {
                    void onTestApiConnection();
                  }}
                  disabled={apiConfig.status === 'checking'}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-md text-sm font-semibold bg-[#F4F4F5] hover:bg-white text-[#09090B] disabled:opacity-60"
                >
                  {apiConfig.status === 'checking' && <Loader2 className="w-4 h-4 animate-spin" />}
                  Test Connection
                </button>
              </div>

              {apiConfig.lastMessage && (
                <div
                  className={`p-4 rounded-xl text-xs border ${
                    apiConfig.status === 'connected'
                      ? 'bg-[#30A46C]/10 border-[#30A46C]/30 text-[#67CE9A]'
                      : apiConfig.status === 'error'
                      ? 'bg-[#F87171]/10 border-[#F87171]/30 text-[#FCA5A5]'
                      : 'bg-white/[0.04] border-white/[0.08] text-[#B8B8C0]'
                  }`}
                >
                  {apiConfig.lastMessage}
                </div>
              )}
            </div>

            <div className="bg-[#141416] border border-white/[0.09] rounded-lg p-6 space-y-3">
              <h2 className="text-sm font-semibold text-white">Start ACE-Step 1.5 locally</h2>
              <pre className="p-4 rounded-xl bg-[#09090A] border border-white/[0.07] text-xs font-mono text-[#E4E4E7] overflow-x-auto leading-relaxed">
{`git clone https://github.com/ACE-Music/ACE-Step-1.5
cd ACE-Step-1.5
uv run acestep-api --host 0.0.0.0 --port 8001`}
              </pre>
            </div>
          </div>
        )}

        {/* LoRA Adapters */}
        {section === 'loras' && (
          <div className="max-w-3xl space-y-6">
            <div>
              <h1 className="text-2xl font-display font-bold text-white">LoRA Adapters</h1>
              <p className="text-sm text-[#7E7E87] mt-1">
                Load and adjust strength for fine-tuned style and instrument LoRA adapters.
              </p>
            </div>

            <div className="space-y-4">
              {loras.map((lora) => (
                <div
                  key={lora.id}
                  className="bg-[#141416] border border-white/[0.09] rounded-lg p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2.5">
                      <h3 className="text-sm font-semibold text-white">{lora.name}</h3>
                      <span className="text-xs font-mono text-[#7E7E87]">{lora.baseModel}</span>
                    </div>
                    <p className="text-xs text-[#94949D]">{lora.description}</p>
                    <p className="text-xs font-mono text-[#63636C] truncate">{lora.path}</p>
                  </div>

                  <div className="flex items-center gap-4 shrink-0">
                    <div className="w-32 space-y-1.5">
                      <div className="flex justify-between text-xs font-mono tabular-nums text-[#CFCFD4]">
                        <span>Scale</span>
                        <span>{lora.scale.toFixed(2)}</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={2}
                        step={0.05}
                        value={lora.scale}
                        onChange={(e) => onUpdateLoraScale(lora.id, Number(e.target.value))}
                        className="w-full studio-slider"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => onToggleLora(lora.id)}
                      className={`px-4 py-2 rounded-xl text-xs font-semibold border transition-colors whitespace-nowrap ${
                        lora.enabled
                          ? 'bg-[#F4F4F5] border-white/45 text-[#09090B]'
                          : 'bg-white/[0.06] border-white/[0.1] text-[#CFCFD4] hover:text-white'
                      }`}
                    >
                      {lora.enabled ? 'Enabled' : 'Enable'}
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="bg-[#141416] border border-white/[0.09] rounded-lg p-5 space-y-3.5">
              <h3 className="text-sm font-semibold text-white">Register Local LoRA</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  value={newLoraName}
                  onChange={(e) => setNewLoraName(e.target.value)}
                  placeholder="Adapter display name"
                  className="bg-[#09090A] border border-white/[0.1] rounded-xl px-3.5 py-2.5 text-xs text-white"
                />
                <input
                  type="text"
                  value={newLoraPath}
                  onChange={(e) => setNewLoraPath(e.target.value)}
                  placeholder="loras/my_style.safetensors"
                  className="bg-[#09090A] border border-white/[0.1] rounded-xl px-3.5 py-2.5 text-xs font-mono text-white"
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  if (!newLoraName.trim() || !newLoraPath.trim()) return;
                  onAddLora(newLoraName.trim(), newLoraPath.trim(), activeModelId);
                  setNewLoraName('');
                  setNewLoraPath('');
                }}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-md text-xs font-semibold bg-white/[0.09] hover:bg-[#F4F4F5] text-white hover:text-[#09090B] transition-colors"
              >
                <Plus className="w-4 h-4" />
                Add Adapter
              </button>
            </div>
          </div>
        )}

        {/* LoRA Training -> full real Training console */}
        {section === 'training' && (
          <div className="max-w-3xl space-y-6">
            <div>
              <h1 className="text-2xl font-display font-bold text-white">LoRA / LoKr Training</h1>
              <p className="text-sm text-[#7E7E87] mt-1">
                Dataset builder, auto-labeling, tensor preprocessing and real adapter training via
                the ACE-Step REST API (<code className="font-mono text-[#E4E4E7]">/v1/dataset/*</code>,{' '}
                <code className="font-mono text-[#E4E4E7]">/v1/training/*</code>).
              </p>
              <button
                type="button"
                onClick={onOpenTraining}
                className="mt-4 inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-medium bg-[#F4F4F5] text-[#0A0A0B] hover:bg-white"
              >
                Open Training Console →
              </button>
            </div>
          </div>
        )}

        {/* Hardware & Backends */}
        {section === 'hardware' && (
          <div className="max-w-3xl space-y-6">
            <div>
              <h1 className="text-2xl font-display font-bold text-white">VRAM & Inference Backends</h1>
              <p className="text-sm text-[#7E7E87] mt-1">
                Choose your hardware tier and inference engine so model fit indicators stay accurate.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              {(
                [
                  { id: 'vllm', title: 'vLLM (not installed)', desc: 'nano-vllm is not bundled; engine runs PyTorch LM backend' },
                  { id: 'pt', title: 'PyTorch (pt)', desc: 'Universal fallback with CPU offload' },
                  { id: 'mlx', title: 'MLX (Apple)', desc: 'Native macOS M-series unified memory' },
                ] as const
              ).map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => b.id === 'pt' && setLmBackend(b.id)}
                  className={`p-5 rounded-lg border text-left transition-colors ${
                    lmBackend === b.id
                      ? 'bg-white/[0.12] border-white/35 text-white'
                      : 'bg-[#141416] border-white/[0.09] text-[#B8B8C0] hover:border-white/25 hover:text-white'
                  }`}
                >
                  <div className="text-sm font-semibold">{b.title}</div>
                  <div className="text-xs text-[#94949D] mt-1.5">{b.desc}</div>
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
              {[6, 8, 10, 12, 16, 24].map((gb) => (
                <button
                  key={gb}
                  type="button"
                  onClick={() => onSelectVram(gb)}
                  className={`p-5 rounded-lg border text-left transition-colors ${
                    vramGb === gb
                      ? 'bg-white/[0.12] border-white/35 text-white'
                      : 'bg-[#141416] border-white/[0.09] text-[#B8B8C0] hover:border-white/25 hover:text-white'
                  }`}
                >
                  <div className="text-xl font-mono font-bold tabular-nums">{gb} GB</div>
                  <div className="text-xs text-[#94949D] mt-1.5">
                    {gb <= 6
                      ? 'Turbo, no LM (tier2)'
                      : gb <= 12
                      ? 'Turbo/Base + 0.6B LM (tier3-4)'
                      : gb <= 16
                      ? 'Base + 1.7B LM (tier5-6a)'
                      : 'XL + 1.7B LM (tier6b)'}
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
