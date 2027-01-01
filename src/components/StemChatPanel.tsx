import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, MessageSquareText, SendHorizonal, X } from 'lucide-react';
import { gpuCapsForVram, maxDuration } from '../lib/gpuCaps';
import {
  chatStyleOf,
  converseStudioChat,
  instrumentDisplayName,
  parseStemChatCommand,
  resolveRegenerate,
  stemChatHelp,
  studioChatFallback,
  type ChatStyle,
  type StudioChatContext,
  type StemChatAutomationCommand,
  type StemChatAutoTuneCommand,
  type StemChatCommand,
  type StemChatEditCommand,
  type StemChatGpuCommand,
  type StemChatMessage,
  type StemChatRunResult,
  type StemChatPosterCommand,
  type StemChatSidechainCommand,
  type StemChatVocalCommand,
} from '../lib/stemChat';
import type { AceModelSpec, StemTrack, StudioTrack } from '../types/studio';
import { profileFs } from '../lib/tauriBridge';
import { cleanFerdowsiOutput, ferdowsiPrompt } from '../lib/ferdowsi';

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
  onSidechainCommand?: (command: StemChatSidechainCommand) => Promise<string> | string;
  /** Auto-tune / vocal preset commands handled by Stems Studio. */
  onAutoTuneCommand?: (command: StemChatAutoTuneCommand) => Promise<string> | string;
  onVocalCommand?: (command: StemChatVocalCommand) => Promise<string> | string;
  onPosterCommand?: (command: StemChatPosterCommand) => Promise<string> | string;
  onProfileCommand?: (query: string) => Promise<string> | string;
  /** Chord guidance text that will ride along in the Lego prompt/caption. */
  chordGuidance?: string;
  activeModel: AceModelSpec;
  apiStatus: 'disconnected' | 'checking' | 'connected' | 'error';
  vramGb: number;
  onClose?: () => void;
  jobRunning?: boolean;
  onCancelJob?: () => void;
  selectedStemName?: string;
}

const EXAMPLES = [
  'یه حس غمگین‌تر می‌خوام',
  'وکالم تو موزیک گمه',
  'chi pishnahad midi?',
  'add warm acoustic guitar',
  'auto tune the vocal',
  'چی پیشنهاد می‌دی؟',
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
  onSidechainCommand,
  onAutoTuneCommand,
  onVocalCommand,
  onPosterCommand,
  onProfileCommand,
  chordGuidance,
  activeModel,
  apiStatus,
  vramGb,
  onClose,
  jobRunning,
  onCancelJob,
  selectedStemName,
}) => {
  const [input, setInput] = useState('');
  const [pending, setPending] = useState<StemChatGpuCommand | null>(null);
  const [plan, setPlan] = useState<{ command: StemChatCommand; label: string; style: ChatStyle } | null>(null);
  const lastCommandRef = useRef<StemChatCommand | undefined>(
    [...messages].reverse().find((m) => m.command)?.command
  );
  const [running, setRunning] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, pending, plan, running]);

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
    if (!track.audioUrl) {
      list.push('This track has no real audio yet; generate a track or import audio first.');
    }
    // Backend status can be stale; the runner health-checks for real and
    // reports the exact error, so do not hard-block on apiStatus here.
    if (!activeModel.supportsTasks.includes(pending.task)) {
      list.push(`The active model (${activeModel.id}) cannot do this; select acestep-v15-base in Models.`);
    }
    if (vramGb > 0 && vramGb < activeModel.vramMinGb) {
      list.push(`This model needs at least ${activeModel.vramMinGb} GB VRAM; this GPU has ${vramGb.toFixed(1)} GB.`);
    }
    const caps = gpuCapsForVram(vramGb);
    if (caps && track.duration > maxDuration(caps, false)) {
      list.push(`Track length (${Math.round(track.duration)}s) exceeds the ${caps.tier} cap for this GPU.`);
    }
    return list;
  }, [pending, track, apiStatus, activeModel, vramGb]);

  const findStem = (trackClass: string): StemTrack | undefined => {
    const matches = track.stems.filter((s) => s.trackClass === trackClass);
    return matches[matches.length - 1];
  };

  const applyMixer = (command: Extract<StemChatCommand, { kind: 'mixer' }>) => {
    const instrument = command.instruments[0];
    const stem = findStem(instrument.trackClass);
    if (!stem) {
      append({
        role: 'assistant',
        text: `There is no ${instrument.labelEn} stem on this track yet. Add or extract it first.`,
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
        reply = `${name} volume is now ${Math.round(volume * 100)}%.`;
        break;
      }
      case 'gain_up': {
        const volume = Math.min(1, Math.round((stem.volume + command.amount) * 100) / 100);
        stems = stems.map((s) => (s.id === stem.id ? { ...s, volume, muted: false } : s));
        reply = `${name} volume is now ${Math.round(volume * 100)}%.`;
        break;
      }
      case 'mute':
        stems = stems.map((s) => (s.id === stem.id ? { ...s, muted: true } : s));
        reply = `${name} muted.`;
        break;
      case 'unmute':
        stems = stems.map((s) => (s.id === stem.id ? { ...s, muted: false } : s));
        reply = `${name} unmuted.`;
        break;
      case 'solo':
        stems = stems.map((s) => (s.id === stem.id ? { ...s, solo: true, muted: false } : s));
        reply = `Soloing ${name}.`;
        break;
      case 'unsolo':
        stems = stems.map((s) => (s.id === stem.id ? { ...s, solo: false } : s));
        reply = `${name} solo off.`;
        break;
      case 'remove':
        stems = stems.filter((s) => s.id !== stem.id);
        reply = `${name} lane removed. The original audio file is untouched.`;
        break;
    }
    onUpdateStems(stems);
    append({ role: 'assistant', text: reply });
  };

  const undoHint = (style: ChatStyle) =>
    style === 'fa'
      ? ' اگه خوشت نیومد بگو «برگردون» یا Ctrl+Z بزن.'
      : style === 'finglish'
        ? ' Age khoshet nayumad bego "bargardoon" ya Ctrl+Z bezan.'
        : ' Say "undo" or press Ctrl+Z if you do not like it.';

  const executeCommand = async (command: StemChatCommand, style: ChatStyle) => {
    lastCommandRef.current = command;
    if (command.kind === 'vocal') {
      try {
        const message = onVocalCommand ? await onVocalCommand(command) : null;
        append({ role: 'assistant', text: (message || 'Vocal tools cannot run here yet; add a vocal lane first.') + (message ? undoHint(style) : '') });
      } catch (err) {
        append({ role: 'assistant', text: err instanceof Error ? err.message : String(err), status: 'error' });
      }
      return;
    }
    if (command.kind === 'profile') {
      const message = onProfileCommand ? await onProfileCommand(command.query) : null;
      append({ role: 'assistant', text: message || 'Training profiles live in Training → Profiles. Name one, train it, then call it here by name.' });
      return;
    }
    if (command.kind === 'poster') {
      try {
        const message = onPosterCommand ? await onPosterCommand(command) : null;
        append({ role: 'assistant', text: message || 'Poster panel is in Studio -> Poster.' });
      } catch (err) {
        append({ role: 'assistant', text: err instanceof Error ? err.message : String(err), status: 'error' });
      }
      return;
    }
    if (command.kind === 'autotune') {
      try {
        const message = onAutoTuneCommand ? await onAutoTuneCommand(command) : null;
        append({
          role: 'assistant',
          text: (message || 'Auto-tune cannot run here yet; select a vocal lane first.') + (message ? undoHint(style) : ''),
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
    if (command.kind === 'mixer') {
      applyMixer(command);
      return;
    }
    if (command.kind === 'sidechain') {
      try {
        const message = onSidechainCommand ? await onSidechainCommand(command) : null;
        append({
          role: 'assistant',
          text: (message || 'Sidechain needs a source and target lane with audio first.') + (message ? undoHint(style) : ''),
        });
      } catch (err) {
        append({ role: 'assistant', text: err instanceof Error ? err.message : String(err), status: 'error' });
      }
      return;
    }
    if (command.kind === 'automation') {
      try {
        const message = onAutomationCommand ? await onAutomationCommand(command) : null;
        append({
          role: 'assistant',
          text:
            (message || 'Automation cannot run here yet; select a real stem first.') +
            (message ? undoHint(style) : ''),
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
          text: 'That command is not available in this build.',
        });
        return;
      }
      try {
        append({ role: 'assistant', text: (await handler(command as never)) + undoHint(style) });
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
            (message || 'That edit cannot run here yet; select a real stem first.') +
            (message ? undoHint(style) : ''),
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
      const last = lastCommandRef.current;
      const resolved = resolveRegenerate(command, last?.kind === 'gpu' ? last : undefined);
      if (!resolved) {
        append({
          role: 'assistant',
          text: style === 'fa' ? 'هنوز چیزی نساختم که دوباره بسازمش؛ اول بگو مثلاً «یه گیتار گرم اضافه کن».' : 'Nothing made yet to redo — first ask for something, like a warm guitar.',
        });
        return;
      }
      setPending(resolved);
      return;
    }
    if (command.kind === 'gpu') setPending(command);
  };


  const chatContext = (): StudioChatContext => ({
    trackTitle: track.title,
    hasAudio: Boolean(track.audioUrl),
    durationSec: track.duration,
    bpm: track.bpm,
    keyScale: track.keyScale,
    laneNames: track.stems.map((x) => x.name),
    realLaneCount: track.stems.filter((x) => x.customAudioUrl).length,
    selectedLaneName: selectedStemName,
    backendStatus: apiStatus,
    modelId: activeModel.id,
    lastCommand: lastCommandRef.current,
  });

  const submit = async (rawText?: string) => {
    const text = (rawText ?? input).trim();
    if (!text || running) return;
    setInput('');
    setPlan(null);
    append({ role: 'user', text });
    const style = chatStyleOf(text);
    // Conversation first: greetings, questions about this song, vague
    // wishes and follow-ups get a human answer / one-tap plan.
    const reply = converseStudioChat(text, chatContext());
    if (reply) {
      append({ role: 'assistant', text: reply.text });
      if (reply.plan) setPlan({ command: reply.plan, label: reply.planLabel || 'Do it', style: reply.style });
      return;
    }
    const command = parseStemChatCommand(text);
    if (command.kind === 'help') {
      append({ role: 'assistant', text: stemChatHelp(style === 'en' ? 'en' : 'fa') });
      return;
    }
    if (command.kind === 'unknown') {
      // Ferdowsi upgrade: when the Persian LLM is downloaded, let it
      // understand free-form Persian chat; deterministic fallback otherwise.
      try {
        const status = await profileFs('ferdowsi_status', { id: '' });
        if (status?.models?.length) {
          const res = await profileFs('ferdowsi_generate', {
            id: '', prompt: ferdowsiPrompt('chat-understand', { topic: text }),
          });
          const answer = cleanFerdowsiOutput(res.output || '');
          if (answer) { append({ role: 'assistant', text: answer }); return; }
        }
      } catch { /* fall through to deterministic chat */ }
      append({ role: 'assistant', text: studioChatFallback(text, chatContext()).text });
      return;
    }
    await executeCommand(command, style);
  };

  const confirmPlan = async () => {
    if (!plan || running) return;
    const current = plan;
    setPlan(null);
    await executeCommand(current.command, current.style);
  };

  const dismissPlan = () => {
    if (!plan) return;
    append({
      role: 'assistant',
      text:
        plan.style === 'fa'
          ? 'باشه، انجامش نمی‌دم. هر وقت خواستی بگو.'
          : plan.style === 'finglish'
            ? 'Bashe, anjamesh nemidam. Har vaght khasti bego.'
            : 'Okay, I will not do it. Just say the word when you want it.',
      status: 'cancelled',
    });
    setPlan(null);
  };

  const runPending = async () => {
    if (!pending || running || blockers.length) return;
    const command = pending;
    setPending(null);
    setRunning(true);
    const progress = append({
      role: 'assistant',
      text: 'Sending to the engine…',
      command,
      status: 'running',
    });
    try {
      const result = await onRunCommand(command, (message) => {
        patchMessage(progress.id, { text: message });
      });
      patchMessage(progress.id, {
        text: result.message,
        status: result.cancelled ? 'cancelled' : result.ok ? 'done' : 'error',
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
      text: 'Cancelled; nothing ran on the GPU.',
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
            <div className="text-xs font-semibold truncate">Studio Chat</div>
            <div className="text-[10px] text-[#71717A] truncate">
              Talk to me like a producer — Persian, Finglish or English, all local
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
            سلام! مثل یه پرودیوسر باهام حرف بزن — فارسی، فینگلیش یا انگلیسی.
            بگو چه حسی می‌خوای، چی اذیتت می‌کنه، یا از خود آهنگ بپرس؛ قبل از هر
            اجرای سنگین روی GPU ازت تأیید می‌گیرم.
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
              {message.status === 'running' && jobRunning && onCancelJob && (
                <button
                  type="button"
                  onClick={onCancelJob}
                  className="block mt-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold bg-[#E5484D]/20 border border-[#E5484D]/45 text-[#FFD7D9]"
                >
                  Cancel job
                </button>
              )}
            </div>
          </div>
        ))}

        {plan && (
          <div className="rounded-xl border border-[#30A46C]/35 bg-[#30A46C]/[0.07] p-3 space-y-2" dir="auto">
            <div className="text-xs font-semibold text-white">{plan.label}</div>
            <div className="flex gap-2">
              <button type="button" onClick={() => void confirmPlan()} disabled={running}
                className="flex-1 py-1.5 rounded-lg text-xs font-semibold bg-[#F4F4F5] text-[#09090B] disabled:opacity-40">
                {plan.style === 'fa' ? 'آره، انجامش بده' : plan.style === 'finglish' ? 'Are, anjamesh bede' : 'Yes, do it'}
              </button>
              <button type="button" onClick={dismissPlan} disabled={running}
                className="px-3 py-1.5 rounded-lg text-xs bg-white/[0.06] text-[#D4D4D8] disabled:opacity-40">
                {plan.style === 'fa' ? 'نه، فعلاً نه' : plan.style === 'finglish' ? 'Na, felan na' : 'Not now'}
              </button>
            </div>
          </div>
        )}

        {pending && (
          <div className="rounded-xl border border-[#30A46C]/35 bg-[#30A46C]/[0.07] p-3 space-y-2" dir="auto">
            <div className="text-xs font-semibold text-white">
              Confirm GPU run
              {pending.regenerate ? ' — new take' : ''}
            </div>
            <dl className="text-[11px] leading-5 text-[#D4D4D8] space-y-1">
              <div>
                <dt className="inline text-[#71717A]">Task: </dt>
                <dd className="inline font-mono">{pending.task}</dd>
              </div>
              <div>
                <dt className="inline text-[#71717A]">Instrument: </dt>
                <dd className="inline">
                  {pending.instruments
                    .map((i) => instrumentDisplayName(i, 'en'))
                    .join(' and ')}
                </dd>
              </div>
              <div>
                <dt className="inline text-[#71717A]">Prompt sent: </dt>
                <dd className="inline" dir="ltr">
                  {pending.stylePrompt}
                </dd>
              </div>
              <div>
                <dt className="inline text-[#71717A]">Model: </dt>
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
                Chord guidance (steers harmony, not a guarantee):{' '}
                <span className="font-mono" dir="ltr">{chordGuidance}</span>
              </p>
            )}
            {pending.timingNote && (
              <p className="text-[11px] leading-5 text-[#FCD34D]">
                {`Note: the model generates the instrument for the whole track; it cannot start only at ${pending.timingStartSec}s. The full stem will be created, then you can trim or silence the extra part with editing.`}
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
                Run
              </button>
              <button
                type="button"
                onClick={cancelPending}
                disabled={running}
                className="px-3 py-1.5 rounded-lg text-xs bg-white/[0.06] text-[#D4D4D8] disabled:opacity-40"
              >
                Cancel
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
          placeholder="add warm guitar…"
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
