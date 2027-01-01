import type { AceTrackClass, AutomationParam } from '../types/studio';
import { findVocalPreset } from './vocalPresets';

/**
 * Local FA/EN command parser for Stem Chat.
 *
 * Conversational producer chat with deterministic execution underneath and
 * no cloud/LM service: natural FA/EN/Finglish is understood, vague wishes
 * become a concrete plan the user confirms with one tap, and every action
 * maps to a real ACE-Step task (lego / complete / extract / repaint) or an
 * immediate mixer/edit/mix/FX action. Nothing is faked.
 */

export type StemChatLang = 'fa' | 'en';
export type StemChatTask = 'lego' | 'complete' | 'extract' | 'repaint';
export type MixerAction =
  | 'gain_up'
  | 'gain_down'
  | 'mute'
  | 'unmute'
  | 'solo'
  | 'unsolo'
  | 'remove';

export interface StemChatInstrument {
  trackClass: AceTrackClass;
  /** English name sent to the model (original instrument kept for mapped ones). */
  promptName: string;
  /**
   * Kept for callers that still read `.labelFa`; the UI is English, so this
   * holds the same English label as `labelEn`.
   */
  labelFa: string;
  labelEn: string;
  /** True when the named instrument has no own engine class (e.g. santur). */
  mapped: boolean;
}

export interface StemChatGpuCommand {
  kind: 'gpu';
  task: StemChatTask;
  instruments: StemChatInstrument[];
  /** Exact local/per-track prompt that will be sent to the engine. */
  stylePrompt: string;
  styleLabels: string[];
  timingStartSec?: number;
  timingEndSec?: number;
  /** Lego/complete/extract are whole-track; timing cannot be honored by the model. */
  timingNote: boolean;
  regenerate: boolean;
  raw: string;
  lang: StemChatLang;
}

export interface StemChatMixerCommand {
  kind: 'mixer';
  action: MixerAction;
  instruments: StemChatInstrument[];
  /** Gain step 0..1 for gain_up/gain_down. */
  amount: number;
  raw: string;
  lang: StemChatLang;
}

export interface StemChatRegenerateCommand {
  kind: 'regenerate';
  instruments: StemChatInstrument[];
  stylePrompt: string;
  styleLabels: string[];
  raw: string;
  lang: StemChatLang;
}

export type StemEditAction =
  | 'delete_range'
  | 'lift_range'
  | 'cut_range'
  | 'copy_range'
  | 'paste'
  | 'paste_end'
  | 'duplicate'
  | 'split'
  | 'trim_to_range'
  | 'pitch'
  | 'reverse'
  | 'normalize'
  | 'silence_range'
  | 'fade_in'
  | 'fade_out'
  | 'undo'
  | 'redo';

export interface StemChatEditCommand {
  kind: 'edit';
  action: StemEditAction;
  instruments: StemChatInstrument[];
  startSec?: number;
  endSec?: number;
  pitchSemitones?: number;
  pitchCents?: number;
  raw: string;
  lang: StemChatLang;
}

export type StemMixAction =
  | 'auto_mix'
  | 'auto_master'
  | 'auto_mix_master'
  | 'vocal_front'
  | 'warm'
  | 'louder'
  | 'undo_mix';

export interface StemChatMixCommand {
  kind: 'mix';
  action: StemMixAction;
  raw: string;
  lang: StemChatLang;
}

export type StemFxAction =
  | 'reverb_send'
  | 'delay_send'
  | 'reverb_less'
  | 'reverb_more'
  | 'telephone'
  | 'clear_fx'
  | 'preset';

export interface StemChatFxCommand {
  kind: 'fx';
  action: StemFxAction;
  instruments: StemChatInstrument[];
  /** Reverb space: room/hall/plate/cathedral. */
  reverbType?: 'room' | 'hall' | 'plate' | 'cathedral';
  presetId?: string;
  raw: string;
  lang: StemChatLang;
}

export type StemAutomationAction =
  | 'fade_out_end'
  | 'fade_in_start'
  | 'ramp_up_end'
  | 'pan_sweep'
  | 'pan_left'
  | 'pan_right'
  | 'clear_automation'
  | 'bypass_automation';

export interface StemChatAutomationCommand {
  kind: 'automation';
  action: StemAutomationAction;
  instruments: StemChatInstrument[];
  /** Which envelope to write (gain unless reverb/delay/pan was named). */
  param: AutomationParam;
  /** Fade/ramp length in seconds when the user named one. */
  fadeSec?: number;
  raw: string;
  lang: StemChatLang;
}

export interface StemChatAutoTuneCommand {
  kind: 'autotune';
  action: 'apply' | 'harder' | 'softer' | 'preset';
  instruments: StemChatInstrument[];
  /** Vocal preset id when action is 'preset'. */
  presetId?: string;
  presetName?: string;
  raw: string;
  lang: StemChatLang;
}

export interface StemChatVocalCommand {
  kind: 'vocal';
  action: 'fit' | 'harmonies';
  raw: string;
  lang: StemChatLang;
}

export interface StemChatProfileCommand {
  kind: 'profile';
  query: string;
  raw: string;
  lang: StemChatLang;
}

export interface StemChatSidechainCommand {
  kind: 'sidechain';
  action: 'apply' | 'remove' | 'stronger' | 'softer';
  /** [source, target] in the order named; target may be absent (= music). */
  instruments: StemChatInstrument[];
  presetId?: string;
  raw: string;
  lang: StemChatLang;
}

export interface StemChatPosterCommand {
  kind: 'poster';
  raw: string;
  lang: StemChatLang;
}

export interface StemChatHelpCommand {
  kind: 'help' | 'unknown';
  raw: string;
  lang: StemChatLang;
}

export type StemChatCommand =
  | StemChatGpuCommand
  | StemChatMixerCommand
  | StemChatRegenerateCommand
  | StemChatEditCommand
  | StemChatMixCommand
  | StemChatFxCommand
  | StemChatAutomationCommand
  | StemChatAutoTuneCommand
  | StemChatVocalCommand
  | StemChatPosterCommand
  | StemChatSidechainCommand
  | StemChatProfileCommand
  | StemChatHelpCommand;

export interface StemChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  at: number;
  /** Resolved GPU command, kept so «دوباره بساز» can repeat it as a new take. */
  command?: StemChatGpuCommand;
  status?: 'pending' | 'running' | 'done' | 'error' | 'cancelled';
}

export interface StemChatRunResult {
  ok: boolean;
  cancelled?: boolean;
  message: string;
  stemNames?: string[];
}

// English display labels per engine class (UI is English; Persian input is
// understood via the alias dictionaries below, not via these labels).
const CLASS_LABELS: Record<AceTrackClass, string> = {
  vocals: 'Vocals',
  backing_vocals: 'Backing Vocals',
  drums: 'Drums',
  bass: 'Bass',
  guitar: 'Guitar',
  keyboard: 'Keyboard',
  percussion: 'Percussion',
  strings: 'Strings',
  synth: 'Synth',
  brass: 'Brass',
  woodwinds: 'Woodwinds',
  fx: 'FX',
};

interface InstrumentAlias {
  aliases: string[];
  trackClass: AceTrackClass;
  promptName: string;
  mapped?: boolean;
}

// Longest aliases first so «گیتار بیس» wins over «گیتار» and «سه تار» over «تار».
const INSTRUMENTS: InstrumentAlias[] = [
  { aliases: ['بکینگ وکال', 'backing vocals', 'backing vocal', 'همخوانی', 'هم خوانی'], trackClass: 'backing_vocals', promptName: 'backing vocals' },
  { aliases: ['گیتار آکوستیک', 'acoustic guitar'], trackClass: 'guitar', promptName: 'acoustic guitar' },
  { aliases: ['گیتار الکتریک', 'electric guitar'], trackClass: 'guitar', promptName: 'electric guitar' },
  { aliases: ['گیتار بیس', 'bass guitar'], trackClass: 'bass', promptName: 'bass guitar' },
  { aliases: ['سینتی سایزر', 'سینتی‌سایزر', 'synthesizer'], trackClass: 'synth', promptName: 'synthesizer' },
  { aliases: ['بادی چوبی', 'woodwinds', 'woodwind'], trackClass: 'woodwinds', promptName: 'woodwinds' },
  { aliases: ['ساکسوفون', 'saxophone', 'sax'], trackClass: 'woodwinds', promptName: 'saxophone', mapped: true },
  { aliases: ['کلارینت', 'clarinet'], trackClass: 'woodwinds', promptName: 'clarinet', mapped: true },
  { aliases: ['فلوت', 'flute'], trackClass: 'woodwinds', promptName: 'flute', mapped: true },
  { aliases: ['نی انبان'], trackClass: 'woodwinds', promptName: 'ney anban bagpipe', mapped: true },
  { aliases: ['ترومپت', 'trumpet'], trackClass: 'brass', promptName: 'trumpet', mapped: true },
  { aliases: ['ترومبون', 'trombone'], trackClass: 'brass', promptName: 'trombone', mapped: true },
  { aliases: ['برنجی', 'brass'], trackClass: 'brass', promptName: 'brass section' },
  { aliases: ['سنتور', 'santur', 'santoor'], trackClass: 'strings', promptName: 'santur, Persian hammered dulcimer', mapped: true },
  { aliases: ['سه تار', 'setar'], trackClass: 'strings', promptName: 'setar, Persian long-neck lute', mapped: true },
  { aliases: ['کمانچه', 'kamancheh'], trackClass: 'strings', promptName: 'kamancheh, Persian bowed spike fiddle', mapped: true },
  { aliases: ['ویولنسل', 'cello'], trackClass: 'strings', promptName: 'cello', mapped: true },
  { aliases: ['ویولن', 'ویولون', 'violin'], trackClass: 'strings', promptName: 'violin', mapped: true },
  { aliases: ['عود', 'oud'], trackClass: 'strings', promptName: 'oud, Middle Eastern lute', mapped: true },
  { aliases: ['تار', 'tar'], trackClass: 'strings', promptName: 'tar, Persian long-neck lute', mapped: true },
  { aliases: ['زهی', 'استرینگ', 'strings', 'string section'], trackClass: 'strings', promptName: 'string section' },
  { aliases: ['پیانو', 'piano'], trackClass: 'keyboard', promptName: 'piano', mapped: true },
  { aliases: ['ارگ', 'organ'], trackClass: 'keyboard', promptName: 'organ', mapped: true },
  { aliases: ['کیبورد', 'keyboard', 'keys'], trackClass: 'keyboard', promptName: 'keyboard' },
  { aliases: ['سینث', 'synth'], trackClass: 'synth', promptName: 'synthesizer' },
  { aliases: ['گیتار', 'guitar'], trackClass: 'guitar', promptName: 'guitar' },
  { aliases: ['کیک درام', 'کیک', 'kick drum', 'kick'], trackClass: 'drums', promptName: 'kick drum' },
  { aliases: ['درامز', 'درام', 'drums', 'drum kit', 'drum'], trackClass: 'drums', promptName: 'drums' },
  { aliases: ['تنبک', 'tombak'], trackClass: 'percussion', promptName: 'tombak, Persian goblet drum', mapped: true },
  { aliases: ['کاخن', 'cajon'], trackClass: 'percussion', promptName: 'cajon', mapped: true },
  { aliases: ['دف', 'daf'], trackClass: 'percussion', promptName: 'daf, Persian frame drum', mapped: true },
  { aliases: ['پرکاشن', 'percussion'], trackClass: 'percussion', promptName: 'percussion' },
  { aliases: ['بیس', 'bass'], trackClass: 'bass', promptName: 'bass' },
  { aliases: ['صدای خواننده', 'خواننده', 'وکال', 'vocals', 'vocal', 'voice'], trackClass: 'vocals', promptName: 'lead vocals' },
  { aliases: ['افکت', 'fx', 'effects'], trackClass: 'fx', promptName: 'sound effects and textures' },
  { aliases: ['نی', 'ney'], trackClass: 'woodwinds', promptName: 'ney, Persian end-blown flute', mapped: true },
];

const STYLES: { aliases: string[]; prompt: string; labelEn: string }[] = [
  { aliases: ['آکوستیک', 'acoustic'], prompt: 'acoustic', labelEn: 'Acoustic' },
  { aliases: ['الکتریک', 'electric'], prompt: 'electric', labelEn: 'Electric' },
  { aliases: ['گرم', 'warm'], prompt: 'warm tone', labelEn: 'Warm' },
  { aliases: ['غمگین', 'sad', 'melancholic'], prompt: 'sad, melancholic', labelEn: 'Sad' },
  { aliases: ['شاد', 'happy', 'uplifting'], prompt: 'happy, uplifting', labelEn: 'Happy' },
  { aliases: ['حماسی', 'epic'], prompt: 'epic, cinematic', labelEn: 'Epic' },
  { aliases: ['ملایم', 'soft', 'gentle'], prompt: 'soft, gentle', labelEn: 'Soft' },
  { aliases: ['خشن', 'aggressive', 'heavy'], prompt: 'aggressive, heavy', labelEn: 'Aggressive' },
  { aliases: ['عاشقانه', 'romantic'], prompt: 'romantic', labelEn: 'Romantic' },
  { aliases: ['آرام', 'calm', 'chill'], prompt: 'calm, relaxed', labelEn: 'Calm' },
  { aliases: ['پرانرژی', 'energetic'], prompt: 'energetic, driving', labelEn: 'Energetic' },
  { aliases: ['سنتی', 'traditional'], prompt: 'traditional Persian style', labelEn: 'Traditional' },
  { aliases: ['مدرن', 'modern'], prompt: 'modern production', labelEn: 'Modern' },
  { aliases: ['جاز', 'jazz'], prompt: 'jazzy', labelEn: 'Jazz' },
  { aliases: ['راک', 'rock'], prompt: 'rock style', labelEn: 'Rock' },
  { aliases: ['پاپ', 'pop'], prompt: 'pop style', labelEn: 'Pop' },
  { aliases: ['الکترونیک', 'electronic'], prompt: 'electronic', labelEn: 'Electronic' },
  { aliases: ['مینیمال', 'minimal'], prompt: 'minimal, sparse', labelEn: 'Minimal' },
  { aliases: ['شلوغ', 'dense', 'busy'], prompt: 'dense, busy arrangement', labelEn: 'Dense' },
  { aliases: ['خلوت', 'sparse'], prompt: 'sparse, spacious', labelEn: 'Sparse' },
  { aliases: ['تیره', 'dark'], prompt: 'dark mood', labelEn: 'Dark' },
  { aliases: ['روشن', 'bright'], prompt: 'bright tone', labelEn: 'Bright' },
  { aliases: ['سولو', 'solo'], prompt: 'solo lead line', labelEn: 'Solo' },
  { aliases: ['ریتمیک', 'rhythmic'], prompt: 'rhythmic, groove-locked', labelEn: 'Rhythmic' },
  { aliases: ['آرپژ', 'arpeggio'], prompt: 'arpeggiated pattern', labelEn: 'Arpeggio' },
  { aliases: ['آکورد', 'chords', 'chord'], prompt: 'chordal accompaniment', labelEn: 'Chordal' },
];

export function normalizeStemChatText(input: string): string {
  return input
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/‌/g, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function stemChatLang(input: string): StemChatLang {
  return /[\u0600-\u06FF]/.test(input) ? 'fa' : 'en';
}

function aliasPattern(alias: string): RegExp {
  const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  // Allow Persian object/ plural suffixes glued to the instrument name:
  // «گیتارو», «گیتارها», «گیتار رو». Latin aliases need word boundaries so
  // e.g. "tar" does not match inside "guitar".
  if (/[\u0600-\u06FF]/.test(alias)) {
    return new RegExp(`(^|[^\\u0600-\\u06FF])${escaped}(رو|ها|ی|ي)?(?=$|[^\\u0600-\\u06FF])`);
  }
  return new RegExp(`(^|[^a-z])${escaped}(s)?(?=$|[^a-z])`);
}

function findInstruments(text: string): StemChatInstrument[] {
  const found: { index: number; instrument: StemChatInstrument }[] = [];
  const claimed: [number, number][] = [];
  for (const entry of INSTRUMENTS) {
    for (const alias of entry.aliases) {
      const match = aliasPattern(normalizeStemChatText(alias)).exec(text);
      if (!match) continue;
      const start = match.index + (match[1]?.length || 0);
      const end = start + match[0].length - (match[1]?.length || 0);
      if (claimed.some(([s, e]) => start < e && end > s)) continue;
      claimed.push([start, end]);
      found.push({
        index: start,
        instrument: {
          trackClass: entry.trackClass,
          promptName: entry.promptName,
          labelFa: CLASS_LABELS[entry.trackClass],
          labelEn: CLASS_LABELS[entry.trackClass],
          mapped: Boolean(entry.mapped),
        },
      });
      break;
    }
  }
  // One lane per engine class per command, in the order the user named them.
  const seen = new Set<AceTrackClass>();
  return found
    .sort((a, b) => a.index - b.index)
    .map((f) => f.instrument)
    .filter((i) => {
      if (seen.has(i.trackClass)) return false;
      seen.add(i.trackClass);
      return true;
    });
}

function findStyles(text: string): { prompts: string[]; labels: string[] } {
  const prompts: string[] = [];
  const labels: string[] = [];
  for (const style of STYLES) {
    if (style.aliases.some((a) => aliasPattern(normalizeStemChatText(a)).test(text))) {
      if (!prompts.includes(style.prompt)) prompts.push(style.prompt);
      if (!labels.includes(style.labelEn)) labels.push(style.labelEn);
    }
  }
  return { prompts, labels };
}

function buildStylePrompt(instruments: StemChatInstrument[], stylePrompts: string[]): string {
  const names = instruments.map((i) => i.promptName).join(' and ');
  const parts = [names, ...stylePrompts].filter(Boolean);
  return `${parts.join(', ')}, instrumental stem layer tightly locked to the song groove, harmony and tempo`;
}

function parseTiming(text: string): { start?: number; end?: number } {
  const range =
    text.match(/(?:بین|از)\s*(?:ثانیه\s*)?(\d+(?:\.\d+)?)\s*(?:تا|الی|-)\s*(?:ثانیه\s*)?(\d+(?:\.\d+)?)/) ||
    text.match(/(?:from|between)\s*(\d+(?:\.\d+)?)\s*(?:to|-)\s*(\d+(?:\.\d+)?)/);
  if (range) return { start: Number(range[1]), end: Number(range[2]) };
  const single =
    text.match(/(?:از\s*)?ثانیه\s*(\d+(?:\.\d+)?)/) ||
    text.match(/(?:from|at)\s*(\d+(?:\.\d+)?)\s*(?:s|sec|seconds?)?\b/) ||
    text.match(/(\d+(?:\.\d+)?)\s*(?:s|sec|seconds?)\b/);
  if (single) return { start: Number(single[1]) };
  return {};
}

const has = (text: string, phrases: string[]) =>
  phrases.some((p) => text.includes(normalizeStemChatText(p)));

const NUMBER_WORDS: Record<string, number> = {
  'یک': 1, 'یه': 1, 'دو': 2, 'سه': 3, 'چهار': 4, 'پنج': 5, 'شش': 6,
  'هفت': 7, 'هشت': 8, 'نه': 9, 'ده': 10, 'یازده': 11, 'دوازده': 12,
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
};

function parseAmount(text: string, units: string[]): number | undefined {
  for (const unit of units) {
    const numeric = text.match(new RegExp(`(\\d+(?:\\.\\d+)?)\\s*${unit}(?![\\u0600-\\u06FFa-z])`));
    if (numeric) return Number(numeric[1]);
    for (const [word, value] of Object.entries(NUMBER_WORDS)) {
      if (new RegExp(`(^|\\s)${word}\\s+${unit}(?![\\u0600-\\u06FFa-z])`).test(text)) return value;
    }
  }
  return undefined;
}

export function parseStemChatCommand(input: string): StemChatCommand {
  const raw = input.trim();
  const lang = stemChatLang(raw);
  // Finglish («ye gitar e garm ezafe kon») is understood via word mapping.
  const text = chatStyleOf(raw) === 'finglish' ? finglishToFa(raw) : normalizeStemChatText(raw);
  const instruments = findInstruments(text);
  const styles = findStyles(text);
  const timing = parseTiming(text);
  const timingNote = timing.start !== undefined;

  if (!text || has(text, ['کمک', 'راهنما', 'help', 'چی کار میتونی', 'چه کار میتونی', 'what can you do'])) {
    return { kind: 'help', raw, lang };
  }

  // --- Vocal Studio: fit vocal to the song map / harmonies ---
  if (has(text, ['به خورد موزیک', 'به خورد اهنگ', 'به خورد آهنگ', 'make the vocal fit', 'fit the vocal', 'vocal fit'])) {
    return { kind: 'vocal', action: 'fit', raw, lang };
  }
  if (has(text, ['هارمونی بساز', 'هارمونی بزن', 'add harmonies', 'make harmonies', 'harmonies'])) {
    return { kind: 'vocal', action: 'harmonies', raw, lang };
  }

  // --- Training profile recall by name ---
  if (has(text, ['پروفایل', 'profile', 'مدل من', 'my model'])) {
    return { kind: 'profile', query: raw, lang, raw };
  }

  // --- Poster / cover art ---
  if (has(text, ['پوستر بساز', 'پوستر درست کن', 'کاور بساز', 'کاور درست کن', 'make a poster', 'make poster', 'poster', 'cover art', 'album cover'])) {
    return { kind: 'poster', raw, lang };
  }

  // --- Auto-tune + artist vocal presets (app-side DSP, no GPU) ---
  const vocalPreset = findVocalPreset(text);
  if (
    vocalPreset &&
    has(text, ['پریست', 'preset', 'استایل', 'style', 'صدای', 'بزن', 'apply', 'sound like', 'مثل'])
  ) {
    return {
      kind: 'autotune', action: 'preset', instruments,
      presetId: vocalPreset.id, presetName: vocalPreset.name, raw, lang,
    };
  }
  if (has(text, ['اتوتیون', 'اتو تیون', 'auto tune', 'autotune', 'hard tune', 'هارد تیون'])) {
    const harder = has(text, ['سخت', 'hard', 'stronger', 'بیشتر']);
    const softer = has(text, ['نرم', 'soft', 'natural', 'طبیعی', 'کمتر']);
    return {
      kind: 'autotune',
      action: harder ? 'harder' : softer ? 'softer' : 'apply',
      instruments, raw, lang,
    };
  }
  if (has(text, ['سخت ترش کن', 'سخت‌ترش کن', 'make it harder', 'harder tune'])) {
    return { kind: 'autotune', action: 'harder', instruments, raw, lang };
  }
  if (has(text, ['نرم ترش کن', 'نرم‌ترش کن', 'طبیعی ترش کن', 'make it softer', 'more natural'])) {
    return { kind: 'autotune', action: 'softer', instruments, raw, lang };
  }

  // --- Auto mix/master + FX rack commands (app-side DSP, no GPU) ---
  const mixCmd = (action: StemMixAction): StemChatMixCommand => ({ kind: 'mix', action, raw, lang });
  if (has(text, ['میکس رو برگردون', 'میکس را برگردان', 'undo the mix', 'undo mix'])) return mixCmd('undo_mix');
  if (has(text, ['میکس و مستر', 'mix and master', 'auto mix and master'])) return mixCmd('auto_mix_master');
  if (has(text, ['فقط مستر', 'مستر کن', 'مستر خودکار', 'master it', 'auto master', 'just master'])) return mixCmd('auto_master');
  if (has(text, ['میکس خودکار', 'میکس کن', 'auto mix', 'mix it'])) return mixCmd('auto_mix');
  if (has(text, ['وکال رو جلوتر', 'وکال را جلوتر', 'صدای وکال رو جلو', 'vocal forward', 'bring the vocal forward', 'vocals forward'])) return mixCmd('vocal_front');
  if (has(text, ['صدا رو گرم', 'صدا را گرم', 'گرم ترش کن', 'گرم‌ترش کن', 'warm it up', 'warmer'])) return mixCmd('warm');
  if (has(text, ['بلندترش کن', 'بلند ترش کن', 'خراب نشه', 'louder', 'make it louder'])) return mixCmd('louder');

  // --- Sidechain commands («سایدچین کیک روی بیس بزن») ---
  if (has(text, ['سایدچین', 'ساید چین', 'sidechain', 'side chain', 'داکینگ', 'ducking', 'پمپینگ', 'pumping'])) {
    const action = has(text, ['حذف', 'بردار', 'خاموش', 'remove', 'clear', 'off'])
      ? 'remove'
      : has(text, ['قوی تر', 'قوی‌تر', 'بیشتر', 'stronger', 'more'])
        ? 'stronger'
        : has(text, ['کمتر', 'ملایم تر', 'softer', 'less', 'gentler'])
          ? 'softer'
          : 'apply';
    const presetId =
      instruments[0]?.trackClass === 'vocals'
        ? 'vocal-music'
        : instruments[1]?.trackClass === 'bass'
          ? 'kick-bass'
          : instruments[1]?.trackClass === 'synth'
            ? 'kick-pad'
            : undefined;
    return { kind: 'sidechain', action, instruments, presetId, raw, lang };
  }

  // --- Automation commands (breakpoint envelopes, app-side, undoable) ---
  // Checked before mixer/edit so «صدای گیتار رو آخرش کم کن» writes a
  // fade-out envelope instead of a static gain step, while a plain
  // «فید اوت» still means the clip fade below.
  const autoCmd = (
    action: StemAutomationAction,
    param: AutomationParam,
    extra: Partial<StemChatAutomationCommand> = {}
  ): StemChatAutomationCommand => ({ kind: 'automation', action, instruments, param, raw, lang, ...extra });
  const autoParam: AutomationParam = has(text, ['ریورب', 'reverb'])
    ? 'reverbSend'
    : has(text, ['دیلی', 'delay', 'اکو', 'echo'])
      ? 'delaySend'
      : has(text, ['پن', 'pan'])
        ? 'pan'
        : 'gain';
  const fadeSec = parseAmount(text, ['ثانیه', 'seconds?', 'sec']);
  const atEnd = has(text, ['آخرش', 'آخر', 'انتها', 'تهش', 'at the end', 'towards the end', 'toward the end']);
  const atStart = has(text, ['اولش', 'اول', 'شروعش', 'شروع', 'at the start', 'at the beginning', 'from the start']);
  if (has(text, ['اتومیشن', 'automation'])) {
    if (has(text, ['حذف', 'پاک', 'بردار', 'clear', 'remove', 'delete'])) {
      return autoCmd('clear_automation', autoParam);
    }
    if (has(text, ['بایپس', 'خاموش', 'غیرفعال', 'bypass', 'disable', 'off'])) {
      return autoCmd('bypass_automation', autoParam);
    }
  }
  if (has(text, ['از چپ به راست', 'left to right', 'pan sweep', 'سوییپ'])) {
    return autoCmd('pan_sweep', 'pan');
  }
  if (autoParam === 'pan' && has(text, ['چپ', 'left'])) return autoCmd('pan_left', 'pan');
  if (autoParam === 'pan' && has(text, ['راست', 'right'])) return autoCmd('pan_right', 'pan');
  if (
    instruments.length &&
    atEnd &&
    has(text, ['کم کن', 'کمتر', 'فید اوت', 'fade out', 'fade down', 'fade', 'turn down', 'quieter', 'lower', 'آروم تموم', 'محو'])
  ) {
    return autoCmd('fade_out_end', autoParam, { fadeSec });
  }
  if (
    instruments.length &&
    atEnd &&
    has(text, ['زیاد کن', 'بیشتر', 'بالا ببر', 'fade up', 'turn up', 'louder', 'raise'])
  ) {
    return autoCmd('ramp_up_end', autoParam, { fadeSec });
  }
  if (
    instruments.length &&
    atStart &&
    has(text, ['کم کم زیاد', 'کم‌کم زیاد', 'فید این', 'fade in', 'آروم شروع', 'از کم شروع', 'شروعش کم'])
  ) {
    return autoCmd('fade_in_start', autoParam, { fadeSec });
  }

  const fxCmd = (action: StemFxAction, extra: Partial<StemChatFxCommand> = {}): StemChatFxCommand => ({
    kind: 'fx', action, instruments, raw, lang, ...extra,
  });
  const reverbType = has(text, ['کاتدرال', 'cathedral']) ? 'cathedral'
    : has(text, ['پلیت', 'plate']) ? 'plate'
    : has(text, ['اتاق', 'room']) ? 'room'
    : has(text, ['سالن', 'هال', 'hall']) ? 'hall'
    : undefined;
  if (has(text, ['افکت های', 'افکت‌های', 'افکت هاشو حذف', 'remove effects', 'clear effects', 'حذف افکت']) && has(text, ['حذف', 'بردار', 'پاک', 'remove', 'clear'])) {
    return fxCmd('clear_fx');
  }
  if (has(text, ['تلفنی', 'telephone', 'lo fi', 'lo-fi'])) return fxCmd('telephone');
  if (has(text, ['ریورب رو کمتر', 'ریورب را کمتر', 'less reverb', 'reverb down'])) return fxCmd('reverb_less');
  if (has(text, ['ریورب رو بیشتر', 'ریورب را بیشتر', 'more reverb', 'reverb up'])) return fxCmd('reverb_more');
  if (has(text, ['ریورب', 'reverb'])) return fxCmd('reverb_send', { reverbType });
  if (has(text, ['دیلی', 'delay', 'اکو', 'echo'])) return fxCmd('delay_send');
  if (has(text, ['پریست پاپ وکال', 'pop vocal preset'])) return fxCmd('preset', { presetId: 'pop-vocal' });
  if (has(text, ['پریست راک گیتار', 'rock guitar preset'])) return fxCmd('preset', { presetId: 'rock-guitar' });

  // --- Audio-edit commands (non-destructive segment edits, no GPU) ---
  const edit = (
    action: StemEditAction,
    extra: Partial<StemChatEditCommand> = {}
  ): StemChatEditCommand => ({
    kind: 'edit',
    action,
    instruments,
    startSec: timing.start,
    endSec: timing.end,
    raw,
    lang,
    ...extra,
  });
  if (has(text, ['برگردون', 'برگردان', 'واگرد', 'undo'])) return edit('undo');
  if (has(text, ['دوباره انجام بده', 'redo'])) return edit('redo');

  const pitchAmount =
    parseAmount(text, ['نیم پرده', 'نیم‌پرده', 'semitones?', 'semi tones?']) ??
    (has(text, ['پیچ', 'pitch']) ? parseAmount(text, ['پرده']) : undefined);
  const centsAmount = parseAmount(text, ['سنت', 'cents?']);
  if (has(text, ['پیچ', 'pitch']) || pitchAmount !== undefined || centsAmount !== undefined) {
    const down = has(text, ['پایین', 'کم کن', 'down', 'lower']);
    const sign = down ? -1 : 1;
    return edit('pitch', {
      pitchSemitones: sign * (pitchAmount ?? 0),
      pitchCents: sign * (centsAmount ?? 0),
    });
  }
  if (has(text, ['برعکسش کن', 'برعکس کن', 'reverse'])) return edit('reverse');
  if (has(text, ['نرمالایز', 'نرمالیز', 'همسطح کن', 'normalize', 'normalise'])) return edit('normalize');
  if (has(text, ['فید این', 'fade in'])) return edit('fade_in');
  if (has(text, ['فید اوت', 'fade out'])) return edit('fade_out');
  if (has(text, ['ساکت کن', 'سایلنس', 'silence']) && timingNote) return edit('silence_range');
  if (has(text, ['کپی کن و آخرش بچسبون', 'کپی کن و تهش بچسبون', 'copy and paste at the end'])) {
    return edit('paste_end');
  }
  if (has(text, ['بچسبون', 'پیست کن', 'paste'])) {
    return edit(has(text, ['آخر', 'انتها', 'تهش', 'at the end']) ? 'paste_end' : 'paste');
  }
  if (has(text, ['کپی کن', 'کپیش کن', 'copy'])) return edit('copy_range');
  if (has(text, ['تکرار کن', 'لوپ کن', 'duplicate', 'loop'])) return edit('duplicate');
  if (has(text, ['فقط نگه دار', 'نگه دار', 'trim to', 'keep only']) && timingNote) {
    return edit('trim_to_range');
  }
  if (timingNote && has(text, ['حذف کن', 'delete', 'remove'])) {
    return edit(has(text, ['خالی بذار', 'خالی بگذار', 'lift']) ? 'lift_range' : 'delete_range');
  }
  if (timingNote && has(text, ['ببر', 'کات کن', 'cut'])) return edit('cut_range');
  if (has(text, ['اینجا رو ببر', 'از اینجا ببر', 'تقسیم کن', 'split'])) return edit('split');

  // Regenerate: explicit redo, or a comparative mood («غمگین‌ترش کن»).
  const comparative = /(ترش کن|ترش بکن|more .* please)/.test(text) && styles.prompts.length > 0;
  if (
    has(text, ['دوباره بساز', 'دوباره درست کن', 'یه نسخه دیگه', 'یک نسخه دیگر', 'نسخه دیگه', 'regenerate', 'another take', 'redo', 'again']) ||
    comparative
  ) {
    return {
      kind: 'regenerate',
      instruments,
      stylePrompt: styles.prompts.join(', '),
      styleLabels: styles.labels,
      raw,
      lang,
    };
  }

  // Mixer actions need a named stem; «سولو» alone is also a style word, so
  // solo only counts as a mixer verb with an instrument or explicit phrasing.
  const mixer = (action: MixerAction, amount = 0.2): StemChatMixerCommand => ({
    kind: 'mixer',
    action,
    instruments,
    amount,
    raw,
    lang,
  });
  if (instruments.length) {
    const big = has(text, ['خیلی', 'a lot', 'much']);
    const small = has(text, ['کمی', 'یکم', 'یه کم', 'a bit', 'slightly']);
    const amount = big ? 0.35 : small ? 0.1 : 0.2;
    if (has(text, ['حذف کن', 'حذفش کن', 'بردار', 'پاک کن', 'remove', 'delete'])) return mixer('remove');
    if (has(text, ['از میوت دربیار', 'میوت رو بردار', 'unmute'])) return mixer('unmute');
    if (has(text, ['بی صدا', 'بیصدا', 'میوت', 'mute'])) return mixer('mute');
    if (has(text, ['سولو رو بردار', 'از سولو دربیار', 'unsolo'])) return mixer('unsolo');
    if (has(text, ['سولو کن', 'سولوش کن', 'solo it', 'solo the'])) return mixer('solo');
    if (has(text, ['کمتر کن', 'کم کن', 'صداشو کم', 'صداش رو کم', 'پایین بیار', 'turn down', 'quieter', 'lower'])) {
      return mixer('gain_down', amount);
    }
    if (has(text, ['بیشتر کن', 'زیاد کن', 'صداشو زیاد', 'صداش رو زیاد', 'بالا ببر', 'turn up', 'louder', 'raise'])) {
      return mixer('gain_up', amount);
    }
  }

  if (instruments.length && has(text, ['جدا کن', 'جداش کن', 'استخراج', 'extract', 'isolate', 'separate'])) {
    return {
      kind: 'gpu',
      task: 'extract',
      instruments: [instruments[0]],
      stylePrompt: buildStylePrompt([instruments[0]], styles.prompts),
      styleLabels: styles.labels,
      timingNote: false,
      regenerate: false,
      raw,
      lang,
    };
  }

  if (has(text, ['عوض کن', 'تغییر بده', 'دوباره ضبط', 'repaint', 'replace this part', 'change this part'])) {
    return {
      kind: 'gpu',
      task: 'repaint',
      instruments,
      stylePrompt: buildStylePrompt(
        instruments.length ? instruments : [{ trackClass: 'synth', promptName: 'repainted section', labelFa: 'Section', labelEn: 'Section', mapped: false }],
        styles.prompts
      ),
      styleLabels: styles.labels,
      timingStartSec: timing.start,
      timingEndSec: timing.end,
      timingNote: false,
      regenerate: false,
      raw,
      lang,
    };
  }

  if (
    instruments.length &&
    has(text, ['اضافه کن', 'اضافه', 'بیار', 'بذار', 'بگذار', 'کامل کن', 'add', 'put', 'complete with', 'layer'])
  ) {
    const task: StemChatTask = instruments.length > 1 ? 'complete' : 'lego';
    return {
      kind: 'gpu',
      task,
      instruments,
      stylePrompt: buildStylePrompt(instruments, styles.prompts),
      styleLabels: styles.labels,
      timingStartSec: timing.start,
      timingEndSec: timing.end,
      timingNote,
      regenerate: false,
      raw,
      lang,
    };
  }

  return { kind: 'unknown', raw, lang };
}

/**
 * Turn a regenerate request into a concrete GPU command by repeating the
 * last one, folding the new mood/style words into its prompt. Returns null
 * when there is nothing to regenerate yet.
 */
export function resolveRegenerate(
  command: StemChatRegenerateCommand,
  last: StemChatGpuCommand | undefined
): StemChatGpuCommand | null {
  if (!last) return null;
  const instruments = command.instruments.length ? command.instruments : last.instruments;
  const stylePrompt = command.stylePrompt
    ? `${last.stylePrompt}, ${command.stylePrompt}`
    : last.stylePrompt;
  return {
    ...last,
    instruments,
    task: instruments.length > 1 ? 'complete' : last.task === 'complete' ? 'lego' : last.task,
    stylePrompt,
    styleLabels: [...last.styleLabels, ...command.styleLabels],
    regenerate: true,
    raw: command.raw,
    lang: command.lang,
  };
}

export function stemChatHelp(lang: StemChatLang): string {
  return lang === 'fa'
    ? 'راحت حرف بزن؛ مثلاً بگو «یه گیتار گرم اضافه کن»، «وکالم تو موزیک گمه» یا «چی پیشنهاد می‌دی؟» خودم برنامه‌اش رو می‌چینم و با تأیید تو اجراش می‌کنم.'
    : 'Just talk to me — say “add a warm guitar”, “my vocal gets lost”, or “what do you suggest?” and I will turn it into a plan and run it with your OK.';
}

export function instrumentDisplayName(instrument: StemChatInstrument, _lang: StemChatLang): string {
  if (instrument.mapped) {
    return `${instrument.promptName.split(',')[0]} (${instrument.labelEn} class)`;
  }
  return instrument.labelEn;
}

// ---------------------------------------------------------------------------
// Conversational layer: talk like a producer, execute deterministically.
// ---------------------------------------------------------------------------

export type ChatStyle = 'fa' | 'finglish' | 'en';

export interface StudioChatContext {
  trackTitle: string;
  hasAudio: boolean;
  durationSec: number;
  bpm: number;
  keyScale: string;
  laneNames: string[];
  realLaneCount: number;
  selectedLaneName?: string;
  backendStatus: string;
  modelId: string;
  /** Last executed/parsed command, for follow-ups like «همونو کمتر کن». */
  lastCommand?: StemChatCommand | null;
}

export interface StudioChatReply {
  style: ChatStyle;
  text: string;
  /** Concrete plan awaiting one-tap confirmation. */
  plan?: StemChatCommand;
  planLabel?: string;
}

const FINGLISH_WORDS: Record<string, string> = {
  salam: 'سلام', khobi: 'خوبی', khoobi: 'خوبی', chetori: 'چطوری', merci: 'مرسی',
  mamnoon: 'ممنون', ghamgin: 'غمگین', ghamgintar: 'غمگین تر', mikham: 'میخوام',
  mikhay: 'میخوای', vocalam: 'وکالم', vokalam: 'وکالم', vocal: 'وکال', vokal: 'وکال',
  gom: 'گم', pishnahad: 'پیشنهاد', midi: 'میدی', hamuno: 'همونو', hamon: 'همون',
  kamtar: 'کمتر', bishtar: 'بیشتر', dobare: 'دوباره', vali: 'ولی', garmtar: 'گرم تر',
  garm: 'گرم', bezan: 'بزن', ezafe: 'اضافه', kon: 'کن', kone: 'کنه', ro: 'رو',
  guitar: 'گیتار', gitar: 'گیتار', ahang: 'آهنگ', ahango: 'آهنگ رو', music: 'موزیک',
  mozic: 'موزیک', chie: 'چیه', chi: 'چی', keye: 'گام', game: 'گام', tempo: 'تمپو',
  chand: 'چند', lane: 'لاین', stem: 'استم', backend: 'بک اند', model: 'مدل',
  khoshhal: 'خوشحال', shad: 'شاد', shadtar: 'شاد تر', energy: 'انرژی', porenergy: 'پرانرژی',
  khaste: 'خسته', delam: 'دلم', hes: 'حس', hesse: 'حس', jolo: 'جلو', jolotar: 'جلوتر',
  bolandtar: 'بلندتر', arum: 'آروم', arumtar: 'آروم تر', tond: 'تند', tondtar: 'تندتر',
  kharab: 'خراب', nemishnava: 'نمیشنوم', nemishnavam: 'نمیشنوم', seda: 'صدا',
  sedash: 'صداش', kam: 'کم', ziad: 'زیاد', ye: 'یه', yek: 'یک', be: 'به', ba: 'با',
  in: 'این', on: 'اون', chera: 'چرا', koja: 'کجا', vaghti: 'وقتی', mishe: 'میشه',
  nemishe: 'نمیشه', mitoni: 'میتونی', mituni: 'میتونی', bokon: 'بکن', bede: 'بده',
  begir: 'بگیر', besaz: 'بساز', joda: 'جدا', harmoni: 'هارمونی', autotune: 'اتوتیون',
  mix: 'میکس', master: 'مستر', reverb: 'ریورب', delay: 'دیلی', echo: 'اکو',
  drums: 'درامز', bass: 'بیس', piano: 'پیانو', strings: 'زهی', synth: 'سینث',
  santur: 'سنتور', tar: 'تار',
};

export function chatStyleOf(input: string): ChatStyle {
  if (/[\u0600-\u06FF]/.test(input)) return 'fa';
  const words = normalizeStemChatText(input).split(/[^a-z]+/).filter(Boolean);
  const hits = words.filter((w) => w in FINGLISH_WORDS).length;
  return hits >= 1 && hits >= Math.ceil(words.length / 3) ? 'finglish' : 'en';
}

/** Map Finglish words to Persian so the deterministic parser understands. */
export function finglishToFa(input: string): string {
  return normalizeStemChatText(input)
    .split(' ')
    .map((w) => FINGLISH_WORDS[w] || w)
    .join(' ');
}

function pick(style: ChatStyle, fa: string, finglish: string, en: string): string {
  return style === 'fa' ? fa : style === 'finglish' ? finglish : en;
}

function lastInstruments(ctx: StudioChatContext): StemChatInstrument[] {
  const cmd = ctx.lastCommand as { instruments?: StemChatInstrument[] } | null | undefined;
  return cmd?.instruments || [];
}

/**
 * Handle conversation that is not a direct command: greetings, questions
 * about the song, vague wishes (→ concrete plan), follow-ups, suggestions.
 * Returns null when the input should go to the deterministic parser.
 */
export function converseStudioChat(
  input: string,
  ctx: StudioChatContext
): StudioChatReply | null {
  const style = chatStyleOf(input);
  const rawText = normalizeStemChatText(input);
  const text = style === 'finglish' ? finglishToFa(input) : rawText;
  const hasFa = (phrases: string[]) => phrases.some((p) => text.includes(normalizeStemChatText(p)));
  const hasEn = (phrases: string[]) => phrases.some((p) => rawText.includes(p));
  const reply = (fa: string, finglish: string, en: string, extra?: Partial<StudioChatReply>): StudioChatReply => ({
    style, text: pick(style, fa, finglish, en), ...extra,
  });

  // Greetings / small talk — warm and brief, in the user's own style.
  if (/^(سلام|درود|هی|hello|hi|hey|salam)\b/.test(text) || hasFa(['سلام', 'خوبی', 'چطوری']) || hasEn(['how are you', 'hello', 'hey there'])) {
    const lanes = ctx.laneNames.length;
    return reply(
      `سلام! خوبم، مرسی. روی «${ctx.trackTitle}» هستیم${lanes ? ` با ${lanes} لاین` : ''}. بگو چی تو ذهنته تا با هم درستش کنیم.`,
      `Salam! Khobam merci. Roye "${ctx.trackTitle}" hastim${lanes ? ` ba ${lanes} lane` : ''}. Bego chi to zehnate ta ba ham dorostesh konim.`,
      `Hey! Good, thanks. We're on “${ctx.trackTitle}”${lanes ? ` with ${lanes} lanes` : ''}. Tell me what's in your head and we'll shape it together.`
    );
  }
  if (hasFa(['مرسی', 'ممنون', 'دمت گرم']) || hasEn(['thank you', 'thanks'])) {
    return reply('قابل نداشت! هر وقت خواستی ادامه می‌دیم.', 'Ghabel nadasht! Har vaght khasti edame midim.', 'Anytime! We can keep going whenever you like.');
  }
  if (hasFa(['خسته ام', 'خسته‌ام', 'حالم بده']) || hasEn(['i am tired', "i'm tired", 'feeling down'])) {
    return reply('می‌فهمم. یه قدم کوچیک برداریم؟ مثلاً فقط وکال رو جلو بیارم و بشنوی، بقیه‌اش بمونه برای بعد.',
      'Mifahmam. Ye ghadam kochik bardarim? Masalan faghat vocal ro jolo biaram va beshnavi, baghiash bemone baraye bad.',
      'I get it. One small step? I can just bring the vocal forward so you can hear it, and leave the rest for later.',
      { plan: { kind: 'mix', action: 'vocal_front', raw: input, lang: 'fa' }, planLabel: pick(style, 'وکال رو جلو بیار', 'Vocal ro jolo biar', 'Bring the vocal forward') });
  }

  // Questions about the song/project — answered from real state.
  const asksQuestion = /[?؟]/.test(input) || hasFa(['چیه', 'چنده', 'چقدر', 'کدوم', 'چی داریم']) || hasEn(['what is', "what's", 'how many', 'which']);
  if (asksQuestion && (hasFa(['گام', 'تمپو', 'ضرب']) || hasEn(['key', 'bpm', 'tempo']))) {
    return reply(`این آهنگ ${ctx.bpm} ضربه و گامش ${ctx.keyScale} ثبت شده. اگر نقشه‌ی آهنگ رو تحلیل کرده باشی، همان مبنای تیون و هارمونیه.`,
      `In ahang ${ctx.bpm} zarbe va gamesh ${ctx.keyScale} sabt shode.`,
      `This song is ${ctx.bpm} BPM in ${ctx.keyScale}. If you've analyzed the song map, that's what tune and harmonies follow.`);
  }
  if (asksQuestion && (hasFa(['لاین', 'استم', 'چی داریم', 'چه لاین']) || hasEn(['lanes', 'stems', 'what do we have']))) {
    const list = ctx.laneNames.length ? ctx.laneNames.join('، ') : '';
    return reply(
      ctx.laneNames.length ? `الان این لاین‌ها رو داریم: ${list}. ${ctx.realLaneCount} تاش صدای واقعی داره.` : 'هنوز لاینی نداریم. یه فایل وارد کن یا بگو چی اضافه کنم تا شروع کنیم.',
      ctx.laneNames.length ? `Alan in lane ha ro darim: ${ctx.laneNames.join(', ')}.` : 'Hanoz lanei nadarim. Ye file vared kon ya bego chi ezafe konam.',
      ctx.laneNames.length ? `Right now we have: ${ctx.laneNames.join(', ')}. ${ctx.realLaneCount} of them have real audio.` : 'No lanes yet. Import a file or tell me what to add and we start.');
  }
  if (asksQuestion && (hasFa(['بک اند', 'بک‌اند', 'مدل', 'موتور', 'روشنه']) || hasEn(['backend', 'model', 'engine', 'running']))) {
    return reply(`موتور ${ctx.backendStatus === 'connected' ? 'روشن و وصله' : `الان ${ctx.backendStatus}ه`} و مدل فعال ${ctx.modelId} هست.`,
      `Motor ${ctx.backendStatus === 'connected' ? 'roshan va vasle' : `alan ${ctx.backendStatus} e`} va model e faal ${ctx.modelId} e.`,
      `The engine is ${ctx.backendStatus} and the active model is ${ctx.modelId}.`);
  }
  if (asksQuestion && (hasFa(['این آهنگ', 'آهنگ چیه', 'اسم آهنگ']) || hasEn(['this song', 'track name', 'song title']))) {
    return reply(`«${ctx.trackTitle}»${ctx.durationSec ? `، حدود ${Math.round(ctx.durationSec)} ثانیه` : ''}، ${ctx.bpm} ضرب، گام ${ctx.keyScale}.`,
      `"${ctx.trackTitle}"${ctx.durationSec ? `, hodud ${Math.round(ctx.durationSec)} saniye` : ''}, ${ctx.bpm} zarb, gam ${ctx.keyScale}.`,
      `“${ctx.trackTitle}”${ctx.durationSec ? `, about ${Math.round(ctx.durationSec)} seconds` : ''}, ${ctx.bpm} BPM, key ${ctx.keyScale}.`);
  }

  // Follow-ups using context.
  const followLess = hasFa(['همونو کمتر', 'همون رو کمتر', 'کمترش کن', 'یه کم کمتر']) || hasEn(['less of that', 'turn that down', 'a bit less']);
  const followMore = hasFa(['همونو بیشتر', 'همون رو بیشتر', 'بیشترش کن', 'یه کم بیشتر']) || hasEn(['more of that', 'turn that up', 'a bit more']);
  if (followLess || followMore) {
    const instruments = lastInstruments(ctx);
    const last = ctx.lastCommand;
    if (last?.kind === 'fx') {
      const plan: StemChatCommand = { kind: 'fx', action: followLess ? 'reverb_less' : 'reverb_more', instruments, raw: input, lang: 'fa' };
      return reply(followLess ? 'حله، فضا رو کمتر می‌کنم تا صدا خشک‌تر و جلوتر بشینه.' : 'حله، فضا رو بیشتر می‌کنم تا صدا بازتر بشه.',
        followLess ? 'Hale, faza ro kamtar mikonam.' : 'Hale, faza ro bishtar mikonam.',
        followLess ? 'Got it — less space, drier and closer.' : 'Got it — more space, wider sound.',
        { plan, planLabel: pick(style, followLess ? 'ریورب کمتر' : 'ریورب بیشتر', followLess ? 'Reverb kamtar' : 'Reverb bishtar', followLess ? 'Less reverb' : 'More reverb') });
    }
    if (last?.kind === 'autotune') {
      const plan: StemChatCommand = { kind: 'autotune', action: followLess ? 'softer' : 'harder', instruments, raw: input, lang: 'fa' };
      return reply(followLess ? 'باشه، تیون رو طبیعی‌تر می‌کنم.' : 'باشه، تیون رو سخت‌تر و مشخص‌تر می‌کنم.',
        followLess ? 'Bashe, tune ro tabii tar mikonam.' : 'Bashe, tune ro sakht tar mikonam.',
        followLess ? 'Okay, more natural tuning.' : 'Okay, harder, more obvious tuning.',
        { plan, planLabel: pick(style, followLess ? 'تیون نرم‌تر' : 'تیون سخت‌تر', followLess ? 'Tune narmtar' : 'Tune sakhttar', followLess ? 'Softer tune' : 'Harder tune') });
    }
    if (instruments.length) {
      const plan: StemChatCommand = { kind: 'mixer', action: followLess ? 'gain_down' : 'gain_up', instruments, amount: 0.12, raw: input, lang: 'fa' };
      const name = instruments[0].labelEn;
      return reply(followLess ? `حله، ${name} رو یه کم می‌خوابونم.` : `حله، ${name} رو یه کم جلو میارم.`,
        followLess ? `Hale, ${name} ro ye kam mikhabunam.` : `Hale, ${name} ro ye kam jolo miyaram.`,
        followLess ? `Got it, easing the ${name} down a bit.` : `Got it, bringing the ${name} up a bit.`,
        { plan, planLabel: pick(style, followLess ? 'کمترش کن' : 'بیشترش کن', followLess ? 'Kamtaresh kon' : 'Bishtaresh kon', followLess ? 'Turn it down' : 'Turn it up') });
    }
    return reply('همون چی رو کمتر کنم؟ اسم لاین رو بگو، مثلاً «گیتار رو کمتر کن».',
      'Hamon chi ro kamtar konam? Esme lane ro bego, masalan "guitar ro kamtar kon".',
      'Less of what, exactly? Name the lane, like “turn the guitar down”.');
  }
  if ((hasFa(['دوباره ولی', 'دوباره اما']) || hasEn(['again but'])) && ctx.lastCommand?.kind === 'gpu') {
    const styles = findStyles(text);
    const plan = resolveRegenerate(
      { kind: 'regenerate', instruments: [], stylePrompt: styles.prompts.join(', '), styleLabels: styles.labels, raw: input, lang: 'fa' },
      ctx.lastCommand
    );
    if (plan) {
      return reply('باشه، یه برداشت تازه می‌سازم با همان حس تازه‌ای که گفتی؛ قبلی هم می‌مونه تا مقایسه کنی.',
        'Bashe, ye bardasht e taze misazam; ghabli ham mimune ta moghayese koni.',
        'Okay, a fresh take with that new feel; the previous one stays for comparison.',
        { plan, planLabel: pick(style, 'برداشت تازه بساز', 'Bardasht e taze besaz', 'Make a fresh take') });
    }
  }

  // Vague wishes → concrete plan.
  if (hasFa(['وکالم تو موزیک گم', 'وکال گم', 'وکالم گم', 'صدام گم', 'وکال شنیده نمیشه', 'وکالم شنیده']) ||
      hasEn(['vocal gets lost', 'vocal is lost', "can't hear the vocal", 'vocals buried', 'vocal buried'])) {
    return reply('آهان، وکال زیر موزیک دفن شده. برنامه‌ام اینه: اول وکال رو جلو میارم و جای فرکانسی‌اش رو باز می‌کنم؛ اگر باز هم ننشست، «به خورد موزیک بده» رو می‌زنیم تا روی بیت و آکورد قفل بشه.',
      'Ahan, vocal zir e music dafn shode. Aval vocal ro jolo miyaram va jasho baz mikonam; age baz neshast, fit esh mikonim.',
      'Ah, the vocal is buried under the music. My plan: bring it forward and carve its space first; if it still does not sit, we fit it to the beat and chords.',
      { plan: { kind: 'mix', action: 'vocal_front', raw: input, lang: 'fa' }, planLabel: pick(style, 'وکال رو جلو بیار', 'Vocal ro jolo biar', 'Bring the vocal forward') });
  }
  const sadder = hasFa(['غمگین تر', 'غمگین‌تر', 'حس غمگین', 'غمگین میخوام', 'دلم گرفته']) || hasEn(['sadder', 'more sad', 'melancholic', 'emotional']);
  const happier = hasFa(['شاد تر', 'شاد‌تر', 'حس شاد', 'پرانرژی تر', 'انرژی بیشتر']) || hasEn(['happier', 'more energy', 'uplifting']);
  if (sadder || happier) {
    const mood = sadder ? 'sad, melancholic' : 'happy, uplifting, energetic';
    if (ctx.lastCommand?.kind === 'gpu') {
      const plan = resolveRegenerate(
        { kind: 'regenerate', instruments: [], stylePrompt: mood, styleLabels: [sadder ? 'Sad' : 'Happy'], raw: input, lang: 'fa' },
        ctx.lastCommand
      );
      if (plan) return reply(sadder ? 'می‌فهمم؛ همان لاین رو غمگین‌تر دوباره می‌سازم و قبلی رو نگه می‌دارم.' : 'حله؛ همان لاین رو شادتر و پرانرژی‌تر دوباره می‌سازم.',
        sadder ? 'Mifahmam; hamon lane ro ghamgintar dobare misazam.' : 'Hale; hamon lane ro shadtar dobare misazam.',
        sadder ? 'I hear you — rebuilding that lane sadder, keeping the old take.' : 'Got it — rebuilding that lane happier and more energetic.',
        { plan, planLabel: pick(style, sadder ? 'غمگین‌ترش کن' : 'شادترش کن', sadder ? 'Ghamgintaresh kon' : 'Shadtaresh kon', sadder ? 'Make it sadder' : 'Make it happier') });
    }
    const instrument: StemChatInstrument = sadder
      ? { trackClass: 'strings', promptName: 'sad emotional string section', labelFa: 'Strings', labelEn: 'Strings', mapped: false }
      : { trackClass: 'synth', promptName: 'bright uplifting synth', labelFa: 'Synth', labelEn: 'Synth', mapped: false };
    const plan: StemChatCommand = {
      kind: 'gpu', task: 'lego', instruments: [instrument],
      stylePrompt: buildStylePrompt([instrument], [mood]), styleLabels: [sadder ? 'Sad' : 'Happy'],
      timingNote: false, regenerate: false, raw: input, lang: 'fa',
    };
    return reply(sadder ? 'برای حس غمگین، یه لایه‌ی زهی احساسی روی آهنگ می‌نشونم؛ معمولاً همان جاییه که دل آدم می‌لرزه.' : 'برای حس شادتر، یه سینث روشن و پرانرژی اضافه می‌کنم تا آهنگ بلند بشه.',
      sadder ? 'Baraye hes e ghamgin, ye laye zehi ehsasi mizunam.' : 'Baraye hes e shadtar, ye synth e roshan ezafe mikonam.',
      sadder ? 'For a sadder feel, I will lay emotional strings over the song.' : 'For a happier feel, I will add a bright, energetic synth.',
      { plan, planLabel: pick(style, sadder ? 'زهی غمگین اضافه کن' : 'سینث شاد اضافه کن', sadder ? 'Zehi ghamgin ezafe kon' : 'Synth shad ezafe kon', sadder ? 'Add sad strings' : 'Add bright synth') });
  }
  if (hasFa(['پیشنهاد', 'چی کار کنم', 'چیکار کنم', 'نظرت چیه', 'به نظرت']) || hasEn(['suggest', 'what do you think', 'any ideas', 'what next'])) {
    if (!ctx.hasAudio) {
      return reply('اول یه موزیک بیاریم تو استودیو؛ فایل وارد کن یا از ساخت، آهنگ بساز. بعد من نقشه‌اش رو درمیارم و وکال رو روش می‌نشونم.',
        'Aval ye music biarim to studio; file vared kon ya ahang besaz.',
        'First let us get music into the studio — import a file or generate a song. Then I map it and seat the vocal on it.');
    }
    if (ctx.realLaneCount === 0) {
      const plan: StemChatCommand = {
        kind: 'gpu', task: 'extract',
        instruments: [{ trackClass: 'vocals', promptName: 'lead vocals', labelFa: 'Vocals', labelEn: 'Vocals', mapped: false }],
        stylePrompt: 'isolated lead vocals stem, clean separation', styleLabels: [],
        timingNote: false, regenerate: false, raw: input, lang: 'fa',
      };
      return reply('پیشنهادم اینه اول وکال رو جدا کنیم تا دستمون روی صدا باز بشه؛ بعد تیون و میکسش می‌کنیم.',
        'Pishnahadam ine aval vocal ro joda konim ta dastemun baz beshe.',
        'My suggestion: extract the vocal first so we have full control, then tune and mix it.',
        { plan, planLabel: pick(style, 'وکال رو جدا کن', 'Vocal ro joda kon', 'Extract the vocal') });
    }
    return reply('به نظرم قدم بعدی میکس خودکاره تا همه‌ی لاین‌ها سر جاشون بشینن؛ بعدش هر جا حسش درست نبود با هم دست می‌بریم.',
      'Be nazaram ghadam e badi mix e khodkare ta hame lane ha sar e jashun beshinan.',
      'Next step in my book: auto mix so every lane sits in place, then we tweak by ear.',
      { plan: { kind: 'mix', action: 'auto_mix', raw: input, lang: 'fa' }, planLabel: pick(style, 'میکس خودکار بزن', 'Mix e khodkar bezan', 'Run auto mix') });
  }
  if (hasFa(['نمی دونم', 'نمیدونم', 'گیجم', 'از کجا شروع']) || hasEn(["don't know", 'not sure', 'where do i start'])) {
    return reply('اشکالی نداره، با هم قدم‌به‌قدم می‌ریم. بگو الان چی بیشتر اذیتت می‌کنه: وکال، ریتم، یا حس کلی آهنگ؟',
      'Eshkali nadare, ba ham ghadam be ghadam mirim. Bego alan chi bishtar aziyatet mikone: vocal, ritm, ya hes e koli?',
      'No worries, step by step together. What bothers you most right now: the vocal, the rhythm, or the overall feel?');
  }
  return null;
}

/** Warm fallback for anything unrecognized — never a command-list dump. */
export function studioChatFallback(input: string, ctx: StudioChatContext): StudioChatReply {
  const style = chatStyleOf(input);
  return {
    style,
    text: pick(style,
      `این رو دقیق نگرفتم، ولی ولش نمی‌کنم. روی «${ctx.trackTitle}» هستیم؛ بگو نتیجه‌ای که می‌خوای چیه — مثلاً «وکالم گمه»، «یه حس غمگین‌تر می‌خوام» یا «گیتار اضافه کن» — برنامه‌اش رو می‌چینم.`,
      `In ro daghigh nagereftam, vali velesh nemikonam. Bego natijei ke mikhay chie — masalan "vocalam gome" ya "ye hes e ghamgintar mikham".`,
      `I did not quite catch that, but I will not drop it. Tell me the result you want — “my vocal gets lost”, “a sadder feel”, “add guitar” — and I will plan it.`),
  };
}
