// Pairing screen: the patient's phone shows a 6-digit code (MIRA app →
// Connect to MIRA) and the patient types it here on the on-screen keypad
// (physical keyboard digits also work). Messages come from the pair-session
// Edge Function and are generic by design (invalid and expired codes share one
// message; rate limiting and offline have their own).

import { useCallback, useEffect, useRef, useState } from 'react';

import { pairSession } from '../services/kiosk';
import { Icon, type IconName } from './Icon';

const CODE_LENGTH = 6;

const STEPS: { icon: IconName; title: string; text: string }[] = [
  { icon: 'phone', title: 'Open the MIRA mobile app', text: 'Make sure you are signed in with your account.' },
  { icon: 'scan', title: 'Tap Connect to MIRA', text: 'Your six-digit code appears on your phone.' },
  { icon: 'codeEntry', title: 'Enter the code here', text: 'Type it on the keypad, then tap Connect.' },
];

// Informational only: describes the existing pairing (one-time code, the
// patient's MIRA app). Nothing here is interactive.
const BENEFITS: { icon: IconName; text: string }[] = [
  { icon: 'shieldCheck', text: 'Secure connection' },
  { icon: 'bolt', text: 'Quick pairing' },
  { icon: 'phone', text: 'Works with the MIRA app' },
];

interface Props {
  onPaired: () => void;
  onBack: () => void;
}

export function PairView({ onPaired, onBack }: Props) {
  const [digits, setDigits] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const inFlight = useRef(false);

  const press = useCallback(
    (key: string) => {
      if (connecting) return;
      setError(null);
      if (key === 'clear') setDigits('');
      else if (key === 'back') setDigits((value) => value.slice(0, -1));
      else if (/^\d$/.test(key)) setDigits((value) => (value.length < CODE_LENGTH ? value + key : value));
    },
    [connecting],
  );

  // Physical keyboard support.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (/^\d$/.test(event.key)) press(event.key);
      else if (event.key === 'Backspace') press('back');
      else if (event.key === 'Escape') press('clear');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [press]);

  async function connect() {
    if (inFlight.current || digits.length !== CODE_LENGTH) return;
    inFlight.current = true;
    setConnecting(true);
    setError(null);
    const result = await pairSession({ code: digits });
    setDigits(''); // never keep a code around after an attempt
    inFlight.current = false;
    setConnecting(false);
    if (result.ok) onPaired();
    else setError(result.message);
  }

  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clear', '0', 'back'];

  const complete = digits.length === CODE_LENGTH;

  return (
    <main className="screen pair">
      <div className="pair-main">
        <header className="pair-head">
          <h1 className="display">
            Connect your phone to <span className="accent">MIRA</span>
          </h1>
          <p className="lead">Enter the six-digit code shown in your MIRA mobile app.</p>
        </header>

        <ul className="pair-benefits" aria-label="About pairing">
          {BENEFITS.map((benefit) => (
            <li key={benefit.text} className="pair-benefit">
              <span className="icon-circle">
                <Icon name={benefit.icon} />
              </span>
              {benefit.text}
            </li>
          ))}
        </ul>

        <div className="pair-entry">
          <section className="card code-card" aria-labelledby="code-title">
            <h2 id="code-title" className="code-title">
              <span className="icon-circle">
                <Icon name="link" />
              </span>
              Your Pairing Code
            </h2>
            <div className="code-boxes" aria-label={`${digits.length} of ${CODE_LENGTH} digits entered`}>
              {Array.from({ length: CODE_LENGTH }, (_, index) => (
                <div
                  key={index}
                  className={`code-box ${index < digits.length ? 'filled' : ''} ${index === digits.length && !connecting ? 'next' : ''}`}
                >
                  {digits[index] ?? ''}
                </div>
              ))}
            </div>
            <div className={`code-status ${error ? 'code-status-error' : ''}`} aria-live="polite">
              {connecting ? (
                <>
                  <span className="spinner spinner-sm" aria-hidden />
                  Connecting to your session…
                </>
              ) : error ? (
                <p className="message message-error" role="alert">
                  <Icon name="alert" /> {error}
                </p>
              ) : complete ? (
                <>
                  <Icon name="checkCircle" className="code-status-icon code-status-ready" /> Tap Connect to continue.
                </>
              ) : (
                <>
                  <Icon name="signal" className="code-status-icon" /> Waiting for your code…
                </>
              )}
            </div>
            <button className="btn btn-primary btn-lg code-connect" onClick={connect} disabled={!complete || connecting}>
              <Icon name="link" /> {connecting ? 'Connecting…' : 'Connect'} <Icon name="arrowRight" />
            </button>
          </section>

          <div className="card keypad" role="group" aria-label="Keypad">
            {keys.map((key) => (
              <button
                key={key}
                className={`key ${key === 'clear' ? 'key-clear' : ''} ${key === 'back' ? 'key-back' : ''}`}
                onClick={() => press(key)}
                disabled={connecting}
                aria-label={key === 'back' ? 'Delete' : key === 'clear' ? 'Clear' : key}
              >
                {key === 'back' ? <Icon name="backspace" /> : key === 'clear' ? 'Clear' : key}
              </button>
            ))}
          </div>
        </div>
      </div>

      <aside className="pair-aside">
        <section className="card howto" aria-labelledby="howto-title">
          <h2 id="howto-title" className="card-heading howto-heading">
            How to connect
            <Icon name="help" className="howto-heading-icon" />
          </h2>
          <ol className="howto-steps">
            {STEPS.map((step, i) => (
              <li key={step.title} className="howto-step">
                <span className="howto-number" aria-hidden>
                  {i + 1}
                </span>
                <span className="icon-circle">
                  <Icon name={step.icon} />
                </span>
                <span>
                  <strong className="howto-title">{step.title}</strong>
                  <span className="howto-text">{step.text}</span>
                </span>
              </li>
            ))}
          </ol>
        </section>
        <section className="card help-card">
          <Icon name="help" className="help-icon" />
          <span>
            <strong>Need help?</strong>
            <span className="help-text">Follow the instructions in the MIRA mobile app or ask a staff member.</span>
          </span>
        </section>
      </aside>

      <button className="btn btn-outline pair-back" onClick={onBack} disabled={connecting}>
        <Icon name="arrowLeft" /> Back
      </button>
    </main>
  );
}
