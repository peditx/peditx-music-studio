import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, MessageSquareText, SendHorizonal, X } from 'lucide-react';
import { gpuCapsForVram, maxDuration } from '../lib/gpuCaps';
import {
  instrumentDisplayName,
  parseStemChatCommand,
  resolveRegenerate,
  stemChatHelp,
  type StemChatAutomationCommand,
  type StemChatCommand,
  type StemChatEditCommand,
  type StemChatGpuCommand,
  type StemChatLang,
  type StemChatMessage,
  type StemChatRunResult,
} from '../lib/stemChat';
import type { AceModelSpec, StemTrack, StudioTrack } from '../types/studio';

interface StemChatPanelProps {
  track: StudioTrack;
  messages: StemChatMessage[];
  onMessagesChange: (messages: StemChatMessage[]) => void;
  onUpdateStems: (stems: StemTrack[]) => void;
  onRunCommand: (
    command: StemChatGpuCommand,
    onProgress: (message: string) => void
  ) => Promise<StemChatRunResult>;
  /** Audio-edit commands (cut/pitch/reverse/undo...) handled by Stems Studio. */
  onEditCommand?: (command: StemChatEditCommand) => Promise<string> | string;
  onMixCommand?: (command: Extract<StemChatCommand, { kind: 'mix' }>) => Promise<string> | string;
  onFxCommand?: (command: Extract<StemChatCommand, { kind: 'fx' }>) => Promise<string> | string;
  /** Automation envelope commands handled by Stems Studio (undoable). */
  onAutomationCommand?: (command: StemChatAutomationCommand) => Promise<string> | string;
  /** Chord guidance text that will ride along in the Lego prompt/caption. */
  chordGuidance?: string;
  activeModel: AceModelSpec;
  apiStatus: 'disconnected' | 'checking' | 'connected' | 'error';
  vramGb: number;
  onClose?: () => void;
}

const EXAMPLES = [
  'یه گیتار آکوستیک گرم اضافه کن',
  'درامز و بیس اضافه کن',
  'وکال رو جدا کن',
  'از ثانیه ۱۰ تا ۲۰ رو حذف کن',
  'پیچ گیتار رو دو نیم‌پرده بالا ببر',
  'صدای گیتار رو آخرش کم کن',
  'add warm acoustic guitar',
];

function newId(): string {
  return `chat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export const StemChatPanel: React.FC<StemChatPanelProps> = ({
  track,
  messages,
  onMessagesChange,
  onUpdateStems,
  onRunCommand,
  onEditCommand,
  onMixCommand,
  onFxCommand,
  onAutomationCommand,
  chordGuidance,
  activeModel,
  apiStatus,
  vramGb,
  onClose,
}) => {
  const [input, setInput] = useState('');
  const [pending, setPending] = useState<StemChatGpuCommand | null>(null);
  const [running, setRunning] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, pending, running]);

  const append = (message: Omit<StemChatMessage, 'id' | 'at'>) => {
    const next = [...messagesRef.current, { ...message, id: newId(), at: Date.now() }];
    messagesRef.current = next;
    onMessagesChange(next.slice(-200));
    return next[next.length - 1];
  };

  const patchMessage = (id: string, patch: Partial<StemChatMessage>) => {
    const next = messagesRef.current.map((m) => (m.id === id ? { ...m, ...patch } : m));
    messagesRef.current = next;
    onMessagesChange(next);
  };

  const blockers = useMemo(() => {
    if (!pending) return [] as string[];
    const list: string[] = [];
    const fa = pending.lang === 'fa';
    if (!track.audioUrl || track.source === 'demo') {
      list.push(
        fa
          ? 'این ترک صدای واقعی ندارد؛ اول یک ترک بساز یا صدا وارد کن.'
          : 'This track has no real audio yet; generate a track or import audio first.'
      );
    }
    if (apiStatus !== 'connected') {
      list.push(
        fa
          ? 'بک‌اند وصل نیست؛ سرویس را از Setup & Control روشن کن.'
          : 'Backend is not connected; start the service from Setup & Control.'
      );
    }
    if (!activeModel.supportsTasks.includes(pending.task)) {
      list.push(
        fa
          ? `مدل فعال (${activeModel.id}) این کار را ندارد؛ در Models مدل acestep-v15-base را انتخاب کن.`
          : `The active model (${activeModel.id}) cannot do this; select acestep-v15-base in Models.`
      );
    }
    if (vramGb > 0 && vramGb < activeModel.vramMinGb) {
      list.push(
        fa
          ? `این مدل حداقل ${activeModel.vramMinGb} گیگ VRAM می‌خواهد و کارت تو ${vramGb.toFixed(1)} گیگ است.`
          : `This model needs at least ${activeModel.vramMinGb} GB VRAM; this GPU has ${vramGb.toFixed(1)} GB.`
      );
    }
    const caps = gpuCapsForVram(vramGb);
    if (caps && track.duration > maxDuration(caps, false)) {
      list.push(
        fa
          ? `طول ترک (${Math.round(track.duration)} ثانیه) از سقف ${caps.tier} برای این کارت بیشتر است.`
          : `Track length (${Math.round(track.duration)}s) exceeds the ${caps.tier} cap for this GPU.`
      );
    }
    return list;
  }, [pending, track, apiStatus, activeModel, vramGb]);

  const findStem = (trackClass: string): StemTrack | undefined => {
    const matches = track.stems.filter((s) => s.trackClass === trackClass);
    return matches[matches.length - 1];
  };

  const applyMixer = (command: Extract<StemChatCommand, { kind: 'mixer' }>) => {
    const fa = command.lang === 'fa';
    const instrument = command.instruments[0];
    const stem = findStem(instrument.trackClass);
    if (!stem) {
      append({
        role: 'assistant',
        text: fa
          ? `استیم ${instrument.labelFa} روی این ترک نیست که تنظیمش کنم. اول با «${instrument.labelFa} اضافه کن» بسازش یا جداش کن.`
          : `There is no ${instrument.labelEn} stem on this track yet. Add or extract it first.`,
      });
      return;
    }
    let stems = track.stems;
    let reply = '';
    const name = stem.name;
    switch (command.action) {
      case 'gain_down': {
        const volume = Math.max(0, Math.round((stem.volume - command.amount) * 100) / 100);
        stems = stems.map((s) => (s.id === stem.id ? { ...s, volume, muted: false } : s));
        reply = fa ? `صدای ${name} شد ${Math.round(volume * 100)}٪.` : `${name} volume is now ${Math.round(volume * 100)}%.`;
        break;
      }
      case 'gain_up': {
        const volume = Math.min(1, Math.round((stem.volume + command.amount) * 100) / 100);
        stems = stems.map((s) => (s.id === stem.id ? { ...s, volume, muted: false } : s));
        reply = fa ? `صدای ${name} شد ${Math.round(volume * 100)}٪.` : `${name} volume is now ${Math.round(volume * 100)}%.`;
        break;
      }
      case 'mute':
        stems = stems.map((s) => (s.id === stem.id ? { ...s, muted: true } : s));
        reply = fa ? `${name} بی‌صدا شد.` : `${name} muted.`;
        break;
      case 'unmute':
        stems = stems.map((s) => (s.id === stem.id ? { ...s, muted: false } : s));
        reply = fa ? `${name} از بی‌صدا درآمد.` : `${name} unmuted.`;
        break;
      case 'solo':
        stems = stems.map((s) => (s.id === stem.id ? { ...s, solo: true, muted: false } : s));
        reply = fa ? `فقط ${name} پخش می‌شود (سولو).` : `Soloing ${name}.`;
        break;
      case 'unsolo':
        stems = stems.map((s) => (s.id === stem.id ? { ...s, solo: false } : s));
        reply = fa ? `سولوی ${name} برداشته شد.` : `${name} solo off.`;
        break;
      case 'remove':
        stems = stems.filter((s) => s.id !== stem.id);
        reply = fa
          ? `لین ${name} حذف شد. فایل اصلی آهنگ دست نخورده است.`
          : `${name} lane removed. The original audio file is untouched.`;
        break;
    }
    onUpdateStems(stems);
    append({ role: 'assistant', text: reply });
  };

  const submit = async (rawText?: string) => {
    const text = (rawText ?? input).trim();
    if (!text || running) return;
    setInput('');
    append({ role: 'user', text });
    const command = parseStemChatCommand(text);

    if (command.kind === 'help' || command.kind === 'unknown') {
      append({ role: 'assistant', text: stemChatHelp(command.lang) });
      return;
    }
    if (command.kind === 'mixer') {
      applyMixer(command);
      return;
    }
    if (command.kind === 'automation') {
      try {
        const message = onAutomationCommand ? await onAutomationCommand(command) : null;
        append({
          role: 'assistant',
          text:
            message ||
            (command.lang === 'fa'
              ? 'اتومیشن اینجا قابل اجرا نیست؛ اول یک استم واقعی انتخاب کن.'
              : 'Automation cannot run here yet; select a real stem first.'),
        });
      } catch (err) {
        append({
          role: 'assistant',
          text: err instanceof Error ? err.message : String(err),
          status: 'error',
        });
      }
      return;
    }
    if (command.kind === 'mix' || command.kind === 'fx') {
      const handler = command.kind === 'mix' ? onMixCommand : onFxCommand;
      if (!handler) {
        append({
          role: 'assistant',
          text:
            command.lang === 'fa'
              ? 'این دستور در این نسخه فعال نیست.'
              : 'That command is not available in this build.',
        });
        return;
      }
      try {
        append({ role: 'assistant', text: await handler(command as never) });
      } catch (err) {
        append({
          role: 'assistant',
          text: err instanceof Error ? err.message : String(err),
          status: 'error',
        });
      }
      return;
    }
    if (command.kind === 'edit') {
      try {
        const message = onEditCommand ? await onEditCommand(command) : null;
        append({
          role: 'assistant',
          text:
            message ||
            (command.lang === 'fa'
              ? 'این دستور ویرایش اینجا قابل اجرا نیست؛ اول یک استم واقعی انتخاب کن.'
              : 'That edit cannot run here yet; select a real stem first.'),
        });
      } catch (err) {
        append({
          role: 'assistant',
          text: err instanceof Error ? err.message : String(err),
          status: 'error',
        });
      }
      return;
    }
    if (command.kind === 'regenerate') {
      const last = [...messagesRef.current].reverse().find((m) => m.command)?.command;
      const resolved = resolveRegenerate(command, last);
      if (!resolved) {
        append({
          role: 'assistant',
          text:
            command.lang === 'fa'
              ? 'هنوز استمی با چت نساخته‌ای که دوباره بسازمش. اول مثلاً بگو «یه گیتار گرم اضافه کن».'
              : 'No chat-made stem to regenerate yet. First say e.g. "add warm guitar".',
        });
        return;
      }
      setPending(resolved);
      return;
    }
    if (command.kind === 'gpu') setPending(command);
  };

  const runPending = async () => {
    if (!pending || running || blockers.length) return;
    const command = pending;
    setPending(null);
    setRunning(true);
    const fa = command.lang === 'fa';
    const progress = append({
      role: 'assistant',
      text: fa ? 'در حال ارسال به موتور…' : 'Sending to the engine…',
      command,
      status: 'running',
    });
    try {
      const result = await onRunCommand(command, (message) => {
        patchMessage(progress.id, { text: message });
      });
      patchMessage(progress.id, {
        text: result.message,
        status: result.ok ? 'done' : 'error',
      });
    } catch (err) {
      patchMessage(progress.id, {
        text: err instanceof Error ? err.message : String(err),
        status: 'error',
      });
    } finally {
      setRunning(false);
    }
  };

  const cancelPending = () => {
    if (!pending) return;
    append({
      role: 'assistant',
      text: pending.lang === 'fa' ? 'لغو شد؛ چیزی روی GPU اجرا نشد.' : 'Cancelled; nothing ran on the GPU.',
      status: 'cancelled',
    });
    setPending(null);
  };

  const caps = gpuCapsForVram(vramGb);

  return (
    <div className="flex flex-col h-full min-h-0 bg-[#0F0F11] text-white">
      <div className="flex items-center justify-between gap-2 px-3 py-2.5 border-b border-white/[0.08] shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <MessageSquareText className="w-4 h-4 text-[#67CE9A] shrink-0" />
          <div className="min-w-0">
            <div className="text-xs font-semibold truncate">Stem Chat</div>
            <div className="text-[10px] text-[#71717A] truncate">
              Lego · Complete · Extract · Mixer — local commands, no cloud
            </div>
          </div>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Stem Chat"
            className="p-1.5 rounded-md text-[#A1A1AA] hover:text-white hover:bg-white/[0.06]"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-2.5">
        {messages.length === 0 && (
          <div className="text-xs leading-6 text-[#A1A1AA]" dir="auto">
            با جمله به آهنگت ساز اضافه کن، استم جدا کن یا میکسر را تنظیم کن. قبل از هر اجرای
            GPU تأیید می‌گیرم.
            <div className="mt-2 flex flex-wrap gap-1.5">
              {EXAMPLES.map((example) => (
                <button
                  key={example}
                  type="button"
                  onClick={() => submit(example)}
                  className="px-2 py-1 rounded-full text-[11px] bg-white/[0.05] border border-white/[0.09] text-[#D4D4D8] hover:bg-white/[0.1]"
                  dir="auto"
                >
                  {example}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((message) => (
          <div
            key={message.id}
            className={`flex ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}
          >
            <div
              dir="auto"
              className={`max-w-[92%] whitespace-pre-wrap rounded-2xl px-3 py-2 text-xs leading-6 ${
                message.role === 'user'
                  ? 'bg-[#F4F4F5] text-[#09090B] rounded-br-md'
                  : message.status === 'error'
                    ? 'bg-[#E5484D]/15 border border-[#E5484D]/35 text-[#FECACA] rounded-bl-md'
                    : 'bg-[#1C1C20] border border-white/[0.07] text-[#E4E4E7] rounded-bl-md'
              }`}
            >
              {message.status === 'running' && (
                <Loader2 className="inline w-3.5 h-3.5 mr-1.5 animate-spin align-[-2px]" />
              )}
              {message.text}
            </div>
          </div>
        ))}

        {pending && (
          <div className="rounded-xl border border-[#30A46C]/35 bg-[#30A46C]/[0.07] p-3 space-y-2" dir="auto">
            <div className="text-xs font-semibold text-white">
              {pending.lang === 'fa' ? 'تأیید اجرا روی GPU' : 'Confirm GPU run'}
              {pending.regenerate
                ? pending.lang === 'fa'
                  ? ' — نسخه‌ی جدید (Take)'
                  : ' — new take'
                : ''}
            </div>
            <dl className="text-[11px] leading-5 text-[#D4D4D8] space-y-1">
              <div>
                <dt className="inline text-[#71717A]">{pending.lang === 'fa' ? 'کار: ' : 'Task: '}</dt>
                <dd className="inline font-mono">{pending.task}</dd>
              </div>
              <div>
                <dt className="inline text-[#71717A]">{pending.lang === 'fa' ? 'ساز: ' : 'Instrument: '}</dt>
                <dd className="inline">
                  {pending.instruments
                    .map((i) => instrumentDisplayName(i, pending.lang))
                    .join(pending.lang === 'fa' ? ' و ' : ' and ')}
                </dd>
              </div>
              <div>
                <dt className="inline text-[#71717A]">{pending.lang === 'fa' ? 'توضیح ارسالی: ' : 'Prompt sent: '}</dt>
                <dd className="inline" dir="ltr">
                  {pending.stylePrompt}
                </dd>
              </div>
              <div>
                <dt className="inline text-[#71717A]">{pending.lang === 'fa' ? 'مدل: ' : 'Model: '}</dt>
                <dd className="inline font-mono">{activeModel.id}</dd>
                {caps && (
                  <span className="text-[#71717A]">
                    {' '}· {caps.tier} · {vramGb.toFixed(1)} GB VRAM
                  </span>
                )}
              </div>
            </dl>
            {chordGuidance && (pending.task === 'lego' || pending.task === 'complete') && (
              <p className="text-[11px] leading-5 text-[#A1A1AA]">
                {pending.lang === 'fa'
                  ? 'راهنمای آکورد (تضمین هارمونی نیست، متن راهنما برای مدل است): '
                  : 'Chord guidance (steers harmony, not a guarantee): '}
                <span className="font-mono" dir="ltr">{chordGuidance}</span>
              </p>
            )}
            {pending.timingNote && (
              <p className="text-[11px] leading-5 text-[#FCD34D]">
                {pending.lang === 'fa'
                  ? `نکته: مدل ساز را برای کل ترک می‌سازد و نمی‌تواند فقط از ثانیه‌ی ${pending.timingStartSec} شروع کند. اگر اجرا کنی، استم کامل ساخته می‌شود و بعد می‌توانی با ویرایش، بخش اضافی را حذف یا بی‌صدا کنی.`
                  : `Note: the model generates the instrument for the whole track; it cannot start only at ${pending.timingStartSec}s. The full stem will be created, then you can trim or silence the extra part with editing.`}
              </p>
            )}
            {blockers.map((blocker) => (
              <p key={blocker} className="text-[11px] leading-5 text-[#FCA5A5]">
                {blocker}
              </p>
            ))}
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => void runPending()}
                disabled={running || blockers.length > 0}
                className="flex-1 py-1.5 rounded-lg text-xs font-semibold bg-[#F4F4F5] text-[#09090B] disabled:opacity-40"
              >
                {pending.lang === 'fa' ? 'اجرا کن' : 'Run'}
              </button>
              <button
                type="button"
                onClick={cancelPending}
                disabled={running}
                className="px-3 py-1.5 rounded-lg text-xs bg-white/[0.06] text-[#D4D4D8] disabled:opacity-40"
              >
                {pending.lang === 'fa' ? 'لغو' : 'Cancel'}
              </button>
            </div>
          </div>
        )}
      </div>

      <form
        className="shrink-0 border-t border-white/[0.08] p-2.5 flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          rows={2}
          dir="auto"
          placeholder="یه گیتار گرم اضافه کن… / add warm guitar…"
          aria-label="Stem Chat command"
          className="flex-1 min-w-0 resize-none rounded-xl bg-[#09090A] border border-white/[0.1] px-3 py-2 text-xs leading-5 text-white placeholder:text-[#63636C] outline-none focus:border-white/30"
        />
        <button
          type="submit"
          disabled={running || !input.trim()}
          aria-label="Send Stem Chat command"
          className="p-2.5 rounded-xl bg-[#F4F4F5] text-[#09090B] disabled:opacity-40"
        >
          {running ? <Loader2 className="w-4 h-4 animate-spin" /> : <SendHorizonal className="w-4 h-4" />}
        </button>
      </form>
    </div>
  );
};
