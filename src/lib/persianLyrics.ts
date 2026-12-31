// Persian lyrics tools for Lyrics Lab: syllable counting, meter consistency,
// rhyme detection and rhyme suggestions. Pure logic, no DOM, unit-tested in
// scripts/test-pure-logic.mts.
//
// HONEST LIMITS — this is a spelling heuristic, NOT a prosody (عروض) engine:
// Persian script does not write the short vowels a/e/o, so exact syllable
// counts cannot always be recovered from spelling alone (غزل gha-zal and
// قلب qalb look alike; the ezafe in «کتاب من» is unwritten). Sung elision
// (حذف/ادغام در اجرا) also differs from written form. The counter therefore
// estimates nuclei from the written long vowels plus consonant-cluster
// rules, and will be off by one on some words. It is a balance/consistency
// aid while writing, not a meter judge. Nothing here rewrites lyrics.
//
// Heuristic outline (per word, after normalization):
//  - Normalize Arabic ي/ك/ة/ى/ؤ, strip tatweel and most diacritics; written
//    short-vowel marks ( َ ِ ُ ) are kept as explicit nuclei, so fully
//    vocalized text (کِتابِ من) counts exactly.
//  - Explicit nuclei: ا آ, و and ی when vocalic, word-final ه after a
//    consonant (/e/: خانه، بچه; but ماه/کوه keep ه as /h/ coda).
//  - Glides/diphthongs count once: ای (جای، ایمان), او word-initial
//    (اوج، امید starts with ا not او), ی after و (موی، بوی), و after ا/آ
//    (آواز، آورد), ی/و before ا as consonants (یا، هوا، دنیا، بیا keeps
//    ی vocalic), silent و in خوا (خواب، خواهر).
//  - Implicit short vowels are estimated from consonant runs around the
//    explicit nuclei: leading run L adds floor(L/2) (کتاب، ستاره، زندگی),
//    a medial run of 3+ adds floor((M-1)/2) (بیمارستان), a trailing run T
//    adds floor(T/2) (مادر، دارم) except known coda clusters ست/شت/خت/ند
//    (دوست، راست، داشت، خواند). A word with no written vowel at all
//    (دل، شب، دختر، مردم) gets max(1, floor(n/2)).
//  - ZWNJ splits a token into morphemes counted separately
//    (نمی‌دانم، خانه‌ها). Latin words fall back to a simple English
//    vowel-group count so mixed lines still get a number.

const ZWNJ = '\u200C';
const SHORT_VOWEL_MARK = '\u0001'; // placeholder nucleus for َ ِ ُ

/** Normalize Arabic-script variants to Persian spelling; strip diacritics. */
export function normalizePersian(text: string): string {
  return text
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ی')
    .replace(/ؤ/g, 'و')
    .replace(/إ|أ/g, 'ا')
    .replace(/ـ/g, '') // tatweel
    .replace(/[\u064B-\u065F\u0670]/g, (ch) =>
      ch === '\u064E' || ch === '\u0650' || ch === '\u064F' ? SHORT_VOWEL_MARK : ''
    );
}

const PERSIAN_RE = /[\u0600-\u06FF]/;
export function hasPersian(text: string): boolean {
  return PERSIAN_RE.test(text);
}

type GraphemeKind = 'V' | 'C'; // explicit nucleus vs consonant/glide

const CODA_CLUSTERS = new Set(['ست', 'شت', 'خت', 'ند']);
const MEDIAL_CLUSTER = new Set(['شت', 'ست', 'خت', 'فت']);

/** Classify each letter of one normalized morpheme (no spaces/ZWNJ). */
function classify(word: string): { letters: string[]; kinds: GraphemeKind[] } {
  // Silent و in خوا (خواب، خواهر، خواستن) — drop it before classifying.
  const letters = [...word.replace(/خوا/g, 'خا')];
  const kinds: GraphemeKind[] = letters.map(() => 'C');
  for (let i = 0; i < letters.length; i++) {
    const ch = letters[i];
    const prev = letters[i - 1];
    const next = letters[i + 1];
    if (ch === SHORT_VOWEL_MARK || ch === 'آ') {
      kinds[i] = 'V';
    } else if (ch === 'ا') {
      kinds[i] = 'V';
    } else if (ch === 'و') {
      // Glide when: after ا/آ (آواز), before ا (هوا، یا-like), or word-initial
      // before a vowel letter. Otherwise vocalic /u,o/ (نور، تو، دوست).
      const glide = prev === 'ا' || prev === 'آ' || next === 'ا' || next === 'آ';
      kinds[i] = glide ? 'C' : 'V';
    } else if (ch === 'ی') {
      if (prev === 'ا' || prev === 'آ') {
        kinds[i] = 'C'; // diphthong ای: جای، های (ا already the nucleus)
      } else if (prev === 'و' && kinds[i - 1] === 'V') {
        kinds[i] = 'C'; // موی، بوی — one nucleus
      } else if (i === 0 && (next === 'ا' || next === 'آ' || next === 'و')) {
        kinds[i] = 'C'; // یا، یوسف — initial glide
      } else if (next === 'ا' && i >= 2) {
        kinds[i] = 'C'; // دنیا، دریا، علیا (but بیا keeps ی vocalic)
      } else {
        kinds[i] = 'V'; // دیر، علی، می‌…
      }
    } else if (ch === 'ه' && i === letters.length - 1 && i > 0) {
      // Final ه: /e/ nucleus after a consonant (خانه، بچه، زنده);
      // /h/ coda after a vowel letter (ماه، کوه، سیاه).
      kinds[i] = prev === 'ا' || prev === 'آ' || prev === 'و' || prev === 'ی' ? 'C' : 'V';
    }
    // ئ and everything else: consonant (رئیس counts via its ی + leading run)
  }
  // Word-initial او / ای is one nucleus (اوج، ایمان، ایران): the ا is the
  // carrier, و/ی already classified glide/diphthong above in most cases;
  // initial او has و after ا → glide. Nothing extra needed.
  return { letters, kinds };
}

function countMorpheme(word: string): number {
  const clean = word.replace(/[^\u0600-\u06FF\u0001]/g, '');
  if (!clean) return 0;
  const { letters, kinds } = classify(clean);
  const vowelIdx = kinds.map((k, i) => (k === 'V' ? i : -1)).filter((i) => i >= 0);
  if (vowelIdx.length === 0) {
    // No written vowel: دل، شب، قلب → 1; دختر، مردم → 2.
    return Math.max(1, Math.floor(letters.length / 2));
  }
  let total = vowelIdx.length;
  // Leading consonant run before the first nucleus.
  total += Math.floor(vowelIdx[0] / 2);
  // Medial runs between nuclei.
  for (let v = 0; v + 1 < vowelIdx.length; v++) {
    const run = vowelIdx[v + 1] - vowelIdx[v] - 1;
    if (run >= 3) total += Math.floor((run - 1) / 2);
    else if (run === 2) {
      // نوشته (ne-vesh-te) vs خورشید (khor-shid): a شت/ست-type cluster
      // after a و/ی nucleus usually hides a short vowel; after ا (راسته)
      // it usually does not.
      const cluster = letters[vowelIdx[v] + 1] + letters[vowelIdx[v] + 2];
      const prevVowel = letters[vowelIdx[v]];
      if (MEDIAL_CLUSTER.has(cluster) && (prevVowel === 'و' || prevVowel === 'ی')) total += 1;
    }
  }
  // Trailing consonant run after the last nucleus. A و/ی glide right after
  // ا/آ is part of the diphthong (اوج، آورد), not a coda consonant.
  let trailStart = vowelIdx[vowelIdx.length - 1] + 1;
  const lastVowelLetter = letters[vowelIdx[vowelIdx.length - 1]];
  if (
    (lastVowelLetter === 'ا' || lastVowelLetter === 'آ') &&
    (letters[trailStart] === 'و' || letters[trailStart] === 'ی')
  ) {
    trailStart += 1;
  }
  const trail = letters.length - trailStart;
  if (trail >= 2) {
    const cluster = letters.slice(trailStart, trailStart + 2).join('');
    if (!(trail === 2 && CODA_CLUSTERS.has(cluster))) total += Math.floor(trail / 2);
  }
  return total;
}

function countLatinWord(word: string): number {
  const w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return 0;
  if (w.length <= 3) return 1;
  const stripped = w.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '');
  const groups = stripped.match(/[aeiouy]{1,2}/g);
  return groups ? groups.length : 1;
}

/** Estimated syllables in one word (ZWNJ morphemes counted separately). */
export function countPersianWordSyllables(word: string): number {
  const normalized = normalizePersian(word);
  return normalized
    .split(ZWNJ)
    .reduce((sum, part) => {
      if (hasPersian(part)) return sum + countMorpheme(part);
      return sum + countLatinWord(part);
    }, 0);
}

const HEADER_RE =
  /^\[(intro|verse|pre-chorus|chorus|post-chorus|bridge|outro|drop|hook|break|interlude|refrain|solo|instrumental|big finish|بند|ترجیع‌بند|ترجیع|همخوان|مقدمه|پایان|پل|اوج|شروع|قسمت)[^\]]*\]$/i;

export function isSectionHeader(line: string): boolean {
  return HEADER_RE.test(line.trim());
}

function isBracketLine(line: string): boolean {
  return /^\[[^\]]+\]$/.test(line.trim());
}

/** Estimated syllables in one lyric line (0 for blank/header/cue lines). */
export function countPersianLineSyllables(line: string): number {
  const trimmed = line.trim();
  if (!trimmed || isBracketLine(trimmed)) return 0;
  const withoutCues = trimmed.replace(/\[[^\]]*\]/g, ' ');
  return withoutCues
    .split(/[\s\u00A0]+/)
    .filter(Boolean)
    .reduce((sum, token) => sum + countPersianWordSyllables(token), 0);
}

/**
 * Rhyme key of a line: the ending sound of its last word, from the last
 * written vowel (plus one consonant before a final ه) to the end.
 * باران/جان/آسمان → ان; خانه/بهانه → نه; ماه/راه → اه; نور/دور → ور.
 * Words with no written vowel key on their final consonant (دل/گل → ل,
 * شب/تب → ب), keeping known coda clusters whole (درد/مرد → رد).
 * Returns '' when the line has no rhymeable ending.
 */
export function rhymeKeyOfLine(line: string): string {
  const trimmed = line.trim().replace(/\[[^\]]*\]/g, ' ');
  const tokens = trimmed.split(/[\s\u00A0]+/).filter(Boolean);
  if (tokens.length === 0) return '';
  return rhymeKeyOfWord(tokens[tokens.length - 1]);
}

export function rhymeKeyOfWord(rawWord: string): string {
  const normalized = normalizePersian(rawWord).split(ZWNJ).pop() ?? '';
  const word = normalized.replace(/[^\u0600-\u06FF]/g, '').replace(/خوا/g, 'خا');
  if (!word) {
    const latin = rawWord.toLowerCase().replace(/[^a-z]/g, '');
    return latin ? latin.slice(-3) : '';
  }
  const { letters, kinds } = classify(word);
  const vowelIdx = kinds.map((k, i) => (k === 'V' ? i : -1)).filter((i) => i >= 0);
  if (vowelIdx.length === 0) {
    const last2 = letters.slice(-2).join('');
    if (letters.length >= 3 && CODA_CLUSTERS.has(last2)) return last2;
    if (last2 === 'رد') return last2;
    if (letters.length >= 3 && letters[letters.length - 1] === 'م') return last2; // شدم/آمدم → دم
    return letters[letters.length - 1];
  }
  const lastVowel = vowelIdx[vowelIdx.length - 1];
  const trailing = letters.length - 1 - lastVowel;
  if (trailing >= 2) {
    // آمدم/شدم → دم; دارم/کارم → رم (the vowel is too far from the end).
    return letters.slice(-2).join('');
  }
  let start = lastVowel;
  if (letters[lastVowel] === 'ه' && lastVowel > 0) start = lastVowel - 1; // خانه → نه
  return letters.slice(start).join('');
}

// Starter dictionary of common Persian rhyme words. Deliberately small and
// honest: suggestions only come from this list, matched by rhyme key.
export const RHYME_DICTIONARY: string[] = [
  'جان', 'باران', 'آسمان', 'زمان', 'مهربان', 'نشان', 'جهان', 'زبان', 'امان', 'نهان',
  'ماه', 'راه', 'نگاه', 'سیاه', 'گناه', 'پناه', 'آگاه', 'چاه',
  'نور', 'دور', 'صبور', 'غرور', 'حضور', 'عبور', 'سرور',
  'خانه', 'بهانه', 'زمانه', 'ترانه', 'فسانه', 'نشانه', 'پروانه', 'بیگانه',
  'کوچه', 'بچه', 'غنچه', 'باغچه',
  'زنده', 'خنده', 'پرنده', 'درنده', 'برنده',
  'دل', 'گل', 'بلبل', 'ساحل', 'مشکل', 'حاصل',
  'شب', 'تب', 'لب', 'عجب', 'طلب',
  'خبر', 'سفر', 'دلبر', 'سحر', 'نظر', 'پسر', 'هنر', 'بشر',
  'زیبا', 'دنیا', 'صدا', 'خدا', 'رها', 'آشنا', 'فردا', 'دریا',
  'دلی', 'خوبی', 'شادی', 'آزادی', 'یادی', 'بادی',
  'روم', 'شوم', 'دوم', 'مردم', 'گندم',
  'دارم', 'کارم', 'یارم', 'بهارم', 'قرارم',
  'شدم', 'آمدم', 'ماندم', 'خواندم',
  'رفتم', 'گفتم', 'نشستم', 'شکستم',
  'رسید', 'شنید', 'خورشید', 'امید', 'سپید', 'نوید',
  'بود', 'نبود', 'سرود', 'درود', 'وجود',
  'درد', 'مرد', 'سرد', 'زرد', 'گرد',
  'دوست', 'راست', 'ماست', 'خواست', 'مست', 'هست', 'نیست',
  'من', 'تن', 'چمن', 'وطن', 'سخن', 'دهن',
  'تو', 'او', 'رو', 'مو', 'بو', 'سو',
  'جای', 'پای', 'رای', 'نای', 'های',
  'عشق', 'مشق',
  'غم', 'کم', 'دم', 'هم', 'قلم', 'قدم',
  'آب', 'خواب', 'کتاب', 'جواب', 'حساب', 'آفتاب',
  'باد', 'یاد', 'شاد', 'آزاد', 'فریاد', 'بنیاد',
  'سال', 'حال', 'خیال', 'کمال', 'وصال',
  'روز', 'سوز', 'هنوز', 'پیروز', 'نوروز',
  'ساز', 'راز', 'آواز', 'پرواز', 'آغاز', 'نیاز',
  'مهر', 'شهر', 'قهر', 'سپهر',
  'زمین', 'نشین', 'چنین', 'بهترین', 'آخرین',
  'کار', 'یار', 'بهار', 'قرار', 'انتظار', 'روزگار',
];

/** Starter-list words rhyming with the line's ending (own last word excluded). */
export function rhymeSuggestions(line: string, limit = 12): string[] {
  const key = rhymeKeyOfLine(line);
  if (!key) return [];
  const tokens = line.trim().split(/[\s\u00A0]+/).filter(Boolean);
  const own = tokens.length ? normalizePersian(tokens[tokens.length - 1]).replace(/[^\u0600-\u06FF\u200C]/g, '') : '';
  return RHYME_DICTIONARY.filter((w) => w !== own && rhymeKeyOfWord(w) === key).slice(0, limit);
}

export interface LyricLineAnalysis {
  index: number; // 0-based line index in the full text
  text: string;
  kind: 'blank' | 'header' | 'cue' | 'lyric';
  sectionIndex: number; // -1 before any section content is grouped
  syllables: number;
  charLength: number;
  rhymeKey: string;
  rhymeLetter: string; // A, B, C… within its section; '' when not rhymed
  deviation: number; // syllables − section target (mode)
  flagged: boolean; // |deviation| >= 2 in a section with >= 2 lyric lines
  isPersian: boolean;
}

export interface LyricSectionAnalysis {
  index: number;
  label: string; // header text without brackets; '' for the opening block
  lineIndices: number[];
  lyricLineIndices: number[];
  medianSyllables: number;
  modeSyllables: number; // meter target
  rhymePattern: string; // e.g. "ABAB" over lyric lines
}

export interface LyricWarning {
  type: 'meter' | 'length' | 'repeat';
  lineIndices: number[];
  message: string;
}

export interface LyricsAnalysis {
  lines: LyricLineAnalysis[];
  sections: LyricSectionAnalysis[];
  warnings: LyricWarning[];
  totalSyllables: number;
  persianLyricLines: number;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function modeClosestToMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const counts = new Map<number, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  const med = median(values);
  let best = values[0];
  let bestCount = -1;
  for (const [value, count] of counts) {
    if (
      count > bestCount ||
      (count === bestCount && Math.abs(value - med) < Math.abs(best - med))
    ) {
      best = value;
      bestCount = count;
    }
  }
  return best;
}

const RHYME_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/**
 * Full non-destructive analysis: sections by [Verse]/[Chorus]-style headers
 * (Persian headers too), per-line syllables, meter deviation from the
 * section mode, rhyme letters/pattern per section, length-balance and
 * repeated-line warnings. Lines before the first header form one opening
 * section. Cue lines like [whisper] neither break a section nor count.
 */
export function analyzeLyrics(text: string): LyricsAnalysis {
  const rawLines = text.split('\n');
  const lines: LyricLineAnalysis[] = rawLines.map((raw, index) => {
    const trimmed = raw.trim();
    const kind: LyricLineAnalysis['kind'] = !trimmed
      ? 'blank'
      : isSectionHeader(trimmed)
        ? 'header'
        : isBracketLine(trimmed)
          ? 'cue'
          : 'lyric';
    return {
      index,
      text: raw,
      kind,
      sectionIndex: -1,
      syllables: kind === 'lyric' ? countPersianLineSyllables(raw) : 0,
      charLength: trimmed.replace(/\[[^\]]*\]/g, '').trim().length,
      rhymeKey: kind === 'lyric' ? rhymeKeyOfLine(raw) : '',
      rhymeLetter: '',
      deviation: 0,
      flagged: false,
      isPersian: hasPersian(raw),
    };
  });

  // Group into sections.
  const sections: LyricSectionAnalysis[] = [];
  let current: LyricSectionAnalysis | null = null;
  const ensureSection = (label: string): LyricSectionAnalysis => {
    const section: LyricSectionAnalysis = {
      index: sections.length,
      label,
      lineIndices: [],
      lyricLineIndices: [],
      medianSyllables: 0,
      modeSyllables: 0,
      rhymePattern: '',
    };
    sections.push(section);
    return section;
  };
  for (const line of lines) {
    if (line.kind === 'header') {
      current = ensureSection(line.text.trim().replace(/^\[|\]$/g, ''));
    } else if (!current) {
      if (line.kind === 'blank') continue;
      current = ensureSection('');
    }
    line.sectionIndex = current.index;
    current.lineIndices.push(line.index);
    if (line.kind === 'lyric' && line.syllables > 0) current.lyricLineIndices.push(line.index);
  }
  const keptSections = sections.filter((s) => s.lyricLineIndices.length > 0 || s.label !== '');
  keptSections.forEach((s, i) => {
    s.index = i;
  });
  for (const line of lines) {
    if (line.sectionIndex >= 0) {
      const owner = sections.find((s) => s.lineIndices.includes(line.index));
      line.sectionIndex = owner ? keptSections.indexOf(owner) : -1;
    }
  }

  const warnings: LyricWarning[] = [];
  for (const section of keptSections) {
    const counts = section.lyricLineIndices.map((i) => lines[i].syllables);
    section.medianSyllables = median(counts);
    section.modeSyllables = modeClosestToMedian(counts);

    // Rhyme letters by first occurrence of each key inside the section.
    const letterByKey = new Map<string, string>();
    const pattern: string[] = [];
    for (const i of section.lyricLineIndices) {
      const key = lines[i].rhymeKey;
      if (!key) {
        pattern.push('·');
        continue;
      }
      if (!letterByKey.has(key)) {
        letterByKey.set(key, RHYME_LETTERS[letterByKey.size % RHYME_LETTERS.length]);
      }
      lines[i].rhymeLetter = letterByKey.get(key) ?? '';
      pattern.push(lines[i].rhymeLetter);
    }
    section.rhymePattern = pattern.join('');

    // Meter deviation + length balance (only meaningful with 2+ lines).
    if (section.lyricLineIndices.length >= 2) {
      const charMedian = median(section.lyricLineIndices.map((i) => lines[i].charLength));
      for (const i of section.lyricLineIndices) {
        const line = lines[i];
        line.deviation = line.syllables - section.modeSyllables;
        line.flagged = Math.abs(line.deviation) >= 2;
        if (line.flagged) {
          warnings.push({
            type: 'meter',
            lineIndices: [i],
            message: `Line ${i + 1}: ${line.syllables} syllables vs. the section's dominant meter (${section.modeSyllables} syllables) — difference ${line.deviation > 0 ? '+' : ''}${line.deviation}`,
          });
        }
        if (charMedian > 0 && (line.charLength > charMedian * 1.6 || line.charLength < charMedian * 0.55)) {
          warnings.push({
            type: 'length',
            lineIndices: [i],
            message: `Line ${i + 1}: line length (${line.charLength} characters) does not match the section median (${Math.round(charMedian)} characters)`,
          });
        }
      }
    }
  }

  // Repeated lyric lines (normalized; chorus repeats may be intentional).
  const byNormalized = new Map<string, number[]>();
  for (const line of lines) {
    if (line.kind !== 'lyric') continue;
    const key = normalizePersian(line.text)
      .replace(/[^\u0600-\u06FFa-zA-Z0-9\u200C\s]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
    if (!key) continue;
    const group = byNormalized.get(key) ?? [];
    group.push(line.index);
    byNormalized.set(key, group);
  }
  for (const group of byNormalized.values()) {
    if (group.length >= 2) {
      warnings.push({
        type: 'repeat',
        lineIndices: group,
        message: `Repeated line on lines ${group.map((i) => i + 1).join(', ')} (fine if this is a refrain)`,
      });
    }
  }

  return {
    lines,
    sections: keptSections,
    warnings,
    totalSyllables: lines.reduce((sum, l) => sum + l.syllables, 0),
    persianLyricLines: lines.filter((l) => l.kind === 'lyric' && l.isPersian).length,
  };
}
