// Shown by an UNLINKED robot: a QR code the patient scans once with the MIRA
// app to link this robot to their account. Nothing about any patient is shown.
// The 6-digit code remains as a fallback until QR linking has passed its live test.

import { Icon, type IconName } from './Icon';
import { QrCode } from './QrCode';

const STEPS: { icon: IconName; title: string; text: string }[] = [
  { icon: 'phone', title: 'Open the MIRA mobile app', text: 'Make sure you are signed in with your account.' },
  { icon: 'scan', title: 'Tap Scan QR to connect', text: 'You will find it on the Home screen.' },
  { icon: 'link', title: 'Scan this code', text: 'Then confirm "Link to MIRA?" on your phone.' },
];

interface Props {
  qr: string | null; // null while the first code is being prepared
  secondsLeft: number | null;
  error: string | null;
  onUseCode: () => void;
}

export function LinkQrView({ qr, secondsLeft, error, onUseCode }: Props) {
  return (
    <main className="screen pair link">
      <div className="pair-main">
        <header className="pair-head">
          <h1 className="display">
            Link <span className="accent">MIRA</span> to your phone
          </h1>
          <p className="lead">Scan this code with the MIRA app. You only need to do this once.</p>
        </header>

        <section className="card link-qr-card" aria-labelledby="link-qr-title">
          <h2 id="link-qr-title" className="code-title">
            <span className="icon-circle">
              <Icon name="scan" />
            </span>
            Scan to link
          </h2>
          <div className="link-qr-box">
            {qr ? (
              <QrCode value={qr} label="QR code to link this MIRA robot" className="link-qr" />
            ) : (
              <span className="link-qr-placeholder">
                <span className="spinner" aria-hidden />
              </span>
            )}
          </div>
          <div className={`code-status ${error ? 'code-status-error' : ''}`} aria-live="polite">
            {error ? (
              <p className="message message-error" role="alert">
                <Icon name="alert" /> {error}
              </p>
            ) : qr && secondsLeft !== null ? (
              <>
                <Icon name="replay" className="code-status-icon" /> A new code appears in {secondsLeft} s
              </>
            ) : (
              <>
                <span className="spinner spinner-sm" aria-hidden /> Preparing the code…
              </>
            )}
          </div>
        </section>
      </div>

      <aside className="pair-aside">
        <section className="card howto" aria-labelledby="link-howto-title">
          <h2 id="link-howto-title" className="card-heading howto-heading">
            How to link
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
      </aside>

      <button className="btn btn-outline pair-back" onClick={onUseCode}>
        <Icon name="codeEntry" /> Use a 6-digit code instead
      </button>
    </main>
  );
}
