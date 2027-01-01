/**
 * Poster / cover-art decisions (pure logic, no DOM).
 *
 * Two paths, both local:
 *  1. Template poster (default): canvas art from title/artist/waveform and
 *     genre/mood colors. No model, no download, works everywhere.
 *  2. Optional small AI image model (explicit download only): LCM
 *     Dreamshaper v7 (SimianLuo/LCM_Dreamshaper_v7), a 4-step latent
 *     consistency model distilled from Dreamshaper v7 / SD 1.5. The repo
 *     declares MIT; the upstream Dreamshaper/SD weights carry OpenRAIL
 *     terms, which the UI states honestly. Selective download (diffusers
 *     components only, no ONNX/single-file duplicates) is ~4.3 GB on disk,
 *     loads in fp16 (~2 GB weights, ~2-3 GB peak VRAM at <=768px long side).
 *     Generation is capped at model-native size and upscaled app-side on
 *     export. It runs in a short-lived separate process (idle = 0 VRAM,
 *     process exit frees everything) and is mutually exclusive with music
 *     GPU jobs, so it never competes with song generation for VRAM. Runs through diffusers, which is
 *     already in the engine venv requirements.
 */

export const POSTER_MODEL = {
  /** Catalog id (also the checkpoints folder name). */
  id: 'poster-lcm-dreamshaper-v7',
  name: 'Poster AI — LCM Dreamshaper v7',
  repoId: 'SimianLuo/LCM_Dreamshaper_v7',
  category: 'poster',
  /** Selective diffusers-components download, GB (honest, not fp16-only). */
  sizeGb: 4.3,
  vramMinGb: 4,
  vramRecommendedGb: 6,
  steps: 4,
  guidanceScale: 8,
  license:
    'MIT (repo-declared); upstream Dreamshaper/SD 1.5 weights carry CreativeML OpenRAIL terms',
  architecture: 'LCM UNet 0.86B · 4-step · SD 1.5 lineage',
  /** Only these files are downloaded; ONNX + single-file duplicates skipped. */
  allowPatterns: [
    'model_index.json',
    'scheduler/*',
    'text_encoder/config.json',
    'text_encoder/model.safetensors',
    'tokenizer/*',
    'unet/config.json',
    'unet/diffusion_pytorch_model.safetensors',
    'vae/config.json',
    'vae/diffusion_pytorch_model.safetensors',
  ],
} as const;

export type PosterSizeId = 'square' | 'story' | 'wide';

export interface PosterSize {
  id: PosterSizeId;
  label: string;
  width: number;
  height: number;
  /** AI generation size (model-native), composited up to width/height. */
  aiWidth: number;
  aiHeight: number;
}

export const POSTER_SIZES: PosterSize[] = [
  { id: 'square', label: 'Square 3000×3000 (cover)', width: 3000, height: 3000, aiWidth: 768, aiHeight: 768 },
  { id: 'story', label: 'Story 1080×1920', width: 1080, height: 1920, aiWidth: 432, aiHeight: 768 },
  { id: 'wide', label: 'Wide 1920×1080', width: 1920, height: 1080, aiWidth: 768, aiHeight: 432 },
];

export function posterSize(id: PosterSizeId): PosterSize {
  return POSTER_SIZES.find((s) => s.id === id) || POSTER_SIZES[0];
}

export interface PosterPalette {
  bg: [string, string];
  accent: string;
  accent2: string;
  text: string;
  subtext: string;
}

const PALETTES: Record<string, PosterPalette> = {
  dark: { bg: ['#0B0B10', '#1B1030'], accent: '#9D6BFF', accent2: '#F472B6', text: '#FFFFFF', subtext: '#C9C9D4' },
  warm: { bg: ['#1A0E08', '#3A1A0C'], accent: '#F59E0B', accent2: '#EF4444', text: '#FFF7ED', subtext: '#F5D9BE' },
  ocean: { bg: ['#04121E', '#07304A'], accent: '#27C6DA', accent2: '#4B8BFF', text: '#FFFFFF', subtext: '#BFE3F2' },
  forest: { bg: ['#07130C', '#123524'], accent: '#4ADE80', accent2: '#A3E635', text: '#FFFFFF', subtext: '#CDEBD8' },
  neon: { bg: ['#0A0A14', '#140A2E'], accent: '#22D3EE', accent2: '#E879F9', text: '#FFFFFF', subtext: '#D8D8EA' },
  mono: { bg: ['#101012', '#26262B'], accent: '#F4F4F5', accent2: '#A1A1AA', text: '#FFFFFF', subtext: '#C9C9D4' },
  rose: { bg: ['#1C0812', '#3D1030'], accent: '#FB7185', accent2: '#F59E0B', text: '#FFF1F2', subtext: '#F3CBD5' },
  gold: { bg: ['#141005', '#33270A'], accent: '#FACC15', accent2: '#F97316', text: '#FFFBEB', subtext: '#EAD9A8' },
};

export function paletteFor(genre: string, mood: string): PosterPalette {
  const g = `${genre} ${mood}`.toLowerCase();
  if (/(dark|melancholic|emo|trap|hip-hop|rap)/.test(g)) return PALETTES.dark;
  if (/(romantic|love|rose|r&b|neo soul)/.test(g)) return PALETTES.rose;
  if (/(edm|house|techno|synthwave|energetic|party)/.test(g)) return PALETTES.neon;
  if (/(folk|country|acoustic|nostalgic|warm)/.test(g)) return PALETTES.warm;
  if (/(jazz|classical|epic|gold)/.test(g)) return PALETTES.gold;
  if (/(ambient|chill|dreamy|lo-fi|atmospheric)/.test(g)) return PALETTES.ocean;
  if (/(indie|nature|journey|forest)/.test(g)) return PALETTES.forest;
  if (/(rock|metal)/.test(g)) return PALETTES.mono;
  return PALETTES.dark;
}

export type PosterTemplateId = 'wave' | 'minimal' | 'bold' | 'orbit';

export const POSTER_TEMPLATES: { id: PosterTemplateId; label: string }[] = [
  { id: 'wave', label: 'Waveform' },
  { id: 'minimal', label: 'Minimal' },
  { id: 'bold', label: 'Bold type' },
  { id: 'orbit', label: 'Orbit rings' },
];

export interface PosterText {
  title: string;
  artist: string;
}

/** Wrap a title into at most `maxLines` lines of at most `maxChars`. */
export function wrapTitle(title: string, maxChars = 16, maxLines = 3): string[] {
  const words = title.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return ['Untitled'];
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    if (line && line.length + 1 + word.length > maxChars && lines.length < maxLines - 1) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines.slice(0, maxLines);
}

/** Title font size as a fraction of canvas width, shrinking for long titles. */
export function titleFontScale(lines: string[]): number {
  const longest = Math.max(...lines.map((l) => l.length), 1);
  if (longest <= 8) return 0.14;
  if (longest <= 12) return 0.11;
  if (longest <= 16) return 0.09;
  return 0.07;
}

export function posterFileName(title: string, size: PosterSizeId, format: 'png' | 'jpg'): string {
  const base =
    title
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '') || 'poster';
  return `${base}-poster-${size}.${format}`;
}

/**
 * AI poster prompt from the song itself. Text is NEVER asked from the
 * model (it garbles letters); title/artist are composited app-side.
 */
export function buildPosterPrompt(input: {
  title: string;
  genre: string;
  mood: string;
  themes: string[];
  lyrics: string;
  style?: string;
}): string {
  const lyricHint = input.lyrics
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
  const parts = [
    'album cover artwork, no text, no letters, no typography, no watermark',
    input.genre && `${input.genre} music`,
    input.mood && `${input.mood} mood`,
    input.themes.length ? input.themes.join(', ') : '',
    input.style?.trim() || 'cinematic lighting, rich color, detailed digital painting',
    lyricHint && `inspired by: ${lyricHint}`,
    'centered composition with calm empty space at the bottom for title text',
  ].filter(Boolean);
  return parts.join(', ');
}

export const POSTER_NEGATIVE_PROMPT =
  'text, letters, words, typography, logo, watermark, signature, blurry, deformed, low quality';

/** VRAM gate for the optional poster model. Unknown VRAM never blocks. */
export function posterVramGate(vramGb: number): { ok: boolean; message: string } {
  if (vramGb > 0 && vramGb < POSTER_MODEL.vramMinGb) {
    return {
      ok: false,
      message: `Poster AI needs at least ${POSTER_MODEL.vramMinGb} GB VRAM; this GPU has ${vramGb.toFixed(1)} GB. Template posters still work.`,
    };
  }
  return { ok: true, message: '' };
}

/**
 * GPU mutual exclusion: poster art and music generation NEVER run at the
 * same time. The poster model lives in a separate short-lived process, so
 * idle/poster-after = 0 VRAM; during generation it peaks ~2-3 GB fp16 at
 * <=768px. Music always wins: poster waits for music, and music started
 * while a poster renders is refused with a clear message (poster is a
 * 4-step job, seconds, so the wait is short).
 */
export type GpuJobKind = 'music' | 'poster' | 'training';

export function gpuJobDecision(
  kind: GpuJobKind,
  state: { musicRunning: boolean; posterRunning: boolean; trainingRunning?: boolean }
): { ok: boolean; message: string } {
  if (kind === 'poster' && state.musicRunning) {
    return {
      ok: false,
      message:
        'Music generation is using the GPU right now. Poster AI is blocked until it finishes so it never steals VRAM from your song. Template posters still work.',
    };
  }
  if (kind === 'poster' && state.posterRunning) {
    return { ok: false, message: 'A poster is already generating; wait or cancel it first.' };
  }
  if (kind === 'music' && state.posterRunning) {
    return {
      ok: false,
      message:
        'Poster art is generating on the GPU (a few seconds). Music generation is blocked until it finishes or you cancel it, so the poster never interferes with your song.',
    };
  }
  if (state.trainingRunning && kind !== 'training') {
    return { ok: false, message: 'Profile training is using the GPU. Music/poster jobs are locked until training finishes or you cancel it, so training never fights your song for VRAM.' };
  }
  if (kind === 'training' && (state.musicRunning || state.posterRunning)) {
    return { ok: false, message: 'A music/poster job is using the GPU. Training starts only when the GPU is free.' };
  }
  if (kind === 'music' && state.musicRunning) {
    return { ok: false, message: 'Another GPU job is already running; wait for it to finish.' };
  }
  return { ok: true, message: '' };
}

/** Hard cap: model-native generation, long side <= 768, multiple of 8. */
export function capPosterAiSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, 768 / Math.max(width, height, 1));
  const snap = (v: number) => Math.max(256, Math.min(768, Math.round((v * scale) / 8) * 8));
  return { width: snap(width), height: snap(height) };
}

/**
 * Auto-poster sequencing (PeDram's exact flow): music generation finishes
 * FIRST, then the poster is made from the finished song's own info, then
 * the poster process shuts off completely (VRAM back to 0). The poster
 * never runs during music, never auto-downloads, and its failure/cancel
 * never affects the finished song.
 */
export const AUTO_POSTER_STAGES = [
  'Generating music',
  'Music done',
  'Making poster',
  'Poster done',
] as const;

export function autoPosterPlan(input: {
  enabled: boolean;
  modelDownloaded: boolean;
  musicStatus: 'running' | 'completed' | 'failed' | 'cancelled';
}): { run: boolean; mode: 'ai' | 'template' | 'none'; reason: string } {
  if (!input.enabled) return { run: false, mode: 'none', reason: 'Auto poster is off.' };
  if (input.musicStatus !== 'completed') {
    return { run: false, mode: 'none', reason: 'Poster starts only after music generation finishes.' };
  }
  if (input.modelDownloaded) {
    return { run: true, mode: 'ai', reason: 'Poster AI model is downloaded; it starts now and shuts off after.' };
  }
  return {
    run: true,
    mode: 'template',
    reason: 'Poster AI model is not downloaded (never auto-downloaded); a template poster is made instead.',
  };
}

/** Prompt from the finished song's info: title/lyrics/genre/mood/BPM/key. */
export function buildAutoPosterPrompt(track: {
  title: string; genre: string; mood: string; themes: string[];
  lyrics: string; bpm: number; keyScale: string;
}): string {
  const base = buildPosterPrompt({
    title: track.title, genre: track.genre, mood: track.mood,
    themes: track.themes, lyrics: track.lyrics,
  });
  return `${base}, ${track.bpm} BPM energy, key of ${track.keyScale}`;
}
