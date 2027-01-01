/**
 * Optional Telegram TinyASR Persian transcription for training slices.
 * Separate explicit download into checkpoints/tinyasr-fa (never bundled):
 * model en-fa.tzf.gz (~38 MB) + Silero VAD from TelegramMessenger/TinyASR
 * on Hugging Face. CPU, fully offline after download.
 * License: TinyASR was GPL-3.0-or-later; upstream relicensed to Apache-2.0
 * on 2026-12-29. Either way it stays an optional separate download here,
 * not part of the app bundle. Fallback chain: subtitles → TinyASR → manual.
 */
import type { ProfileDatasetItem } from './profiles';

export const TINYASR_FA = {
  modelUrl: 'https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/en-fa.tzf.gz',
  vadUrl: 'https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/silero_vad.onnx.gz',
  approxMb: 38,
  language: 'fa',
  licenseNote: 'TinyASR engine/models were GPL-3.0-or-later (upstream relicensed to Apache-2.0 on 2026-12-29). This is a separate optional download into the install folder, not bundled with the app.',
};

export interface TranscriptWord { word: string; startSec?: number; endSec?: number; confidence?: number }
export interface SliceTranscript {
  text: string;
  words: TranscriptWord[];
  /** 0..1 — mean word confidence when the engine reports it, else a
   *  script/density heuristic, labeled as estimate in the UI. */
  confidence: number;
  confidenceIsEstimate: boolean;
  source: 'tinyasr' | 'subtitles' | 'manual';
}

/** Parse tinyasr-cli output: JSON (words with optional prob/confidence)
 *  or plain text. */
export function parseTranscriptOutput(raw: string): SliceTranscript {
  const text = (raw || '').trim();
  try {
    const parsed = JSON.parse(text);
    const wordsRaw: any[] = Array.isArray(parsed) ? parsed : parsed.words || parsed.segments?.flatMap((s: any) => s.words || []) || [];
    if (wordsRaw.length) {
      const words: TranscriptWord[] = wordsRaw.map((w) => ({
        word: String(w.word ?? w.text ?? '').trim(),
        startSec: w.start ?? w.startSec,
        endSec: w.end ?? w.endSec,
        confidence: typeof w.confidence === 'number' ? w.confidence
          : typeof w.prob === 'number' ? w.prob
          : typeof w.probability === 'number' ? w.probability : undefined,
      })).filter((w) => w.word);
      const confs = words.map((w) => w.confidence).filter((c): c is number => typeof c === 'number');
      return {
        text: words.map((w) => w.word).join(' '),
        words,
        confidence: confs.length ? confs.reduce((a, b) => a + b, 0) / confs.length : estimateConfidence(words.map((w) => w.word).join(' ')),
        confidenceIsEstimate: !confs.length,
        source: 'tinyasr',
      };
    }
    if (typeof parsed.text === 'string') {
      return { text: parsed.text, words: [], confidence: estimateConfidence(parsed.text), confidenceIsEstimate: true, source: 'tinyasr' };
    }
  } catch { /* plain text below */ }
  return { text, words: [], confidence: estimateConfidence(text), confidenceIsEstimate: true, source: 'tinyasr' };
}

/** Heuristic when no per-word probability: Persian-script share + word
 *  density sanity. Clearly an estimate, never presented as engine output. */
export function estimateConfidence(text: string): number {
  const letters = [...text].filter((c) => /\p{L}/u.test(c));
  if (!letters.length) return 0;
  const faShare = letters.filter((c) => /[\u0600-\u06FF]/.test(c)).length / letters.length;
  const words = text.split(/\s+/).filter(Boolean);
  const avgLen = words.length ? letters.length / words.length : 0;
  const lenScore = avgLen >= 2.5 && avgLen <= 7 ? 1 : 0.6;
  return Math.round((0.35 + 0.45 * faShare + 0.2 * lenScore) * 100) / 100;
}

/** Lyrics alignment from transcript vs existing lyrics (word overlap F1).
 *  No existing lyrics: transcript becomes the lyrics, scored by confidence. */
export function transcriptAlignmentScore(transcript: SliceTranscript, existingLyrics: string): { score: number; note: string } {
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  const existing = norm(existingLyrics || '');
  if (!existing.length || existingLyrics.trim() === '[Instrumental]') {
    return {
      score: Math.round(transcript.confidence * 100),
      note: 'No lyrics yet — transcript becomes the slice lyrics; score is transcription confidence. Check it by ear.',
    };
  }
  const heard = new Set(norm(transcript.text));
  const hit = existing.filter((w) => heard.has(w)).length;
  const recall = hit / existing.length;
  const precision = heard.size ? [...heard].filter((w) => existing.includes(w)).length / heard.size : 0;
  const f1 = recall + precision > 0 ? (2 * recall * precision) / (recall + precision) : 0;
  return {
    score: Math.round(f1 * 100),
    note: f1 >= 0.8 ? 'Transcript matches lyrics closely — alignment is strong.'
      : f1 >= 0.5 ? 'Partial match — check line timing/words before long training.'
      : 'Weak match — lyrics may be wrong, or the slice is mostly instrumental/noisy.',
  };
}

/** Fallback chain decision per slice. */
export function transcriptSourceFor(item: ProfileDatasetItem & { transcript?: string }, tinyasrReady: boolean): 'subtitles' | 'tinyasr' | 'manual' {
  if (item.lyrics && item.lyrics !== '[Instrumental]') return 'subtitles';
  if (tinyasrReady) return 'tinyasr';
  return 'manual';
}

// ─── Phoneme / word frequency coverage (nuance probability) ───────────────

/** Persian grapheme → rough phoneme map (nuance coverage, not a G2P). */
const FA_PHONEMES: Record<string, string> = {
  'ا': 'a', 'آ': 'a', 'ب': 'b', 'پ': 'p', 'ت': 't', 'ث': 's', 'ج': 'j', 'چ': 'ch',
  'ح': 'h', 'خ': 'kh', 'د': 'd', 'ذ': 'z', 'ر': 'r', 'ز': 'z', 'ژ': 'zh', 'س': 's',
  'ش': 'sh', 'ص': 's', 'ض': 'z', 'ط': 't', 'ظ': 'z', 'ع': 'a', 'غ': 'gh', 'ف': 'f',
  'ق': 'gh', 'ک': 'k', 'گ': 'g', 'ل': 'l', 'م': 'm', 'ن': 'n', 'و': 'v/o', 'ه': 'h/e',
  'ی': 'y/i', 'ي': 'y/i', 'ك': 'k', 'ة': 'e', 'ؤ': 'o', 'ئ': 'i',
};
export const FA_PHONEME_INVENTORY = [...new Set(Object.values(FA_PHONEMES))];

export interface FrequencyCoverage {
  totalWords: number;
  distinctWords: number;
  wordEntropy: number;          // bits — vocabulary spread
  topWords: { word: string; count: number; share: number }[];
  phonemeShares: Record<string, number>; // 0..1 of all phonemes
  missingPhonemes: string[];
  rarePhonemes: string[];       // present but <0.3% — add data with them
  guidance: string[];
}

export function frequencyCoverage(items: ProfileDatasetItem[], language: string): FrequencyCoverage {
  const wordCounts = new Map<string, number>();
  const phonemeCounts = new Map<string, number>();
  let totalWords = 0;
  for (const item of items) {
    const text = `${item.lyrics || ''} ${(item as any).transcript || ''}`;
    for (const word of text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean)) {
      if (word === 'instrumental') continue;
      wordCounts.set(word, (wordCounts.get(word) || 0) + 1);
      totalWords += 1;
      if (language === 'fa') {
        for (const ch of word) {
          const ph = FA_PHONEMES[ch];
          if (ph) phonemeCounts.set(ph, (phonemeCounts.get(ph) || 0) + 1);
        }
      }
    }
  }
  const distinctWords = wordCounts.size;
  let entropy = 0;
  for (const count of wordCounts.values()) {
    const p = count / Math.max(1, totalWords);
    entropy -= p * Math.log2(p);
  }
  const topWords = [...wordCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)
    .map(([word, count]) => ({ word, count, share: totalWords ? count / totalWords : 0 }));
  const totalPhonemes = [...phonemeCounts.values()].reduce((a, b) => a + b, 0);
  const phonemeShares: Record<string, number> = {};
  for (const [ph, count] of phonemeCounts) phonemeShares[ph] = totalPhonemes ? count / totalPhonemes : 0;
  const missingPhonemes = language === 'fa' ? FA_PHONEME_INVENTORY.filter((ph) => !phonemeCounts.has(ph)) : [];
  const rarePhonemes = Object.entries(phonemeShares).filter(([, s]) => s > 0 && s < 0.003).map(([ph]) => ph);
  const guidance: string[] = [];
  if (totalWords < 500) guidance.push(`Only ${totalWords} lyric words so far — vocabulary coverage is thin; add aligned hours.`);
  if (distinctWords && totalWords / distinctWords > 8) guidance.push('High repetition (same words dominate) — add songs with different vocabulary/themes.');
  if (missingPhonemes.length) guidance.push(`Missing Persian sounds: ${missingPhonemes.join(', ')} — add songs whose lyrics use them.`);
  if (rarePhonemes.length) guidance.push(`Rare sounds (<0.3%): ${rarePhonemes.join(', ')} — a few more songs featuring them will fix pronunciation there.`);
  if (!guidance.length) guidance.push('Word/sound distribution looks balanced. More clean aligned hours deepen it further.');
  return {
    totalWords, distinctWords, wordEntropy: Math.round(entropy * 100) / 100,
    topWords, phonemeShares, missingPhonemes, rarePhonemes, guidance,
  };
}
