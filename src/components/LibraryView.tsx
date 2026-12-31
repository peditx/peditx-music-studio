import React, { useMemo, useState } from 'react';
import {
  Download,
  Heart,
  Layers,
  Pause,
  Play,
  Search,
  SlidersHorizontal,
  Trash2,
  Upload,
} from 'lucide-react';
import { formatTime } from '../data/aceCatalog';
import type { StudioTrack } from '../types/studio';

interface LibraryViewProps {
  mode: 'library' | 'likes';
  tracks: StudioTrack[];
  activeTrackId: string;
  isPlaying: boolean;
  onPlayTrack: (track: StudioTrack) => void;
  onToggleLike: (id: string) => void;
  onOpenInStems: (track: StudioTrack) => void;
  onLoadInCreate: (track: StudioTrack) => void;
  onDownloadWav: (track: StudioTrack) => Promise<void>;
  onDeleteTrack: (id: string) => void;
  onGoToCreate: () => void;
  onImportAudio: () => void;
}

export const LibraryView: React.FC<LibraryViewProps> = ({
  mode,
  tracks,
  activeTrackId,
  isPlaying,
  onPlayTrack,
  onToggleLike,
  onOpenInStems,
  onLoadInCreate,
  onDownloadWav,
  onDeleteTrack,
  onGoToCreate,
  onImportAudio,
}) => {
  const [search, setSearch] = useState('');
  const [genreFilter, setGenreFilter] = useState('All');

  const baseTracks = useMemo(
    () => (mode === 'likes' ? tracks.filter((t) => t.liked) : tracks),
    [tracks, mode]
  );

  const genres = useMemo(() => {
    const set = new Set<string>(['All']);
    baseTracks.forEach((t) => set.add(t.genre));
    return Array.from(set);
  }, [baseTracks]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return baseTracks.filter((t) => {
      if (genreFilter !== 'All' && t.genre !== genreFilter) return false;
      if (q) {
        return `${t.title} ${t.genre} ${t.mood} ${t.prompt} ${t.modelId}`
          .toLowerCase()
          .includes(q);
      }
      return true;
    });
  }, [baseTracks, search, genreFilter]);

  return (
    <div className="px-5 lg:px-7 py-6 pb-10 max-w-[1440px] mx-auto w-full space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-display font-bold tracking-tight text-white">
            {mode === 'likes' ? 'Liked Tracks' : 'Library'}
          </h1>
          <p className="text-xs text-[#7E7E87] mt-1 font-mono tabular-nums">
            {filtered.length} track{filtered.length === 1 ? '' : 's'} ready for playback or stem editing
          </p>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-3.5 h-3.5 text-[#71717A] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search tracks, moods, models..."
            className="w-full bg-[#141416] border border-white/[0.08] rounded-lg pl-9 pr-3 py-2 text-xs text-white placeholder-[#63636C] focus:border-white/45"
          />
        </div>
      </div>

      {/* Genre filter buttons */}
      {genres.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {genres.map((g) => (
            <button
              key={g}
              type="button"
              onClick={() => setGenreFilter(g)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap border ${
                genreFilter === g
                  ? 'bg-white/[0.14] text-white border-white/30'
                  : 'bg-[#141416] text-[#94949D] border-white/[0.06] hover:text-white'
              }`}
            >
              {g}
            </button>
          ))}
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="bg-[#141416] border border-white/[0.08] rounded-xl p-10 text-center space-y-3">
          <p className="text-sm font-medium text-white">
            {tracks.length === 0
              ? 'Your library is empty'
              : mode === 'likes'
                ? 'No liked tracks yet'
                : 'No tracks match your current filter'}
          </p>
          <p className="text-xs text-[#7E7E87]">
            {tracks.length === 0
              ? 'Create your first song with ACE-Step, or import an audio file to start editing.'
              : mode === 'likes'
                ? 'Click the heart icon on any track in Create or Library to pin it here.'
                : 'Try clearing your search query or generate a new song in Create.'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={onGoToCreate}
              className="px-4 py-2 rounded-md text-xs font-semibold bg-[#F4F4F5] hover:bg-white text-[#09090B]"
            >
              Create New Song
            </button>
            {tracks.length === 0 && (
              <button
                type="button"
                onClick={onImportAudio}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-semibold bg-white/[0.08] hover:bg-white/[0.14] text-white border border-white/[0.12]"
              >
                <Upload className="w-3.5 h-3.5" />
                Import Audio
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {filtered.map((track) => {
            const isCurrent = track.id === activeTrackId;
            return (
              <article
                key={track.id}
                className={`group flex flex-col rounded-xl overflow-hidden bg-[#141416] border transition-colors ${
                  isCurrent
                    ? 'border-white/35'
                    : 'border-white/[0.08] hover:border-white/20'
                }`}
              >
                <div className="relative aspect-square overflow-hidden bg-[#222226]">
                  <img
                    src={track.coverUrl}
                    alt={track.title}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/15 to-transparent" />
                  <button
                    type="button"
                    onClick={() => onPlayTrack(track)}
                    aria-label={isCurrent && isPlaying ? `Pause ${track.title}` : `Play ${track.title}`}
                    className="absolute bottom-3 left-3 w-10 h-10 rounded-full bg-white text-black hover:scale-105 transition-transform flex items-center justify-center shadow-lg"
                  >
                    {isCurrent && isPlaying ? (
                      <Pause className="w-4 h-4 fill-current" />
                    ) : (
                      <Play className="w-4 h-4 fill-current ml-0.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => onToggleLike(track.id)}
                    aria-label="Toggle favorite"
                    className={`absolute top-3 right-3 w-8 h-8 rounded-full bg-black/50 backdrop-blur-sm flex items-center justify-center transition-colors ${
                      track.liked ? 'text-[#F4F4F5]' : 'text-white/80 hover:text-white'
                    }`}
                  >
                    <Heart className={`w-4 h-4 ${track.liked ? 'fill-current' : ''}`} />
                  </button>
                </div>

                <div className="p-4 flex flex-col gap-2.5 flex-1">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className="text-sm font-display font-semibold text-white truncate">
                        {track.title}
                      </h2>
                      {track.variationLabel && (
                        <span className="text-[10px] font-mono text-[#E4E4E7]">
                          {track.variationLabel}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-[#7E7E87] mt-0.5 tabular-nums truncate">
                      {track.genre} · {track.bpm} BPM · {track.keyScale} · {formatTime(track.duration)}
                    </p>
                  </div>

                  <p className="text-xs text-[#94949D] line-clamp-2 flex-1">
                    {track.prompt}
                  </p>

                  <div className="flex items-center justify-between gap-1.5 pt-2 border-t border-white/[0.06]">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onOpenInStems(track)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-white/[0.06] hover:bg-white/[0.14] text-white transition-colors"
                      >
                        <Layers className="w-3 h-3" />
                        Stems
                      </button>
                      <button
                        type="button"
                        onClick={() => onLoadInCreate(track)}
                        title="Load settings in Create"
                        className="p-1.5 rounded-lg text-[#94949D] hover:text-white hover:bg-white/[0.06]"
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          void onDownloadWav(track);
                        }}
                        aria-label="Download WAV"
                        className="p-1.5 rounded-lg text-[#94949D] hover:text-white hover:bg-white/[0.06]"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteTrack(track.id)}
                        aria-label="Delete track"
                        className="p-1.5 rounded-lg text-[#7E7E87] hover:text-[#F87171] hover:bg-[#F87171]/10"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
