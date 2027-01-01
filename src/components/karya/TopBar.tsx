import { Pause, Play, RotateCcw, Search } from 'lucide-react';
import { LanguageMode, Project, TrackType, ViewKey } from './types';
import { t } from './i18n';

interface TopBarProps {
  activeTrack: TrackType;
  activeView: ViewKey;
  project: Project;
  language: LanguageMode;
  searchQuery: string;
  onSearchChange: (val: string) => void;
  onToggleTraining: () => void;
}

export function TopBar({
  activeTrack,
  activeView,
  project,
  language,
  searchQuery,
  onSearchChange,
  onToggleTraining,
}: TopBarProps) {
  const copy = t(language);
  const accentColor = activeTrack === 'spoken' ? '#F4F4F5' : '#B4B8C0';
  const status = project.training.status;

  const ctaLabel =
    status === 'running'
      ? copy.pauseTraining
      : status === 'paused'
        ? copy.resumeTraining
        : status === 'completed'
          ? copy.resetTraining
          : copy.startTraining;

  return (
    <header className="h-[58px] shrink-0 border-b border-white/[0.08] bg-[#050506]/90 backdrop-blur-sm sticky top-0 z-20 px-6 lg:px-8 flex items-center justify-between gap-8">
      {/* Zone 1: Contextual breadcrumb */}
      <div className="flex items-center gap-2 min-w-0 text-[13.5px] whitespace-nowrap">
        <span className="text-[#8E96A4] shrink-0">
          {activeTrack === 'spoken' ? copy.spokenTrack : copy.musicTrack}
        </span>
        <span className="text-[#4E5461]" aria-hidden="true">/</span>
        <span className="text-[#F1F2F4] font-medium truncate max-w-[260px]">
          {project.name}
        </span>
        <span className="text-[#4E5461] hidden sm:inline" aria-hidden="true">/</span>
        <span className="text-[#8E96A4] hidden sm:inline shrink-0">
          {copy.nav[activeView]}
        </span>
      </div>

      {/* Zone 2: Live search input */}
      <div className="flex-1 max-w-sm hidden md:flex items-center relative">
        <Search className="w-3.5 h-3.5 text-[#707785] absolute start-3 pointer-events-none" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder={copy.searchPlaceholder}
          className="w-full h-9 ps-9 pe-3 rounded-lg bg-[#0D0D0F] border border-white/[0.08] text-[13px] text-[#F1F2F4] placeholder:text-[#666E7C] focus:outline-none focus:border-white/[0.22] transition-colors"
        />
      </div>

      {/* Zone 3: Single primary action */}
      <div className="flex items-center shrink-0">
        <button
          onClick={onToggleTraining}
          className="h-9 px-4 rounded-lg text-[13px] font-medium flex items-center gap-2 whitespace-nowrap shrink-0 transition-transform active:scale-[0.98] cursor-pointer"
          style={{
            backgroundColor: status === 'running' ? 'rgba(255,255,255,0.1)' : accentColor,
            color: status === 'running' ? '#F1F2F4' : '#050506',
          }}
        >
          {status === 'running' ? (
            <Pause className="w-3.5 h-3.5 fill-current" />
          ) : status === 'completed' ? (
            <RotateCcw className="w-3.5 h-3.5" />
          ) : (
            <Play className="w-3.5 h-3.5 fill-current" />
          )}
          <span>{ctaLabel}</span>
        </button>
      </div>
    </header>
  );
}
