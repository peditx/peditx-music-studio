/**
 * Audio import classification (pure logic).
 *
 * Import accepts the formats the WebView's Web Audio decoder can actually
 * decode. Extension is the primary signal (drag-and-drop often carries an
 * empty MIME type); decode itself is the final honesty check in the UI —
 * a file that classifies OK but fails decodeAudioData (e.g. an .m4a on a
 * WebView without AAC) is rejected with a clear message, never added as
 * a silent/broken track.
 */

export const SUPPORTED_AUDIO_EXTENSIONS = ['wav', 'mp3', 'flac', 'ogg', 'm4a'] as const;
export type SupportedAudioExtension = (typeof SUPPORTED_AUDIO_EXTENSIONS)[number];

const MIME_BY_EXT: Record<SupportedAudioExtension, string> = {
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
};

const EXT_BY_MIME: Record<string, SupportedAudioExtension> = {
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/m4a': 'm4a',
};

export type ClassifyResult =
  | { ok: true; ext: SupportedAudioExtension; mime: string }
  | { ok: false; reason: string };

export function classifyAudioFile(name: string, mime?: string): ClassifyResult {
  const extMatch = /\.([a-z0-9]+)$/i.exec(name.trim());
  const ext = extMatch ? extMatch[1].toLowerCase() : '';
  if ((SUPPORTED_AUDIO_EXTENSIONS as readonly string[]).includes(ext)) {
    const e = ext as SupportedAudioExtension;
    return { ok: true, ext: e, mime: MIME_BY_EXT[e] };
  }
  const byMime = mime ? EXT_BY_MIME[mime.toLowerCase().split(';')[0].trim()] : undefined;
  if (byMime) return { ok: true, ext: byMime, mime: MIME_BY_EXT[byMime] };
  return {
    ok: false,
    reason: ext
      ? `".${ext}" is not supported. Import wav, mp3, flac, ogg or m4a.`
      : 'Could not tell the audio format from the file name. Import wav, mp3, flac, ogg or m4a.',
  };
}

export function isSupportedAudioFile(name: string, mime?: string): boolean {
  return classifyAudioFile(name, mime).ok;
}

/** accept="" attribute for file pickers, matching the classifier. */
export const AUDIO_ACCEPT =
  '.wav,.mp3,.flac,.ogg,.m4a,audio/wav,audio/mpeg,audio/flac,audio/ogg,audio/mp4';

export function titleFromFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() || name;
  const clean = base.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
  return clean || 'Imported Audio';
}

/** Filesystem-safe stored name for <install>/imports (keeps unicode). */
export function importFileName(name: string, ext: SupportedAudioExtension): string {
  const base = (name.split(/[\\/]/).pop() || 'audio')
    .replace(/\.[^.]+$/, '')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .trim();
  return `${base || 'audio'}.${ext}`;
}

/** name.wav, name-1.wav, name-2.wav … against the names already stored. */
export function uniqueImportName(existing: string[], wanted: string): string {
  const taken = new Set(existing.map((n) => n.toLowerCase()));
  if (!taken.has(wanted.toLowerCase())) return wanted;
  const dot = wanted.lastIndexOf('.');
  const stem = dot > 0 ? wanted.slice(0, dot) : wanted;
  const ext = dot > 0 ? wanted.slice(dot) : '';
  for (let i = 1; ; i++) {
    const candidate = `${stem}-${i}${ext}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

/** URL scheme for audio copied inside the install folder. */
export const LOCAL_FILE_SCHEME = 'local-file:';

export function localFileUrl(absolutePath: string): string {
  return `${LOCAL_FILE_SCHEME}${absolutePath}`;
}

export function localFilePath(url: string | undefined): string | null {
  if (!url || !url.startsWith(LOCAL_FILE_SCHEME)) return null;
  return url.slice(LOCAL_FILE_SCHEME.length) || null;
}
