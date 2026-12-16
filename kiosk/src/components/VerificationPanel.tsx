// End-of-set check (VITE_MIRA_SET_VERIFICATION_ENABLED): "Checking your
// exercise…", then — only when the set was not verified — a kind message and
// the patient's choices. Never shows scores or confidences, never accuses:
//   wrong_exercise        Repeat Set / Watch Demonstration / Continue Without Score
//   uncertain             Retry / Continue Without Score
//   insufficient_tracking Continue Without Score
// Repeat is offered only within the retry limit; nothing is ever forced.

import { CHECKING_TEXT, reviewMessage, type VerificationPhase } from '../verification/verify';
import { Icon } from './Icon';

interface Props {
  phase: VerificationPhase;
  code: string; // exercise code (E1-E5), for the wording only
  canRepeat: boolean;
  busy?: boolean;
  compact?: boolean; // group slot card
  onRepeat: () => void;
  onWatchDemo: () => void;
  onContinue: () => void;
}

export function VerificationPanel({ phase, code, canRepeat, busy = false, compact = false, onRepeat, onWatchDemo, onContinue }: Props) {
  if (phase.kind === 'checking') {
    return (
      <div className={`verify-panel verify-checking ${compact ? 'verify-compact' : ''}`} role="status" aria-live="polite">
        <span className="spinner spinner-sm" aria-hidden /> {CHECKING_TEXT}
      </div>
    );
  }
  if (phase.kind !== 'review') return null;
  const message = reviewMessage(phase.outcome, code, phase.predicted, phase.attempt.mode);
  const wrong = phase.outcome === 'wrong_exercise';
  return (
    <div className={`verify-panel verify-review ${compact ? 'verify-compact' : ''}`} role="alertdialog" aria-labelledby={`verify-title-${phase.attempt.key}`}>
      <h3 id={`verify-title-${phase.attempt.key}`} className="verify-title">
        <Icon name={wrong ? 'help' : 'eye'} /> {message.title}
      </h3>
      <p className="verify-text">{message.text}</p>
      <div className="verify-actions">
        {canRepeat ? (
          <button className="btn btn-primary" onClick={onRepeat} disabled={busy}>
            <Icon name="replay" /> {wrong ? 'Repeat Set' : 'Retry'}
          </button>
        ) : null}
        {wrong ? (
          <button className="btn btn-outline" onClick={onWatchDemo} disabled={busy}>
            <Icon name="playSquare" /> Watch Demonstration
          </button>
        ) : null}
        <button className={canRepeat ? 'btn btn-outline' : 'btn btn-primary'} onClick={onContinue} disabled={busy}>
          Continue Without Score <Icon name="arrowRight" />
        </button>
      </div>
    </div>
  );
}
