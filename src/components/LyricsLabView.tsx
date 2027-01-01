import React, { useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Eye,
  Pencil,
  Redo2,
  Search,
  Send,
  Undo2,
} from 'lucide-react';
import { TAG_CATEGORIES, countSyllablesInLine } from '../data/aceCatalog';
import { analyzeLyrics, hasPersian, rhymeSuggestions } from '../lib/persianLyrics';
import { buildReleaseTaskPayload } from '../lib/aceApi';
import { isDesktopRuntime, saveBinaryFile } from '../lib/tauriBridge';
import type { AceModelSpec, GenerationParams, InferMethod } from '../types/studio';
import { FerdowsiPanel } from './FerdowsiPanel';

interface LyricsLabViewProps {
  songTitle: string;
  onSongTitleChange: (title: string) => void;
  params: GenerationParams;
  onParamsChange: (patch: Partial<GenerationParams>) => void;
  activeModel: AceModelSpec;
  notes: string;
  onNotesChange: (val: string) => void;
  onSendToCreate: () => void;
  onNotify: (msg: string) => void;
}

type WorkspaceTab = 'tags' | 'meter' | 'vars' | 'prompt' | 'notes';

export const LyricsLabView: React.FC<LyricsLabViewProps> = ({
  songTitle,
  onSongTitleChange,
  params,
  onParamsChange,
  activeModel,
  notes,
  onNotesChange,
  onSendToCreate,
  onNotify,
}) => {
  const [mode, setMode] = useState<'creator' | 'producer'>('producer');
  const [tab, setTab] = useState<WorkspaceTab>('tags');
  const [viewMode, setViewMode] = useState<'edit' | 'preview'>('edit');
  const [search, setSearch] = useState('');
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({
    structure: true,
    persona: false,
    mood: true,
    genre: true,
    energy: false,
    instruments: false,
    production: false,
  });

  const [history, setHistory] = useState<string[]>([params.lyrics]);
  const [histIdx, setHistIdx] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const lines = useMemo(() => params.lyrics.split('\n'), [params.lyrics]);
  // Persian-aware analysis (syllables/meter/rhyme); English lines keep the
  // existing counter in the gutter.
  const analysis = useMemo(() => analyzeLyrics(params.lyrics), [params.lyrics]);
  const syllableCounts = useMemo(
    () =>
      lines.map((l, i) =>
        hasPersian(l) ? analysis.lines[i]?.syllables ?? 0 : countSyllablesInLine(l)
      ),
    [lines, analysis]
  );
  const [selectedLine, setSelectedLine] = useState<number | null>(null);
  const suggestionLine = useMemo(() => {
    if (selectedLine !== null && analysis.lines[selectedLine]?.kind === 'lyric') {
      return analysis.lines[selectedLine];
    }
    const lyric = analysis.lines.filter((l) => l.kind === 'lyric' && l.rhymeKey);
    return lyric.length ? lyric[lyric.length - 1] : null;
  }, [selectedLine, analysis]);
  const suggestions = useMemo(
    () => (suggestionLine ? rhymeSuggestions(suggestionLine.text) : []),
    [suggestionLine]
  );
  const totalSyllables = useMemo(() => syllableCounts.reduce((a, b) => a + b, 0), [syllableCounts]);
  const wordCount = useMemo(
    () => params.lyrics.replace(/\[[^\]]+\]/g, '').trim().split(/\s+/).filter(Boolean).length,
    [params.lyrics]
  );

  const pushLyrics = (next: string) => {
    const sliced = history.slice(0, histIdx + 1);
    sliced.push(next);
    const trimmed = sliced.slice(-40);
    setHistory(trimmed);
    setHistIdx(trimmed.length - 1);
    onParamsChange({ lyrics: next });
  };

  const handleUndo = () => {
    if (histIdx <= 0) return;
    const prev = histIdx - 1;
    setHistIdx(prev);
    onParamsChange({ lyrics: history[prev] });
  };

  const handleRedo = () => {
    if (histIdx >= history.length - 1) return;
    const next = histIdx + 1;
    setHistIdx(next);
    onParamsChange({ lyrics: history[next] });
  };

  const insertIntoLyrics = (token: string) => {
    const el = textareaRef.current;
    if (!el || viewMode === 'preview') {
      const updated = params.lyrics.trimEnd()
        ? `${params.lyrics.trimEnd()}\n\n${token}\n`
        : `${token}\n`;
      pushLyrics(updated);
      onNotify(`Inserted ${token} into lyrics.`);
      return;
    }
    const start = el.selectionStart ?? params.lyrics.length;
    const end = el.selectionEnd ?? start;
    const before = params.lyrics.slice(0, start);
    const after = params.lyrics.slice(end);
    const prefix = before && !before.endsWith('\n') ? '\n' : '';
    const suffix = '\n';
    const next = `${before}${prefix}${token}${suffix}${after}`;
    pushLyrics(next);
    onNotify(`Inserted ${token}`);
  };

  const appendPromptTag = (tag: string) => {
    const existing = params.prompt
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (existing.includes(tag)) {
      const filtered = existing.filter((s) => s !== tag);
      onParamsChange({ prompt: filtered.join(', ') });
      return;
    }
    onParamsChange({ prompt: [...existing, tag].join(', ') });
    onNotify(`Added "${tag}" to prompt.`);
  };

  const toggleGroup = (id: string) => {
    setOpenGroups((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const apiPayload = useMemo(
    () => buildReleaseTaskPayload(params, activeModel.id),
    [params, activeModel.id]
  );

  const exportTxt = async () => {
    const text = `${songTitle}\n\n${params.lyrics}\n\nPrompt: ${apiPayload.prompt}`;
    const filename = `${songTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'lyrics'}.txt`;
    if (isDesktopRuntime()) {
      const saved = await saveBinaryFile(filename, new TextEncoder().encode(text).buffer).catch(
        () => null
      );
      if (saved) onNotify(`Saved lyrics to ${saved}`);
      return;
    }
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    onNotify('Exported lyrics as .txt file.');
  };

  const filteredCategories = useMemo(() => {
    const q = search.trim().toLowerCase();
    return TAG_CATEGORIES.filter((c) => mode === 'producer' || !c.proOnly)
      .map((cat) => ({
        ...cat,
        tags: q ? cat.tags.filter((t) => t.toLowerCase().includes(q)) : cat.tags,
      }))
      .filter((cat) => cat.tags.length > 0);
  }, [search, mode]);

  const activePromptTokens = useMemo(
    () => new Set(params.prompt.split(',').map((s) => s.trim())),
    [params.prompt]
  );

  return (
    <div className="flex flex-col h-full min-h-0 bg-[#0D0D0F] overflow-hidden">
      {/* Top Bar matching Reference 4 */}
      <header className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 bg-[#0F0F11] border-b border-white/[0.08] shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <input
            type="text"
            value={songTitle}
            onChange={(e) => onSongTitleChange(e.target.value)}
            aria-label="Workspace song title"
            className="bg-transparent text-base font-display font-semibold text-white border-b border-transparent focus:border-white/45 focus:outline-none truncate max-w-[260px]"
          />
          <span className="text-xs font-mono tabular-nums text-[#71717A] hidden sm:inline whitespace-nowrap">
            {lines.length} lines · {wordCount} words · {totalSyllables} syllables
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(params.lyrics).catch(() => {});
              onNotify('Lyrics copied to clipboard.');
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-[#DCDCE0] whitespace-nowrap"
          >
            <Copy className="w-3.5 h-3.5" />
            Copy
          </button>
          <button
            type="button"
            onClick={exportTxt}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-[#DCDCE0] whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Export
          </button>
          <button
            type="button"
            onClick={onSendToCreate}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-semibold bg-[#F4F4F5] hover:bg-white text-[#09090B] whitespace-nowrap"
          >
            <Send className="w-3.5 h-3.5" />
            Use in Create
          </button>
        </div>
      </header>

      {/* Split Pane Body matching Reference 4 */}
      <div className="grid grid-cols-1 lg:grid-cols-12 flex-1 min-h-0 overflow-hidden">
        {/* Left Pane: Grid-Paper Monospace Lyric Editor with Syllable Gutter */}
        <section className="lg:col-span-6 flex flex-col border-b lg:border-b-0 lg:border-r border-white/[0.08] min-h-0 lyrics-grid-bg">
          <div className="flex items-center justify-between px-4 py-2 border-b border-white/[0.06] bg-[#0F0F11]/90 shrink-0">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleUndo}
                disabled={histIdx <= 0}
                aria-label="Undo"
                className="p-1.5 rounded-md text-[#94949D] hover:text-white hover:bg-white/[0.06] disabled:opacity-35"
              >
                <Undo2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handleRedo}
                disabled={histIdx >= history.length - 1}
                aria-label="Redo"
                className="p-1.5 rounded-md text-[#94949D] hover:text-white hover:bg-white/[0.06] disabled:opacity-35"
              >
                <Redo2 className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[#09090A] border border-white/[0.06]">
              <button
                type="button"
                onClick={() => setViewMode('edit')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
                  viewMode === 'edit' ? 'bg-[#29292E] text-white' : 'text-[#7E7E87] hover:text-white'
                }`}
              >
                <Pencil className="w-3 h-3" />
                Edit
              </button>
              <button
                type="button"
                onClick={() => setViewMode('preview')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
                  viewMode === 'preview' ? 'bg-[#29292E] text-white' : 'text-[#7E7E87] hover:text-white'
                }`}
              >
                <Eye className="w-3 h-3" />
                Color View
              </button>
            </div>
          </div>

          <div className="flex flex-1 min-h-0 overflow-auto">
            {/* Syllable Gutter */}
            <div
              aria-hidden="true"
              className="w-10 shrink-0 py-4 pr-2.5 text-right font-mono text-[12px] leading-[24px] tabular-nums text-[#52525B] select-none border-r border-white/[0.05] bg-[#09090A]/70"
            >
              {syllableCounts.map((count, i) => {
                const info = analysis.lines[i];
                const flagged = info?.flagged;
                return (
                  <div
                    key={i}
                    className={`h-[24px] ${flagged ? 'text-amber-400 font-semibold' : ''}`}
                    title={
                      info?.kind === 'lyric'
                        ? `${count} syllables${info.rhymeLetter ? ` · rhyme ${info.rhymeLetter}` : ''}${flagged ? ` · deviation ${info.deviation > 0 ? '+' : ''}${info.deviation}` : ''}`
                        : undefined
                    }
                  >
                    {info?.kind === 'lyric' ? count : '·'}
                    {info?.rhymeLetter ? (
                      <span className="text-[9px] align-super text-[#8B8B94]">{info.rhymeLetter}</span>
                    ) : null}
                  </div>
                );
              })}
            </div>

            {viewMode === 'edit' ? (
              <textarea
                ref={textareaRef}
                value={params.lyrics}
                onChange={(e) => pushLyrics(e.target.value)}
                spellCheck={false}
                dir="auto"
                placeholder="[Intro]&#10;[Verse 1]&#10;Start writing your lyrics..."
                className="relative z-10 flex-1 min-w-0 min-h-full bg-transparent py-4 px-4 font-mono text-[13px] leading-[24px] text-[#ECECEF] placeholder-[#4A4A52] resize-none focus:outline-none whitespace-pre"
              />
            ) : (
              <div className="flex-1 py-4 px-4 font-mono text-[13px] leading-[24px]">
                {lines.map((line, i) => {
                  const trimmed = line.trim();
                  const isSection =
                    /^\[(intro|verse|pre-chorus|chorus|post-chorus|bridge|outro|drop|hook|break|interlude|refrain|solo|instrumental|big finish)/i.test(
                      trimmed
                    );
                  const isCue = !isSection && /^\[.+\]$/.test(trimmed);
                  return (
                    <div
                      key={i}
                      dir="auto"
                      className={`min-h-[24px] whitespace-pre-wrap ${
                        isSection
                          ? 'text-[#E4E4E7] font-semibold'
                          : isCue
                          ? 'text-[#E4E4E7]'
                          : 'text-[#ECECEF]'
                      }`}
                    >
                      {line || '\u00A0'}
                      {analysis.lines[i]?.kind === 'lyric' && (
                        <span
                          className={`ms-2 inline-block px-1.5 py-px rounded text-[10px] font-mono tabular-nums align-middle border ${
                            analysis.lines[i].flagged
                              ? 'text-amber-300 border-amber-400/40 bg-amber-400/10'
                              : 'text-[#94949D] border-white/[0.1] bg-white/[0.04]'
                          }`}
                        >
                          {syllableCounts[i]}
                          {analysis.lines[i].rhymeLetter ? ` · ${analysis.lines[i].rhymeLetter}` : ''}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* Right Pane: Project Workspace + Tag Library + ACE-Step Payload */}
        <section className="lg:col-span-6 flex flex-col bg-[#0F0F11] min-h-0 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 border-b border-white/[0.06] shrink-0">
            <h2 className="text-sm font-semibold text-white">Project Workspace</h2>

            <div className="flex items-center p-0.5 rounded-lg bg-[#09090A] border border-white/[0.08]">
              <button
                type="button"
                onClick={() => setMode('creator')}
                className={`px-3 py-1 rounded-md text-xs font-medium transition-colors ${
                  mode === 'creator'
                    ? 'bg-[#29292E] text-white'
                    : 'text-[#7E7E87] hover:text-white'
                }`}
              >
                Creator
              </button>
              <button
                type="button"
                onClick={() => setMode('producer')}
                className={`px-3 py-1 rounded-md text-xs font-medium transition-colors ${
                  mode === 'producer'
                    ? 'bg-[#F4F4F5] text-[#09090B]'
                    : 'text-[#7E7E87] hover:text-white'
                }`}
              >
                Producer
              </button>
            </div>
          </div>

          {/* Sub-Tabs */}
          <div className="flex items-center gap-1 px-4 pt-2 border-b border-white/[0.06] shrink-0 overflow-x-auto">
            {(
              [
                { id: 'tags', label: 'Tags' },
                { id: 'meter', label: 'Meter & Rhyme' },
                { id: 'vars', label: 'Vars' },
                { id: 'prompt', label: 'API Payload' },
                { id: 'notes', label: 'Notes' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`px-3.5 py-2 text-xs font-medium border-b-2 transition-colors whitespace-nowrap ${
                  tab === t.id
                    ? 'border-white/45 text-white'
                    : 'border-transparent text-[#7E7E87] hover:text-white'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-5 space-y-5">
            {tab === 'tags' && (
              <>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[#71717A] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search tags (structure, mood, genre, stems)..."
                    className="w-full bg-[#09090A] border border-white/[0.08] rounded-lg pl-9 pr-3 py-2 text-xs text-white placeholder-[#63636C] focus:border-white/45"
                  />
                </div>

                <div>
                  <p className="text-xs font-semibold text-white mb-0.5">
                    Tag Library (ACE-Step 1.5 Compatible)
                  </p>
                  <p className="text-[11px] text-[#71717A]">
                    Click structure or voice tags to insert at cursor; click mood or genre tags to toggle in your style prompt.
                  </p>
                </div>

                <div className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
                  {filteredCategories.map((cat) => {
                    const isOpen = openGroups[cat.id] ?? Boolean(search);
                    return (
                      <div key={cat.id} className="py-3">
                        <button
                          type="button"
                          onClick={() => toggleGroup(cat.id)}
                          className="w-full flex items-center justify-between text-left py-1 text-xs font-semibold text-[#E4E4E7] hover:text-white"
                        >
                          <span>
                            {cat.label}{' '}
                            <span className="font-normal text-[#63636C] font-mono ml-1">
                              ({cat.tags.length})
                            </span>
                          </span>
                          {isOpen ? (
                            <ChevronUp className="w-4 h-4 text-[#71717A]" />
                          ) : (
                            <ChevronDown className="w-4 h-4 text-[#71717A]" />
                          )}
                        </button>
                        {isOpen && (
                          <div className="flex flex-wrap gap-1.5 mt-2.5">
                            {cat.tags.map((tag) => {
                              const isActivePrompt =
                                cat.target === 'prompt' && activePromptTokens.has(tag);
                              return (
                                <button
                                  key={tag}
                                  type="button"
                                  onClick={() =>
                                    cat.target === 'lyrics'
                                      ? insertIntoLyrics(tag)
                                      : appendPromptTag(tag)
                                  }
                                  className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors ${
                                    isActivePrompt
                                      ? 'bg-white/[0.14] text-white border-white/30'
                                      : 'bg-[#1B1B1E] text-[#B8B8C0] border-white/[0.08] hover:border-white/22 hover:text-white'
                                  }`}
                                >
                                  {tag}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}


            {tab === 'meter' && (
              <div className="space-y-5">
                <div>
                  <h3 className="text-sm font-semibold text-white">Persian Meter &amp; Rhyme</h3>
                  <p className="text-[11px] leading-relaxed text-[#94949D] mt-1">
                    Syllable counts, per-section meter consistency, rhyme pattern, and rhyme
                    suggestions — writing guidance only; your lyric text is never touched and
                    nothing is rewritten automatically.
                  </p>
                </div>

                {analysis.sections.length === 0 ||
                analysis.lines.every((l) => l.kind !== 'lyric') ? (
                  <p className="text-xs text-[#7E7E87]">
                    No lines yet. Write your lyrics to check their meter and rhyme.
                  </p>
                ) : (
                  analysis.sections.map((section) => (
                    <div
                      key={section.index}
                      className="bg-[#141416] border border-white/[0.07] rounded-xl p-4 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-white" dir="auto">
                          {section.label || 'Opening section'}
                        </span>
                        <span className="text-[11px] font-mono tabular-nums text-[#94949D]">
                          Dominant meter: {section.modeSyllables} syllables · Median: {section.medianSyllables}
                          {section.rhymePattern && (
                            <span dir="ltr" className="ms-2 text-[#DCDCE0]">
                              {section.rhymePattern}
                            </span>
                          )}
                        </span>
                      </div>
                      <div className="divide-y divide-white/[0.05]">
                        {section.lyricLineIndices.map((i) => {
                          const info = analysis.lines[i];
                          const isSelected = suggestionLine?.index === i;
                          return (
                            <button
                              key={i}
                              type="button"
                              onClick={() => setSelectedLine(i)}
                              className={`w-full flex items-center gap-2.5 py-1.5 px-1.5 rounded-md text-left transition-colors ${
                                isSelected ? 'bg-white/[0.07]' : 'hover:bg-white/[0.04]'
                              }`}
                              title="Select for rhyme suggestions"
                            >
                              <span className="text-[10px] font-mono tabular-nums text-[#63636C] w-6 shrink-0">
                                {i + 1}
                              </span>
                              <span
                                dir="auto"
                                className="flex-1 min-w-0 truncate text-xs text-[#ECECEF]"
                              >
                                {info.text.trim()}
                              </span>
                              {info.rhymeLetter && (
                                <span className="shrink-0 px-1.5 py-px rounded text-[10px] font-mono border border-white/[0.12] bg-white/[0.05] text-[#DCDCE0]">
                                  {info.rhymeLetter}
                                  {info.rhymeKey ? ` · ${info.rhymeKey}` : ''}
                                </span>
                              )}
                              <span
                                className={`shrink-0 px-1.5 py-px rounded text-[10px] font-mono tabular-nums border ${
                                  info.flagged
                                    ? 'text-amber-300 border-amber-400/40 bg-amber-400/10'
                                    : 'text-[#94949D] border-white/[0.1] bg-white/[0.04]'
                                }`}
                              >
                                {info.syllables} syllables
                                {info.deviation !== 0
                                  ? ` (${info.deviation > 0 ? '+' : ''}${info.deviation})`
                                  : ''}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))
                )}

                {analysis.warnings.length > 0 && (
                  <div className="space-y-1.5">
                    <h4 className="text-xs font-semibold text-white">Warnings</h4>
                    <ul className="space-y-1">
                      {analysis.warnings.map((w, i) => (
                        <li
                          key={i}
                          className="text-[11px] leading-relaxed text-amber-200/90 bg-amber-400/[0.06] border border-amber-400/20 rounded-lg px-3 py-1.5"
                        >
                          {w.message}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {suggestionLine && (
                  <div className="space-y-2">
                    <h4 className="text-xs font-semibold text-white">
                      Rhyme suggestions for the end of line {suggestionLine.index + 1}
                      {suggestionLine.rhymeKey ? ` (“${suggestionLine.rhymeKey}”)` : ''}
                    </h4>
                    {suggestions.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {suggestions.map((word) => (
                          <button
                            key={word}
                            type="button"
                            onClick={() => {
                              navigator.clipboard?.writeText(word).catch(() => {});
                              onNotify(`“${word}” copied.`);
                            }}
                            title="Copy (your lyric text will not change)"
                            className="px-2.5 py-1 rounded-full text-[11px] font-medium border bg-[#1B1B1E] text-[#DCDCE0] border-white/[0.08] hover:border-white/25 hover:text-white transition-colors"
                          >
                            {word}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="text-[11px] text-[#7E7E87]">
                        No rhyming word for this ending was found in the starter list.
                      </p>
                    )}
                    <p className="text-[10px] text-[#63636C]">
                      Suggestions come from a small starter list of common words, not a complete
                      rhyming dictionary. Click any line to see suggestions for that line; clicking
                      a word only copies it.
                    </p>
                  </div>
                )}

                <p className="text-[10px] leading-relaxed text-[#63636C] border-t border-white/[0.06] pt-3">
                  Honest limit: this count is a spelling-based estimate, not a prosody engine.
                  Short-vowel marks and the ezafe are not written in Persian script, so some lines
                  may count one syllable short or long, and elision in performance differs from the
                  written text. It is a good guide for keeping lines in the same meter; your ear
                  is the final judge.
                </p>
              </div>
            )}

            {tab === 'vars' && (
              <div className="space-y-4">
                <div>
                  <h3 className="text-sm font-semibold text-white">Sampling & Flow Variables</h3>
                  <p className="text-xs text-[#7E7E87] mt-0.5">
                    Fine-tune ACE-Step 1.5 diffusion steps, shift, ODE/SDE solver, and repaint window.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-[#141416] border border-white/[0.07] rounded-xl p-4">
                  <div className="space-y-1.5">
                    <div className="flex justify-between text-xs">
                      <span className="text-[#A1A1AA]">Timestep Shift</span>
                      <span className="font-mono tabular-nums text-white">{params.shift.toFixed(1)}</span>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={6}
                      step={0.5}
                      value={params.shift}
                      onChange={(e) => onParamsChange({ shift: Number(e.target.value) })}
                      className="w-full studio-slider"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs text-[#A1A1AA] block" htmlFor="solver-select">
                      Inference Method
                    </label>
                    <select
                      id="solver-select"
                      value={params.inferMethod}
                      onChange={(e) =>
                        onParamsChange({ inferMethod: e.target.value as InferMethod })
                      }
                      className="w-full bg-[#09090A] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-xs text-white font-mono"
                    >
                      <option value="ode">ODE (Deterministic)</option>
                      <option value="sde">SDE (Stochastic)</option>
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex justify-between text-xs">
                      <span className="text-[#A1A1AA]">Cover Strength</span>
                      <span className="font-mono tabular-nums text-white">
                        {params.audioCoverStrength.toFixed(2)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={params.audioCoverStrength}
                      onChange={(e) =>
                        onParamsChange({ audioCoverStrength: Number(e.target.value) })
                      }
                      className="w-full studio-slider"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs text-[#A1A1AA] block" htmlFor="seed-input">
                      Seed
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        id="seed-input"
                        type="number"
                        disabled={params.useRandomSeed}
                        value={params.seed}
                        onChange={(e) => onParamsChange({ seed: Number(e.target.value) || 0 })}
                        className="flex-1 bg-[#09090A] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-xs text-white font-mono tabular-nums disabled:opacity-45"
                      />
                      <label className="flex items-center gap-1.5 text-[11px] text-[#A1A1AA] whitespace-nowrap">
                        <input
                          type="checkbox"
                          checked={params.useRandomSeed}
                          onChange={(e) => onParamsChange({ useRandomSeed: e.target.checked })}
                          className="accent-[#F4F4F5]"
                        />
                        Random
                      </label>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs text-[#A1A1AA] block" htmlFor="repaint-start">
                      Repaint Start (sec)
                    </label>
                    <input
                      id="repaint-start"
                      type="number"
                      min={0}
                      max={params.duration}
                      value={params.repaintStart}
                      onChange={(e) =>
                        onParamsChange({ repaintStart: Number(e.target.value) || 0 })
                      }
                      className="w-full bg-[#09090A] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-xs text-white font-mono tabular-nums"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs text-[#A1A1AA] block" htmlFor="repaint-end">
                      Repaint End (sec, -1 = end)
                    </label>
                    <input
                      id="repaint-end"
                      type="number"
                      min={-1}
                      max={params.duration}
                      value={params.repaintEnd}
                      onChange={(e) =>
                        onParamsChange({ repaintEnd: Number(e.target.value) })
                      }
                      className="w-full bg-[#09090A] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-xs text-white font-mono tabular-nums"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex justify-between text-xs">
                      <span className="text-[#A1A1AA]">CFG Interval</span>
                      <span className="font-mono tabular-nums text-white">
                        {params.cfgIntervalStart.toFixed(2)} – {params.cfgIntervalEnd.toFixed(2)}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="range"
                        min={0}
                        max={0.95}
                        step={0.05}
                        value={params.cfgIntervalStart}
                        onChange={(e) =>
                          onParamsChange({
                            cfgIntervalStart: Math.min(Number(e.target.value), params.cfgIntervalEnd - 0.05),
                          })
                        }
                        aria-label="CFG interval start"
                        className="w-full studio-slider"
                      />
                      <input
                        type="range"
                        min={0.05}
                        max={1}
                        step={0.05}
                        value={params.cfgIntervalEnd}
                        onChange={(e) =>
                          onParamsChange({
                            cfgIntervalEnd: Math.max(Number(e.target.value), params.cfgIntervalStart + 0.05),
                          })
                        }
                        aria-label="CFG interval end"
                        className="w-full studio-slider"
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs text-[#A1A1AA] block" htmlFor="audio-format-select">
                      Output Format
                    </label>
                    <select
                      id="audio-format-select"
                      value={params.audioFormat}
                      onChange={(e) =>
                        onParamsChange({ audioFormat: e.target.value as GenerationParams['audioFormat'] })
                      }
                      className="w-full bg-[#09090A] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-xs text-white font-mono uppercase"
                    >
                      <option value="wav">WAV (48kHz Lossless)</option>
                      <option value="flac">FLAC (Lossless)</option>
                      <option value="mp3">MP3</option>
                      <option value="opus">OPUS</option>
                      <option value="aac">AAC</option>
                    </select>
                  </div>

                  <label className="sm:col-span-2 flex items-center justify-between gap-3 pt-2 border-t border-white/[0.06] text-xs text-[#CFCFD4]">
                    <span>Adaptive Dual Guidance (use_adg)</span>
                    <input
                      type="checkbox"
                      checked={params.adg}
                      onChange={(e) => onParamsChange({ adg: e.target.checked })}
                      className="accent-[#F4F4F5] w-4 h-4"
                    />
                  </label>
                </div>

                <div>
                  <h3 className="text-sm font-semibold text-white">5Hz LM Planner Sampling</h3>
                  <p className="text-xs text-[#7E7E87] mt-0.5">
                    Controls Qwen3 Chain-of-Thought token sampling when Thinking is enabled.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-[#141416] border border-white/[0.07] rounded-xl p-4">
                  <div className="space-y-1.5">
                    <div className="flex justify-between text-xs">
                      <span className="text-[#A1A1AA]">LM Temperature</span>
                      <span className="font-mono tabular-nums text-white">{params.lmTemperature.toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={2}
                      step={0.05}
                      value={params.lmTemperature}
                      onChange={(e) => onParamsChange({ lmTemperature: Number(e.target.value) })}
                      className="w-full studio-slider"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <div className="flex justify-between text-xs">
                      <span className="text-[#A1A1AA]">LM CFG Scale</span>
                      <span className="font-mono tabular-nums text-white">{params.lmCfgScale.toFixed(1)}</span>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={4}
                      step={0.1}
                      value={params.lmCfgScale}
                      onChange={(e) => onParamsChange({ lmCfgScale: Number(e.target.value) })}
                      className="w-full studio-slider"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <div className="flex justify-between text-xs">
                      <span className="text-[#A1A1AA]">LM Top-K</span>
                      <span className="font-mono tabular-nums text-white">{params.lmTopK}</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={200}
                      step={5}
                      value={params.lmTopK}
                      onChange={(e) => onParamsChange({ lmTopK: Number(e.target.value) })}
                      className="w-full studio-slider"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <div className="flex justify-between text-xs">
                      <span className="text-[#A1A1AA]">LM Top-P</span>
                      <span className="font-mono tabular-nums text-white">{params.lmTopP.toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min={0.1}
                      max={1}
                      step={0.02}
                      value={params.lmTopP}
                      onChange={(e) => onParamsChange({ lmTopP: Number(e.target.value) })}
                      className="w-full studio-slider"
                    />
                  </div>
                </div>
              </div>
            )}

            {tab === 'prompt' && (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-white">POST /release_task</h3>
                    <p className="text-xs text-[#7E7E87]">
                      Exact JSON request formatted for ACE-Step 1.5 REST API (`api_server.py`).
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard
                        ?.writeText(JSON.stringify(apiPayload, null, 2))
                        .catch(() => {});
                      onNotify('JSON payload copied to clipboard.');
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[#222226] hover:bg-white/[0.14] border border-white/[0.08] text-white"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    Copy JSON
                  </button>
                </div>
                <pre className="p-4 rounded-xl bg-[#09090A] border border-white/[0.08] text-[12px] leading-relaxed font-mono text-[#D4D4D8] overflow-x-auto">
                  {JSON.stringify(apiPayload, null, 2)}
                </pre>
              </div>
            )}

            {tab === 'notes' && (
              <div className="space-y-2.5 h-full flex flex-col">
                <h3 className="text-sm font-semibold text-white">Session Notes</h3>
                <textarea
                  value={notes}
                  onChange={(e) => onNotesChange(e.target.value)}
                  placeholder="Keep mix notes, chord progressions, vocal timing reminders, or LoRA scale observations..."
                  className="flex-1 min-h-[260px] w-full bg-[#09090A] border border-white/[0.08] rounded-xl p-4 text-xs leading-relaxed text-[#ECECEF] placeholder-[#52525B] resize-none focus:border-white/45"
                />
              </div>
            )}
          </div>
        </section>
      </div>
      <div className="overflow-y-auto p-4 shrink-0 max-h-[55%]">
        <FerdowsiPanel
          lyrics={params.lyrics}
          onApplyLyrics={(text) => onParamsChange({ lyrics: text })}
          onNotify={onNotify}
        />
      </div>
    </div>
  );
};
