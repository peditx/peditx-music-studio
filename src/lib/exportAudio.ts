/**
 * Export formats/naming — pure logic, unit-tested.
 * The actual encoders live in wavEncode / flacEncode / mp3Encode.
 */

export type ExportFormat = 'wav' | 'flac' | 'mp3';

export interface ExportFormatSpec {
  format: ExportFormat;
  label: string;
  extension: string;
  mime: string;
  note: string;
}

export const EXPORT_FORMATS: ExportFormatSpec[] = [
  {
    format: 'wav',
    label: 'WAV',
    extension: 'wav',
    mime: 'audio/wav',
    note: 'Lossless PCM. Title/artist/album in LIST/INFO.',
  },
  {
    format: 'flac',
    label: 'FLAC',
    extension: 'flac',
    mime: 'audio/flac',
    note: 'Lossless, smaller than WAV. Vorbis tags + cover art.',
  },
  {
    format: 'mp3',
    label: 'MP3 (Layer II)',
    extension: 'mp3',
    mime: 'audio/mpeg',
    note: 'In-app MPEG-1 Layer II encoder (no LGPL LAME code). ID3v2 tags + cover art. Plays in ffmpeg/VLC/browsers/most players; WAV/FLAC sound better.',
  },
];

export function formatSpec(format: ExportFormat): ExportFormatSpec {
  return EXPORT_FORMATS.find((f) => f.format === format) || EXPORT_FORMATS[0];
}

/** Filesystem-safe slug; keeps Persian/unicode letters. */
export function exportSlug(title: string): string {
  const slug = title
    .trim()
    .replace(/[^\p{L}\p{N}._-]+/gu, ' ')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return slug || 'untitled';
}

export function mixFileName(title: string, format: ExportFormat): string {
  return `${exportSlug(title)}-mix.${formatSpec(format).extension}`;
}

export function stemFileName(
  title: string,
  stemName: string,
  format: ExportFormat,
  index?: number
): string {
  const prefix =
    index !== undefined ? `${String(index + 1).padStart(2, '0')}-` : '';
  return `${prefix}${exportSlug(title)}-${exportSlug(stemName)}.${formatSpec(format).extension}`;
}

/** Linear-interpolation resample (export path only; 44.1k is native). */
export function resampleChannels(
  channels: Float32Array[],
  fromRate: number,
  toRate: number
): Float32Array[] {
  if (fromRate === toRate) return channels;
  const ratio = toRate / fromRate;
  return channels.map((ch) => {
    const outLen = Math.max(1, Math.round(ch.length * ratio));
    const out = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const pos = i / ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const a = ch[Math.min(idx, ch.length - 1)] || 0;
      const b = ch[Math.min(idx + 1, ch.length - 1)] || 0;
      out[i] = a + (b - a) * frac;
    }
    return out;
  });
}
