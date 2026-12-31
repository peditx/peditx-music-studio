/**
 * WAV (RIFF) encoder — pure logic, unit-tested.
 *
 * 16/24-bit PCM and 32-bit float, optional LIST/INFO metadata
 * (INAM title, IART artist, IPRD album). Used for microphone
 * recordings (16-bit), mix/stem export and comp renders.
 */

export interface AudioMetadata {
  title?: string;
  artist?: string;
  album?: string;
}

export type WavBitDepth = 16 | 24 | 32;

function asciiBytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0x7f;
  return out;
}

/** INFO strings are stored as UTF-8 with a trailing NUL, padded to even. */
function infoChunk(id: string, value: string): Uint8Array {
  const text = new TextEncoder().encode(value);
  const size = text.length + 1;
  const padded = size + (size % 2);
  const out = new Uint8Array(8 + padded);
  out.set(asciiBytes(id), 0);
  new DataView(out.buffer).setUint32(4, size, true);
  out.set(text, 8);
  return out;
}

function listInfoChunk(meta: AudioMetadata): Uint8Array | null {
  const parts: Uint8Array[] = [];
  if (meta.title?.trim()) parts.push(infoChunk('INAM', meta.title.trim()));
  if (meta.artist?.trim()) parts.push(infoChunk('IART', meta.artist.trim()));
  if (meta.album?.trim()) parts.push(infoChunk('IPRD', meta.album.trim()));
  if (!parts.length) return null;
  const bodyLen = 4 + parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(8 + bodyLen + (bodyLen % 2));
  out.set(asciiBytes('LIST'), 0);
  new DataView(out.buffer).setUint32(4, bodyLen, true);
  out.set(asciiBytes('INFO'), 8);
  let off = 12;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

export function encodeWav(
  channels: Float32Array[],
  sampleRate: number,
  bitDepth: WavBitDepth = 16,
  metadata?: AudioMetadata
): Uint8Array {
  const numChannels = Math.max(1, channels.length);
  const frames = channels[0]?.length || 0;
  const bytesPerSample = bitDepth / 8;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = frames * blockAlign;
  const info = metadata ? listInfoChunk(metadata) : null;
  const fmtSize = 16;
  const totalSize = 44 + dataSize + (info ? info.length : 0) + (dataSize % 2);
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  const writeStr = (offset: number, s: string) => out.set(asciiBytes(s), offset);

  writeStr(0, 'RIFF');
  view.setUint32(4, totalSize - 8, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, fmtSize, true);
  view.setUint16(20, bitDepth === 32 ? 3 : 1, true); // 3 = IEEE float
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < frames; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = Math.max(-1, Math.min(1, channels[ch]?.[i] ?? 0));
      if (bitDepth === 16) {
        view.setInt16(offset, Math.round(sample * 32767), true);
        offset += 2;
      } else if (bitDepth === 24) {
        const v = Math.round(sample * 8388607);
        out[offset] = v & 0xff;
        out[offset + 1] = (v >> 8) & 0xff;
        out[offset + 2] = (v >> 16) & 0xff;
        offset += 3;
      } else {
        view.setFloat32(offset, sample, true);
        offset += 4;
      }
    }
  }
  if (info) out.set(info, 44 + dataSize + (dataSize % 2));
  return out;
}

/** Parse the header facts tests/UI need; null when not a WAV we understand. */
export function parseWavHeader(bytes: Uint8Array): {
  channels: number;
  sampleRate: number;
  bitDepth: number;
  dataBytes: number;
  frames: number;
} | null {
  if (bytes.length < 44) return null;
  const str = (o: number, n: number) =>
    String.fromCharCode(...bytes.subarray(o, o + n));
  if (str(0, 4) !== 'RIFF' || str(8, 4) !== 'WAVE') return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let channels = 0;
  let sampleRate = 0;
  let bitDepth = 0;
  let dataBytes = 0;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const id = str(offset, 4);
    const size = view.getUint32(offset + 4, true);
    if (id === 'fmt ') {
      channels = view.getUint16(offset + 10, true);
      sampleRate = view.getUint32(offset + 12, true);
      bitDepth = view.getUint16(offset + 22, true);
    } else if (id === 'data') {
      dataBytes = size;
      break;
    }
    offset += 8 + size + (size % 2);
  }
  if (!channels || !sampleRate || !bitDepth) return null;
  return {
    channels,
    sampleRate,
    bitDepth,
    dataBytes,
    frames: Math.floor(dataBytes / (channels * (bitDepth / 8))),
  };
}
