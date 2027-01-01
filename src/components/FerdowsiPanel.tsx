/**
 * Ferdowsi mode in Lyrics Lab: ClueyLabs Ferdowsi Persian LLM engine
 * (optional download, isolated process/endpoint, VRAM lock, shutdown
 * after) + Shahnameh epic tools (motaqareb meter, masnavi rhyme, epic
 * diction, heroic templates, singability) as complement.
 */
import React, { useMemo, useState } from 'react';
import { profileFs } from '../lib/tauriBridge';
import {
  FERDOWSI_MODELS, cleanFerdowsiOutput, ferdowsiPreflight, ferdowsiPrompt, type FerdowsiTask,
} from '../lib/ferdowsi';
import {
  HEROIC_TEMPLATES, MOTAQAREB, checkEpicLine, checkMasnavi, epicDictionSuggestions,
  epicRewriteSuggestions, epicSingability,
} from '../lib/ferdowsiEpic';

interface Props {
  lyrics: string;
  onApplyLyrics: (text: string) => void;
  onNotify: (msg: string) => void;
  vramGb?: number;
  gpuBusy?: boolean;
}

const btnCls = 'px-3 py-2 rounded-md bg-white/[0.07] hover:bg-white/[0.12] text-xs text-white disabled:opacity-40';
const inputCls = 'bg-[#0F0F11] border border-white/[0.1] rounded-md px-3 py-2 text-xs text-[#ECECEF] focus:border-white/30 focus:outline-none';

export const FerdowsiPanel: React.FC<Props> = ({ lyrics, onApplyLyrics, onNotify, vramGb = 10, gpuBusy = false }) => {
  const [modelId, setModelId] = useState(FERDOWSI_MODELS[0].id);
  const [status, setStatus] = useState<any>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [topic, setTopic] = useState('');
  const [output, setOutput] = useState('');
  const model = FERDOWSI_MODELS.find((m) => m.id === modelId) || FERDOWSI_MODELS[0];
  const preflight = ferdowsiPreflight(model, {
    vramGb, musicRunning: gpuBusy, posterRunning: false, trainingRunning: false,
  });

  const lyricLines = useMemo(
    () => lyrics.split('\n').map((l) => l.trim()).filter((l) => l && !/^\[/.test(l)),
    [lyrics],
  );
  const singability = useMemo(() => epicSingability(lyricLines), [lyricLines]);
  const pairs = useMemo(() => checkMasnavi(lyricLines), [lyricLines]);

  const runTask = async (task: FerdowsiTask) => {
    if (!preflight.ok) { onNotify(`${preflight.message} ${preflight.alternative || ''}`); return; }
    setBusy(task);
    try {
      const prompt = ferdowsiPrompt(task, { topic, lyrics, syllablesPerLine: MOTAQAREB.syllables });
      const res = await profileFs('ferdowsi_generate', { id: '', prompt });
      const text = cleanFerdowsiOutput(res.output || '');
      setOutput(text);
      onNotify(`Ferdowsi answered via ${res.via || 'local runtime'} and shut down. Review, then apply.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Ferdowsi generation failed.');
    } finally { setBusy(null); }
  };

  return (
    <div className="border border-white/[0.08] rounded-lg p-4 space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-white">Ferdowsi — Persian lyrics engine</h3>
        <p className="text-[11px] text-[#94949D]">
          ClueyLabs Ferdowsi Persian LLM (GGUF, Apache-2.0). Optional download into checkpoints,
          isolated process or your Ollama/LM Studio endpoint, never together with music generation
          (VRAM lock), shuts down after each task. Iranian Persian generation, rewrite and
          meter/rhyme repair.
        </p>
      </div>
      <div className="flex flex-wrap gap-2 items-center">
        <select className={inputCls} value={modelId} onChange={(e) => setModelId(e.target.value as typeof modelId)}>
          {FERDOWSI_MODELS.map((m) => <option key={m.id} value={m.id}>{m.label} · ~{m.approxGb} GB</option>)}
        </select>
        <span className="text-[11px] text-[#71717A]">{model.note}</span>
      </div>
      <p className={`text-[11px] ${preflight.ok ? 'text-[#94949D]' : 'text-amber-300'}`}>
        {preflight.message}{preflight.alternative ? ` ${preflight.alternative}` : ''}
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={btnCls} onClick={async () => {
          try { setStatus(await profileFs('ferdowsi_status', { id: '' })); }
          catch (err) { onNotify(err instanceof Error ? err.message : 'Status failed.'); }
        }}>Check Ferdowsi</button>
        <button type="button" className={btnCls} disabled={busy === 'download' || !preflight.ok} onClick={async () => {
          setBusy('download');
          try {
            const r = await profileFs('ferdowsi_download', { id: '', repo: model.repo });
            onNotify(r.message || 'Downloaded.');
            setStatus(await profileFs('ferdowsi_status', { id: '' }));
          } catch (err) { onNotify(err instanceof Error ? err.message : 'Download failed.'); }
          setBusy(null);
        }}>{busy === 'download' ? 'Downloading into checkpoints…' : `Download ${model.label}`}</button>
      </div>
      {status && <p className="text-[11px] text-[#94949D]">{status.message}{status.models?.length ? ` Models: ${status.models.join(', ')}` : ''}</p>}
      <input className={`${inputCls} w-full`} value={topic} onChange={(e) => setTopic(e.target.value)}
        placeholder="موضوع ترانه (مثلاً: بازگشت پهلوان به شهر)" />
      <div className="flex flex-wrap gap-2">
        {([
          ['generate', 'Generate lyrics'],
          ['rewrite', 'Rewrite current'],
          ['repair-meter-rhyme', 'Repair meter/rhyme'],
          ['epic-rewrite', 'Epic (Shahnameh) rewrite'],
        ] as [FerdowsiTask, string][]).map(([task, label]) => (
          <button key={task} type="button" className={btnCls} disabled={!!busy} onClick={() => void runTask(task)}>
            {busy === task ? 'Ferdowsi is writing…' : label}
          </button>
        ))}
      </div>
      {output && (
        <div className="space-y-2">
          <pre className="whitespace-pre-wrap text-xs text-[#ECECEF] bg-[#0F0F11] border border-white/[0.08] rounded-md p-3" dir="rtl">{output}</pre>
          <button type="button" className={btnCls} onClick={() => { onApplyLyrics(output); onNotify('Ferdowsi lyrics applied.'); }}>
            Apply as lyrics
          </button>
        </div>
      )}

      <div className="border-t border-white/[0.08] pt-3 space-y-2">
        <h4 className="text-xs font-semibold text-white">Shahnameh epic tools — {MOTAQAREB.name} · {MOTAQAREB.pattern}</h4>
        <p className="text-[11px] text-[#94949D]">
          Singability {singability.score}/100 · {singability.notes.join(' ')}
          {pairs.length ? ` · Masnavi couplets rhyming: ${pairs.filter((p) => p.rhymes).length}/${pairs.length}` : ''}
        </p>
        <div className="space-y-1 max-h-[220px] overflow-y-auto">
          {lyricLines.slice(0, 24).map((line, i) => {
            const check = checkEpicLine(line);
            const diction = epicDictionSuggestions(line);
            const rewrites = epicRewriteSuggestions(line);
            return (
              <p key={i} className="text-[11px] text-[#94949D]" dir="rtl">
                <span className={check.fits ? 'text-emerald-300' : 'text-amber-300'}>{check.syllables} هجا</span>
                {' '}{line} — {check.advice}
                {diction.length ? ` | واژگان حماسی: ${diction.map((d) => `${d.word} ← ${d.alternatives.join('/')}`).join('، ')}` : ''}
                {rewrites.length ? ` | هم‌هجا: ${rewrites.map((r) => `${r.from} ← ${r.to}`).join('، ')}` : ''}
              </p>
            );
          })}
          {!lyricLines.length && <p className="text-[11px] text-[#71717A]">Write or generate lyrics; each line is checked against the Shahnameh meter here.</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {HEROIC_TEMPLATES.map((t) => (
            <button key={t.id} type="button" className={btnCls} onClick={() => {
              onApplyLyrics(`${t.structure.join('\n')}\n${t.opening}\n`);
              onNotify(`${t.label} template applied.`);
            }}>{t.label}</button>
          ))}
        </div>
      </div>
    </div>
  );
};
