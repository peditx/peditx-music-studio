import type { Project, SourcePlatform } from './types';

export function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0:00';
  const s = Math.round(sec);
  const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}
export function downloadTextFile(name: string, text: string, mime = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function detectPlatform(url: string): SourcePlatform {
  const u = url.toLowerCase();
  if (u.includes('youtube.com') || u.includes('youtu.be')) return 'youtube';
  if (u.includes('soundcloud.com')) return 'soundcloud';
  if (u.includes('spotify.com')) return 'spotify';
  if (/\.(mp3|wav|flac|m4a|ogg)(\?|$)/.test(u)) return 'direct_audio';
  if (u.includes('rss') || u.includes('podcast')) return 'podcast';
  return 'web_article';
}
export function parseTimeToSec(v: string): number {
  const parts = v.trim().split(':').map(Number);
  if (parts.some(Number.isNaN)) return 0;
  return parts.reduce((a, n) => a * 60 + n, 0);
}
/** Real readiness from real samples/sources. No seed data. */
export function computeReadiness(project: Project) {
  const verified = project.samples.filter((x) => x.status === 'verified');
  const totalDurationSec = verified.reduce((a, x) => a + Math.max(0, x.trimEndSec - x.trimStartSec || x.durationSec), 0);
  const trainCount = verified.filter((x) => x.split === 'train').length;
  const valCount = verified.filter((x) => x.split === 'val').length;
  const testCount = verified.filter((x) => x.split === 'test').length;
  const isSpoken = project.track === 'spoken';
  const targetMinSamples = isSpoken ? 5 : 4;
  const targetMinDuration = isSpoken ? 60 : 120;
  const labeledCount = verified.filter((x) => isSpoken ? Boolean(x.spokenMeta?.transcript?.trim()) : Boolean(x.musicMeta?.genre?.trim() && x.musicMeta.bpm > 0)).length;
  const labeledRatio = verified.length ? labeledCount / verified.length : 0;
  const verifiedSources = project.sources.filter((x) => x.status === 'verified' || x.status === 'ready').length;
  const items = [
    { id:'samples', label:`Minimum ${targetMinSamples} verified samples`, detail:`${verified.length} / ${targetMinSamples} verified`, passed:verified.length>=targetMinSamples, weight:25 },
    { id:'duration', label:`Clean audio coverage (${Math.round(targetMinDuration/60)}m+ target)`, detail:`${Math.round(totalDurationSec)}s verified`, passed:totalDurationSec>=targetMinDuration, weight:20 },
    { id:'labels', label:isSpoken?'Transcript & dialect labels complete':'Genre, BPM & key metadata complete', detail:`${labeledCount} / ${Math.max(1,verified.length)} labeled (${Math.round(labeledRatio*100)}%)`, passed:verified.length>0&&labeledRatio>=0.85, weight:25 },
    { id:'splits', label:'Train and validation split balanced', detail:`${trainCount} train · ${valCount} val · ${testCount} test`, passed:trainCount>=2&&valCount>=1, weight:20 },
    { id:'sources', label:'External links reviewed', detail:`${verifiedSources} / ${project.sources.length} links ready`, passed:project.sources.length===0||verifiedSources>0, weight:10 },
  ];
  return { scorePct: items.reduce((a,i)=>a+(i.passed?i.weight:0),0), items, verifiedCount: verified.length, totalDurationSec, trainCount, valCount, testCount };
}
const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
export function buildCsvExport(project: Project): string {
  const head = 'file,title,origin,duration_sec,split,status,tags,transcript_or_lyrics';
  const rows = project.samples.map((s) => [s.id, s.title, s.origin, s.durationSec.toFixed(1), s.split, s.status,
    s.tags.join(' '), s.spokenMeta?.transcript ?? ''].map(esc).join(','));
  return [head, ...rows].join('\n');
}
export function buildJsonlManifest(project: Project): string {
  return project.samples.map((s) => JSON.stringify({
    audio: s.id, title: s.title, duration: s.durationSec, split: s.split, status: s.status,
    tags: s.tags, text: s.spokenMeta?.transcript ?? '', source_url: s.sourceUrl ?? '',
  })).join('\n');
}
export async function decodeAudioMetadata(blob: Blob, barCount = 96) {
  const ctx = new OfflineAudioContext(2, 44100, 44100);
  const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
  const ch = buf.getChannelData(0);
  const block = Math.max(1, Math.floor(ch.length / barCount));
  const raw: number[] = []; let max = 0.001;
  for (let i = 0; i < barCount; i++) {
    let peak = 0;
    for (let j = i * block; j < Math.min(ch.length, (i + 1) * block); j += 16) peak = Math.max(peak, Math.abs(ch[j]));
    raw.push(peak); if (peak > max) max = peak;
  }
  return {
    durationSec: Number(buf.duration.toFixed(1)), sampleRate: buf.sampleRate,
    channels: (buf.numberOfChannels > 1 ? 2 : 1) as 1 | 2,
    peaks: raw.map((p) => Number(Math.min(1, p / max).toFixed(3))),
  };
}

import { readLocalAudio } from '../../lib/tauriBridge';
const sessionBlobs = new Map<string, Blob>();
export async function saveAudioBlob(key: string, blob: Blob) { sessionBlobs.set(key, blob); }
export async function getAudioBlob(key: string): Promise<Blob | null> {
  if (sessionBlobs.has(key)) return sessionBlobs.get(key)!;
  const local = await readLocalAudio(key).catch(() => null);
  return local ? new Blob([local.bytes], { type: local.contentType }) : null;
}
export async function clearAllAudioBlobs() { sessionBlobs.clear(); }
export async function getAudioStorageSummary() {
  let totalBytes = 0; sessionBlobs.forEach((b) => { totalBytes += b.size; });
  return { count: sessionBlobs.size, totalBytes };
}
/** No fake waveform: empty until real peaks are decoded from the file. */
export function makeSeededWaveform(_seed: string, _bars = 96): number[] { return []; }

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024*1024) return `${(bytes/1024).toFixed(1)} KB`;
  if (bytes < 1024*1024*1024) return `${(bytes/(1024*1024)).toFixed(2)} MB`;
  return `${(bytes/(1024*1024*1024)).toFixed(2)} GB`;
}
export function playMetronomeClick(accent = false): void {
  try {
    const ctx = new AudioContext(); const osc = ctx.createOscillator(); const gain = ctx.createGain();
    osc.type='triangle'; osc.frequency.value = accent?1120:840;
    gain.gain.setValueAtTime(accent?0.14:0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime+0.045);
    osc.connect(gain); gain.connect(ctx.destination); osc.start(); osc.stop(ctx.currentTime+0.05);
    setTimeout(()=>{ void ctx.close().catch(()=>undefined); },120);
  } catch { /* audio unavailable */ }
}
