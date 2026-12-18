// Runs the kiosk's active session:
//   overview -> (prepare -> countdown -> exercise -> result) per exercise -> complete
// Skipping an exercise goes straight to the next one (no result screen).
// The server is authoritative: every transition goes through kiosk-session,
// and the current exercise is always the first one that is still pending or
// active (the backend enforces the same order). Exercise statuses come from
// get_my_active_kiosk_session() and are updated from each server response, so
// a reload resumes at the right exercise. Live repetition counters and the
// confirmed results shown on screen are local: after a reload, earlier
// exercises are known to be completed but their saved values are not.

import { useCallback, useEffect, useRef, useState } from 'react';

import { adminAllowedDuring } from '../admin/visibility';
import type { ScoredBout } from '../execution/aiScores';
import { useAssistantContext, useVoiceCommands } from '../voice/registry';
import { useStaffAlertSession } from '../voice/staffAlert';

import { CURRENT_PROGRESS_SOURCE, type ProgressSource } from '../execution/exerciseProgress';
import { confirmedResult, type RecordedResult } from '../execution/exerciseResults';
import { afterSkip, currentExercise, isLastOpen, isOpen, nextStep, withStatus } from '../execution/sessionFlow';
import { dose, exerciseTitle, formatLongDate } from '../lib/format';
import { monitorConfig } from '../monitoring/env';
import type { BoutResult } from '../monitoring/boutAnalysis';
import type { Bout } from '../monitoring/bouts';
import { recordAttemptBoutScore, recordBoutScore, updateSession } from '../services/kiosk';
import type { BoutSaveOutcome } from '../monitoring/boutSave';
import type { KioskSession, KioskSessionExercise, SessionUpdateRequest, SessionUpdateResult } from '../types';
import { CameraBanner } from './CameraBanner';
import { ConfirmDialog } from './ConfirmDialog';
import { Countdown } from './Countdown';
import { ExerciseImage } from './ExerciseImage';
import { ExerciseResultScreen } from './ExerciseResultScreen';
import { ExecuteScreen, PrepareScreen } from './ExerciseScreens';
import { IndividualIdentityBar } from './IndividualIdentityBar';
import { useIndividualIdentity } from '../identity/useIndividualIdentity';
import { useKinect } from '../camera/useKinect';
import { useMira2Api } from '../mira2/context';
import { mira2Flags } from '../mira2/env';
import { Icon } from './Icon';
import { KinectNotice } from './KinectStatus';
import { SessionSummary } from './SessionSummary';

const BEFORE_YOU_START = [
  'Make sure you have enough space to move safely.',
  'Follow the instructions carefully.',
  'Work at a comfortable pace.',
];

type Phase =
  | { kind: 'overview' }
  | { kind: 'prepare' }
  | { kind: 'countdown' }
  | { kind: 'exercise' }
  // Only entered after the server confirmed complete_exercise for `exercise`.
  | { kind: 'result'; exercise: KioskSessionExercise; index: number; result: RecordedResult | null }
  | { kind: 'complete'; completed: number; skipped: number; total: number };

type Confirm = { kind: 'skip'; sequenceNumber: number } | { kind: 'end' } | null;

// The session ended or moved elsewhere: nothing more can be done here.
const SESSION_GONE = new Set(['session_not_active', 'session_not_available']);

interface Props {
  session: KioskSession;
  onClosed: () => void; // back to the server's view (normally the pairing screen)
  // Tells the app whether the admin gear may be shown (hidden during the
  // countdown and the live exercise).
  onAdminAllowedChange?: (allowed: boolean) => void;
}

export function SessionRunner({ session, onClosed, onAdminAllowedChange }: Props) {
  const [exercises, setExercises] = useState(session.exercises);
  const [phase, setPhase] = useState<Phase>({ kind: 'overview' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const [confirm, setConfirm] = useState<Confirm>(null);
  // Shown as the session date if the server has no start time yet.
  const [openedAt] = useState(() => new Date());
  // Results confirmed by the server in this kiosk run, by sequence number.
  const [results, setResults] = useState<Record<number, RecordedResult>>({});
  const inFlight = useRef(false); // one request at a time
  // MIRA 2.0 face ID: recognise this patient (only if a face is saved).
  const mira2Api = useMira2Api();
  // No exercise starts without the Kinect. A running exercise is never stopped by
  // a lost camera: a notice is shown and staff can count by hand until it is back.
  const { gate: kinect } = useKinect(mira2Api, phase.kind !== 'complete' && !gone);
  const [faceIdOn] = useState(() => mira2Flags().faceId);
  const identity = useIndividualIdentity(mira2Api, faceIdOn, session.sessionId);

  // Bouts (VITE_MIRA_BOUTS_ENABLED): the live screen checks and scores every
  // bout of 5 repetitions in the background; each result is saved here for the
  // therapist with its own call. Never awaited by the session flow. A failed
  // save is retried (network/5xx), then shown only in the debug overlay
  // ("score not saved: <reason>") and the console; the patient sees nothing.
  const [boutConfig] = useState(() => monitorConfig());
  const boutsEnabled = boutConfig.bouts;
  const [lastBout, setLastBout] = useState<{ bout: Bout; result: BoutResult; save?: BoutSaveOutcome | 'saving' } | null>(null); // debug overlay only
  const [boutScores, setBoutScores] = useState<Record<number, ScoredBout[]>>({});
  const saveBout = (exercise: KioskSessionExercise, bout: Bout, result: BoutResult) => {
    const sessionId = session.sessionId;
    setLastBout({ bout, result, save: 'saving' });
    setBoutScores((known) => ({ ...known, [exercise.sequenceNumber]: [...(known[exercise.sequenceNumber] ?? []), { bout, result }] }));
    void (async () => {
      let save: BoutSaveOutcome;
      try {
        save = await recordBoutScore(sessionId, exercise.sequenceNumber, bout.setNumber, bout.boutNumber, result);
      } catch {
        save = { saved: false, reason: 'unknown', attempts: 1 }; // never affects the session
      }
      if (!save.saved) {
        // No patient data: the exercise position and the reason only.
        console.warn('MIRA: bout score not saved', {
          exercise: exercise.sequenceNumber, set: bout.setNumber, bout: bout.boutNumber, reason: save.reason, attempts: save.attempts,
        });
      }
      setLastBout((shown) => (shown && shown.bout === bout ? { ...shown, save } : shown));
    })();
  };

  // MIRA 2.0 set verification (VITE_MIRA_SET_VERIFICATION_ENABLED): the same
  // save, with the bout's set attempt (provisional until the attempt is
  // finalized). Returns the save so the attempt can wait for it.
  const saveAttemptBout = (exercise: KioskSessionExercise, bout: Bout, result: BoutResult, setAttemptId: string): Promise<void> => {
    const sessionId = session.sessionId;
    setLastBout({ bout, result, save: 'saving' });
    setBoutScores((known) => ({ ...known, [exercise.sequenceNumber]: [...(known[exercise.sequenceNumber] ?? []), { bout, result }] }));
    return (async () => {
      let save: BoutSaveOutcome;
      try {
        save = await recordAttemptBoutScore(sessionId, exercise.sequenceNumber, bout.setNumber, bout.boutNumber, result, setAttemptId);
      } catch {
        save = { saved: false, reason: 'unknown', attempts: 1 };
      }
      if (!save.saved) {
        console.warn('MIRA: bout score not saved', {
          exercise: exercise.sequenceNumber, set: bout.setNumber, bout: bout.boutNumber, reason: save.reason, attempts: save.attempts,
        });
      }
      setLastBout((shown) => (shown && shown.bout === bout ? { ...shown, save } : shown));
    })();
  };

  const current = currentExercise(exercises);
  const total = exercises.length;
  const position = current ? exercises.indexOf(current) + 1 : total;

  const setStatus = (sequenceNumber: number, status: KioskSessionExercise['status']) =>
    setExercises((list) => withStatus(list, sequenceNumber, status));

  // Resolves to the result, null when the server refused (error shown), or
  // undefined when ignored because another request is still in flight
  // (repeated taps): callers then do nothing at all.
  const send = useCallback(
    async (request: SessionUpdateRequest): Promise<SessionUpdateResult | null | undefined> => {
      if (inFlight.current) return undefined;
      inFlight.current = true;
      setBusy(true);
      setError(null);
      try {
        const response = await updateSession(request);
        if (response.ok) return response.result;
        if (response.code && SESSION_GONE.has(response.code)) setGone(true);
        setError(response.message);
        return null;
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    },
    [],
  );

  useEffect(() => {
    onAdminAllowedChange?.(gone || adminAllowedDuring(phase.kind));
    return () => onAdminAllowedChange?.(true);
  }, [phase.kind, gone, onAdminAllowedChange]);

  const startExercise = useCallback(() => setPhase({ kind: 'exercise' }), []);
  const cancelCountdown = useCallback(() => setPhase({ kind: 'prepare' }), []);

  // After an exercise's results (or a skip): next exercise, or finish. If
  // complete_session fails, the screen that asked stays (its button retries)
  // unless `onFailure` says to fall back to the overview.
  async function advance(remaining: KioskSessionExercise[], onFailure: 'stay' | 'overview' = 'overview') {
    if (nextStep(remaining) === 'next-exercise') {
      setPhase({ kind: 'prepare' });
      return;
    }
    const result = await send({ action: 'complete_session', sessionId: session.sessionId });
    if (result === undefined) return; // duplicate tap while saving
    if (!result) {
      if (onFailure === 'overview') setPhase({ kind: 'overview' }); // overview offers "Finish Session" to retry
      return;
    }
    const completed = remaining.filter((item) => item.status === 'completed').length;
    const skipped = remaining.filter((item) => item.status === 'skipped').length;
    setPhase({
      kind: 'complete',
      completed: result.completedExercises ?? completed,
      skipped: result.skippedExercises ?? skipped,
      total: result.totalExercises ?? remaining.length,
    });
  }

  async function begin() {
    if (!current || !kinect.ok) return;
    const result = await send({ action: 'start_exercise', sessionId: session.sessionId, sequenceNumber: current.sequenceNumber });
    if (!result) return; // refused or duplicate
    setStatus(current.sequenceNumber, 'active');
    setPhase({ kind: 'countdown' });
  }

  // complete_exercise, then the results screen. The results screen only opens
  // once the server has confirmed; its Continue never re-sends this call.
  async function complete(
    values: { setsCompleted: number; repetitionsCompleted: number },
    source: ProgressSource = CURRENT_PROGRESS_SOURCE,
  ) {
    if (!current || phase.kind !== 'exercise') return;
    const exercise = current;
    const response = await send({
      action: 'complete_exercise',
      sessionId: session.sessionId,
      sequenceNumber: exercise.sequenceNumber,
      ...values,
    });
    if (!response) return; // refused (error shown on the exercise screen) or duplicate
    const result = confirmedResult(exercise, values, response, source);
    if (result) setResults((known) => ({ ...known, [exercise.sequenceNumber]: result }));
    setExercises((list) => withStatus(list, exercise.sequenceNumber, 'completed'));
    setPhase({ kind: 'result', exercise: { ...exercise, status: 'completed' }, index: position, result });
  }

  async function skip(sequenceNumber: number) {
    setConfirm(null);
    const result = await send({ action: 'skip_exercise', sessionId: session.sessionId, sequenceNumber });
    if (!result) return;
    const next = withStatus(exercises, sequenceNumber, 'skipped');
    setExercises(next);
    // Skipped exercises have no results screen. Skipping the last one never
    // finishes the session: the plan screen then offers Finish Session.
    setPhase({ kind: afterSkip(next) });
  }

  async function end() {
    setConfirm(null);
    const result = await send({ action: 'end_session', sessionId: session.sessionId });
    if (result) onClosed(); // refused (error shown) or duplicate: stay
  }

  const secondary = {
    busy,
    onSkip: () => current && setConfirm({ kind: 'skip', sequenceNumber: current.sequenceNumber }),
    onEnd: () => setConfirm({ kind: 'end' }),
  };

  const showsPlan =
    !gone &&
    phase.kind !== 'complete' &&
    phase.kind !== 'result' &&
    !((phase.kind === 'countdown' || phase.kind === 'exercise' || phase.kind === 'prepare') && current);
  useVoiceCommands([
    { id: 'continue-session', run: () => setPhase({ kind: 'prepare' }), enabled: showsPlan && !!current && !busy && kinect.ok },
    { id: 'finish-session', run: () => void advance(exercises), enabled: showsPlan && !current && !busy },
    { id: 'end-session', run: secondary.onEnd, enabled: showsPlan && !busy, confirm: 'end the session' },
  ]);
  // Remote staff alerts raised during this session belong to it (voice/staffAlert.ts).
  useStaffAlertSession(session.sessionId);
  // MIRA 2.0: the first name lets MIRA greet the patient (individual session on the patient's own screen).
  useAssistantContext(
    showsPlan
      ? { screen: 'session plan', mode: 'individual', patientName: session.patientDisplayName.split(/\s+/)[0] || null }
      : null,
  );

  let screen;
  if (gone) {
    screen = (
      <main className="screen screen-center">
        <div className="card status-card">
          <h1 className="title">Session no longer active</h1>
          <p className="message message-info">This session has ended or is no longer available on this MIRA device.</p>
          <button className="btn btn-primary btn-lg" onClick={onClosed}>
            Return to Start <Icon name="arrowRight" />
          </button>
        </div>
      </main>
    );
  } else if (phase.kind === 'complete') {
    screen = (
      <SessionSummary
        exercises={exercises}
        results={results}
        completed={phase.completed}
        skipped={phase.skipped}
        total={phase.total}
        onFinish={onClosed}
      />
    );
  } else if (phase.kind === 'result') {
    screen = (
      <ExerciseResultScreen
        exercise={phase.exercise}
        index={phase.index}
        total={total}
        result={phase.result}
        isLast={nextStep(exercises) === 'complete-session'}
        next={currentExercise(exercises) ?? null}
        scores={boutsEnabled ? (boutScores[phase.exercise.sequenceNumber] ?? []) : undefined}
        busy={busy}
        error={error}
        onContinue={() => void advance(exercises, 'stay')}
      />
    );
  } else if (phase.kind === 'countdown' && current) {
    screen = (
      <Countdown exercise={current} index={position} total={total} onDone={startExercise} onCancel={cancelCountdown} />
    );
  } else if (phase.kind === 'exercise' && current) {
    screen = (
      <ExecuteScreen
        key={current.sequenceNumber}
        exercise={current}
        index={position}
        total={total}
        error={error}
        onComplete={(values, source) => void complete(values, source)}
        onBoutResult={boutsEnabled ? (bout, result) => saveBout(current, bout, result) : undefined}
        onAttemptBoutResult={boutsEnabled ? (bout, result, attemptId) => saveAttemptBout(current, bout, result, attemptId) : undefined}
        sessionId={session.sessionId}
        scores={boutScores[current.sequenceNumber] ?? []}
        lastBout={lastBout}
        {...secondary}
      />
    );
  } else if (phase.kind === 'prepare' && current) {
    screen = (
      <PrepareScreen
        exercise={current}
        index={position}
        total={total}
        error={error}
        onBegin={() => void begin()}
        onBackToPlan={() => setPhase({ kind: 'overview' })}
        kinect={kinect}
        {...secondary}
      />
    );
  } else {
    const started = exercises.some((item) => item.status !== 'pending');
    const sessionDate = session.startedAt ? new Date(session.startedAt) : openedAt;
    const info = [
      { icon: 'user' as const, label: 'Patient', value: session.patientDisplayName },
      { icon: 'calendar' as const, label: 'Session Date', value: formatLongDate(sessionDate) },
      { icon: 'dumbbell' as const, label: 'Total Exercises', value: String(total) },
    ];
    screen = (
      <main className="screen plan">
        <div className="plan-main">
          <h1 className="display">Ready for Your Session?</h1>
          <p className="plan-welcome">
            {started ? 'Welcome back' : 'Welcome'}, {session.patientDisplayName}
          </p>
          <p className="lead">Here are your prescribed exercises for this session.</p>
          <ol className="plan-list">
            {exercises.map((exercise) => {
              const isCurrent = exercise === current;
              const body = (
                <>
                  <span className={`plan-number plan-number-${exercise.status}`} aria-hidden>
                    {exercise.sequenceNumber}
                  </span>
                  <ExerciseImage code={exercise.code} className="plan-thumb" />
                  <span className="plan-text">
                    <span className="plan-name">{exerciseTitle(exercise)}</span>
                    <span className="plan-dose">{dose(exercise)}</span>
                  </span>
                  {isOpen(exercise) ? (
                    isCurrent ? (
                      <Icon name="chevronRight" className="plan-chevron" />
                    ) : null
                  ) : (
                    <span className={`plan-status plan-status-${exercise.status}`}>
                      <Icon name={exercise.status === 'completed' ? 'checkCircle' : 'skip'} />
                      {exercise.status === 'completed' ? 'Completed' : 'Skipped'}
                    </span>
                  )}
                </>
              );
              return (
                <li key={exercise.sequenceNumber} className={`plan-row plan-row-${exercise.status}${isCurrent ? ' plan-row-current' : ''}`}>
                  {isCurrent ? (
                    <button
                      className="card plan-item plan-item-current"
                      onClick={() => setPhase({ kind: 'prepare' })}
                      disabled={busy || !kinect.ok}
                      aria-label={`Exercise ${exercise.sequenceNumber} of ${total}: ${exerciseTitle(exercise)}, ${dose(exercise)}. Open.`}
                    >
                      {body}
                    </button>
                  ) : (
                    <div className="card plan-item">{body}</div>
                  )}
                </li>
              );
            })}
          </ol>
        </div>

        <aside className="plan-aside">
          <section className="card info-card" aria-labelledby="info-title">
            <h2 id="info-title" className="card-heading card-heading-icon">
              <span className="icon-circle icon-circle-lg">
                <Icon name="clipboard" />
              </span>
              Session Information
            </h2>
            <dl className="info-rows">
              {info.map((row) => (
                <div key={row.label} className="info-row">
                  <span className="icon-circle icon-circle-sm">
                    <Icon name={row.icon} />
                  </span>
                  <dt>{row.label}</dt>
                  <dd>{row.value}</dd>
                </div>
              ))}
            </dl>
          </section>
          <section className="card card-soft" aria-labelledby="before-title">
            <h2 id="before-title" className="card-heading card-heading-icon">
              <span className="icon-circle icon-circle-lg">
                <Icon name="heartPulse" />
              </span>
              Before You Start
            </h2>
            <ul className="checklist">
              {BEFORE_YOU_START.map((item) => (
                <li key={item}>
                  <span className="check-dot">
                    <Icon name="check" />
                  </span>
                  {item}
                </li>
              ))}
            </ul>
          </section>
        </aside>

        <footer className="action-bar">
          {error ? (
            <p className="message message-error action-bar-error" role="alert">
              {error}
            </p>
          ) : current && !kinect.ok ? (
            <div className="action-bar-error">
              <KinectNotice gate={kinect} />
            </div>
          ) : null}
          <button className="btn btn-outline btn-lg action-secondary" onClick={secondary.onEnd} disabled={busy}>
            <Icon name="xCircle" /> End Session
          </button>
          {current ? (
            <button className="btn btn-primary btn-lg action-primary" onClick={() => setPhase({ kind: 'prepare' })} disabled={busy || !kinect.ok}>
              {started ? 'Continue Session' : 'Start Session'} <Icon name="arrowRight" />
            </button>
          ) : (
            <button className="btn btn-primary btn-lg action-primary" onClick={() => void advance(exercises)} disabled={busy}>
              {busy ? 'Saving…' : 'Finish Session'} <Icon name="arrowRight" />
            </button>
          )}
        </footer>
      </main>
    );
  }

  return (
    <>
      {phase.kind === 'exercise' && !kinect.ok && kinect.kind === 'disconnected' ? <CameraBanner problem="unavailable" /> : null}
      {screen}
      {identity.registered && (phase.kind === 'prepare' || phase.kind === 'exercise') ? (
        <IndividualIdentityBar api={mira2Api} slot={identity.fresh ? identity.slot : null} />
      ) : null}
      {confirm?.kind === 'skip' ? (
        <ConfirmDialog
          title="Skip this exercise?"
          message={
            isLastOpen(exercises, confirm.sequenceNumber)
              ? 'This is the last exercise. You can finish the session on the next screen.'
              : 'You can continue with the remaining exercises.'
          }
          cancelLabel="Cancel"
          confirmLabel="Skip Exercise"
          onCancel={() => setConfirm(null)}
          onConfirm={() => void skip(confirm.sequenceNumber)}
        />
      ) : null}
      {confirm?.kind === 'end' ? (
        <ConfirmDialog
          title="End this session?"
          message="The current rehabilitation session will be marked as cancelled. Exercises already completed stay recorded."
          cancelLabel="Continue Session"
          confirmLabel="End Session"
          destructive
          onCancel={() => setConfirm(null)}
          onConfirm={() => void end()}
        />
      ) : null}
    </>
  );
}
