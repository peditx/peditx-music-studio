import type { AceTrackClass, AutomationParam } from '../types/studio';
import { findVocalPreset } from './vocalPresets';

/**
 * Local FA/EN command parser for Stem Chat.
 *
 * This is deliberately NOT a general chatbot and uses no cloud/LM service:
 * it translates a small, honest command vocabulary into the ACE-Step tasks
 * the bundled engine actually supports (lego / complete / extract / repaint)
 * plus immediate mixer actions. Anything it does not understand is answered
 * with examples instead of a pretend conversation.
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
  const text = normalizeStemChatText(raw);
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

export function stemChatHelp(_lang: StemChatLang): string {
  // UI text is English; Persian commands are still understood (see the
  // example commands at the end).
  return [
    'I am not a general chatbot; I run stem commands. For example:',
    '• "add warm acoustic guitar"',
    '• "add drums and bass"',
    '• "extract the vocals"',
    '• "turn the guitar down" / "remove the guitar" / "solo the guitar"',
    '• "make it sadder" or "regenerate" for a new take of the last stem',
    '• Edit: "delete from 10 to 20", "split here", "pitch the guitar down 2 semitones", "reverse it", "undo"',
    '• Mix/master (app-side DSP): "auto mix and master", "just master", "bring the vocal forward", "make it louder"',
    '• FX: "add plate reverb to the vocal", "telephone vocal", "less reverb"',
    '• Automation: "fade the guitar out at the end", "fade in the vocal at the start", "pan the guitar left to right", "clear guitar automation"',
    'The engine has 12 instrument classes; santur, tar, piano, etc. use the nearest class with their own name kept in the prompt.',
    'Persian commands work too — for example: "یه گیتار آکوستیک گرم اضافه کن", "وکال رو جدا کن", "دوباره بساز".',
  ].join('\n');
}

export function instrumentDisplayName(instrument: StemChatInstrument, _lang: StemChatLang): string {
  if (instrument.mapped) {
    return `${instrument.promptName.split(',')[0]} (${instrument.labelEn} class)`;
  }
  return instrument.labelEn;
}
