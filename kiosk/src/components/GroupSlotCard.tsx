// One patient's progress on the shared group exercise screen: big repetition
// counter, set X of Y, a small visibility figure, tracking and check status,
// the slot's own rest timer, and -1 / +1 corrections. No scores and no
// confidences are ever shown here (shared screen).
// MIRA 2.0 recovery, for THIS patient only: an identity check (counting paused
// until the face matches again or staff confirm), an inactivity prompt
// ("Still with us?") and, after longer, recovery options; a break pauses only
// this patient's counting.

import { setTargetReached } from '../execution/exerciseProgress';
import { formatRest } from '../execution/restBetweenSets';
import { canCompleteSet, displaySet, slotStatusText, type SlotRun } from '../group/groupFlow';
import { IDLE_TEXT, type IdleLevel } from '../group/inactivity';
import type { VisibilityView } from '../identity/visibility';
import type { SetVerification } from '../verification/verify';
import { Icon } from './Icon';
import { VerificationPanel } from './VerificationPanel';
import { VisibilityFigure } from './VisibilityFigure';

interface Props {
  run: SlotRun;
  label: string;
  exerciseCode: string;
  restLeft: number;
  vis: VisibilityView | null; // null: visibility off
  tracking: string; // plain text
  checkText: string | null; // e.g. "Set 1 checked"
  notice: string | null; // calm wrong-exercise reminder
  error: string | null;
  verify: SetVerification | null;
  canRepeat: boolean;
  busy: boolean;
  onAdd: () => void;
  onRemove: () => void;
  onCompleteSet: () => void;
  onSkipRest: () => void;
  onRepeat: () => void;
  onWatchDemo: () => void;
  onContinue: () => void;
  onStaffSkip: () => void;
  // Identity recovery (null: identity is fine, or counting by hand).
  identityCheck: { message: string | null; busy: boolean } | null;
  onStaffConfirm: () => void;
  idle: IdleLevel;
  paused: boolean;
  onIdleContinue: () => void;
  onBreak: () => void;
  onResume: () => void;
  onRestartSet: () => void;
  onStaffHelp: () => void; // shows the recovery options straight away
}

export function GroupSlotCard(p: Props) {
  const { run } = p;
  const progress = run.progress;
  const done = run.phase === 'finished' || run.phase === 'skipped';
  const exercising = run.phase === 'exercising';
  const reached = setTargetReached(progress);
  const checking = p.identityCheck !== null && !done;
  return (
    <li className={`card group-slot group-slot-${run.phase} ${checking ? 'group-slot-identity' : ''} ${p.paused ? 'group-slot-paused' : ''}`}>
      <header className="group-slot-head">
        <span className="lobby-slot-badge" aria-hidden>
          {run.slot}
        </span>
        <h2 className="group-slot-name">{p.label}</h2>
        {p.vis && !p.vis.stale && !done && run.phase !== 'resting' ? (
          <VisibilityFigure visibility={p.vis.visibility} size="small" className="group-slot-vis" />
        ) : null}
      </header>
      <p className="group-slot-set">
        {done ? slotStatusText(run, 0) : `Set ${displaySet(run)} of ${progress.prescribedSets}`}
      </p>
      {run.phase === 'resting' ? (
        <div className="group-slot-rest" role="timer" aria-live="polite">
          <span className="exec-rest-label">Rest</span>
          <span className="group-slot-count">{formatRest(p.restLeft)}</span>
          <button className="btn btn-outline btn-sm" onClick={p.onSkipRest} disabled={p.busy}>
            Skip rest <Icon name="arrowRight" />
          </button>
        </div>
      ) : (
        <p className="group-slot-count" aria-live="polite">
          {done && run.phase === 'finished' ? progress.prescribedRepetitions : progress.repetitionsInSet}
          <span className="counter-of"> / {progress.prescribedRepetitions}</span>
        </p>
      )}
      {!done ? (
        <p className="group-slot-status">
          {p.tracking}
          {p.checkText ? <span className="group-slot-check"> · {p.checkText}</span> : null}
        </p>
      ) : null}
      {p.vis && !p.vis.stale && p.vis.hint && exercising ? <p className="vis-live-hint">{p.vis.hint}</p> : null}
      {checking ? (
        <div className="group-slot-recover" role="status" aria-live="polite">
          <p className="group-slot-recover-title">
            <Icon name="user" /> Identity check — counting paused
          </p>
          <p className="group-slot-recover-text">{p.label}, please step into your place and look at MIRA. The others carry on.</p>
          {p.identityCheck!.message ? <p className="group-slot-recover-text">{p.identityCheck!.message}</p> : null}
          <button className="btn btn-outline btn-sm" onClick={p.onStaffConfirm} disabled={p.identityCheck!.busy}>
            <Icon name="lock" /> Staff: confirm this is {p.label}
          </button>
        </div>
      ) : null}
      {p.paused && exercising ? (
        <div className="group-slot-recover" role="status">
          <p className="group-slot-recover-text">{IDLE_TEXT.paused}</p>
          <button className="btn btn-primary btn-sm" onClick={p.onResume}>
            <Icon name="play" /> I am ready to continue
          </button>
        </div>
      ) : null}
      {!checking && p.idle !== 'none' && exercising ? (
        <div className="group-slot-recover group-slot-idle" role="status" aria-live="polite">
          <p className="group-slot-recover-title">{p.idle === 'prompt' ? IDLE_TEXT.prompt : IDLE_TEXT.recovery}</p>
          {p.idle === 'prompt' ? <p className="group-slot-recover-text">{IDLE_TEXT.promptHelp}</p> : null}
          <div className="group-slot-recover-actions">
            <button className="btn btn-primary btn-sm" onClick={p.onIdleContinue}>
              Continue
            </button>
            <button className="btn btn-outline btn-sm" onClick={p.onBreak}>
              <Icon name="pause" /> Need a break
            </button>
            {p.idle === 'recovery' ? (
              <button className="btn btn-outline btn-sm" onClick={p.onRestartSet} disabled={p.busy}>
                <Icon name="repeat" /> Start this set again
              </button>
            ) : (
              <button className="btn btn-quiet btn-sm" onClick={p.onStaffHelp}>
                <Icon name="help" /> Staff help
              </button>
            )}
          </div>
        </div>
      ) : null}
      {p.notice ? (
        <p className="group-slot-notice" role="status">
          <Icon name="alert" /> {p.notice}
        </p>
      ) : null}
      {p.verify && (run.phase === 'checking' || run.phase === 'review') ? (
        <VerificationPanel
          phase={p.verify.phase}
          code={p.exerciseCode}
          canRepeat={p.canRepeat}
          busy={p.busy}
          compact
          onRepeat={p.onRepeat}
          onWatchDemo={p.onWatchDemo}
          onContinue={p.onContinue}
        />
      ) : null}
      {exercising ? (
        <div className="group-slot-controls">
          <button className="btn btn-outline" onClick={p.onRemove} disabled={p.busy || progress.repetitionsInSet === 0} aria-label={`${p.label}: remove one repetition`}>
            −1
          </button>
          {reached ? (
            <button className="btn btn-primary" onClick={p.onCompleteSet} disabled={p.busy || !canCompleteSet(run)}>
              Complete Set
            </button>
          ) : (
            <button className="btn btn-outline" onClick={p.onAdd} disabled={p.busy} aria-label={`${p.label}: add one repetition`}>
              +1
            </button>
          )}
        </div>
      ) : null}
      {p.error ? (
        <p className="message message-error" role="alert">
          {p.error}
        </p>
      ) : null}
      {!done ? (
        <button className="btn btn-quiet group-slot-staff" onClick={p.onStaffSkip} disabled={p.busy}>
          <Icon name="lock" /> Staff: skip for {p.label}
        </button>
      ) : null}
    </li>
  );
}
