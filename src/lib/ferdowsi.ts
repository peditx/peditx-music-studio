/**
 * Ferdowsi engine: ClueyLabs Ferdowsi Persian LLM (2B/4B/9B, GGUF,
 * Apache-2.0) as the lyrics brain — generation, rewrite, meter/rhyme
 * repair in Iranian Persian, and Persian chat understanding upgrade.
 * Optional explicit download into checkpoints/ferdowsi, isolated process
 * (llama.cpp runner if present, else the user's Ollama/LM Studio local
 * endpoint), VRAM lock like the poster model: never runs together with
 * music generation, shuts down after. Caps preflight always.
 */
export interface FerdowsiModelOption {
  id: '2b-q4' | '4b-q4' | '9b-q4';
  label: string;
  repo: string;
  approxGb: number;
  vramGb: number; // GPU offload estimate; CPU-only also works, slower
  note: string;
}
export const FERDOWSI_MODELS: FerdowsiModelOption[] = [
  { id: '2b-q4', label: 'Ferdowsi 2B Q4 (default)', repo: 'ClueyLabs/ferdowsi-2b-v1-GGUF', approxGb: 1.4, vramGb: 2, note: 'Fits every cap; fast on CPU, best default for lyrics.' },
  { id: '4b-q4', label: 'Ferdowsi 4B Q4', repo: 'ClueyLabs/ferdowsi-4b-v1-GGUF', approxGb: 2.6, vramGb: 3.5, note: 'Better Persian nuance; still fits a 10 GB card alone.' },
  { id: '9b-q4', label: 'Ferdowsi 9B Q4', repo: 'ClueyLabs/ferdowsi-9b-v1.1-GGUF', approxGb: 5.4, vramGb: 6.5, note: 'Flagship quality; only while music generation is off (VRAM lock).' },
];

export interface FerdowsiPreflight { ok: boolean; message: string; alternative?: string }
export function ferdowsiPreflight(model: FerdowsiModelOption, input: {
  vramGb: number; musicRunning: boolean; posterRunning: boolean; trainingRunning: boolean; freeDiskGb?: number | null;
}): FerdowsiPreflight {
  if (input.musicRunning || input.posterRunning || input.trainingRunning) {
    return { ok: false, message: 'Ferdowsi never runs together with music/poster/training (VRAM lock). It starts after, and shuts down when done.', alternative: 'Wait for the current job, or cancel it.' };
  }
  if (input.freeDiskGb != null && input.freeDiskGb - model.approxGb < 5) {
    return { ok: false, message: `${model.label} needs ~${model.approxGb} GB but the 5 GB disk reserve must stay.`, alternative: 'Free space or pick the 2B.' };
  }
  if (input.vramGb > 0 && model.vramGb > input.vramGb - 1) {
    return { ok: false, message: `${model.label} wants ~${model.vramGb} GB VRAM; this card has ${input.vramGb} GB.`, alternative: 'Pick Ferdowsi 2B Q4, or run CPU-only via Ollama.' };
  }
  return { ok: true, message: `${model.label}: ~${model.approxGb} GB download into checkpoints, isolated process, shuts down after.` };
}

export type FerdowsiTask = 'generate' | 'rewrite' | 'repair-meter-rhyme' | 'epic-rewrite' | 'chat-understand';

export function ferdowsiPrompt(task: FerdowsiTask, input: {
  topic?: string; lyrics?: string; style?: string; syllablesPerLine?: number; rhymeScheme?: string;
}): string {
  const base = 'تو فردوسی، موتور ترانه‌ی فارسی ایرانی هستی. فقط فارسی ایرانی طبیعی بنویس، بدون توضیح اضافه.';
  switch (task) {
    case 'generate':
      return `${base}\nیک ترانه‌ی کامل فارسی بساز. موضوع: ${input.topic || 'عشق و امید'}${input.style ? `، سبک: ${input.style}` : ''}. ساختار [Verse] و [Chorus] داشته باشد، هر مصرع حدود ${input.syllablesPerLine || 10} هجا، قافیه‌ی ${input.rhymeScheme || 'مثنوی (هر دو مصرع هم‌قافیه)'}.`;
    case 'rewrite':
      return `${base}\nاین ترانه را با همان معنا و همان تعداد هجای هر مصرع، روان‌تر و شاعرانه‌تر بازنویسی کن:\n${input.lyrics || ''}`;
    case 'repair-meter-rhyme':
      return `${base}\nوزن و قافیه‌ی این ترانه را درست کن؛ هر مصرع ${(input.syllablesPerLine || 11).toLocaleString('fa-IR')} هجا و قافیه‌ی ${input.rhymeScheme || 'مثنوی'} باشد. معنا حفظ شود:\n${input.lyrics || ''}`;
    case 'epic-rewrite':
      return `${base}\nاین متن را به زبان حماسی شاهنامه (بحر متقارب، هر مصرع ۱۱ هجا، مثنوی) برگردان؛ تعداد هجا حفظ شود:\n${input.lyrics || input.topic || ''}`;
    case 'chat-understand':
      return `${base}\nدرخواست کاربر را به یک دستور روشن استودیو تبدیل کن (ساخت/ویرایش/میکس) و کوتاه جواب بده:\n${input.topic || ''}`;
  }
}

/** Clean model output: strip think blocks, fences, leading chatter. */
export function cleanFerdowsiOutput(raw: string): string {
  return (raw || '')
    .replace(/<think>[\s\S]*?<\/think>/g, '')
    .replace(/```[a-z]*\n?/g, '')
    .trim();
}
