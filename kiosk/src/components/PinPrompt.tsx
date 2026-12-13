// Admin PIN entry for privileged kiosk actions (Wi-Fi settings, sign-out).
// The PIN is checked by the local network agent, never by the kiosk or
// Supabase; it lives only in this component's state and is cleared after
// every attempt. There is no built-in or default PIN.

import { useCallback, useEffect, useRef, useState } from 'react';

import {
  AGENT_ERROR_MESSAGES,
  agentErrorCode,
  AgentError,
  isValidPin,
  PIN_MAX,
  PIN_MIN,
  type AdminSession,
  type AgentErrorCode,
  type NetworkAgent,
} from '../network/types';
import { Icon } from './Icon';

interface Props {
  agent: NetworkAgent | null; // null while loading
  purpose: string; // e.g. "Wi-Fi Settings"
  onUnlocked: (session: AdminSession) => void;
  onCancel: () => void;
  // Development builds only: lets sign-out work on a laptop with no agent.
  devBypass?: { label: string; onUse: () => void };
}

type Availability = 'checking' | 'ready' | 'not_configured' | 'unavailable';

export function PinPrompt({ agent, purpose, onUnlocked, onCancel, devBypass }: Props) {
  const [availability, setAvailability] = useState<Availability>('checking');
  const [pin, setPin] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<AgentErrorCode | null>(null);
  const [lockSeconds, setLockSeconds] = useState(0);
  const inFlight = useRef(false);

  useEffect(() => {
    if (!agent) return;
    let active = true;
    agent
      .health()
      .then((health) => active && setAvailability(health.pinConfigured ? 'ready' : 'not_configured'))
      .catch(() => active && setAvailability('unavailable'));
    return () => {
      active = false;
    };
  }, [agent]);

  // Lockout countdown.
  useEffect(() => {
    if (lockSeconds <= 0) return;
    const timer = setTimeout(() => setLockSeconds((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [lockSeconds]);

  // Clear the PIN when the prompt closes.
  useEffect(() => () => setPin(''), []);

  const locked = lockSeconds > 0;
  const press = useCallback(
    (key: string) => {
      if (submitting || locked) return;
      setError(null);
      if (key === 'clear') setPin('');
      else if (key === 'back') setPin((p) => p.slice(0, -1));
      else if (/^\d$/.test(key)) setPin((p) => (p.length < PIN_MAX ? p + key : p));
    },
    [submitting, locked],
  );

  async function submit() {
    if (!agent || inFlight.current || !isValidPin(pin)) return;
    inFlight.current = true;
    setSubmitting(true);
    const attempt = pin;
    setPin(''); // never keep the PIN after an attempt
    try {
      onUnlocked(await agent.unlock(attempt));
    } catch (e) {
      const code = agentErrorCode(e);
      setError(code);
      if (code === 'locked_out') setLockSeconds((e instanceof AgentError && e.retryAfterSeconds) || 60);
      if (code === 'agent_unavailable') setAvailability('unavailable');
      if (code === 'not_configured') setAvailability('not_configured');
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  // Physical keyboard digits work too.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (availability !== 'ready') return;
      if (/^\d$/.test(event.key)) press(event.key);
      else if (event.key === 'Backspace') press('back');
      else if (event.key === 'Escape') onCancel();
      else if (event.key === 'Enter') void submit();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clear', '0', 'back'];

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="pin-title">
      <div className="card pin-card">
        <span className="icon-circle icon-circle-lg pin-icon">
          <Icon name="lock" />
        </span>
        <h2 id="pin-title" className="pin-title">
          Admin PIN
        </h2>
        <p className="pin-purpose">Enter the admin PIN to open {purpose}.</p>

        {availability === 'checking' ? (
          <div className="pin-status" aria-live="polite">
            <span className="spinner spinner-sm" aria-hidden /> Checking the admin service…
          </div>
        ) : availability === 'unavailable' ? (
          <p className="message message-error pin-message" role="alert">
            <Icon name="wifiOff" /> {AGENT_ERROR_MESSAGES.agent_unavailable} Privileged actions are disabled.
          </p>
        ) : availability === 'not_configured' ? (
          <p className="message message-info pin-message" role="alert">
            <Icon name="alert" /> {AGENT_ERROR_MESSAGES.not_configured} An administrator must set it up on the robot.
          </p>
        ) : (
          <>
            <div className="pin-dots" aria-label={`${pin.length} digits entered`}>
              {Array.from({ length: PIN_MAX }, (_, i) => (
                <span key={i} className={`pin-dot ${i < pin.length ? 'pin-dot-on' : ''} ${i >= PIN_MIN ? 'pin-dot-optional' : ''}`} />
              ))}
            </div>
            <div className="pin-status" aria-live="polite">
              {submitting ? (
                <>
                  <span className="spinner spinner-sm" aria-hidden /> Checking…
                </>
              ) : locked ? (
                <span className="pin-error">Too many incorrect attempts. Try again in {lockSeconds} s.</span>
              ) : error ? (
                <span className="pin-error">{AGENT_ERROR_MESSAGES[error]}</span>
              ) : (
                `${PIN_MIN}–${PIN_MAX} digits`
              )}
            </div>
            <div className="pin-keypad" role="group" aria-label="PIN keypad">
              {keys.map((key) => (
                <button
                  key={key}
                  className={`key ${key === 'clear' ? 'key-clear' : ''} ${key === 'back' ? 'key-back' : ''}`}
                  onClick={() => press(key)}
                  disabled={submitting || locked}
                  aria-label={key === 'back' ? 'Delete' : key === 'clear' ? 'Clear' : key}
                >
                  {key === 'back' ? <Icon name="backspace" /> : key === 'clear' ? 'Clear' : key}
                </button>
              ))}
            </div>
          </>
        )}

        <div className="pin-actions">
          <button className="btn btn-outline" onClick={onCancel}>
            Cancel
          </button>
          {availability === 'ready' ? (
            <button className="btn btn-primary" onClick={() => void submit()} disabled={!isValidPin(pin) || submitting || locked}>
              <Icon name="unlock" /> Unlock
            </button>
          ) : null}
        </div>
        {devBypass && availability === 'unavailable' ? (
          <button className="btn btn-quiet pin-dev-bypass" onClick={devBypass.onUse}>
            {devBypass.label}
          </button>
        ) : null}
      </div>
    </div>
  );
}
