import type {
  DelayDivision,
  FxInsert,
  FxType,
  ReverbType,
  StemSends,
} from '../types/studio';
import { newFxInsert } from './fx';
import type { AutoTuneSettings } from './autoTune';

/**
 * Artist-inspired vocal preset library. HONEST LABEL: these are
 * "inspired-by" style presets built from the app's own auto-tune + FX
 * rack — NOT official artist settings and not their real chains (those
 * are not public). Each one captures the recognizable character:
 * tuning speed/strength, brightness, compression, space.
 */

export type VocalPresetCategory =
  | 'Melodic Rap'
  | 'Emo Rap'
  | 'Trap'
  | 'R&B'
  | 'Pop'
  | 'Rock';

export const VOCAL_PRESET_CATEGORIES: VocalPresetCategory[] = [
  'Melodic Rap',
  'Emo Rap',
  'Trap',
  'R&B',
  'Pop',
  'Rock',
];

export interface VocalPreset {
  id: string;
  /** Display name, e.g. "Juice WRLD Style". */
  name: string;
  artist: string;
  category: VocalPresetCategory;
  /** One-line description of the sound. */
  description: string;
  /** Auto-tune part of the chain. */
  tune: Omit<AutoTuneSettings, 'keyOverride'>;
  /** 'auto' = song key/scale, 'chromatic' = snap every semitone. */
  scaleMode: 'auto' | 'chromatic';
  /** FX rack chain (insert order matters). */
  chain: { type: FxType; params: Record<string, number> }[];
  sends: StemSends;
  reverbType: ReverbType;
  delayDivision: DelayDivision;
  /** FA/EN chat aliases. */
  aliases: string[];
}

const eq = (hpfHz: number, lowDb: number, midDb: number, midHz: number, highDb: number) => ({
  type: 'eq4' as FxType,
  params: { hpfHz, lowDb, midDb, midHz, highDb },
});
const comp = (thresholdDb: number, ratio: number, attackMs: number, releaseMs: number, makeupDb: number) => ({
  type: 'compressor' as FxType,
  params: { thresholdDb, ratio, attackMs, releaseMs, makeupDb },
});
const deess = (freqHz: number, amountDb: number) => ({
  type: 'deesser' as FxType,
  params: { freqHz, amountDb },
});
const sat = (drive: number, mix: number) => ({
  type: 'saturation' as FxType,
  params: { drive, mix },
});
const chorus = (rateHz: number, depthMs: number, mix: number) => ({
  type: 'chorus' as FxType,
  params: { rateHz, depthMs, mix },
});
const wide = (width: number) => ({ type: 'widener' as FxType, params: { width } });
const phone = (amount: number, drive: number) => ({
  type: 'telephone' as FxType,
  params: { amount, drive },
});
const flange = (rateHz: number, depthMs: number, feedback: number, mix: number) => ({
  type: 'flanger' as FxType,
  params: { rateHz, depthMs, feedback, mix },
});

export const VOCAL_PRESETS: VocalPreset[] = [
  {
    id: 'asap-rocky', name: 'A$AP Rocky Style', artist: 'A$AP Rocky', category: 'Melodic Rap',
    description: 'Psychedelic, pitched and woozy with swirling space.',
    tune: { strength: 0.85, retuneMs: 10, humanize: 0.25 }, scaleMode: 'auto',
    chain: [eq(90, 1, -1, 800, 2), comp(-16, 3.5, 8, 160, 2), flange(0.25, 2.5, 0.5, 0.3), chorus(0.5, 5, 0.3), wide(1.3)],
    sends: { reverb: 0.45, delay: 0.35 }, reverbType: 'hall', delayDivision: '1/8d',
    aliases: ['asap rocky', 'a$ap rocky', 'ایسپ راکی', 'اسپ راکی'],
  },
  {
    id: 'juice-wrld', name: 'Juice WRLD Style', artist: 'Juice WRLD', category: 'Emo Rap',
    description: 'Emotional melodic tune, bright and washed in reverb.',
    tune: { strength: 0.95, retuneMs: 5, humanize: 0.3 }, scaleMode: 'auto',
    chain: [eq(85, -1, 1.5, 3000, 3.5), deess(7000, 4), comp(-15, 4, 5, 130, 2.5), sat(18, 0.4), wide(1.25)],
    sends: { reverb: 0.5, delay: 0.3 }, reverbType: 'hall', delayDivision: '1/8d',
    aliases: ['juice wrld', 'juice world', 'جویس ورلد', 'جویس'],
  },
  {
    id: 'xxxtentacion', name: 'XXXTentacion Style', artist: 'XXXTentacion', category: 'Emo Rap',
    description: 'Raw, distorted and close — lo-fi emo energy.',
    tune: { strength: 0.7, retuneMs: 25, humanize: 0.45 }, scaleMode: 'auto',
    chain: [eq(70, 2, 2, 1200, -1), comp(-12, 6, 3, 100, 3), sat(55, 0.7), phone(0.35, 30)],
    sends: { reverb: 0.28, delay: 0.12 }, reverbType: 'room', delayDivision: '1/8',
    aliases: ['xxxtentacion', 'xxx', 'ایکس ایکس ایکس', 'تنتاسیون'],
  },
  {
    id: 'travis-scott', name: 'Travis Scott Style', artist: 'Travis Scott', category: 'Trap',
    description: 'Dark hard-tuned ad-lib space, huge delay throws.',
    tune: { strength: 1, retuneMs: 0, humanize: 0.1 }, scaleMode: 'auto',
    chain: [eq(95, 1.5, -1.5, 600, 2.5), comp(-14, 4.5, 6, 150, 2.5), sat(25, 0.5), chorus(0.6, 4, 0.25), wide(1.4)],
    sends: { reverb: 0.42, delay: 0.5 }, reverbType: 'cathedral', delayDivision: '1/8d',
    aliases: ['travis scott', 'travis', 'تراویس اسکات', 'تراویس'],
  },
  {
    id: 'future', name: 'Future Style', artist: 'Future', category: 'Trap',
    description: 'Mumbled hard tune, thick low-mids, syrupy space.',
    tune: { strength: 1, retuneMs: 0, humanize: 0.15 }, scaleMode: 'auto',
    chain: [eq(80, 2.5, 1, 500, 1), comp(-13, 5, 10, 180, 3), sat(30, 0.55)],
    sends: { reverb: 0.38, delay: 0.32 }, reverbType: 'hall', delayDivision: '1/8d',
    aliases: ['future', 'فیوچر'],
  },
  {
    id: 'lil-uzi-vert', name: 'Lil Uzi Vert Style', artist: 'Lil Uzi Vert', category: 'Melodic Rap',
    description: 'Bouncy bright tune with playful pitch energy.',
    tune: { strength: 0.95, retuneMs: 8, humanize: 0.3 }, scaleMode: 'auto',
    chain: [eq(90, -1, 2, 3500, 4), deess(7200, 4.5), comp(-15, 4, 4, 120, 2.5), wide(1.3)],
    sends: { reverb: 0.35, delay: 0.28 }, reverbType: 'plate', delayDivision: '1/8d',
    aliases: ['lil uzi vert', 'lil uzi', 'uzi', 'لیل اوزی', 'اوزی'],
  },
  {
    id: 'playboi-carti', name: 'Playboi Carti Style', artist: 'Playboi Carti', category: 'Trap',
    description: 'Baby-voice squeak, fast tune, minimal and repetitive.',
    tune: { strength: 1, retuneMs: 0, humanize: 0.05 }, scaleMode: 'auto',
    chain: [eq(140, -3, 2.5, 4000, 3), comp(-13, 5, 3, 90, 3), sat(20, 0.4)],
    sends: { reverb: 0.3, delay: 0.22 }, reverbType: 'room', delayDivision: '1/16',
    aliases: ['playboi carti', 'carti', 'کارتی', 'پلی بوی کارتی'],
  },
  {
    id: 'drake', name: 'Drake Style', artist: 'Drake', category: 'Melodic Rap',
    description: 'Smooth, intimate, lightly tuned R&B-rap polish.',
    tune: { strength: 0.75, retuneMs: 40, humanize: 0.55 }, scaleMode: 'auto',
    chain: [eq(75, 1, 1, 2500, 2), deess(6500, 3.5), comp(-17, 3, 10, 180, 2), sat(14, 0.35)],
    sends: { reverb: 0.3, delay: 0.2 }, reverbType: 'plate', delayDivision: '1/8d',
    aliases: ['drake', 'دریک'],
  },
  {
    id: 'the-weeknd', name: 'The Weeknd Style', artist: 'The Weeknd', category: 'R&B',
    description: 'Falsetto sheen, dark cinematic reverb tail.',
    tune: { strength: 0.8, retuneMs: 30, humanize: 0.5 }, scaleMode: 'auto',
    chain: [eq(85, -0.5, 1.5, 3200, 4), deess(7500, 4), comp(-16, 3.5, 8, 160, 2), chorus(0.4, 3.5, 0.2), wide(1.35)],
    sends: { reverb: 0.55, delay: 0.3 }, reverbType: 'cathedral', delayDivision: '1/8d',
    aliases: ['the weeknd', 'weeknd', 'ویکند', 'د ویکند'],
  },
  {
    id: 'post-malone', name: 'Post Malone Style', artist: 'Post Malone', category: 'Melodic Rap',
    description: 'Vibrato-heavy melodic tune, warm rock-rap blend.',
    tune: { strength: 0.9, retuneMs: 15, humanize: 0.6 }, scaleMode: 'auto',
    chain: [eq(80, 1, 1, 2000, 2), comp(-15, 4, 7, 150, 2.5), sat(22, 0.45), chorus(0.55, 4.5, 0.25)],
    sends: { reverb: 0.4, delay: 0.25 }, reverbType: 'hall', delayDivision: '1/8d',
    aliases: ['post malone', 'پست مالون', 'مالون'],
  },
  {
    id: 'billie-eilish', name: 'Billie Eilish Style', artist: 'Billie Eilish', category: 'Pop',
    description: 'Whisper-close, dry and intimate, almost no tune.',
    tune: { strength: 0.45, retuneMs: 80, humanize: 0.9 }, scaleMode: 'auto',
    chain: [eq(60, 1.5, 0.5, 1000, 1.5), comp(-20, 2.5, 15, 220, 1.5), sat(10, 0.3)],
    sends: { reverb: 0.14, delay: 0.06 }, reverbType: 'room', delayDivision: '1/8',
    aliases: ['billie eilish', 'billie', 'بیلی آیلیش', 'بیلی'],
  },
  {
    id: 'ariana-grande', name: 'Ariana Grande Style', artist: 'Ariana Grande', category: 'Pop',
    description: 'Airy whistle-register brightness, polished pop shine.',
    tune: { strength: 0.7, retuneMs: 45, humanize: 0.65 }, scaleMode: 'auto',
    chain: [eq(90, -1.5, 1, 3500, 4.5), deess(7800, 5), comp(-17, 3, 6, 140, 2), wide(1.3)],
    sends: { reverb: 0.38, delay: 0.22 }, reverbType: 'plate', delayDivision: '1/8d',
    aliases: ['ariana grande', 'ariana', 'آریانا گرانده', 'آریانا'],
  },
  {
    id: 'dua-lipa', name: 'Dua Lipa Style', artist: 'Dua Lipa', category: 'Pop',
    description: 'Deep, punchy dance-pop vocal, tight and upfront.',
    tune: { strength: 0.8, retuneMs: 30, humanize: 0.5 }, scaleMode: 'auto',
    chain: [eq(75, 1.5, 1.5, 2800, 2.5), deess(6800, 4), comp(-15, 4, 5, 120, 2.5), sat(16, 0.4)],
    sends: { reverb: 0.26, delay: 0.18 }, reverbType: 'plate', delayDivision: '1/8d',
    aliases: ['dua lipa', 'دوا لیپا'],
  },
  {
    id: 'bruno-mars', name: 'Bruno Mars Style', artist: 'Bruno Mars', category: 'Pop',
    description: 'Retro soul brightness, dynamic and barely tuned.',
    tune: { strength: 0.5, retuneMs: 70, humanize: 0.85 }, scaleMode: 'auto',
    chain: [eq(70, 1, 1.5, 3000, 3), comp(-18, 2.8, 10, 170, 1.8), sat(18, 0.4)],
    sends: { reverb: 0.3, delay: 0.16 }, reverbType: 'plate', delayDivision: '1/8',
    aliases: ['bruno mars', 'برونو مارس'],
  },
  {
    id: 'ed-sheeran', name: 'Ed Sheeran Style', artist: 'Ed Sheeran', category: 'Pop',
    description: 'Natural acoustic vocal, honest and unprocessed.',
    tune: { strength: 0.4, retuneMs: 90, humanize: 0.92 }, scaleMode: 'auto',
    chain: [eq(65, 0.5, 0.5, 2200, 1.5), comp(-19, 2.5, 12, 200, 1.5)],
    sends: { reverb: 0.22, delay: 0.1 }, reverbType: 'room', delayDivision: '1/8',
    aliases: ['ed sheeran', 'اد شیران'],
  },
  {
    id: 'adele', name: 'Adele Style', artist: 'Adele', category: 'Pop',
    description: 'Huge dynamic soul vocal, hall space, no audible tune.',
    tune: { strength: 0.35, retuneMs: 100, humanize: 0.95 }, scaleMode: 'auto',
    chain: [eq(60, 1, 1, 1800, 2), comp(-18, 2.5, 14, 240, 1.5), sat(12, 0.3)],
    sends: { reverb: 0.42, delay: 0.12 }, reverbType: 'hall', delayDivision: '1/4',
    aliases: ['adele', 'ادل'],
  },
  {
    id: 'eminem', name: 'Eminem Style', artist: 'Eminem', category: 'Melodic Rap',
    description: 'Dry, aggressive, in-your-face, zero tune.',
    tune: { strength: 0.15, retuneMs: 120, humanize: 1 }, scaleMode: 'auto',
    chain: [eq(85, -0.5, 2.5, 3000, 2), deess(7000, 4), comp(-14, 4.5, 4, 110, 2.5), sat(15, 0.35)],
    sends: { reverb: 0.12, delay: 0.08 }, reverbType: 'room', delayDivision: '1/8',
    aliases: ['eminem', 'امینم'],
  },
  {
    id: 'kendrick-lamar', name: 'Kendrick Lamar Style', artist: 'Kendrick Lamar', category: 'Melodic Rap',
    description: 'Character voices, jazz warmth, light touch tune.',
    tune: { strength: 0.4, retuneMs: 70, humanize: 0.85 }, scaleMode: 'auto',
    chain: [eq(70, 1.5, 1, 1500, 1.5), comp(-17, 3, 9, 170, 2), sat(20, 0.45)],
    sends: { reverb: 0.24, delay: 0.14 }, reverbType: 'room', delayDivision: '1/8',
    aliases: ['kendrick lamar', 'kendrick', 'کندریک لامار', 'کندریک'],
  },
  {
    id: 'kanye-west', name: 'Kanye West Style', artist: 'Kanye West', category: 'Melodic Rap',
    description: '808s-era emotional hard tune with choir space.',
    tune: { strength: 0.95, retuneMs: 5, humanize: 0.25 }, scaleMode: 'auto',
    chain: [eq(85, 1, 0.5, 2500, 2.5), comp(-15, 4, 7, 150, 2.5), chorus(0.45, 4, 0.3), wide(1.35)],
    sends: { reverb: 0.48, delay: 0.28 }, reverbType: 'cathedral', delayDivision: '1/8d',
    aliases: ['kanye west', 'kanye', 'ye', 'کانیه وست', 'کانیه'],
  },
  {
    id: 't-pain', name: 'T-Pain Style', artist: 'T-Pain', category: 'R&B',
    description: 'The original hard-tune effect, instant robotic snap.',
    tune: { strength: 1, retuneMs: 0, humanize: 0 }, scaleMode: 'auto',
    chain: [eq(90, 0.5, 1.5, 3200, 3), deess(7000, 4), comp(-14, 4.5, 5, 120, 2.5), chorus(0.7, 3, 0.2)],
    sends: { reverb: 0.32, delay: 0.24 }, reverbType: 'plate', delayDivision: '1/8d',
    aliases: ['t-pain', 'tpain', 't pain', 'تی پین'],
  },
  {
    id: 'justin-bieber', name: 'Justin Bieber Style', artist: 'Justin Bieber', category: 'Pop',
    description: 'Soft R&B-pop, breathy top end, gentle tune.',
    tune: { strength: 0.65, retuneMs: 50, humanize: 0.7 }, scaleMode: 'auto',
    chain: [eq(85, -1, 1, 3400, 3.5), deess(7400, 4.5), comp(-17, 3, 8, 150, 2)],
    sends: { reverb: 0.34, delay: 0.2 }, reverbType: 'plate', delayDivision: '1/8d',
    aliases: ['justin bieber', 'bieber', 'جاستین بیبر', 'بیبر'],
  },
  {
    id: 'selena-gomez', name: 'Selena Gomez Style', artist: 'Selena Gomez', category: 'Pop',
    description: 'Soft, intimate pop whisper with glossy space.',
    tune: { strength: 0.6, retuneMs: 55, humanize: 0.75 }, scaleMode: 'auto',
    chain: [eq(80, 0.5, 0.5, 3000, 3), deess(7200, 4), comp(-18, 2.8, 10, 170, 1.8), wide(1.2)],
    sends: { reverb: 0.36, delay: 0.18 }, reverbType: 'plate', delayDivision: '1/8d',
    aliases: ['selena gomez', 'selena', 'سلنا گومز', 'سلنا'],
  },
  {
    id: 'halsey', name: 'Halsey Style', artist: 'Halsey', category: 'Pop',
    description: 'Dark alt-pop, raspy edge, moody reverb.',
    tune: { strength: 0.7, retuneMs: 40, humanize: 0.6 }, scaleMode: 'auto',
    chain: [eq(80, 1, 1.5, 2600, 2), comp(-16, 3.5, 7, 150, 2), sat(24, 0.45)],
    sends: { reverb: 0.4, delay: 0.2 }, reverbType: 'hall', delayDivision: '1/8d',
    aliases: ['halsey', 'هالزی'],
  },
  {
    id: 'khalid', name: 'Khalid Style', artist: 'Khalid', category: 'R&B',
    description: 'Warm, laid-back R&B, smooth and barely tuned.',
    tune: { strength: 0.55, retuneMs: 65, humanize: 0.8 }, scaleMode: 'auto',
    chain: [eq(70, 1.5, 0.5, 2000, 2), comp(-18, 2.8, 11, 190, 1.8), sat(14, 0.35)],
    sends: { reverb: 0.32, delay: 0.16 }, reverbType: 'hall', delayDivision: '1/8d',
    aliases: ['khalid', 'خالد'],
  },
  {
    id: 'rock-anthem', name: 'Rock Anthem Style', artist: 'Arena Rock', category: 'Rock',
    description: 'Big gritty rock vocal, plate slap and drive.',
    tune: { strength: 0.5, retuneMs: 60, humanize: 0.8 }, scaleMode: 'auto',
    chain: [eq(75, 1, 2, 2800, 2.5), comp(-14, 4.5, 6, 140, 2.5), sat(38, 0.55), wide(1.25)],
    sends: { reverb: 0.38, delay: 0.2 }, reverbType: 'plate', delayDivision: '1/8',
    aliases: ['rock anthem', 'arena rock', 'راک'],
  },
];

/** Fresh FX insert instances for a preset (new ids every apply). */
export function instantiateVocalPreset(preset: VocalPreset): FxInsert[] {
  return preset.chain.map((insert) => newFxInsert(insert.type, { ...insert.params }));
}

/** Find a preset by chat text (FA/EN alias or artist/name substring). */
export function findVocalPreset(text: string): VocalPreset | undefined {
  const normalized = text.toLowerCase().replace(/‌/g, ' ').trim();
  // Longest alias first so "lil uzi vert" beats "uzi".
  const candidates = VOCAL_PRESETS.flatMap((preset) =>
    [...preset.aliases, preset.artist.toLowerCase(), preset.name.toLowerCase()].map(
      (alias) => ({ preset, alias: alias.toLowerCase() })
    )
  ).sort((a, b) => b.alias.length - a.alias.length);
  return candidates.find((c) => normalized.includes(c.alias))?.preset;
}
