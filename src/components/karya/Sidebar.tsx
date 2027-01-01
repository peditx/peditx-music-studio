import {
  Activity,
  AudioLines,
  Database,
  Download,
  FolderPlus,
  LayoutDashboard,
  Link2,
  Mic,
  Music2,
} from 'lucide-react';
import { LanguageMode, Project, TrackType, ViewKey } from './types';
import { t } from './i18n';

interface SidebarProps {
  activeTrack: TrackType;
  activeView: ViewKey;
  language: LanguageMode;
  projects: Project[];
  activeProjectId: string;
  spokenAvgProgress: number;
  musicAvgProgress: number;
  onSelectTrack: (track: TrackType) => void;
  onSelectView: (view: ViewKey) => void;
  onSelectProject: (projectId: string) => void;
  onOpenNewProject: () => void;
  onToggleLanguage: () => void;
}

export function Sidebar({
  activeTrack,
  activeView,
  language,
  projects,
  activeProjectId,
  spokenAvgProgress,
  musicAvgProgress,
  onSelectTrack,
  onSelectView,
  onSelectProject,
  onOpenNewProject,
  onToggleLanguage,
}: SidebarProps) {
  const copy = t(language);
  const accentColor = activeTrack === 'spoken' ? '#F4F4F5' : '#B4B8C0';
  const trackProjects = projects.filter((p) => p.track === activeTrack);
  const activeProject = trackProjects.find((p) => p.id === activeProjectId) ?? trackProjects[0];

  const navItems: { key: ViewKey; label: string; icon: typeof LayoutDashboard }[] = [
    { key: 'overview', label: copy.nav.overview, icon: LayoutDashboard },
    { key: 'sources', label: copy.nav.sources, icon: Link2 },
    { key: 'record', label: copy.nav.record, icon: activeTrack === 'spoken' ? Mic : Music2 },
    { key: 'dataset', label: copy.nav.dataset, icon: Database },
    { key: 'training', label: copy.nav.training, icon: Activity },
    { key: 'export', label: copy.nav.export, icon: Download },
  ];

  return (
    <aside className="w-[256px] shrink-0 border-e border-white/[0.08] bg-[#080809] flex flex-col h-full min-h-0 sticky top-0 select-none">
      {/* Brand */}
      <div className="h-[58px] px-5 flex items-center border-b border-white/[0.07]">
        <button
          onClick={() => onSelectView('overview')}
          className="font-display text-[17px] font-semibold tracking-tight text-[#F1F2F4] whitespace-nowrap shrink-0 cursor-pointer"
        >
          {copy.brand}
        </button>
      </div>

      {/* Independent Track Switcher */}
      <div className="p-4 border-b border-white/[0.07]">
        <div className="text-[11px] font-medium text-[#707785] mb-2">
          {language === 'fa' ? 'انتخاب دسته مجزا' : 'Training category'}
        </div>
        <div className="flex flex-col gap-1.5">
          <button
            onClick={() => onSelectTrack('spoken')}
            className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-start transition-colors cursor-pointer ${
              activeTrack === 'spoken'
                ? 'bg-[#F4F4F5]/[0.12] text-[#F1F2F4] ring-1 ring-[#F4F4F5]/35'
                : 'text-[#8E96A4] hover:bg-white/[0.04] hover:text-[#F1F2F4]'
            }`}
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <AudioLines
                className="w-4 h-4 shrink-0"
                style={{ color: activeTrack === 'spoken' ? '#F4F4F5' : '#707785' }}
              />
              <span className="text-[13px] font-medium truncate whitespace-nowrap">
                {copy.spokenTrack}
              </span>
            </span>
            <span className="font-mono-num text-[11px] text-[#A1A8B6] shrink-0">
              {spokenAvgProgress}%
            </span>
          </button>

          <button
            onClick={() => onSelectTrack('music')}
            className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-start transition-colors cursor-pointer ${
              activeTrack === 'music'
                ? 'bg-[#B4B8C0]/[0.12] text-[#F1F2F4] ring-1 ring-[#B4B8C0]/35'
                : 'text-[#8E96A4] hover:bg-white/[0.04] hover:text-[#F1F2F4]'
            }`}
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <Music2
                className="w-4 h-4 shrink-0"
                style={{ color: activeTrack === 'music' ? '#B4B8C0' : '#707785' }}
              />
              <span className="text-[13px] font-medium truncate whitespace-nowrap">
                {copy.musicTrack}
              </span>
            </span>
            <span className="font-mono-num text-[11px] text-[#A1A8B6] shrink-0">
              {musicAvgProgress}%
            </span>
          </button>
        </div>
      </div>

      {/* Main Nav */}
      <nav className="p-3 space-y-0.5 flex-1 overflow-y-auto">
        {navItems.map(({ key, label, icon: Icon }) => {
          const isActive = activeView === key;
          return (
            <button
              key={key}
              onClick={() => onSelectView(key)}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-[13.5px] font-medium transition-colors cursor-pointer ${
                isActive
                  ? 'bg-white/[0.06] text-[#F1F2F4]'
                  : 'text-[#8E96A4] hover:bg-white/[0.03] hover:text-[#DCE0E8]'
              }`}
            >
              <Icon
                className="w-4 h-4 shrink-0"
                style={{ color: isActive ? accentColor : '#707785' }}
              />
              <span className="truncate whitespace-nowrap">{label}</span>
            </button>
          );
        })}

        {/* Track Projects */}
        <div className="pt-6 pb-2 px-3 flex items-center justify-between">
          <span className="text-[11px] font-medium text-[#707785]">{copy.projects}</span>
          <button
            onClick={onOpenNewProject}
            className="text-[#8E96A4] hover:text-[#F1F2F4] transition-colors p-1 rounded hover:bg-white/[0.06] cursor-pointer"
            title={copy.newProject}
            aria-label={copy.newProject}
          >
            <FolderPlus className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="space-y-0.5">
          {trackProjects.map((project) => {
            const isSelected = project.id === activeProject?.id;
            return (
              <button
                key={project.id}
                onClick={() => onSelectProject(project.id)}
                className={`w-full px-3 py-2 rounded-lg text-start transition-colors cursor-pointer ${
                  isSelected
                    ? 'bg-white/[0.05] text-[#F1F2F4]'
                    : 'text-[#8E96A4] hover:bg-white/[0.03] hover:text-[#DCE0E8]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] truncate">{project.name}</span>
                  <span className="font-mono-num text-[11px] text-[#707785] shrink-0">
                    {project.training.progressPct}%
                  </span>
                </div>
                <div className="mt-1.5 h-[2px] w-full rounded-full bg-white/[0.06] overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-300"
                    style={{
                      width: `${project.training.progressPct}%`,
                      backgroundColor: isSelected ? accentColor : 'rgba(255,255,255,0.22)',
                    }}
                  />
                </div>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Bottom Active Run Summary + Language Toggle */}
      <div className="p-4 border-t border-white/[0.07] space-y-3">
        {activeProject ? (
          <div>
            <div className="flex items-center justify-between text-[11.5px] mb-1.5">
              <span className="text-[#8E96A4] truncate">
                {copy.stages[activeProject.training.stage]}
              </span>
              <span className="font-mono-num font-medium" style={{ color: accentColor }}>
                {activeProject.training.progressPct}%
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-white/[0.08] overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{
                  width: `${activeProject.training.progressPct}%`,
                  backgroundColor: accentColor,
                }}
              />
            </div>
          </div>
        ) : null}

        <div className="flex items-center justify-between pt-1">
          <span className="text-[11px] text-[#707785]">
            Engine & GPU caps
          </span>
          <button
            onClick={onToggleLanguage}
            className="text-[11.5px] font-medium px-2.5 py-1 rounded-md border border-white/[0.1] text-[#C8CDD8] hover:text-white hover:border-white/[0.2] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Status
          </button>
        </div>
      </div>
    </aside>
  );
}
