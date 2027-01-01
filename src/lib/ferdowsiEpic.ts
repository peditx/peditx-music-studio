/**
 * Shahnameh epic complement to the Ferdowsi engine: motaqareb meter
 * (فعولن فعولن فعولن فعل, 11 syllables/hemistich), masnavi rhyme pairs,
 * epic diction suggestions (public-domain Ferdowsi vocabulary), heroic
 * structure templates, modern→epic rewrite keeping syllable count, and a
 * singability score. Spelling-heuristic syllables (see persianLyrics).
 */
import { countPersianLineSyllables, countPersianWordSyllables, rhymeKeyOfLine } from './persianLyrics';

export const MOTAQAREB = { pattern: 'فعولن فعولن فعولن فعل', syllables: 11, name: 'بحر متقارب مثمن محذوف (وزن شاهنامه)' };

function epicWordSyllables(word: string): number {
  const letters = word.replace(/[^\u0600-\u06FF]/g, '');
  if (!letters) return 0;
  // Long vowel + single coda is one syllable: نام، جان، بود.
  if (letters.length <= 3 && /[اآو]/.test(letters)) return 1;
  return Math.max(countPersianWordSyllables(word), Math.round(letters.length / 2));
}

/** Epic syllable estimate with an ezafe range: unwritten ezafe vowels
 *  (نامِ خداوندِ جانُ خرد) can add one syllable per noun link, so a line
 *  fits motaqareb when 11 lies inside [base, base + ezafe candidates]. */
export function epicSyllableRange(line: string): { base: number; max: number } {
  const tokens = line.trim().split(/\s+/).filter(Boolean);
  let base = tokens.reduce((sum, t) => sum + epicWordSyllables(t), 0);
  if (tokens.includes('و')) base -= 1; // و merges as -o linker (جانُ خرد)
  const ezafeCandidates = tokens.slice(0, -1)
    .filter((t) => /[^اآویه]$/.test(t.replace(/[^\u0600-\u06FF]/g, ''))).length;
  return { base, max: base + Math.min(ezafeCandidates, 3) };
}

export interface EpicLineCheck {
  line: string; syllables: number; syllableMax: number; deviation: number;
  fits: boolean; rhymeKey: string; advice: string;
}
export function checkEpicLine(line: string): EpicLineCheck {
  const { base, max } = epicSyllableRange(line);
  const deviation = MOTAQAREB.syllables < base ? base - MOTAQAREB.syllables
    : MOTAQAREB.syllables > max ? max - MOTAQAREB.syllables : 0;
  return {
    line, syllables: base, syllableMax: max, deviation,
    fits: deviation === 0,
    rhymeKey: rhymeKeyOfLine(line),
    advice: deviation === 0 ? 'بر وزن شاهنامه است (با اضافه‌های نانوشته).'
      : deviation > 0 ? `${deviation} هجا زیاد است؛ واژه‌ای کوتاه‌تر یا حذف اضافه.`
      : `${-deviation} هجا کم است؛ صفتی حماسی یا «ای» ندا بیفزا.`,
  };
}

export interface MasnaviPair { couplet: number; rhymes: boolean; keyA: string; keyB: string }
export function checkMasnavi(lines: string[]): MasnaviPair[] {
  const lyric = lines.map((l) => l.trim()).filter((l) => l && !/^\[/.test(l));
  const pairs: MasnaviPair[] = [];
  for (let i = 0; i + 1 < lyric.length; i += 2) {
    const keyA = rhymeKeyOfLine(lyric[i]);
    const keyB = rhymeKeyOfLine(lyric[i + 1]);
    pairs.push({ couplet: i / 2 + 1, rhymes: !!keyA && keyA === keyB, keyA, keyB });
  }
  return pairs;
}

/** Epic diction: modern word → Shahnameh-register alternatives. */
export const EPIC_DICTION: Record<string, string[]> = {
  'جنگ': ['نبرد', 'پیکار', 'رزم'], 'قهرمان': ['پهلوان', 'یل', 'گرد'],
  'پادشاه': ['شاه', 'خسرو', 'شهریار'], 'اسب': ['رخش', 'تکاور', 'سمند'],
  'شمشیر': ['تیغ', 'شمشیر بران'], 'دشمن': ['بدخواه', 'اهریمن', 'خصم'],
  'دوست': ['یار', 'همدم'], 'غم': ['اندوه', 'درد'], 'شادی': ['خرمی', 'شادمانی'],
  'خدا': ['یزدان', 'دادار', 'کردگار'], 'آسمان': ['سپهر', 'گردون'],
  'زمین': ['خاک', 'بوم'], 'خورشید': ['مهر', 'هور'], 'ماه': ['مه'],
  'بزرگ': ['گران', 'ستبر'], 'قوی': ['نیرومند', 'توانا'], 'مرگ': ['مرگ', 'اجل'],
  'زندگی': ['جان', 'زیستن'], 'عشق': ['مهر', 'دلدادگی'], 'قلب': ['دل'],
  'چشم': ['دیده'], 'دست': ['دست', 'پنجه'], 'صدا': ['آوا', 'بانگ'],
  'شب': ['شب تیره'], 'روز': ['روز روشن'], 'آتش': ['آذر', 'آتش'],
  'باد': ['باد', 'تندباد'], 'کوه': ['کوهسار'], 'دریا': ['دریا', 'یم'],
  'شهر': ['شهر', 'بوم'], 'مردم': ['مردمان', 'خلق'], 'حرف': ['سخن', 'گفتار'],
  'فکر': ['اندیشه', 'خرد'], 'قدرت': ['توان', 'زور'], 'ترس': ['بیم', 'هراس'],
  'امید': ['امید', 'آرزو'], 'سرنوشت': ['بخت', 'چرخ'], 'زمان': ['روزگار', 'دهر'],
};

export function epicDictionSuggestions(line: string): { word: string; alternatives: string[] }[] {
  const out: { word: string; alternatives: string[] }[] = [];
  for (const [word, alternatives] of Object.entries(EPIC_DICTION)) {
    if (line.includes(word)) out.push({ word, alternatives });
  }
  return out;
}

/** Modern→epic rewrite suggestions that keep the syllable count: swap a
 *  word only for an alternative with the same estimated syllables. */
export function epicRewriteSuggestions(line: string): { from: string; to: string; syllables: number }[] {
  const out: { from: string; to: string; syllables: number }[] = [];
  for (const { word, alternatives } of epicDictionSuggestions(line)) {
    const target = countPersianWordSyllables(word);
    for (const alt of alternatives) {
      if (countPersianWordSyllables(alt) === target && alt !== word) {
        out.push({ from: word, to: alt, syllables: target });
        break;
      }
    }
  }
  return out;
}

export const HEROIC_TEMPLATES: { id: string; label: string; structure: string[]; opening: string }[] = [
  { id: 'invocation', label: 'Invocation (آغاز و نیایش)', structure: ['[Intro] نیایش یزدان', '[Verse] خرد و دانش', '[Chorus] نام پهلوان', '[Verse] پیمان', '[Outro] دعا'],
    opening: 'به نام خداوند جان و خرد' },
  { id: 'battle', label: 'Battle (نبرد)', structure: ['[Intro] بانگ کوس', '[Verse] صف‌آرایی', '[Chorus] حمله‌ی پهلوان', '[Verse] نبرد تن‌به‌تن', '[Bridge] پیروزی یا شهادت', '[Outro] نام جاودان'],
    opening: 'چو خورشید برزد سر از کوهسار' },
  { id: 'lament', label: 'Lament (سوگ)', structure: ['[Intro] سکوت و اندوه', '[Verse] یاد پهلوان', '[Chorus] گریه‌ی سپاه', '[Verse] چرخ روزگار', '[Outro] نام ماندگار'],
    opening: 'دریغا که آن پهلوان نامدار' },
];

/** Singability 0..100: meter fit + rhyme pairs + line-length balance. */
export function epicSingability(lines: string[]): { score: number; notes: string[] } {
  const lyric = lines.map((l) => l.trim()).filter((l) => l && !/^\[/.test(l));
  if (!lyric.length) return { score: 0, notes: ['No lyric lines yet.'] };
  const checks = lyric.map(checkEpicLine);
  const meterFit = checks.filter((c) => c.fits).length / checks.length;
  const pairs = checkMasnavi(lyric);
  const rhymeFit = pairs.length ? pairs.filter((p) => p.rhymes).length / pairs.length : 0.5;
  const avgDev = checks.reduce((s, c) => s + Math.abs(c.deviation), 0) / checks.length;
  const score = Math.round((meterFit * 55 + rhymeFit * 35 + Math.max(0, 10 - avgDev * 4)));
  const notes: string[] = [];
  if (meterFit < 0.8) notes.push('برخی مصرع‌ها از وزن متقارب (۱۱ هجا) بیرون‌اند.');
  if (pairs.length && rhymeFit < 1) notes.push('برخی بیت‌ها قافیه‌ی مثنوی ندارند؛ پایان دو مصرع باید هم‌قافیه باشد.');
  if (!notes.length) notes.push('وزن و قافیه‌ی حماسی آماده‌ی خواندن است.');
  return { score: Math.min(100, score), notes };
}
