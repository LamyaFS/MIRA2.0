import { useEffect, useRef, useState, type ReactNode } from 'react';

import { Icon } from '../components/Icon';
import { browserSpeechEngine } from '../speech/spokenGuidance';
import { askAssistant, buildTurn, forgetConversation, type AssistantContext } from './assistant';
import { overlapsOwnSpeech, pollVoice, type HeardEvent } from './client';
import { soundsLikeOwnSpeech } from './echo';
import { exactCommand, matchCommand } from './match';
import { addressedToMira } from './wake';
import { getPrefs, OFFLINE_PHRASE, onPrefs, postVoiceState, setPrefs, STAFF_ALERT_TEXT, type VoicePrefs } from './prefs';
import { invoke } from '../services/kiosk';
import { createStaffAlerts } from './staffAlert';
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
const LISTENING = "Yes? I'm listening.";
const LISTEN_WINDOW_MS = 10_000;

type Toast = { label: string; text: string; tone: 'hit' | 'miss' | 'mira'; at: number; ms: number };
type Rest = { reply: string; urgent: boolean; onResume?: () => void; end?: VoiceCommand };
// MIRA 2.0: screens where no patient is in a session; the conversation memory starts again after them.
const NO_PATIENT = /idle|welcome/i;
// Remote staff alerts (kiosk-session): fire-and-forget, never blocks speech or the session.
const staffAlerts = createStaffAlerts((body) => invoke('kiosk-session', body, 10_000));
const newConversation = () => `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

export function VoiceProvider({ children }: { children: ReactNode }) {
  const [config] = useState(voiceSettings);
  const [assistant] = useState(assistantSettings);
  const entries = useRef(new Map<number, Entry>());
  const contexts = useRef(new Map<number, { order: number; context: AssistantContext }>());
  const counter = useRef(0);
  const lastSpeech = useRef(0);
  const asking = useRef(false);
  const listeningUntil = useRef(0);
  const confirmTimer = useRef<number | null>(null);
  const runRef = useRef<(command: VoiceCommand) => void>(() => undefined);
  const [online, setOnline] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const [rest, setRest] = useState<Rest | null>(null);
  const [prefs, setPrefsState] = useState<VoicePrefs>(getPrefs);
  const [staffAlert, setStaffAlert] = useState<string | null>(null);
  const conversation = useRef(newConversation());
  const atIdle = useRef(false);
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
      const idle = NO_PATIENT.test(context.screen);
      if (idle && !atIdle.current) {
        // Back to the idle/welcome screen: the previous patient's short memory is dropped.
        void forgetConversation(assistant.url, conversation.current);
        conversation.current = newConversation();
      }
      atIdle.current = idle;
    },
  }));

  useEffect(() => onPrefs(setPrefsState), []);

  // The microphone setting is enforced by the voice service; sent again whenever it comes back online.
  useEffect(() => {
    if (!config.enabled || !online) return;
    // The language routes speech recognition (Arabic: the multilingual Whisper, if installed).
    void postVoiceState(config.url, { micEnabled: prefs.micOn, language: prefs.language });
  }, [config, online, prefs.micOn, prefs.language]);

  useEffect(() => {
    if (!config.enabled) return;
    let speaking = false;
    const timer = window.setInterval(() => {
      const now = window.speechSynthesis?.speaking === true;
      if (now) lastSpeech.current = Date.now();
      if (now !== speaking) {
        // Echo gate: the voice service ignores the microphone while MIRA talks (laptop speakers).
        speaking = now;
        void postVoiceState(config.url, { speaking: now });
      }
    }, SPEECH_CHECK_MS);
    return () => window.clearInterval(timer);
  }, [config]);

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
      const { language } = getPrefs();
      const turn = buildTurn(event.text, context, commands.map((c) => c.id), {
        language,
        conversation: conversation.current,
      });
      void askAssistant(assistant.url, turn)
        .then((answer) => {
          if (!answer) {
            // Assistant unreachable: a fixed phrase instead of silence; exact commands still work.
            say(OFFLINE_PHRASE[language]);
            setToast({ label: 'MIRA', text: OFFLINE_PHRASE[language], tone: 'mira', at: Date.now(), ms: REPLY_TOAST_MS });
            return;
          }
          if (answer.alert) {
            setStaffAlert(STAFF_ALERT_TEXT[answer.language]);
            staffAlerts.raise(event.text); // only the kind leaves the robot, never the text
          }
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
      if (!getPrefs().micOn) return; // heard just before the microphone was switched off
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
      if (!assistant.enabled) {
        setToast({ label: 'Not a command', text: event.text, tone: 'miss', at: receivedMs, ms: TOAST_MS });
        return;
      }
      const named = addressedToMira(event.text);
      const forMira = named ?? (receivedMs < listeningUntil.current ? event.text : null);
      listeningUntil.current = 0;
      if (forMira === null) return;
      setToast({ label: 'Heard', text: event.text, tone: 'miss', at: receivedMs, ms: TOAST_MS });
      if (!forMira) {
        say(LISTENING, () => {
          listeningUntil.current = Date.now() + LISTEN_WINDOW_MS;
        });
        return;
      }
      askMira({ ...event, text: forMira }, receivedMs);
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
      {staffAlert ? (
        <div className="staff-alert" role="alert">
          <span>{staffAlert}</span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => {
              setStaffAlert(null);
              staffAlerts.acknowledge();
            }}>
            Staff checked
          </button>
        </div>
      ) : null}
      {rest ? <RestPanel rest={rest} onResume={resume} onEnd={rest.end ? endFromRest : undefined} /> : null}
      {config.enabled ? (
        <div className="voice-controls">
          <span className={`voice-badge ${online && prefs.micOn ? 'voice-badge-on' : ''}`} role="status">
            <Icon name="volume" /> {!online ? 'Voice off' : prefs.micOn ? 'Listening' : 'Mic off'}
          </span>
          <button type="button" className="voice-toggle" aria-pressed={prefs.micOn} onClick={() => setPrefs({ micOn: !prefs.micOn })}>
            {prefs.micOn ? 'Mic on' : 'Mic off'}
          </button>
          <button type="button" className="voice-toggle" aria-pressed={prefs.voiceOn} onClick={() => setPrefs({ voiceOn: !prefs.voiceOn })}>
            {prefs.voiceOn ? 'Voice on' : 'Voice muted'}
          </button>
          <button
            type="button"
            className="voice-toggle"
            aria-label="Assistant language"
            onClick={() => setPrefs({ language: prefs.language === 'en' ? 'ar' : 'en' })}
          >
            {prefs.language === 'en' ? 'EN' : 'عربي'}
          </button>
        </div>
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
