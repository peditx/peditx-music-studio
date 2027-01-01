import { ChangeEvent, useEffect, useState } from 'react';
import { Download, RotateCcw, Upload } from 'lucide-react';
import { LanguageMode, Project, StudioWorkspaceState } from './types';
import {
  clearAllAudioBlobs,
  downloadTextFile,
  formatBytes,
  getAudioStorageSummary,
} from './util';
import { buildCsvExport, buildJsonlManifest } from './util';
import { t } from './i18n';

interface ExportSettingsViewProps {
  workspace: StudioWorkspaceState;
  activeProject: Project;
  language: LanguageMode;
  onToggleLanguage: () => void;
  onImportWorkspace: (state: StudioWorkspaceState) => void;
  onResetWorkspace: () => void;
}

export function ExportSettingsView({
  workspace,
  activeProject,
  language,
  onToggleLanguage,
  onImportWorkspace,
  onResetWorkspace,
}: ExportSettingsViewProps) {
  const copy = t(language);
  const accentColor = activeProject.track === 'spoken' ? '#F4F4F5' : '#B4B8C0';
  const [audioStats, setAudioStats] = useState({ count: 0, totalBytes: 0 });
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    getAudioStorageSummary().then(setAudioStats);
  }, [workspace.projects]);

  const jsonSizeBytes = new Blob([JSON.stringify(workspace)]).size;

  const notify = (msg: string) => {
    setMessage(msg);
    window.setTimeout(() => setMessage(null), 3000);
  };

  const handleImportJson = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as StudioWorkspaceState;
        if (!Array.isArray(parsed.projects) || parsed.projects.length === 0) {
          throw new Error('Invalid backup structure');
        }
        onImportWorkspace(parsed);
        notify('Workspace backup imported successfully.');
      } catch {
        notify('Could not read backup JSON file.');
      }
    };
    reader.readAsText(file);
  };

  const handleReset = async () => {
    await clearAllAudioBlobs().catch(() => undefined);
    onResetWorkspace();
    setAudioStats({ count: 0, totalBytes: 0 });
    notify('Profiles stay in the install folder until you delete one below.');
  };

  return (
    <div className="space-y-6 max-w-5xl">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight text-[#F1F2F4]">
          {copy.nav.export}
        </h1>
        <p className="text-[14px] text-[#8E96A4] mt-1">
          Export clean dataset manifests, training configurations, and local workspace backups.
        </p>
      </div>

      {message ? (
        <div className="px-4 py-3 rounded-lg border border-white/[0.12] bg-white/[0.04] text-[13px] text-[#F1F2F4]">
          {message}
        </div>
      ) : null}

      {/* Project Exports */}
      <section className="rounded-xl border border-white/[0.08] bg-[#0D0D0F] p-6 space-y-5">
        <div>
          <h2 className="font-display text-[16px] font-semibold text-[#F1F2F4]">
            Export Active Project — {activeProject.name}
          </h2>
          <p className="text-[12.5px] text-[#8E96A4] mt-0.5">
            Track: {activeProject.track === 'spoken' ? copy.spokenTrack : copy.musicTrack} ·{' '}
            {activeProject.samples.length} samples · {activeProject.sources.length} source links
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <button
            onClick={() =>
              downloadTextFile(
                `${activeProject.id}-manifest.jsonl`,
                buildJsonlManifest(activeProject),
                'application/jsonl'
              )
            }
            className="p-4 rounded-lg border border-white/[0.1] bg-[#050506]/70 hover:border-white/[0.22] text-start space-y-1.5 transition-colors cursor-pointer"
          >
            <div className="flex items-center justify-between text-[13.5px] font-medium text-[#F1F2F4]">
              <span>JSONL Training Manifest</span>
              <Download className="w-4 h-4" style={{ color: accentColor }} />
            </div>
            <p className="text-[12px] text-[#707785]">
              One JSON record per line for fine-tuning scripts and label pipelines.
            </p>
          </button>

          <button
            onClick={() =>
              downloadTextFile(
                `${activeProject.id}-metadata.csv`,
                buildCsvExport(activeProject),
                'text/csv'
              )
            }
            className="p-4 rounded-lg border border-white/[0.1] bg-[#050506]/70 hover:border-white/[0.22] text-start space-y-1.5 transition-colors cursor-pointer"
          >
            <div className="flex items-center justify-between text-[13.5px] font-medium text-[#F1F2F4]">
              <span>CSV Metadata Table</span>
              <Download className="w-4 h-4" style={{ color: accentColor }} />
            </div>
            <p className="text-[12px] text-[#707785]">
              Spreadsheet-ready export with splits, durations, tags, and labels.
            </p>
          </button>

          <button
            onClick={() =>
              downloadTextFile(
                `${activeProject.id}-config.json`,
                JSON.stringify(activeProject, null, 2),
                'application/json'
              )
            }
            className="p-4 rounded-lg border border-white/[0.1] bg-[#050506]/70 hover:border-white/[0.22] text-start space-y-1.5 transition-colors cursor-pointer"
          >
            <div className="flex items-center justify-between text-[13.5px] font-medium text-[#F1F2F4]">
              <span>Full Project Bundle</span>
              <Download className="w-4 h-4" style={{ color: accentColor }} />
            </div>
            <p className="text-[12px] text-[#707785]">
              Includes hyperparameters, epoch history, checkpoints, and links.
            </p>
          </button>
        </div>
      </section>

      {/* Local Storage & Workspace Backup */}
      <section className="rounded-xl border border-white/[0.08] bg-[#0D0D0F] p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-[16px] font-semibold text-[#F1F2F4]">
              Profile Storage & Backup
            </h2>
            <p className="text-[12.5px] text-[#8E96A4] mt-0.5">{copy.localNotice}</p>
          </div>
          <div className="font-mono-num text-xs text-[#A1A8B6] flex items-center gap-4">
            <span>Metadata {formatBytes(jsonSizeBytes)}</span>
            <span aria-hidden="true">·</span>
            <span>
              {audioStats.count} local clip(s) ({formatBytes(audioStats.totalBytes)})
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-white/[0.07]">
          <button
            onClick={() =>
              downloadTextFile(
                'training-profiles-backup.json',
                JSON.stringify(workspace, null, 2),
                'application/json'
              )
            }
            className="h-9 px-4 rounded-lg text-[13px] font-medium text-[#050506] inline-flex items-center gap-2 cursor-pointer"
            style={{ backgroundColor: accentColor }}
          >
            <Download className="w-3.5 h-3.5" />
            <span>Backup All Profiles</span>
          </button>

          <label className="h-9 px-4 rounded-lg text-[13px] font-medium border border-white/[0.12] text-[#F1F2F4] hover:bg-white/[0.06] inline-flex items-center gap-2 cursor-pointer">
            <Upload className="w-3.5 h-3.5" />
            <span>Restore Profile Package (below)</span>
            <input type="file" accept="application/json" className="hidden" onChange={handleImportJson} />
          </label>

          <button
            onClick={handleReset}
            className="h-9 px-4 rounded-lg text-[13px] font-medium text-[#A1A1AA] hover:text-white hover:bg-white/[0.08] inline-flex items-center gap-2 cursor-pointer ms-auto"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Why profiles are not wiped</span>
          </button>
        </div>
      </section>

      {/* Preferences */}
      <section className="rounded-xl border border-white/[0.08] bg-[#0D0D0F] p-6 flex items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-[15px] font-semibold text-[#F1F2F4]">
            Interface
          </h2>
          <p className="text-[12.5px] text-[#8E96A4] mt-0.5">
            The app interface is English. Persian, Uzbek and other languages are training targets, set per profile.
          </p>
        </div>
        <button
          onClick={onToggleLanguage}
          className="h-9 px-4 rounded-lg border border-white/[0.14] text-[13px] font-medium text-[#F1F2F4] hover:bg-white/[0.06] whitespace-nowrap cursor-pointer"
        >
          English
        </button>
      </section>
    </div>
  );
}
