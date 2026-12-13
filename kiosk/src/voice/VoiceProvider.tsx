import { useEffect, useRef, useState, type ReactNode } from 'react';

import { Icon } from '../components/Icon';
import { browserSpeechEngine } from '../speech/spokenGuidance';
import { askAssistant, buildTurn, type AssistantContext } from './assistant';
import { overlapsOwnSpeech, pollVoice, type HeardEvent } from './client';
import { soundsLikeOwnSpeech } from './echo';
import { exactCommand, matchCommand } from './match';
import {
  activeCommands,
  assistantSettings,
  latestContext,
  useVoiceCommands,
  VoiceContext,
  voiceSettings,
  type Entry,
  type Registry,
  type VoiceCommand,
} from './registry';

const POLL_MS = 400;
const OFFLINE_RETRY_MS = 3000;
const SPEECH_CHECK_MS = 150;
const CONFIRM_TIMEOUT_MS = 10_000;
const TOAST_MS = 3000;
const REPLY_TOAST_MS = 8000;

type Toast = { label: string; text: string; tone: 'hit' | 'miss' | 'mira'; at: number; ms: number };
type Rest = { reply: string; urgent: boolean; onResume?: () => void; end?: VoiceCommand };

export function VoiceProvider({ children }: { children: ReactNode }) {
  const [config] = useState(voiceSettings);
  const [assistant] = useState(assistantSettings);
  const entries = useRef(new Map<number, Entry>());
  const contexts = useRef(new Map<number, { order: number; context: AssistantContext }>());
  const counter = useRef(0);
  const lastSpeech = useRef(0);
  const asking = useRef(false);
  const confirmTimer = useRef<number | null>(null);
  const runRef = useRef<(command: VoiceCommand) => void>(() => undefined);
  const [online, setOnline] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const [rest, setRest] = useState<Rest | null>(null);
  const [registry] = useState<Registry>(() => ({
    nextKey: () => ++counter.current,
    set: (key, entry) => {
      entries.current.set(key, entry);
    },
    remove: (key) => {
      entries.current.delete(key);
    },
    setContext: (key, context) => {
      if (context === null) {
        contexts.current.delete(key);
        return;
      }
      const known = contexts.current.get(key);
      contexts.current.set(key, { order: known?.order ?? ++counter.current, context });
    },
  }));

  useEffect(() => {
    if (!config.enabled) return;
    const timer = window.setInterval(() => {
      if (window.speechSynthesis?.speaking) lastSpeech.current = Date.now();
    }, SPEECH_CHECK_MS);
    return () => window.clearInterval(timer);
  }, [config.enabled]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), toast.ms);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!config.enabled) return;
    const engine = browserSpeechEngine();
    const say = (text: string, then?: () => void) => {
      lastSpeech.current = Date.now();
      if (!engine || (engine.canSpeak && !engine.canSpeak())) {
        then?.();
        return;
      }
      engine.speak(text, {
        onEnd: () => {
          lastSpeech.current = Date.now();
          then?.();
        },
        onError: () => then?.(),
      });
    };
    const clearConfirm = () => {
      if (confirmTimer.current !== null) window.clearTimeout(confirmTimer.current);
      confirmTimer.current = null;
    };
    const armConfirm = () => {
      clearConfirm();
      confirmTimer.current = window.setTimeout(() => {
        confirmTimer.current = null;
        activeCommands(entries.current.values()).find((command) => command.id === 'no')?.run();
      }, CONFIRM_TIMEOUT_MS);
    };
    const run = (command: VoiceCommand) => {
      if (command.id === 'yes' || command.id === 'no') clearConfirm();
      command.run();
      if (command.confirm) say(`Are you sure you want to ${command.confirm}?`, armConfirm);
    };
    runRef.current = run;

    const askMira = (event: HeardEvent, receivedMs: number) => {
      if (!assistant.enabled || asking.current) return;
      asking.current = true;
      const commands = activeCommands(entries.current.values());
      const context = latestContext(contexts.current.values());
      void askAssistant(assistant.url, buildTurn(event.text, context, commands.map((c) => c.id)))
        .then((answer) => {
          if (!answer) return;
          if (answer.kind === 'command') {
            const command = activeCommands(entries.current.values()).find((c) => c.id === answer.command);
            if (!command) return;
            setToast({ label: 'Heard', text: event.text, tone: 'hit', at: receivedMs, ms: TOAST_MS });
            run(command);
            return;
          }
          if (!answer.reply) return;
          say(answer.reply);
          if (answer.pause) {
            const end = commands.find((c) => c.id === 'end-session');
            setRest({ reply: answer.reply, urgent: answer.kind === 'safety', onResume: context?.onResume, end });
            return;
          }
          setToast({ label: 'MIRA', text: answer.reply, tone: 'mira', at: Date.now(), ms: REPLY_TOAST_MS });
        })
        .finally(() => {
          asking.current = false;
        });
    };

    const handle = (event: HeardEvent, receivedMs: number) => {
      if (soundsLikeOwnSpeech(event.text, receivedMs)) return;
      const whileTalking = overlapsOwnSpeech(event, receivedMs, lastSpeech.current);
      const commands = activeCommands(entries.current.values());
      const ids = commands.map((command) => command.id);
      const exact = exactCommand(event.text, ids);
      const id = exact ?? (whileTalking || assistant.enabled ? null : matchCommand(event.text, ids));
      const command = id === null ? undefined : commands.find((c) => c.id === id);
      if (command) {
        setToast({ label: 'Heard', text: event.text, tone: 'hit', at: receivedMs, ms: TOAST_MS });
        run(command);
        return;
      }
      if (whileTalking) return;
      setToast({ label: assistant.enabled ? 'Heard' : 'Not a command', text: event.text, tone: 'miss', at: receivedMs, ms: TOAST_MS });
      if (assistant.enabled) askMira(event, receivedMs);
    };

    let stopped = false;
    let seq = -1;
    let timer = 0;
    const loop = async () => {
      if (stopped) return;
      const poll = await pollVoice(config.url, Math.max(seq, 0));
      if (stopped) return;
      setOnline(poll !== null);
      if (poll) {
        const receivedMs = Date.now();
        if (seq < 0 || poll.latest < seq) {
          seq = poll.latest;
        } else {
          for (const event of poll.events) {
            if (event.seq <= seq) continue;
            seq = event.seq;
            handle(event, receivedMs);
          }
          seq = Math.max(seq, poll.latest);
        }
      }
      timer = window.setTimeout(() => void loop(), poll ? POLL_MS : OFFLINE_RETRY_MS);
    };
    void loop();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      clearConfirm();
    };
  }, [config, assistant]);

  const resume = () => {
    const onResume = rest?.onResume;
    setRest(null);
    onResume?.();
  };
  const endFromRest = () => {
    const end = rest?.end;
    setRest(null);
    if (end) runRef.current(end);
  };

  return (
    <VoiceContext.Provider value={registry}>
      {children}
      {rest ? <RestPanel rest={rest} onResume={resume} onEnd={rest.end ? endFromRest : undefined} /> : null}
      {config.enabled ? (
        <span className={`voice-badge ${online ? 'voice-badge-on' : ''}`} role="status">
          <Icon name="volume" /> {online ? 'Listening' : 'Voice off'}
        </span>
      ) : null}
      {toast ? (
        <p className={`voice-toast ${toast.tone === 'miss' ? 'voice-toast-miss' : ''} ${toast.tone === 'mira' ? 'voice-toast-mira' : ''}`} role="status" aria-live="polite">
          {toast.label}: “{toast.text}”
        </p>
      ) : null}
    </VoiceContext.Provider>
  );
}

function RestPanel({ rest, onResume, onEnd }: { rest: Rest; onResume: () => void; onEnd?: () => void }) {
  useVoiceCommands(
    [
      { id: 'resume', run: onResume },
      ...(onEnd ? [{ id: 'end-session' as const, run: onEnd }] : []),
    ],
    { exclusive: true },
  );
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="rest-panel-title">
      <div className={`card dialog ${rest.urgent ? 'rest-urgent' : ''}`}>
        <h2 id="rest-panel-title" className="dialog-title">
          {rest.urgent ? 'Please stop and rest' : "Let's take a rest"}
        </h2>
        <p className="dialog-message">{rest.reply}</p>
        <p className="dialog-message rest-hint">When you feel OK, say “I’m OK” or tap Continue.</p>
        <div className="dialog-actions">
          {onEnd ? (
            <button type="button" className="btn btn-secondary" onClick={onEnd}>
              End Session
            </button>
          ) : null}
          <button type="button" className="btn btn-primary" onClick={onResume}>
            I’m OK — Continue
          </button>
        </div>
      </div>
    </div>
  );
}
