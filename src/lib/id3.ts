/**
 * ID3v2.3 tag builder for MP3 export — pure logic, unit-tested.
 * Text frames are UTF-16LE with BOM (encoding byte 1) so Persian
 * titles/artists survive; cover art goes in an APIC frame.
 */
import type { AudioMetadata } from './wavEncode';

export interface CoverArt {
  bytes: Uint8Array;
  mime: 'image/jpeg' | 'image/png';
}

function syncSafe(size: number): [number, number, number, number] {
  return [
    (size >> 21) & 0x7f,
    (size >> 14) & 0x7f,
    (size >> 7) & 0x7f,
    size & 0x7f,
  ];
}

function frame(id: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(10 + body.length);
  for (let i = 0; i < 4; i++) out[i] = id.charCodeAt(i);
  new DataView(out.buffer).setUint32(4, body.length, false);
  out[8] = 0;
  out[9] = 0;
  out.set(body, 10);
  return out;
}

function textFrame(id: string, value: string): Uint8Array {
  const body = new Uint8Array(1 + 2 + value.length * 2);
  body[0] = 1; // UTF-16 with BOM
  body[1] = 0xff;
  body[2] = 0xfe;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    body[3 + i * 2] = code & 0xff;
    body[4 + i * 2] = (code >> 8) & 0xff;
  }
  return frame(id, body);
}

function apicFrame(cover: CoverArt): Uint8Array {
  const mime = new TextEncoder().encode(cover.mime);
  // encoding(0=latin1) + mime + NUL + picture type 3 (front cover)
  // + description NUL + image bytes
  const body = new Uint8Array(1 + mime.length + 1 + 1 + 1 + cover.bytes.length);
  let off = 0;
  body[off++] = 0;
  body.set(mime, off);
  off += mime.length;
  body[off++] = 0;
  body[off++] = 3;
  body[off++] = 0;
  body.set(cover.bytes, off);
  return frame('APIC', body);
}

/** Sniff JPEG/PNG cover bytes; null for anything else. */
export function sniffCoverArt(bytes: Uint8Array): CoverArt | null {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { bytes, mime: 'image/jpeg' };
  }
  if (
    bytes.length > 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
  ) {
    return { bytes, mime: 'image/png' };
  }
  return null;
}

export function buildId3v23Tag(meta: AudioMetadata, cover?: CoverArt | null): Uint8Array {
  const frames: Uint8Array[] = [];
  if (meta.title?.trim()) frames.push(textFrame('TIT2', meta.title.trim()));
  if (meta.artist?.trim()) frames.push(textFrame('TPE1', meta.artist.trim()));
  if (meta.album?.trim()) frames.push(textFrame('TALB', meta.album.trim()));
  if (cover) frames.push(apicFrame(cover));
  if (!frames.length) return new Uint8Array(0);
  const bodyLen = frames.reduce((a, f) => a + f.length, 0);
  const out = new Uint8Array(10 + bodyLen);
  out[0] = 0x49; // I
  out[1] = 0x44; // D
  out[2] = 0x33; // 3
  out[3] = 3; // version 2.3
  out[4] = 0;
  out[5] = 0; // flags
  out.set(syncSafe(bodyLen), 6);
  let off = 10;
  for (const f of frames) {
    out.set(f, off);
    off += f.length;
  }
  return out;
}

export function prependId3(
  mp3Bytes: Uint8Array,
  meta: AudioMetadata,
  cover?: CoverArt | null
): Uint8Array {
  const tag = buildId3v23Tag(meta, cover);
  if (!tag.length) return mp3Bytes;
  const out = new Uint8Array(tag.length + mp3Bytes.length);
  out.set(tag, 0);
  out.set(mp3Bytes, tag.length);
  return out;
}
