import React, { useEffect, useRef, useState } from 'react';
import { Download, X } from 'lucide-react';
import type { MasterSettings, StudioTrack } from '../types/studio';
import { audioEngine } from '../lib/audioEngine';
import {
  EXPORT_FORMATS,
  formatSpec,
  mixFileName,
  stemFileName,
  type ExportFormat,
} from '../lib/exportAudio';
import { encodeWav, type AudioMetadata } from '../lib/wavEncode';
import { encodeFlac } from '../lib/flacEncode';
import { encodeMp3Layer2, MP3_BITRATES_STEREO } from '../lib/mp3Encode';
import { prependId3, sniffCoverArt, type CoverArt } from '../lib/id3';
import {
  isDesktopRuntime,
  saveBinaryFile,
  saveFilesToFolder,
} from '../lib/tauriBridge';

interface ExportDialogProps {
  activeTrack: StudioTrack;
  masterSettings: MasterSettings;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

type Scope = 'mix' | 'stems';

export const ExportDialog: React.FC<ExportDialogProps> = ({
  activeTrack,
  masterSettings,
  onClose,
  onNotify,
}) => {
  const [scope, setScope] = useState<Scope>('mix');
  const [format, setFormat] = useState<ExportFormat>('wav');
  const [bitrate, setBitrate] = useState<number>(256);
  const [wavBits, setWavBits] = useState<16 | 24 | 32>(16);
  const [withFx, setWithFx] = useState(true);
  const [withMaster, setWithMaster] = useState(true);
  const [title, setTitle] = useState(activeTrack.title);
  const [artist, setArtist] = useState('');
  const [album, setAlbum] = useState('');
  const [cover, setCover] = useState<CoverArt | null>(null);
  const [coverName, setCoverName] = useState('');
  const [busy, setBusy] = useState(false);
  const coverInputRef = useRef<HTMLInputElement | null>(null);

  const realStems = activeTrack.stems.filter((s) => s.customAudioUrl);

  // Default cover: the track artwork, when it is a fetchable JPEG/PNG.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (!activeTrack.coverUrl) return;
        const res = await fetch(activeTrack.coverUrl);
        if (!res.ok) return;
        const bytes = new Uint8Array(await res.arrayBuffer());
        const sniffed = sniffCoverArt(bytes);
        if (!cancelled && sniffed) {
          setCover(sniffed);
          setCoverName('Track artwork');
        }
      } catch {
        // No default cover; the user can pick one.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeTrack.coverUrl]);

  const pickCover = async (file: File) => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const sniffed = sniffCoverArt(bytes);
    if (!sniffed) {
      onNotify('Cover art must be a JPEG or PNG image.');
      return;
    }
    setCover(sniffed);
    setCoverName(file.name);
  };

  const encode = (
    channels: Float32Array[],
    sampleRate: number,
    meta: AudioMetadata
  ): Uint8Array => {
    if (format === 'wav') return encodeWav(channels, sampleRate, wavBits, meta);
    if (format === 'flac') return encodeFlac(channels, sampleRate, meta, cover);
    const mp3 = encodeMp3Layer2(channels, sampleRate, bitrate);
    return prependId3(mp3, meta, cover);
  };

  const browserDownload = (filename: string, bytes: Uint8Array) => {
    const url = URL.createObjectURL(
      new Blob([bytes.buffer as ArrayBuffer], { type: formatSpec(format).mime })
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  };

  const runExport = async () => {
    if (busy) return;
    if (!realStems.length) {
      onNotify('No real stem audio to export yet. Extract, import or record a stem first.');
      return;
    }
    setBusy(true);
    try {
      const meta: AudioMetadata = { title, artist, album };
      if (scope === 'mix') {
        const master = withMaster ? masterSettings : null;
        const { channels, sampleRate, analysis } =
          await audioEngine.renderMixChannels(activeTrack, master, true, { withFx });
        const bytes = encode(channels, sampleRate, meta);
        const filename = mixFileName(title || activeTrack.title, format);
        if (isDesktopRuntime()) {
          const saved = await saveBinaryFile(
            filename,
            bytes.buffer as ArrayBuffer
          ).catch(() => null);
          if (!saved) {
            onNotify('Export cancelled.');
            return;
          }
          onNotify(
            `Exported ${filename} to ${saved} (${analysis.lufs.toFixed(1)} LUFS, true peak ${analysis.truePeakDb.toFixed(1)} dBTP).`
          );
        } else {
          browserDownload(filename, bytes);
          onNotify(`Exported ${filename} (browser download).`);
        }
        onClose();
        return;
      }
      // All stems, one click.
      const files: { filename: string; bytes: Uint8Array }[] = [];
      for (let i = 0; i < realStems.length; i++) {
        const stem = realStems[i];
        const { channels, sampleRate } = await audioEngine.renderStemChannels(
          activeTrack,
          stem,
          withFx
        );
        files.push({
          filename: stemFileName(title || activeTrack.title, stem.name, format, i),
          bytes: encode(channels, sampleRate, {
            ...meta,
            title: `${title || activeTrack.title} — ${stem.name}`,
          }),
        });
      }
      if (isDesktopRuntime()) {
        const written = await saveFilesToFolder(files).catch(() => null);
        if (!written) {
          onNotify('Stem export cancelled.');
          return;
        }
        onNotify(
          `Exported ${written.length} stem file(s) ${withFx ? 'with' : 'without'} FX to ${written[0].replace(/[\\/][^\\/]*$/, '')}.`
        );
      } else {
        for (const f of files) browserDownload(f.filename, f.bytes);
        onNotify(`Exported ${files.length} stem file(s) (browser downloads).`);
      }
      onClose();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setBusy(false);
    }
  };

  const inputCls =
    'w-full bg-[#1C1C20] border border-white/[0.1] rounded-md px-2.5 py-1.5 text-xs text-white';
  const labelCls = 'block text-[11px] font-medium text-[#A1A1AA] mb-1';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Export audio"
    >
      <div className="w-full max-w-lg rounded-xl bg-[#141416] border border-white/[0.1] shadow-2xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/[0.08]">
          <h2 className="text-sm font-semibold text-white">
            Export — {activeTrack.title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close export dialog"
            className="p-1.5 rounded-md text-[#A1A1AA] hover:text-white hover:bg-white/[0.06]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="px-5 py-4 space-y-4 text-xs">
          <div className="flex gap-2">
            {(
              [
                ['mix', `Mix (${realStems.length} real stems)`],
                ['stems', `All stems (${realStems.length} files)`],
              ] as [Scope, string][]
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setScope(value)}
                className={`px-3 py-1.5 rounded-md font-medium border ${
                  scope === value
                    ? 'bg-white/[0.12] border-white/30 text-white'
                    : 'bg-white/[0.04] border-white/[0.08] text-[#A1A1AA]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div>
            <span className={labelCls}>Format</span>
            <div className="flex gap-2">
              {EXPORT_FORMATS.map((spec) => (
                <button
                  key={spec.format}
                  type="button"
                  onClick={() => setFormat(spec.format)}
                  className={`px-3 py-1.5 rounded-md font-medium border ${
                    format === spec.format
                      ? 'bg-white/[0.12] border-white/30 text-white'
                      : 'bg-white/[0.04] border-white/[0.08] text-[#A1A1AA]'
                  }`}
                >
                  {spec.label}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-[#7E7E87]">{formatSpec(format).note}</p>
          </div>

          {format === 'mp3' && (
            <div>
              <label className={labelCls} htmlFor="export-bitrate">
                Bitrate
              </label>
              <select
                id="export-bitrate"
                value={bitrate}
                onChange={(e) => setBitrate(Number(e.target.value))}
                className={inputCls}
              >
                {MP3_BITRATES_STEREO.map((b) => (
                  <option key={b} value={b}>
                    {b} kbps
                  </option>
                ))}
              </select>
            </div>
          )}
          {format === 'wav' && (
            <div>
              <label className={labelCls} htmlFor="export-wavbits">
                Bit depth
              </label>
              <select
                id="export-wavbits"
                value={wavBits}
                onChange={(e) => setWavBits(Number(e.target.value) as 16 | 24 | 32)}
                className={inputCls}
              >
                <option value={16}>16-bit PCM</option>
                <option value={24}>24-bit PCM</option>
                <option value={32}>32-bit float</option>
              </select>
            </div>
          )}

          <div className="flex flex-wrap gap-4">
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={withFx}
                onChange={(e) => setWithFx(e.target.checked)}
              />
              With FX (lane gain/pan + automation, auto-mix, inserts, sends)
            </label>
            {scope === 'mix' && (
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={withMaster}
                  onChange={(e) => setWithMaster(e.target.checked)}
                />
                Master chain
              </label>
            )}
          </div>
          <p className="text-[11px] text-[#71717A]">
            Automation: lane envelopes follow “With FX”; master-gain automation always renders
            in a mix export and is never baked into single-stem exports.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className={labelCls} htmlFor="export-title">
                Title
              </label>
              <input
                id="export-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls} htmlFor="export-artist">
                Artist
              </label>
              <input
                id="export-artist"
                value={artist}
                onChange={(e) => setArtist(e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls} htmlFor="export-album">
                Album
              </label>
              <input
                id="export-album"
                value={album}
                onChange={(e) => setAlbum(e.target.value)}
                className={inputCls}
              />
            </div>
          </div>

          <div>
            <span className={labelCls}>Cover art (JPEG/PNG, embedded in MP3/FLAC)</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="px-2.5 py-1.5 rounded-md bg-white/[0.07] hover:bg-white/[0.12] font-medium"
                onClick={() => coverInputRef.current?.click()}
              >
                Choose cover…
              </button>
              <span className="text-[#A1A1AA]">{cover ? coverName : 'No cover'}</span>
              {cover && (
                <button
                  type="button"
                  className="text-[#A1A1AA] hover:text-white"
                  onClick={() => {
                    setCover(null);
                    setCoverName('');
                  }}
                >
                  Remove
                </button>
              )}
              <input
                ref={coverInputRef}
                type="file"
                accept="image/jpeg,image/png"
                className="hidden"
                aria-label="Choose cover art image"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void pickCover(file);
                  e.target.value = '';
                }}
              />
            </div>
          </div>

          <p className="text-[#7E7E87]">
            {scope === 'mix'
              ? 'The save dialog defaults to the install folder\u2019s outputs/.'
              : 'One folder dialog (defaults to outputs/) writes every stem file; existing names are never overwritten.'}{' '}
            The edited timeline (clip edits, fades, pitch/stretch) is what gets
            rendered.
          </p>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-md bg-white/[0.06] hover:bg-white/[0.1] font-medium text-white"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy || realStems.length === 0}
              onClick={() => void runExport()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#F4F4F5] hover:bg-white text-[#09090B] font-semibold disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5" />
              {busy ? 'Rendering…' : scope === 'mix' ? 'Export mix' : 'Export all stems'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
