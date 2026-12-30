import type {
  AceModelSpec,
  AceTrackClass,
  LoraAdapter,
  StemTrack,
  StudioTrack,
  SynthEffects,
} from '../types/studio';

export const PRODUCER_AVATAR = '/src/assets/images/avatar_producer_1798662446607.jpg';

export const COVER_IMAGES = [
  '/src/assets/images/cover_chasing_light_1798662444920.jpg',
  '/src/assets/images/cover_midnight_drive_1798662445725.jpg',
  '/src/assets/images/cover_room_402_1798662444807.jpg',
  '/src/assets/images/cover_glass_horizon_1798662447661.jpg',
];

export const DEFAULT_EFFECTS: SynthEffects = {
  cutoff: 5400,
  resonance: 1.8,
  attack: 0.14,
  decay: 0.36,
  sustain: 0.68,
  release: 0.42,
  reverb: 0.28,
  delay: 0.2,
  chorus: 0.24,
  masterGain: 0.85,
};

export const GENRE_OPTIONS = [
  'Pop',
  'Rock',
  'Hip-Hop',
  'EDM',
  'R&B',
  'Indie',
  'Jazz',
  'Classical',
  'Folk',
  'Country',
  'Synthwave',
  'Lo-Fi',
  'House',
  'Techno',
  'Ambient',
  'Neo Soul',
];

export const MOOD_OPTIONS = [
  'Uplifting',
  'Chill',
  'Romantic',
  'Epic',
  'Happy',
  'Melancholic',
  'Dark',
  'Dreamy',
  'Energetic',
  'Intimate',
  'Nostalgic',
  'Atmospheric',
];

export const THEME_OPTIONS = [
  'Love',
  'Journey',
  'Victory',
  'Freedom',
  'Party',
  'Nature',
  'Life',
  'Dream',
  'Time',
  'Night Drive',
  'Rain',
  'Solitude',
];

export const KEY_OPTIONS = [
  'C Major',
  'C Minor',
  'D Major',
  'D Minor',
  'Eb Major',
  'E Minor',
  'F Major',
  'F# Minor',
  'G Major',
  'G Minor',
  'A Major',
  'A Minor',
  'Bb Major',
  'B Minor',
];

export const LANGUAGE_OPTIONS = [
  'English',
  'Persian',
  'Japanese',
  'Korean',
  'Spanish',
  'French',
  'German',
  'Mandarin',
  'Italian',
  'Portuguese',
  'Arabic',
  'Instrumental',
];

export const TRACK_CLASSES: {
  id: AceTrackClass;
  label: string;
  color: string;
  defaultInstrument: string;
}[] = [
  { id: 'drums', label: 'Drums', color: '#9D6BFF', defaultInstrument: '808 Kit' },
  { id: 'bass', label: 'Bass', color: '#4B8BFF', defaultInstrument: 'Sub Station' },
  { id: 'synth', label: 'Synth', color: '#27C6DA', defaultInstrument: 'Analog Glide' },
  { id: 'keyboard', label: 'Keyboard', color: '#4ADE80', defaultInstrument: 'Dream Pad' },
  { id: 'vocals', label: 'Vocals', color: '#F6B73C', defaultInstrument: 'Lead Vocal' },
  { id: 'backing vocals', label: 'Backing Vocals', color: '#FBBF24', defaultInstrument: 'Harmony Choir' },
  { id: 'guitar', label: 'Guitar', color: '#F97316', defaultInstrument: 'Clean Reverb' },
  { id: 'strings', label: 'Strings', color: '#A78BFA', defaultInstrument: 'Chamber Strings' },
  { id: 'percussion', label: 'Percussion', color: '#C084FC', defaultInstrument: 'Organic Perc' },
  { id: 'brass', label: 'Brass', color: '#FB923C', defaultInstrument: 'Warm Horns' },
  { id: 'woodwinds', label: 'Woodwinds', color: '#4EA885', defaultInstrument: 'Soft Flute' },
  { id: 'fx', label: 'FX', color: '#F472B6', defaultInstrument: 'Noise Riser' },
];

export const ACE_MODELS: AceModelSpec[] = [
  {
    id: 'acestep-v15-turbo',
    name: 'ACE-Step v1.5 Turbo',
    category: 'dit',
    familyLabel: 'DiT · 8-Step',
    sizeGb: 4.8,
    vramMinGb: 6,
    vramRecommendedGb: 8,
    stepsDefault: 8,
    supportsTasks: ['text2music', 'cover', 'repaint'],
    description:
      'Distilled 8-step Diffusion Transformer tuned for sub-2s generation on RTX cards with crisp 48kHz stereo fidelity.',
    gradient: 'linear-gradient(135deg, #18181B 0%, #232327 58%, #2E2E34 100%)',
    topPick: true,
    downloaded: true,
    loaded: true,
    license: 'Apache-2.0',
    architecture: '2B DiT Decoder',
  },
  {
    id: 'acestep-v15-base',
    name: 'ACE-Step v1.5 Base',
    category: 'dit',
    familyLabel: 'DiT · 50-Step',
    sizeGb: 4.9,
    vramMinGb: 6,
    vramRecommendedGb: 10,
    stepsDefault: 50,
    supportsTasks: ['text2music', 'cover', 'repaint', 'extract', 'lego', 'complete'],
    description:
      'Full foundation checkpoint unlocking generative Extract, Lego layering, Complete accompaniment, and Repaint editing.',
    gradient: 'linear-gradient(135deg, #171A19 0%, #202724 60%, #2A3530 100%)',
    topPick: true,
    downloaded: true,
    loaded: false,
    license: 'Apache-2.0',
    architecture: '2B DiT Foundation',
  },
  {
    id: 'acestep-v15-sft',
    name: 'ACE-Step v1.5 SFT',
    category: 'dit',
    familyLabel: 'DiT · 50-Step',
    sizeGb: 4.9,
    vramMinGb: 6,
    vramRecommendedGb: 10,
    stepsDefault: 50,
    supportsTasks: ['text2music', 'cover', 'repaint'],
    description:
      'Supervised fine-tuned 50-step checkpoint balancing vocal clarity, tight arrangement transitions, and prompt fidelity.',
    gradient: 'linear-gradient(135deg, #18181C 0%, #23242B 55%, #2F303A 100%)',
    downloaded: true,
    loaded: false,
    license: 'Apache-2.0',
    architecture: '2B DiT SFT',
  },
  {
    id: 'acestep-v15-xl-turbo',
    name: 'ACE-Step v1.5 XL Turbo',
    category: 'dit-xl',
    familyLabel: '4B XL · 8-Step',
    sizeGb: 8.6,
    vramMinGb: 12,
    vramRecommendedGb: 20,
    stepsDefault: 8,
    supportsTasks: ['text2music', 'cover', 'repaint'],
    description:
      'Large 4B-parameter XL decoder distilled to 8 steps. Deeper low-end headroom and wider acoustic stereo imaging.',
    gradient: 'linear-gradient(135deg, #19191B 0%, #252529 60%, #34343A 100%)',
    topPick: true,
    downloaded: false,
    loaded: false,
    license: 'Apache-2.0',
    architecture: '4B XL DiT',
  },
  {
    id: 'acestep-v15-xl-base',
    name: 'ACE-Step v1.5 XL Base',
    category: 'dit-xl',
    familyLabel: '4B XL · 50-Step',
    sizeGb: 8.7,
    vramMinGb: 12,
    vramRecommendedGb: 24,
    stepsDefault: 50,
    supportsTasks: ['text2music', 'cover', 'repaint', 'extract', 'lego', 'complete'],
    description:
      'Flagship 4B foundation decoder supporting full stem Extract, Lego overdubbing, Complete, and studio LoRA training.',
    gradient: 'linear-gradient(135deg, #1A1818 0%, #272222 55%, #352E2E 100%)',
    downloaded: false,
    loaded: false,
    license: 'Apache-2.0',
    architecture: '4B XL Foundation',
  },
  {
    id: 'acestep-v15-xl-sft',
    name: 'ACE-Step v1.5 XL SFT',
    category: 'dit-xl',
    familyLabel: '4B XL · 50-Step',
    sizeGb: 8.7,
    vramMinGb: 12,
    vramRecommendedGb: 24,
    stepsDefault: 50,
    supportsTasks: ['text2music', 'cover', 'repaint'],
    description:
      'Highest-detail vocal phrasing and mix cohesion across long-form tracks up to 10 minutes at 48kHz stereo.',
    gradient: 'linear-gradient(135deg, #171719 0%, #222226 60%, #2E2E33 100%)',
    downloaded: false,
    loaded: false,
    license: 'Apache-2.0',
    architecture: '4B XL SFT',
  },
  {
    id: 'acestep-5Hz-lm-0.6B',
    name: '5Hz LM Planner 0.6B',
    category: 'lm',
    familyLabel: '5Hz LM · Qwen3',
    sizeGb: 1.4,
    vramMinGb: 4,
    vramRecommendedGb: 6,
    stepsDefault: 8,
    supportsTasks: ['text2music', 'cover', 'repaint'],
    description:
      'Compact Qwen3-0.6B planner ideal for 6–8GB VRAM GPUs. Generates structure tags, BPM/key metadata, and semantic tokens.',
    gradient: 'linear-gradient(135deg, #17191B 0%, #212528 60%, #2C3136 100%)',
    downloaded: true,
    loaded: false,
    license: 'Apache-2.0',
    architecture: 'Qwen3-0.6B CoT',
  },
  {
    id: 'acestep-5Hz-lm-1.7B',
    name: '5Hz LM Planner 1.7B',
    category: 'lm',
    familyLabel: '5Hz LM · Qwen3',
    sizeGb: 3.6,
    vramMinGb: 8,
    vramRecommendedGb: 12,
    stepsDefault: 8,
    supportsTasks: ['text2music', 'cover', 'repaint', 'complete'],
    description:
      'Balanced omni-capable planner converting brief style captions into rich chord blueprints and multi-verse phrasing.',
    gradient: 'linear-gradient(135deg, #18181A 0%, #242428 60%, #313136 100%)',
    topPick: true,
    downloaded: true,
    loaded: true,
    license: 'Apache-2.0',
    architecture: 'Qwen3-1.7B CoT',
  },
  {
    id: 'acestep-5Hz-lm-4B',
    name: '5Hz LM Planner 4B',
    category: 'lm',
    familyLabel: '5Hz LM · Qwen3',
    sizeGb: 8.2,
    vramMinGb: 14,
    vramRecommendedGb: 24,
    stepsDefault: 50,
    supportsTasks: ['text2music', 'cover', 'repaint', 'extract', 'lego', 'complete'],
    description:
      'Largest audio-understanding planner with strongest lyric timing alignment and complex arrangement coherence.',
    gradient: 'linear-gradient(135deg, #1B1918 0%, #292422 55%, #38312E 100%)',
    downloaded: false,
    loaded: false,
    license: 'Apache-2.0',
    architecture: 'Qwen3-4B CoT',
  },
  {
    id: 'acestep-v15-turbo-shift1',
    name: 'ACE-Step Turbo Shift 1',
    category: 'dit',
    familyLabel: 'DiT · Shift 1',
    sizeGb: 4.8,
    vramMinGb: 6,
    vramRecommendedGb: 8,
    stepsDefault: 8,
    supportsTasks: ['text2music', 'cover', 'repaint'],
    description:
      'Turbo checkpoint trained with shift=1 schedule favoring natural acoustic dynamics and softer transients.',
    gradient: 'linear-gradient(135deg, #161618 0%, #202024 55%, #2B2B30 100%)',
    downloaded: false,
    loaded: false,
    license: 'Apache-2.0',
    architecture: '2B DiT Shift-1',
  },
  {
    id: 'acestep-v15-turbo-shift3',
    name: 'ACE-Step Turbo Shift 3',
    category: 'dit',
    familyLabel: 'DiT · Shift 3',
    sizeGb: 4.8,
    vramMinGb: 6,
    vramRecommendedGb: 8,
    stepsDefault: 8,
    supportsTasks: ['text2music', 'cover', 'repaint'],
    description:
      'Turbo variant tuned with shift=3 for punchy pop, electronic drums, and tight vocal phrasing.',
    gradient: 'linear-gradient(135deg, #18191B 0%, #232528 55%, #2E3136 100%)',
    downloaded: false,
    loaded: false,
    license: 'Apache-2.0',
    architecture: '2B DiT Shift-3',
  },
  {
    id: 'acestep-v15-turbo-continuous',
    name: 'ACE-Step Turbo Continuous',
    category: 'dit',
    familyLabel: 'DiT · Continuous',
    sizeGb: 4.8,
    vramMinGb: 6,
    vramRecommendedGb: 8,
    stepsDefault: 8,
    supportsTasks: ['text2music', 'cover', 'repaint'],
    description:
      'Continuous timestep-shift Turbo checkpoint adaptable between shift=1 and shift=6 at inference.',
    gradient: 'linear-gradient(135deg, #17171A 0%, #212227 55%, #2D2E35 100%)',
    downloaded: false,
    loaded: false,
    license: 'Apache-2.0',
    architecture: '2B DiT Continuous',
  },
  {
    id: 'Qwen3-Embedding-0.6B',
    name: 'Qwen3-Embedding-0.6B',
    category: 'core',
    familyLabel: 'Core · Text Encoder',
    sizeGb: 1.2,
    vramMinGb: 2,
    vramRecommendedGb: 4,
    stepsDefault: 8,
    supportsTasks: ['text2music', 'cover', 'repaint', 'extract', 'lego', 'complete'],
    description:
      'Shared multilingual text and lyric embedding backbone required by all ACE-Step 1.5 DiT checkpoints.',
    gradient: 'linear-gradient(135deg, #151517 0%, #1F1F22 60%, #29292E 100%)',
    downloaded: true,
    loaded: true,
    license: 'Apache-2.0',
    architecture: 'Text Embedding',
  },
  {
    id: 'acestep-v15-vae',
    name: 'Audio VAE 48kHz Stereo',
    category: 'core',
    familyLabel: 'Core · Audio Codec',
    sizeGb: 0.7,
    vramMinGb: 2,
    vramRecommendedGb: 4,
    stepsDefault: 8,
    supportsTasks: ['text2music', 'cover', 'repaint', 'extract', 'lego', 'complete'],
    description:
      'High-fidelity 48kHz stereo variational autoencoder translating latents into studio audio waveforms.',
    gradient: 'linear-gradient(135deg, #141416 0%, #1E1E21 60%, #27272B 100%)',
    downloaded: true,
    loaded: true,
    license: 'Apache-2.0',
    architecture: 'Stereo VAE',
  },
];

export const SIMPLE_MODE_SAMPLES: {
  title: string;
  description: string;
  bpm: number;
  keyScale: string;
  genre: string;
  mood: string;
  instrumental: boolean;
  lyrics: string;
}[] = [
  {
    title: 'Neon Horizon',
    description: 'Driving synthwave night-drive anthem with glowing analog leads, gated snare drums, and warm bassline',
    bpm: 118,
    keyScale: 'A Minor',
    genre: 'Synthwave',
    mood: 'Nocturnal',
    instrumental: true,
    lyrics: '[Instrumental]',
  },
  {
    title: 'After the Rain',
    description: 'Intimate indie bedroom pop ballad with felt piano, soft airy vocals, subtle rain texture, and warm reverb',
    bpm: 92,
    keyScale: 'D Minor',
    genre: 'Indie',
    mood: 'Melancholic',
    instrumental: false,
    lyrics: '[Verse 1]\nDrops on the glass, streetlights fade slow\nHolding the quiet of places we know\n\n[Chorus]\nStay till the morning clears out the gray\nEvery soft echo pulls me your way',
  },
  {
    title: 'Solar Echo',
    description: 'Uplifting melodic house track with euphoric chord pads, crisp sidechained kick, and bright vocal chops',
    bpm: 126,
    keyScale: 'F Major',
    genre: 'House',
    mood: 'Uplifting',
    instrumental: false,
    lyrics: '[Intro]\n[Filtered chord swell]\n\n[Chorus]\nFollow the sun down into the blue\nNothing is louder than moving with you',
  },
];

export const INITIAL_LORAS: LoraAdapter[] = [
  {
    id: 'lora-analog-tape',
    name: 'Analog Tape Warmth',
    path: 'loras/analog_tape_v15.safetensors',
    baseModel: 'acestep-v15-base',
    scale: 0.7,
    enabled: false,
    description: 'Adds subtle harmonic saturation, softer transient edges, and vintage stereo width.',
  },
  {
    id: 'lora-cinematic-strings',
    name: 'Cinema Strings Ensemble',
    path: 'loras/cinema_strings_xl.safetensors',
    baseModel: 'acestep-v15-sft',
    scale: 0.85,
    enabled: false,
    description: 'Emphasizes wide orchestral legatos and natural concert-hall decay tails.',
  },
];

export interface TagCategory {
  id: string;
  label: string;
  target: 'lyrics' | 'prompt';
  proOnly?: boolean;
  tags: string[];
}

export const TAG_CATEGORIES: TagCategory[] = [
  {
    id: 'structure',
    label: 'Structure',
    target: 'lyrics',
    tags: [
      '[Intro]',
      '[Verse 1]',
      '[Verse 2]',
      '[Pre-Chorus]',
      '[Chorus]',
      '[Post-Chorus]',
      '[Bridge]',
      '[Instrumental]',
      '[Solo Section]',
      '[Drop]',
      '[Break]',
      '[Interlude]',
      '[Refrain]',
      '[Outro]',
      '[Big Finish]',
    ],
  },
  {
    id: 'persona',
    label: 'Persona & Voice',
    target: 'lyrics',
    tags: [
      '[Intimate, Breathless]',
      '[Powerful Belt, Anthemic]',
      '[Warm Baritone]',
      '[Airy Soprano]',
      '[Soft Falsetto]',
      '[Layered Harmonies]',
      '[Spoken Word]',
      '[Rhythmic Rap]',
      '[Whispered]',
      '[Choir Backing]',
    ],
  },
  {
    id: 'mood',
    label: 'Mood',
    target: 'prompt',
    tags: [
      'Uplifting',
      'Melancholic',
      'Euphoric',
      'Dreamy',
      'Nocturnal',
      'Bittersweet',
      'Brooding',
      'Triumphant',
      'Hypnotic',
      'Warm',
      'Cinematic',
      'Nostalgic',
    ],
  },
  {
    id: 'genre',
    label: 'Genre',
    target: 'prompt',
    tags: [
      'Pop',
      'Synthwave',
      'Indie Rock',
      'House',
      'Techno',
      'Lo-Fi',
      'Neo Soul',
      'Ambient',
      'Hyperpop',
      'Trap',
      'Future Bass',
      'Drum & Bass',
      'Alt Rock',
      'Jazz Fusion',
      'Downtempo',
      'R&B',
    ],
  },
  {
    id: 'energy',
    label: 'Energy',
    target: 'lyrics',
    proOnly: true,
    tags: [
      '[Build-up, Rising Tension]',
      '[Half-time Feel]',
      '[Driving Percussion]',
      '[Stripped Back]',
      '[Full Band Entry]',
      '[Explosive Chorus]',
      '[Fade to Silence]',
    ],
  },
  {
    id: 'instruments',
    label: 'Instruments & Stems',
    target: 'prompt',
    proOnly: true,
    tags: [
      '808 sub bass',
      'analog synth pads',
      'crisp live drums',
      'clean reverb guitar',
      'grand piano',
      'felt upright keys',
      'modular arpeggio',
      'chamber strings',
      'brass swells',
      'vinyl texture',
      'shimmer riser',
    ],
  },
  {
    id: 'production',
    label: 'Production & Mixing',
    target: 'prompt',
    proOnly: true,
    tags: [
      'wide stereo mix',
      'tape saturation',
      'sidechain compression',
      'plate reverb',
      'tight low end',
      'lo-fi bandpass',
      'dry intimate vocal',
      '48kHz studio master',
    ],
  },
];

// Deterministic seeded waveform generator for smooth, realistic DAW peaks
export function generateWaveform(seed: number, length = 128, energy = 0.8): number[] {
  const out: number[] = [];
  let s = seed * 9301 + 49297;
  const rand = () => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280;
  };
  for (let i = 0; i < length; i++) {
    const t = i / (length - 1);
    const introOutroEnv = Math.min(1, t * 7) * Math.min(1, (1 - t) * 6);
    const phraseEnv = 0.55 + 0.45 * Math.sin(t * Math.PI * 5 + seed * 0.4);
    const burst = 0.35 + 0.65 * rand();
    const val = Math.max(0.08, Math.min(1, (0.18 + introOutroEnv * phraseEnv * burst) * energy));
    out.push(Number(val.toFixed(3)));
  }
  return out;
}

export function createDefaultStems(trackSeed: number, instrumental: boolean): StemTrack[] {
  const make = (
    id: string,
    name: string,
    instrument: string,
    trackClass: AceTrackClass,
    color: string,
    vol: number,
    clips: { label: string; startBar: number; endBar: number; energy: number; seedOffset: number }[],
    automationPoints?: { bar: number; value: number }[]
  ): StemTrack => ({
    id: `${trackSeed}-${id}`,
    name,
    instrument,
    trackClass,
    color,
    volume: vol,
    pan: 0,
    muted: false,
    solo: false,
    automationPoints,
    clips: clips.map((c, idx) => ({
      id: `${trackSeed}-${id}-c${idx}`,
      label: c.label,
      startBar: c.startBar,
      endBar: c.endBar,
      waveform: generateWaveform(trackSeed + c.seedOffset + idx * 17, 72, c.energy),
    })),
  });

  const stems: StemTrack[] = [
    make('drums', 'Drums', '808 Kit', 'drums', '#9D6BFF', 0.88, [
      { label: 'Beat A', startBar: 1, endBar: 17, energy: 0.78, seedOffset: 11 },
      { label: 'Chorus Groove', startBar: 17, endBar: 49, energy: 0.96, seedOffset: 23 },
    ]),
    make('bass', 'Bass', 'Sub Station', 'bass', '#4B8BFF', 0.82, [
      { label: 'Sub Line', startBar: 1, endBar: 49, energy: 0.72, seedOffset: 31 },
    ]),
    make('synth', 'Synth Lead', 'Analog Glide', 'synth', '#27C6DA', 0.76, [
      { label: 'Hook Arp', startBar: 1, endBar: 17, energy: 0.84, seedOffset: 41 },
      { label: 'Main Lead', startBar: 17, endBar: 33, energy: 0.94, seedOffset: 47 },
      { label: 'Outro Glide', startBar: 33, endBar: 49, energy: 0.78, seedOffset: 53 },
    ]),
    make('chords', 'Chords', 'Dream Pad', 'keyboard', '#4ADE80', 0.68, [
      { label: 'Pad Intro', startBar: 1, endBar: 17, energy: 0.65, seedOffset: 61 },
      { label: 'Wide Chorus', startBar: 17, endBar: 33, energy: 0.82, seedOffset: 67 },
      { label: 'Sustain Tail', startBar: 33, endBar: 49, energy: 0.58, seedOffset: 71 },
    ]),
  ];

  if (!instrumental) {
    stems.push(
      make('vocals', 'Vocals', 'Lead Vocal', 'vocals', '#F6B73C', 0.9, [
        { label: 'Main Verse', startBar: 5, endBar: 17, energy: 0.72, seedOffset: 83 },
        { label: 'Chorus Hook', startBar: 17, endBar: 41, energy: 0.95, seedOffset: 89 },
      ])
    );
  }

  stems.push(
    make('guitar', 'Guitar', 'Clean Reverb', 'guitar', '#F97316', 0.64, [
      { label: 'Pluck Riff', startBar: 9, endBar: 29, energy: 0.7, seedOffset: 97 },
      { label: 'Ambient Strum', startBar: 29, endBar: 45, energy: 0.76, seedOffset: 103 },
    ]),
    make(
      'fx',
      'FX',
      'Noise Riser',
      'fx',
      '#F472B6',
      0.56,
      [
        { label: 'Riser In', startBar: 1, endBar: 17, energy: 0.6, seedOffset: 113 },
        { label: 'Lift Sweep', startBar: 29, endBar: 45, energy: 0.86, seedOffset: 127 },
      ],
      [
        { bar: 1, value: 0.25 },
        { bar: 17, value: 0.85 },
        { bar: 29, value: 0.35 },
        { bar: 41, value: 0.92 },
        { bar: 49, value: 0.15 },
      ]
    )
  );

  return stems;
}

export const INITIAL_TRACKS: StudioTrack[] = [
  {
    id: 'track-chasing-light',
    title: 'Chasing the Light',
    variationLabel: 'V1',
    genre: 'Pop',
    mood: 'Uplifting',
    themes: ['Journey', 'Night Drive'],
    bpm: 128,
    keyScale: 'C Major',
    timeSignature: '4/4',
    duration: 150,
    language: 'English',
    instrumental: false,
    coverUrl: COVER_IMAGES[0],
    prompt: 'Uplifting modern pop, crisp 808 kit, glowing analog synth pads, airy clean guitar, warm studio vocals, wide stereo mix',
    lyrics: `[Verse 1]
City lights are fading, stories in the rain
Chasing every moment, trying to break the chain
Hearts that beat together, lost but not alone
We keep on dreaming, we keep moving on

[Chorus]
This is our time, we're gonna shine
Together we rise, lighting up the night
No turning back, we'll find our way
With every heartbeat, we'll forever stay

[Verse 2]
Mountains high or oceans wide
We'll stand as one, side by side
Through the storms and through the fire
We'll be the spark, we'll take it higher`,
    waveform: generateWaveform(42, 148, 0.95),
    stems: createDefaultStems(42, false),
    liked: true,
    createdAt: '2026-12-30T11:20:00Z',
    modelId: 'acestep-v15-turbo',
    lmModelId: 'acestep-5Hz-lm-1.7B',
    taskType: 'text2music',
    inferenceSteps: 8,
    seed: 104218,
    source: 'preview',
    notes: 'Warm sidechain on chords during chorus entry. Ready to extract vocals for remix.',
  },
  {
    id: 'track-chasing-light-v2',
    title: 'Chasing the Light',
    variationLabel: 'V2',
    parentId: 'track-chasing-light',
    genre: 'Pop',
    mood: 'Dreamy',
    themes: ['Journey'],
    bpm: 128,
    keyScale: 'C Major',
    timeSignature: '4/4',
    duration: 148,
    language: 'English',
    instrumental: false,
    coverUrl: COVER_IMAGES[0],
    prompt: 'Dreamy pop alternate take, softer analog pads, reverb guitar arpeggios, intimate vocals',
    lyrics: `[Verse 1]
City lights are fading, stories in the rain
Chasing every moment, trying to break the chain
Hearts that beat together, lost but not alone
We keep on dreaming, we keep moving on

[Chorus]
This is our time, we're gonna shine
Together we rise, lighting up the night
No turning back, we'll find our way
With every heartbeat, we'll forever stay`,
    waveform: generateWaveform(77, 148, 0.86),
    stems: createDefaultStems(77, false),
    liked: false,
    createdAt: '2026-12-30T11:21:00Z',
    modelId: 'acestep-v15-turbo',
    lmModelId: 'acestep-5Hz-lm-1.7B',
    taskType: 'text2music',
    inferenceSteps: 8,
    seed: 104219,
    source: 'preview',
  },
  {
    id: 'track-midnight-drive',
    title: 'Midnight Drive',
    genre: 'Synthwave',
    mood: 'Nocturnal',
    themes: ['Night Drive', 'Freedom'],
    bpm: 118,
    keyScale: 'A Minor',
    timeSignature: '4/4',
    duration: 164,
    language: 'Instrumental',
    instrumental: true,
    coverUrl: COVER_IMAGES[1],
    prompt: 'Nocturnal synthwave instrumental, analog glide lead, pulsing sub bass, tape saturation, gated snare drums, coastal twilight',
    lyrics: `[Instrumental]
[Intro - Analog Pad Swell]
[Main Groove - Pulsing Bass & Gated Drums]
[Bridge - Arpeggiated Synth Glide]
[Outro - Fade into Ocean Air]`,
    waveform: generateWaveform(108, 148, 0.9),
    stems: createDefaultStems(108, true),
    liked: true,
    createdAt: '2026-12-30T10:15:00Z',
    modelId: 'acestep-v15-base',
    lmModelId: 'acestep-5Hz-lm-1.7B',
    taskType: 'text2music',
    inferenceSteps: 50,
    seed: 882411,
    source: 'preview',
    notes: 'Ideal candidate for Lego guitar overdub around bars 17–33.',
  },
  {
    id: 'track-room-402',
    title: 'Room 402',
    genre: 'Indie',
    mood: 'Melancholic',
    themes: ['Rain', 'Solitude'],
    bpm: 94,
    keyScale: 'D Minor',
    timeSignature: '4/4',
    duration: 138,
    language: 'English',
    instrumental: false,
    coverUrl: COVER_IMAGES[2],
    prompt: 'Intimate indie bedroom pop, felt upright piano, damp 808 pulse, close breathless vocal, rain ambience, warm plate reverb',
    lyrics: `[Intro]
[Synth swell, tight kick drum beat]
(Yeah, okay)

[Verse 1]
[Intimate, Breathless]
My sneakers wet from rain.
Hallway carpet smells like mothballs.
Room four-zero-two,
it's two in the morning.
My cracked-screen phone,
a dull glow in my palm.
I'm just standing here.

[Pre-Chorus]
[Build-up, Vocal punch]
And the air is too thin,
choking on the cheap perfume
and someone's half-empty glass.

[Chorus]
[Powerful Belt, Anthemic]
I don't belong in this room.
My socks are soaked through.
The 808 thumps in the walls,
but I'm just watching my breath
cold and hollow,
tied to a stranger's door.

[Verse 2]
[Intimate, Rhythmic]
Someone left a crumpled receipt
by the heavy wood-grain door.
My hands are shaking,
not scared, just tired.
Just staring at the floor.`,
    waveform: generateWaveform(213, 148, 0.8),
    stems: createDefaultStems(213, false),
    liked: true,
    createdAt: '2026-12-29T22:45:00Z',
    modelId: 'acestep-v15-sft',
    lmModelId: 'acestep-5Hz-lm-1.7B',
    taskType: 'text2music',
    inferenceSteps: 50,
    seed: 402091,
    source: 'preview',
    notes: 'Lyric arrangement calibrated with syllable gutter in Lyrics Lab.',
  },
  {
    id: 'track-glass-horizon',
    title: 'Glass Horizon',
    genre: 'Ambient',
    mood: 'Atmospheric',
    themes: ['Nature', 'Time'],
    bpm: 84,
    keyScale: 'F# Minor',
    timeSignature: '4/4',
    duration: 182,
    language: 'Instrumental',
    instrumental: true,
    coverUrl: COVER_IMAGES[3],
    prompt: 'Minimalist ambient electronica, felt keys, granular strings, long hall reverb, gentle dawn sub pulse',
    lyrics: `[Instrumental]`,
    waveform: generateWaveform(319, 148, 0.72),
    stems: createDefaultStems(319, true),
    liked: false,
    createdAt: '2026-12-29T18:05:00Z',
    modelId: 'acestep-v15-turbo',
    lmModelId: 'acestep-5Hz-lm-0.6B',
    taskType: 'text2music',
    inferenceSteps: 8,
    seed: 91234,
    source: 'preview',
  },
];

export function formatTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function formatDawTimecode(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const cs = Math.floor((safe % 1) * 100);
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}.${cs
    .toString()
    .padStart(2, '0')}`;
}

export function countSyllablesInLine(line: string): number {
  const trimmed = line.trim();
  if (!trimmed || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    return 0;
  }
  const clean = trimmed
    .toLowerCase()
    .replace(/[^a-z\s'-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  let total = 0;
  for (const word of clean) {
    const w = word.replace(/[^a-z]/g, '');
    if (!w) continue;
    if (w.length <= 3) {
      total += 1;
      continue;
    }
    const stripped = w.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '');
    const groups = stripped.match(/[aeiouy]{1,2}/g);
    total += groups ? groups.length : 1;
  }
  return total;
}
