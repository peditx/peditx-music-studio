import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, ImagePlus, Loader2, Sparkles, X } from 'lucide-react';
import type { StudioTrack } from '../types/studio';
import {
  POSTER_MODEL,
  POSTER_NEGATIVE_PROMPT,
  POSTER_SIZES,
  POSTER_TEMPLATES,
  buildPosterPrompt,
  paletteFor,
  posterFileName,
  posterSize,
  posterVramGate,
  gpuJobDecision,
  capPosterAiSize,
  titleFontScale,
  wrapTitle,
  type PosterSizeId,
  type PosterTemplateId,
} from '../lib/poster';
import { preflightJob } from '../lib/caps';
import {
  cancelActiveOperation,
  generatePosterImage,
  isDesktopRuntime,
  probeEnvironment,
  runAceCommand,
  saveBinaryFile,
} from '../lib/tauriBridge';

interface PosterPanelProps {
  track: StudioTrack;
  vramGb: number;
  /** Set the rendered poster as the track cover (used by export embedding). */
  onSetCover: (dataUrl: string) => void;
  onNotify: (msg: string) => void;
  /** True while a music/stem/vocal GPU job runs: poster AI must wait. */
  musicJobRunning?: boolean;
  /** Report poster generation so music jobs can be blocked meanwhile. */
  onPosterRunningChange?: (running: boolean) => void;
  /** Auto poster after music finishes (default on). */
  autoPoster?: boolean;
  onAutoPosterChange?: (enabled: boolean) => void;
}

export function drawPoster(
  canvas: HTMLCanvasElement,
  opts: {
    title: string;
    artist: string;
    template: PosterTemplateId;
    palette: ReturnType<typeof paletteFor>;
    peaks: number[];
    aiImage: HTMLImageElement | null;
  }
) {
  const { width: w, height: h } = canvas;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { palette } = opts;
  const grad = ctx.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, palette.bg[0]);
  grad.addColorStop(1, palette.bg[1]);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  if (opts.aiImage) {
    // Cover-crop the AI art, then darken the bottom for title text.
    const img = opts.aiImage;
    const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
    const dw = img.naturalWidth * scale;
    const dh = img.naturalHeight * scale;
    ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
    const shade = ctx.createLinearGradient(0, h * 0.45, 0, h);
    shade.addColorStop(0, 'rgba(0,0,0,0)');
    shade.addColorStop(1, 'rgba(0,0,0,0.82)');
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, w, h);
  } else if (opts.template === 'orbit') {
    ctx.save();
    ctx.translate(w / 2, h * 0.38);
    for (let i = 0; i < 5; i++) {
      ctx.beginPath();
      ctx.strokeStyle = i % 2 ? palette.accent2 : palette.accent;
      ctx.globalAlpha = 0.75 - i * 0.13;
      ctx.lineWidth = Math.max(2, w * 0.006);
      ctx.arc(0, 0, w * (0.13 + i * 0.075), 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.fillStyle = palette.accent;
    ctx.arc(0, 0, w * 0.055, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  } else if (opts.template === 'wave' || opts.template === 'bold') {
    const peaks = opts.peaks.length ? opts.peaks : new Array(96).fill(0.25);
    const bars = Math.min(120, peaks.length);
    const barW = (w * 0.84) / bars;
    const midY = opts.template === 'bold' ? h * 0.3 : h * 0.4;
    const maxH = h * (opts.template === 'bold' ? 0.22 : 0.34);
    for (let i = 0; i < bars; i++) {
      const peak = Math.max(0.04, Math.min(1, peaks[Math.floor((i / bars) * peaks.length)] || 0.04));
      const bh = peak * maxH;
      const x = w * 0.08 + i * barW;
      const g = ctx.createLinearGradient(0, midY - bh / 2, 0, midY + bh / 2);
      g.addColorStop(0, palette.accent2);
      g.addColorStop(1, palette.accent);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.roundRect(x, midY - bh / 2, Math.max(2, barW * 0.62), bh, barW * 0.3);
      ctx.fill();
    }
  } else {
    // Minimal: one accent rule.
    ctx.fillStyle = palette.accent;
    ctx.fillRect(w * 0.08, h * 0.42, w * 0.16, Math.max(3, h * 0.006));
  }

  const lines = wrapTitle(opts.title || 'Untitled');
  const fontPx = Math.round(w * titleFontScale(lines) * (opts.template === 'bold' ? 1.25 : 1));
  ctx.fillStyle = palette.text;
  ctx.textAlign = 'left';
  ctx.font = `800 ${fontPx}px system-ui, sans-serif`;
  const lineH = fontPx * 1.08;
  let y = h - h * 0.16 - (lines.length - 1) * lineH;
  for (const line of lines) {
    ctx.fillText(line, w * 0.08, y, w * 0.84);
    y += lineH;
  }
  if (opts.artist.trim()) {
    ctx.font = `600 ${Math.round(fontPx * 0.42)}px system-ui, sans-serif`;
    ctx.fillStyle = palette.subtext;
    ctx.fillText(opts.artist.trim().toUpperCase(), w * 0.08, h - h * 0.075, w * 0.84);
  }
}

export const PosterPanel: React.FC<PosterPanelProps> = ({ track, vramGb, onSetCover, onNotify, musicJobRunning = false, onPosterRunningChange, autoPoster = true, onAutoPosterChange }) => {
  const [title, setTitle] = useState(track.title);
  const [artist, setArtist] = useState('');
  const [template, setTemplate] = useState<PosterTemplateId>('wave');
  const [sizeId, setSizeId] = useState<PosterSizeId>('square');
  const [format, setFormat] = useState<'png' | 'jpg'>('png');
  const [style, setStyle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [aiImage, setAiImage] = useState<HTMLImageElement | null>(null);
  const [modelReady, setModelReady] = useState<boolean | null>(null);
  const [busy, setBusy] = useState<'download' | 'generate' | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState('');
  const [posterStatus, setPosterStatus] = useState('Template preview is live below — press Make poster now to save it and set it as cover.');
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const palette = useMemo(() => paletteFor(track.genre, track.mood), [track.genre, track.mood]);
  const size = posterSize(sizeId);
  const gate = posterVramGate(vramGb);

  useEffect(() => setTitle(track.title), [track.id, track.title]);
  useEffect(() => {
    setPrompt(
      buildPosterPrompt({
        title: track.title, genre: track.genre, mood: track.mood,
        themes: track.themes || [], lyrics: track.lyrics || '', style,
      })
    );
    // Rebuild only when the track changes; style edits go through the button.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [track.id]);

  const refreshModel = useCallback(async () => {
    const probe = await probeEnvironment().catch(() => null);
    setModelReady(Boolean(probe?.downloaded_models?.includes(POSTER_MODEL.id)));
  }, []);
  useEffect(() => { void refreshModel(); }, [refreshModel]);

  useEffect(() => {
    onPosterRunningChange?.(busy === 'generate');
    return () => onPosterRunningChange?.(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy]);

  useEffect(() => {
    if (!busy) return;
    const started = Date.now();
    const t = window.setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 500);
    return () => window.clearInterval(t);
  }, [busy]);

  const render = useCallback(
    (canvas: HTMLCanvasElement) =>
      drawPoster(canvas, { title, artist, template, palette, peaks: track.waveform || [], aiImage }),
    [title, artist, template, palette, track.waveform, aiImage]
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = 540;
    canvas.height = Math.round((540 * size.height) / size.width);
    render(canvas);
  }, [render, size]);

  const exportPoster = async () => {
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    render(canvas);
    const blob = await new Promise<Blob | null>((res) =>
      canvas.toBlob(res, format === 'png' ? 'image/png' : 'image/jpeg', 0.92)
    );
    if (!blob) { setError('Poster render failed: canvas produced no image bytes.'); onNotify('Poster render failed.'); return; }
    setPosterStatus(`Poster rendered: ${size.width}x${size.height} ${format.toUpperCase()}, ${Math.round(blob.size/1024)} KB. Saving…`);
    const filename = posterFileName(title || track.title, sizeId, format);
    if (isDesktopRuntime()) {
      const saved = await saveBinaryFile(filename, await blob.arrayBuffer()).catch((e) => { setError(`Poster save failed: ${e instanceof Error ? e.message : String(e)}`); return null; });
      setPosterStatus(saved ? `Poster saved to ${saved}` : 'Poster export cancelled — preview above is still your poster.');
      onNotify(saved ? `Poster saved to ${saved}` : 'Poster export cancelled.');
    } else {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = filename; a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      onNotify(`Poster exported ${filename} (browser download).`);
    }
  };

  const setAsCover = () => {
    const canvas = document.createElement('canvas');
    canvas.width = 1200; canvas.height = 1200;
    drawPoster(canvas, { title, artist, template, palette, peaks: track.waveform || [], aiImage });
    onSetCover(canvas.toDataURL('image/jpeg', 0.9));
    onNotify('Poster set as track cover; MP3/FLAC export will embed it.');
  };

  const downloadModel = async () => {
    if (busy) return;
    setBusy('download'); setElapsed(0); setError('');
    try {
      const res = await runAceCommand({
        kind: 'download_model',
        model: {
          id: POSTER_MODEL.id, size_gb: POSTER_MODEL.sizeGb, source: 'huggingface',
          vram_min_gb: POSTER_MODEL.vramMinGb, category: POSTER_MODEL.category,
        },
      });
      if (!res.ok) setError(res.message);
      else onNotify(res.message.split('\n')[0]);
      await refreshModel();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally { setBusy(null); }
  };

  const generateAi = async () => {
    if (busy) return;
    const decision = gpuJobDecision('poster', { musicRunning: musicJobRunning, posterRunning: false });
    if (!decision.ok) { setError(decision.message); return; }
    if (!gate.ok) { setError(gate.message); return; }
    const pre = preflightJob('poster', { posterLongSide: Math.max(size.aiWidth, size.aiHeight) }, { vramGb });
    if (!pre.ok) { setError(`${pre.blockedReason} ${pre.alternative ?? ''}`); return; }
    setBusy('generate'); setElapsed(0); setError('');
    try {
      const res = await generatePosterImage({
        prompt: prompt.trim() || buildPosterPrompt({
          title, genre: track.genre, mood: track.mood,
          themes: track.themes || [], lyrics: track.lyrics || '', style,
        }),
        negativePrompt: POSTER_NEGATIVE_PROMPT,
        width: Math.min(capPosterAiSize(size.aiWidth, size.aiHeight).width, pre.effective.posterLongSide),
        height: Math.min(capPosterAiSize(size.aiWidth, size.aiHeight).height, pre.effective.posterLongSide), seed: -1,
      });
      if (!res.ok || !res.bytes) { setError(res.message); return; }
      const url = URL.createObjectURL(new Blob([res.bytes], { type: 'image/png' }));
      const img = new Image();
      img.onload = () => { setAiImage(img); onNotify('AI poster art ready — title text is composited by the app.'); };
      img.onerror = () => setError('Generated image could not be decoded.');
      img.src = url;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally { setBusy(null); }
  };

  const inputCls = 'w-full bg-[#1C1C20] border border-white/[0.1] rounded-md px-2.5 py-1.5 text-xs text-white';
  const labelCls = 'block text-[11px] font-medium text-[#A1A1AA] mb-1';

  return (
    <div className="space-y-4 text-xs">
      <div>
        <h3 className="text-sm font-semibold text-white">Poster / Cover</h3>
        <p className="text-[#94949D] mt-0.5">
          Template poster works now, no model. AI art is optional and downloads only when you press download.
        </p>
        <label className="mt-2 flex items-center gap-2 text-white font-medium cursor-pointer">
          <input type="checkbox" checked={autoPoster}
            onChange={(e) => onAutoPosterChange?.(e.target.checked)} />
          Auto poster after music finishes
        </label>
        <p className="text-[#94949D] mt-0.5">
          Music first, then the poster is made from the song's title, lyrics, genre, mood, BPM and key, then the poster model shuts off completely (VRAM back to 0). If the AI model is not downloaded, a template poster is made instead — it never auto-downloads.
        </p>
      </div>

      <p role="status" className="rounded-md border border-white/[0.12] bg-white/[0.04] px-3 py-2 text-[#E4E4E7]">{posterStatus}</p>
      <canvas ref={canvasRef} className="w-full rounded-lg border border-white/[0.1]" aria-label="Poster preview" />

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={labelCls} htmlFor="poster-title">Title</label>
          <input id="poster-title" className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div>
          <label className={labelCls} htmlFor="poster-artist">Artist</label>
          <input id="poster-artist" className={inputCls} value={artist} onChange={(e) => setArtist(e.target.value)} placeholder="Artist name" />
        </div>
      </div>

      <div>
        <span className={labelCls}>Template</span>
        <div className="flex flex-wrap gap-2">
          {POSTER_TEMPLATES.map((t) => (
            <button key={t.id} type="button" onClick={() => { setTemplate(t.id); setAiImage(null); }}
              className={`px-3 py-1.5 rounded-md font-medium border ${template === t.id && !aiImage ? 'bg-white/[0.12] border-white/30 text-white' : 'bg-white/[0.04] border-white/[0.08] text-[#A1A1AA]'}`}>
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={labelCls} htmlFor="poster-size">Size</label>
          <select id="poster-size" className={inputCls} value={sizeId} onChange={(e) => setSizeId(e.target.value as PosterSizeId)}>
            {POSTER_SIZES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
        </div>
        <div>
          <label className={labelCls} htmlFor="poster-format">Format</label>
          <select id="poster-format" className={inputCls} value={format} onChange={(e) => setFormat(e.target.value as 'png' | 'jpg')}>
            <option value="png">PNG</option>
            <option value="jpg">JPG</option>
          </select>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => { setAsCover(); void exportPoster(); }}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#67CE9A] hover:bg-[#7fe0ab] text-black font-bold">
          <Sparkles className="w-3.5 h-3.5" /> Make poster now
        </button>
        <button type="button" onClick={() => void exportPoster()}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#F4F4F5] hover:bg-white text-[#09090B] font-semibold">
          <Download className="w-3.5 h-3.5" /> Export poster
        </button>
        <button type="button" onClick={setAsCover}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-white/[0.07] hover:bg-white/[0.12] font-medium text-white">
          <ImagePlus className="w-3.5 h-3.5" /> Set as cover
        </button>
        {aiImage && (
          <button type="button" onClick={() => setAiImage(null)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-white/[0.07] hover:bg-white/[0.12] font-medium text-white">
            <X className="w-3.5 h-3.5" /> Back to template
          </button>
        )}
      </div>

      <div className="border-t border-white/[0.08] pt-4 space-y-3">
        <div>
          <h4 className="text-xs font-semibold text-white">AI poster art (optional)</h4>
          <p className="text-[#94949D] mt-0.5">
            {POSTER_MODEL.name} · {POSTER_MODEL.sizeGb} GB download · {POSTER_MODEL.vramMinGb} GB+ VRAM ·{' '}
            {POSTER_MODEL.license}. Lands in checkpoints/{POSTER_MODEL.id}. Never downloads automatically.
          </p>
          <p className="mt-1 font-medium" style={{ color: modelReady ? '#67CE9A' : '#A1A1AA' }}>
            {modelReady === null ? 'Checking model…' : modelReady ? 'Model downloaded ✓' : 'Model not downloaded'}
          </p>
          {!gate.ok && <p className="mt-1 text-[#E5A03B]">{gate.message}</p>}
          {musicJobRunning && (
            <p className="mt-1 text-[#E5A03B]">
              Music generation is using the GPU — Poster AI waits so it never steals VRAM from your song. Template posters still work.
            </p>
          )}
          <p className="mt-1 text-[#94949D]">
            VRAM: 0 while idle (separate short-lived process), ~2–3 GB only while generating at ≤768px, freed completely when it exits. Never runs at the same time as music generation.
          </p>
        </div>

        <div>
          <label className={labelCls} htmlFor="poster-style">Art style (optional)</label>
          <div className="flex gap-2">
            <input id="poster-style" className={inputCls} value={style} onChange={(e) => setStyle(e.target.value)}
              placeholder="e.g. neon city rain, oil painting" />
            <button type="button" className="shrink-0 px-3 py-1.5 rounded-md bg-white/[0.07] hover:bg-white/[0.12] font-medium"
              onClick={() => setPrompt(buildPosterPrompt({
                title, genre: track.genre, mood: track.mood,
                themes: track.themes || [], lyrics: track.lyrics || '', style,
              }))}>
              Build prompt
            </button>
          </div>
        </div>
        <div>
          <label className={labelCls} htmlFor="poster-prompt">Image prompt (no text — title is added by the app)</label>
          <textarea id="poster-prompt" className={`${inputCls} min-h-[64px]`} value={prompt}
            onChange={(e) => setPrompt(e.target.value)} />
        </div>

        {busy && (
          <div className="rounded-md border border-white/[0.12] bg-white/[0.04] p-3" role="status">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 font-medium text-white">
                <Loader2 className="w-4 h-4 animate-spin" />
                {busy === 'download' ? `Downloading poster model (${POSTER_MODEL.sizeGb} GB)…` : 'Generating poster art on the GPU…'}
              </span>
              <span className="font-mono text-[#A1A1AA]">{elapsed}s</span>
            </div>
            <div className="mt-2 h-2 rounded bg-white/[0.08] overflow-hidden">
              <div className="h-full w-1/3 bg-[#9D6BFF] animate-pulse" />
            </div>
            <p className="mt-1.5 text-[#94949D]">Live progress is in the Setup log. You can cancel any time.</p>
            <button type="button" onClick={() => void cancelActiveOperation()}
              className="mt-2 px-3 py-1.5 rounded-md bg-[#E5484D]/15 hover:bg-[#E5484D]/25 text-[#FCA5A5] font-medium">
              Cancel — I changed my mind
            </button>
          </div>
        )}
        {error && (
          <div className="rounded-md border border-[#E5484D]/40 bg-[#E5484D]/10 p-3 text-[#FCA5A5]" role="alert">
            {error}
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          {!modelReady && (
            <button type="button" disabled={Boolean(busy) || !isDesktopRuntime()} onClick={() => void downloadModel()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-white/[0.1] hover:bg-white/[0.16] font-semibold text-white disabled:opacity-40">
              <Download className="w-3.5 h-3.5" /> Download poster model ({POSTER_MODEL.sizeGb} GB)
            </button>
          )}
          <button type="button" disabled={Boolean(busy) || !modelReady || !gate.ok || musicJobRunning} onClick={() => void generateAi()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#9D6BFF] hover:bg-[#B18CFF] font-semibold text-white disabled:opacity-40">
            <Sparkles className="w-3.5 h-3.5" /> Generate AI art
          </button>
        </div>
        {!isDesktopRuntime() && (
          <p className="text-[#94949D]">Poster AI download/generation runs in the desktop app; template posters work here too.</p>
        )}
      </div>
    </div>
  );
};
