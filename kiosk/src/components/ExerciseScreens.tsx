// Exercise preparation and execution screens. They render progress and call
// back to the SessionRunner; they never talk to the backend themselves.

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';

import {
  allSetsDone,
  initialProgress,
  progressReducer,
  setTargetReached,
  type ExerciseProgress,
  type ProgressEvent,
  type ProgressSource,
} from '../execution/exerciseProgress';
import { completionValues, prescribedTotalRepetitions } from '../execution/exerciseResults';
import { REST_END_CUES, repetitionCues, setCompleteCues } from '../execution/liveCues';
import { afterSetComplete, formatRest, secondsLeft } from '../execution/restBetweenSets';
import { dose, exerciseTitle } from '../lib/format';
import { instructionSteps } from '../lib/videoMedia';
import { SET_COMPLETE_TEXT } from '../monitoring/cameraReps';
import { analyzeBout, checkExercise, type BoutResult, type ExerciseCheck } from '../monitoring/boutAnalysis';
import type { BoutSaveOutcome } from '../monitoring/boutSave';
import {
  boutWarningText,
  holdExpired,
  observeRepetitions,
  stallCheckDue,
  startBouts,
  STALL_MS,
  WarningGate,
  type Bout,
  type BoutTracker,
  type HeldWarning,
} from '../monitoring/bouts';
import { monitorConfig } from '../monitoring/env';
import { useActivityMonitor } from '../monitoring/useActivityMonitor';
import { useCameraReps } from '../monitoring/useCameraReps';
import type { KioskSessionExercise } from '../types';
import { browserSpeechEngine, buildSpokenSegments, SpokenGuidanceController } from '../speech/spokenGuidance';
import { useSpokenGuidance } from '../speech/useSpokenGuidance';
import { useAssistantContext, useVoiceCommands } from '../voice/registry';
import { scoreSpeech } from '../execution/scoreSpeech';
import { DoseTiles } from './DoseTiles';
import { ExerciseImage } from './ExerciseImage';
import { ExerciseVideo } from './ExerciseVideo';
import { Icon } from './Icon';
import { MonitorDebugOverlay } from './MonitorDebugOverlay';
import { MonitorDevPanel } from './MonitorDevPanel';
import { MonitorNotice } from './MonitorNotice';
import type { ScoredBout } from '../execution/aiScores';
import { AiScoreCard, MovementQualityCard, SourceTag, Tally } from './ProgressParts';
import { SpokenGuidance } from './SpokenGuidance';

interface Position {
  index: number; // 1-based position in the session
  total: number;
}

interface SecondaryActions {
  busy: boolean;
  onSkip: () => void;
  onEnd: () => void;
}

// ---------------------------------------------------------------------------
// Preparation
// ---------------------------------------------------------------------------

// True while a scrollable element has content below its visible area.
function useMoreBelow<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const check = () => setMore(element.scrollHeight - element.scrollTop - element.clientHeight > 4);
    // The observer also fires once on observe(), giving the initial value.
    const observer = new ResizeObserver(check);
    observer.observe(element);
    element.addEventListener('scroll', check, { passive: true });
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', check);
    };
  }, []);
  return [ref, more] as const;
}

interface PrepareProps extends Position, SecondaryActions {
  exercise: KioskSessionExercise;
  error: string | null;
  onBegin: () => void;
  onBackToPlan: () => void;
}

export function PrepareScreen({ exercise, index, total, busy, error, onBegin, onSkip, onBackToPlan }: PrepareProps) {
  const resuming = exercise.status === 'active';
  const steps = instructionSteps(exercise.instructions);
  // Spoken guidance: existing name, dose and instructions only; off until Play Audio.
  const segments = useMemo(() => buildSpokenSegments(exercise), [exercise]);
  const speech = useSpokenGuidance(segments);
  const [scrollRef, moreBelow] = useMoreBelow<HTMLDivElement>();
  // Any navigation action silences guidance first (unmount also stops it).
  const withSilence = (action: () => void) => () => {
    speech.stop();
    action();
  };
  useVoiceCommands([
    { id: 'ready', run: withSilence(onBegin), enabled: !busy },
    { id: 'back-to-plan', run: withSilence(onBackToPlan), enabled: !busy },
    { id: 'skip-exercise', run: withSilence(onSkip), enabled: !busy, confirm: 'skip this exercise' },
    { id: 'play-audio', run: speech.listen, enabled: speech.supported && speech.hasContent && !speech.speaking },
    { id: 'stop-audio', run: speech.stop, enabled: speech.speaking },
  ]);
  useAssistantContext({ screen: 'exercise instructions', exercise: exerciseTitle(exercise) });
  return (
    <main className="screen prep">
      <header className="prep-head">
        <button className="btn btn-outline btn-sm" onClick={withSilence(onBackToPlan)} disabled={busy}>
          <Icon name="arrowLeft" /> Back to Plan
        </button>
        <div>
          <p className="exercise-count">
            Exercise {index} of {total}
          </p>
          <h1 className="exercise-heading exercise-heading-lg">
            {exerciseTitle(exercise)}
          </h1>
        </div>
      </header>

      <section className="prep-media" aria-label="Demonstration">
        {/* Keyed by code: each exercise starts with fresh playback state. */}
        <ExerciseVideo key={exercise.code} code={exercise.code} name={exerciseTitle(exercise)} />
      </section>

      <section className="card prep-info" aria-label={`${exerciseTitle(exercise)}: ${dose(exercise)}`}>
        <DoseTiles exercise={exercise} />
        <div ref={scrollRef} className={`prep-scroll ${moreBelow ? 'prep-scroll-more' : ''}`}>
          {steps.length > 0 ? (
            <>
              <h2 className="card-heading">Instructions</h2>
              <ol className="steps">
                {steps.map((step, i) => (
                  <li key={i} className="step">
                    {step}
                  </li>
                ))}
              </ol>
            </>
          ) : exercise.description ? (
            <p className="body-text">{exercise.description}</p>
          ) : null}
          {exercise.prescribedInstructions ? (
            <aside className="therapist-note" aria-label="From your therapist">
              <h3 className="therapist-note-title">From your therapist</h3>
              <p className="body-text">{exercise.prescribedInstructions}</p>
            </aside>
          ) : null}
        </div>
        {/* Reads aloud the name, dose and these steps (off until Play Audio). */}
        <SpokenGuidance
          supported={speech.supported}
          hasContent={speech.hasContent}
          speaking={speech.speaking}
          unavailable={speech.unavailable}
          onListen={speech.listen}
          onStop={speech.stop}
        />
      </section>

      <footer className="action-bar">
        {error ? (
          <p className="message message-error action-bar-error" role="alert">
            {error}
          </p>
        ) : null}
        <button className="btn btn-outline btn-lg action-secondary" onClick={withSilence(onSkip)} disabled={busy}>
          <Icon name="skip" /> Skip Exercise
        </button>
        <button className="btn btn-primary btn-lg action-primary" onClick={withSilence(onBegin)} disabled={busy}>
          {busy ? 'Please wait…' : resuming ? 'Resume Exercise' : 'I’m Ready — Start Exercise'} <Icon name="arrowRight" />
        </button>
      </footer>
    </main>
  );
}

// ---------------------------------------------------------------------------
// Execution (Phase 3A: DEVELOPMENT / manual progress source)
// ---------------------------------------------------------------------------

// TEMPORARY INTEGRATION TOOL: on-screen buttons that emit ProgressEvents.
// Replaced in Phase 3B by the pose/ML pipeline emitting the same events.
// Nothing here claims that movement was detected automatically.
function DevProgressControls({
  progress,
  dispatch,
  busy,
  onCompleteExercise,
  mode = 'manual',
  showUndo = false,
}: {
  progress: ExerciseProgress;
  dispatch: (event: ProgressEvent) => void;
  busy: boolean;
  onCompleteExercise: () => void;
  // 'camera': the camera counts; the buttons only correct it (-1 / +1).
  mode?: 'manual' | 'camera';
  showUndo?: boolean; // offer -1 (camera counting enabled)
}) {
  const done = allSetsDone(progress);
  const reached = setTargetReached(progress);
  return (
    <section className="dev-controls" aria-label={mode === 'camera' ? 'Camera count corrections' : 'Development controls'}>
      <p className="dev-label">{mode === 'camera' ? 'COUNTED BY CAMERA · TAP TO CORRECT' : 'DEVELOPMENT CONTROLS'}</p>
      {!done && reached && mode === 'camera' ? (
        <p className="set-complete-prompt" role="status">
          {SET_COMPLETE_TEXT}
        </p>
      ) : null}
      <div className="dev-buttons">
        {!done && showUndo ? (
          <button
            className="btn btn-outline"
            onClick={() => dispatch({ type: 'repetition_undo' })}
            disabled={busy || progress.repetitionsInSet === 0}
            aria-label="Remove one repetition"
          >
            −1
          </button>
        ) : null}
        {!done && !reached ? (
          <button
            className={mode === 'camera' ? 'btn btn-outline' : 'btn btn-primary'}
            onClick={() => dispatch({ type: 'repetition' })}
            disabled={busy}
            aria-label={mode === 'camera' ? 'Add one repetition' : undefined}
          >
            {mode === 'camera' ? '+1' : '+ Repetition'}
          </button>
        ) : null}
        {!done && reached ? (
          <button className="btn btn-primary" onClick={() => dispatch({ type: 'set_complete' })} disabled={busy}>
            Complete Set
          </button>
        ) : null}
        {done ? (
          <button className="btn btn-success" onClick={onCompleteExercise} disabled={busy}>
            {busy ? 'Saving…' : 'Complete Exercise'}
          </button>
        ) : null}
      </div>
    </section>
  );
}

interface ExecuteProps extends Position, SecondaryActions {
  exercise: KioskSessionExercise;
  error: string | null;
  // Bouts (VITE_MIRA_BOUTS_ENABLED; monitoring/bouts.ts): called with each
  // analysed bout of 5 repetitions; the runner saves it for the therapist.
  onBoutResult?: (bout: Bout, result: BoutResult) => void;
  scores?: readonly ScoredBout[];
  lastBout?: { bout: Bout; result: BoutResult; save?: BoutSaveOutcome | 'saving' } | null; // debug overlay only (testing)
  // `source` is shown on the results screen only; it is never sent to the server.
  onComplete: (values: { setsCompleted: number; repetitionsCompleted: number }, source: ProgressSource) => void;
}

export function ExecuteScreen({
  exercise,
  index,
  total,
  busy,
  error,
  onComplete,
  onSkip,
  onEnd,
  onBoutResult,
  scores = [],
  lastBout = null,
}: ExecuteProps) {
  const [progress, dispatch] = useReducer(
    progressReducer,
    initialProgress(exercise.prescribedSets, exercise.prescribedRepetitions),
  );
  const done = allSetsDone(progress);
  const reached = setTargetReached(progress);
  const displaySet = Math.min(progress.currentSet, progress.prescribedSets);

  // Rest between sets (therapist-set, 0 = none). Display and speech only: it
  // never changes counts, results or the session.
  const [rest, setRest] = useState<{ endsAtMs: number } | null>(null);
  const [nowMs, setNowMs] = useState(0);
  const resting = rest !== null;

  // Wrong-exercise reminder (off unless VITE_MIRA_MONITOR_ENABLED=true). Display
  // only: it never changes counts, results or the session. Paused during the
  // rest, so standing still between sets never triggers a reminder.
  // ONE gate for every wrong-exercise warning on this screen (bout check, stall
  // check, 4 s reminder): at most one per 20 s, none twice for the same bout.
  const [gate] = useState(() => new WarningGate());
  const monitor = useActivityMonitor(exercise, { paused: resting, gate });

  // ONE speech controller for every live cue: rest, "Next set", the spoken
  // count and the set-complete prompt (two controllers would cut each other off).
  const [cues] = useState(() => new SpokenGuidanceController(browserSpeechEngine(), () => undefined));
  const [scoreVoice] = useState(() => browserSpeechEngine());
  useEffect(() => () => cues.stop(), [cues]); // leaving the screen silences the cues

  // Camera repetition counting (off unless VITE_MIRA_REP_COUNTING_ENABLED=true).
  // Camera counts go through the same progress events as the taps (so the
  // prescription cap applies); -1 / +1 correct them and are never spoken.
  // Counting happens only INSIDE a set: never during the rest (after Complete
  // Set the progress model is already on the next set).
  const progressRef = useRef(progress);
  const promptedSetRef = useRef<number | null>(null);
  const spokenRef = useRef(false);
  const [usedCamera, setUsedCamera] = useState(false);
  const [corrected, setCorrected] = useState(false);
  useEffect(() => {
    progressRef.current = progress;
  });

  // Bouts: every 5 counted repetitions of a set (camera or taps). A set runs
  // from the start of the live screen (set 1) or the END OF THE REST (later
  // sets); the rest is never part of a bout, and leftover repetitions are not
  // analysed. Each bout is checked and scored in the background, one at a time;
  // a later correction never changes a bout already sent.
  const boutsOn = onBoutResult !== undefined;
  const [boutConfig] = useState(() => monitorConfig());
  const trackerRef = useRef<BoutTracker>(startBouts(1, 0));
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const mountedRef = useRef(false);
  const heldRef = useRef<HeldWarning | null>(null);
  const [boutNotice, setBoutNotice] = useState<{ text: string; sinceMs: number } | null>(null);
  const stallRef = useRef<{ lastCheckMs: number | null; inFlight: boolean }>({ lastCheckMs: null, inFlight: false });
  const [lastStall, setLastStall] = useState<ExerciseCheck | null>(null); // debug overlay only
  useEffect(() => {
    mountedRef.current = true;
    trackerRef.current = startBouts(progressRef.current.currentSet, Date.now());
    return () => {
      mountedRef.current = false; // results still reach the runner; no warning after leaving
    };
  }, []);

  // A wrong-exercise warning, if the gate allows it: held until the next
  // counted repetition, Complete Set or rest start (at most 8 s).
  const holdWarning = useCallback(
    (spanStartMs: number) => {
      const now = Date.now();
      if (!mountedRef.current || heldRef.current || !gate.allow(now, spanStartMs)) return;
      heldRef.current = { text: boutWarningText(exercise.name), sinceMs: now };
    },
    [gate, exercise.name],
  );
  // Shows a held warning and returns it, to be spoken first.
  const releaseWarning = useCallback((): string[] => {
    const held = heldRef.current;
    if (!held) return [];
    heldRef.current = null;
    setBoutNotice({ text: held.text, sinceMs: Date.now() });
    return [held.text];
  }, []);

  const sendBout = (bout: Bout) => {
    const report = onBoutResult;
    if (!report) return;
    queueRef.current = queueRef.current
      .then(async () => {
        const result = await analyzeBout(boutConfig.feedUrl, exercise, bout.startMs, bout.endMs);
        report(bout, result);
        const line = scoreSpeech(result);
        if (line && mountedRef.current && scoreVoice) scoreVoice.speak(line, { onEnd: () => undefined, onError: () => undefined });
        if (result.check.result === 'different_exercise') holdWarning(bout.startMs);
      })
      .catch(() => undefined); // never affects the session
  };
  const trackBouts = (next: ExerciseProgress) => {
    if (!boutsOn) return;
    const observed = observeRepetitions(trackerRef.current, next.repetitionsInSet, Date.now());
    trackerRef.current = observed.tracker;
    observed.bouts.forEach(sendBout);
  };

  const camera = useCameraReps(exercise, !done && !reached && !resting, (n) => {
    const before = progressRef.current;
    let next = before;
    for (let i = 0; i < n; i++) next = progressReducer(next, { type: 'repetition' });
    const added = next.totalRepetitions - before.totalRepetitions;
    if (added <= 0) return;
    for (let i = 0; i < added; i++) dispatch({ type: 'repetition' });
    progressRef.current = next;
    setUsedCamera(true);
    trackBouts(next);
    const said = repetitionCues(next, spokenRef.current);
    if (said.prompted) promptedSetRef.current = next.currentSet;
    const spoken = [...releaseWarning(), ...said.cues]; // a held warning goes first
    if (spoken.length > 0) cues.speak(spoken);
  });
  useEffect(() => {
    spokenRef.current = camera.spokenCount;
  });

  // Target reached by a correction or by hand: prompt once per set.
  useEffect(() => {
    if (!camera.enabled || done || !reached || promptedSetRef.current === progress.currentSet) return;
    promptedSetRef.current = progress.currentSet;
    cues.speak([SET_COMPLETE_TEXT]);
  }, [camera.enabled, done, reached, progress.currentSet, cues]);

  const applyEvent = (event: ProgressEvent): boolean => {
    const current = progressRef.current;
    const next = progressReducer(current, event);
    if (next === current) return false; // not accepted: nothing happens
    progressRef.current = next;
    if (camera.enabled && (event.type === 'repetition' || event.type === 'repetition_undo')) setCorrected(true);
    dispatch(event);
    if (event.type === 'repetition' || event.type === 'repetition_undo') {
      trackBouts(next);
      const held = event.type === 'repetition' ? releaseWarning() : [];
      if (held.length > 0) cues.speak(held);
      return true;
    }
    if (event.type !== 'set_complete') return true;
    const now = Date.now();
    trackerRef.current = startBouts(next.currentSet, now); // leftovers dropped; restarted at the end of the rest
    stallRef.current.lastCheckMs = null;
    camera.rebaseline(); // the next set counts from its own start
    const after = afterSetComplete(next, exercise.prescribedRestSeconds);
    if (after.kind === 'rest') {
      setNowMs(now);
      setRest({ endsAtMs: now + after.seconds * 1000 });
    }
    const said = [...releaseWarning(), ...setCompleteCues(after)];
    if (said.length > 0) cues.speak(said);
    return true;
  };
  const handleEvent = (event: ProgressEvent) => {
    applyEvent(event);
  };
  const live = !busy && !done && !resting;
  useVoiceCommands([
    { id: 'skip-rest', run: () => endRest(), enabled: !busy && resting },
    { id: 'add-one', run: () => handleEvent({ type: 'repetition' }), enabled: live && !reached },
    { id: 'remove-one', run: () => handleEvent({ type: 'repetition_undo' }), enabled: live && progress.repetitionsInSet > 0 },
    { id: 'complete-set', run: () => handleEvent({ type: 'set_complete' }), enabled: live && reached },
    { id: 'complete-exercise', run: () => onComplete(completionValues(progress), countSource), enabled: !busy && done },
    { id: 'skip-exercise', run: onSkip, enabled: !busy, confirm: 'skip this exercise' },
    { id: 'end-session', run: onEnd, enabled: !busy, confirm: 'end the session' },
  ]);
  const lastScored = [...scores].reverse().find((item) => item.result.scored)?.result;
  useAssistantContext({
    screen: resting ? 'rest between sets' : done ? 'exercise finished' : 'exercise in progress',
    exercise: exerciseTitle(exercise),
    set: displaySet,
    sets: progress.prescribedSets,
    reps: progress.repetitionsInSet,
    target: progress.prescribedRepetitions,
    lastScore: lastScored?.scored ? lastScored.ts : null,
    onResume: () => {
      const now = Date.now();
      trackerRef.current = { ...trackerRef.current, startMs: now, lastProgressMs: now };
    },
  });
  const countSource: ProgressSource = usedCamera ? (corrected ? 'camera-corrected' : 'camera') : 'manual-development';
  const liveSource: ProgressSource = camera.source === 'camera' ? (corrected ? 'camera-corrected' : 'camera') : countSource;

  const endRest = useCallback(() => {
    setRest(null);
    trackerRef.current = startBouts(progressRef.current.currentSet, Date.now()); // the next set starts now
    stallRef.current.lastCheckMs = null;
    cues.speak([...REST_END_CUES]);
  }, [cues]);

  // Every 500 ms (bouts on): release a warning held for 8 s, hide the notice
  // after its time, and run the stall check (camera counting, moving, no
  // repetition for 12 s: check those 12 s; another exercise -> warning).
  const liveRef = useRef({ counting: false, cameraCounting: false, motion: null as number | null });
  useEffect(() => {
    liveRef.current = {
      counting: !done && !reached && !resting,
      cameraCounting: camera.enabled && camera.source === 'camera',
      motion: camera.motion,
    };
  });
  useEffect(() => {
    if (!boutsOn) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      if (holdExpired(heldRef.current, now)) cues.speak(releaseWarning());
      setBoutNotice((n) => (n && now - n.sinceMs >= boutConfig.noticeMs ? null : n));
      const stall = stallRef.current;
      const live = liveRef.current;
      const due = stallCheckDue({
        nowMs: now,
        lastProgressMs: trackerRef.current.lastProgressMs,
        lastCheckMs: stall.lastCheckMs,
        counting: live.counting,
        cameraCounting: live.cameraCounting,
        motion: live.motion,
        minMotion: boutConfig.minMotion,
        inFlight: stall.inFlight,
      });
      if (!due) return;
      stall.inFlight = true;
      stall.lastCheckMs = now;
      const spanStartMs = trackerRef.current.startMs; // the bout in progress
      void checkExercise(boutConfig.feedUrl, exercise, now - STALL_MS, now)
        .then((check) => {
          if (!mountedRef.current) return;
          setLastStall(check);
          if (check.result === 'different_exercise') holdWarning(spanStartMs);
        })
        .finally(() => {
          stall.inFlight = false;
        });
    }, 500);
    return () => window.clearInterval(timer);
  }, [boutsOn, boutConfig, cues, exercise, holdWarning, releaseWarning]);

  useEffect(() => {
    if (!rest) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      if (now >= rest.endsAtMs) endRest();
    }, 250);
    return () => window.clearInterval(timer);
  }, [rest, endRest]);

  const restLeft = rest ? secondsLeft(rest.endsAtMs, nowMs) : 0;
  const restUnit = restLeft >= 60 ? 'left' : restLeft === 1 ? 'second left' : 'seconds left';

  return (
    <main className="screen exec">
      <MonitorNotice text={monitor.notice ?? boutNotice?.text ?? null} />
      {import.meta.env.DEV && monitor.simulation ? (
        <MonitorDevPanel simulation={monitor.simulation} status={monitor.status} />
      ) : null}
      {import.meta.env.VITE_MIRA_MONITOR_DEBUG === 'true' && (monitor.debug || camera.debug || lastBout || lastStall) ? (
        <MonitorDebugOverlay
          debug={monitor.debug}
          reps={camera.debug}
          cameraSource={camera.source}
          bout={lastBout}
          stall={lastStall}
        />
      ) : null}
      <header className="exec-head">
        <p className="exercise-count">
          Exercise {index} of {total}
        </p>
        <h1 className="exercise-heading exercise-heading-lg">
          {exerciseTitle(exercise)}
        </h1>
      </header>
      <div className="card exec-media">
        <ExerciseImage code={exercise.code} className="exec-image" />
      </div>
      <div className="exec-side">
        <section className="card exec-progress" aria-labelledby="exec-progress-title">
          <div className="exec-progress-head">
            <h2 id="exec-progress-title" className="exec-set">
              {done
                ? 'All sets complete'
                : rest
                  ? `Rest before set ${displaySet} of ${progress.prescribedSets}`
                  : `Set ${displaySet} of ${progress.prescribedSets}`}
            </h2>
            <SourceTag source={liveSource} />
          </div>
          {camera.enabled && camera.source === 'manual' && !done && !rest ? (
            <p className="camera-fallback" role="status">
              Camera count not available right now: count by hand.
            </p>
          ) : null}
          {/* The therapist's sets, repetitions and rest define the exercise. */}
          {rest ? (
            <div className="exec-current exec-rest" role="timer" aria-live="polite">
              <span className="exec-rest-label">Rest</span>
              <span className="counter-big">{formatRest(restLeft)}</span>
              <span className="counter-label">{restUnit}</span>
              <button className="btn btn-primary btn-lg exec-rest-skip" onClick={endRest} disabled={busy}>
                Skip rest <Icon name="arrowRight" />
              </button>
            </div>
          ) : (
            <div className="exec-current" aria-live="polite">
              <span className="counter-big">
                {done ? progress.prescribedRepetitions : progress.repetitionsInSet}{' '}
                <span className="counter-of">of {progress.prescribedRepetitions}</span>
              </span>
              <span className="counter-label">repetitions this set</span>
            </div>
          )}
          <div className="tallies">
            <Tally label="Sets completed" done={progress.setsCompleted} target={progress.prescribedSets} />
            <Tally
              label="Total repetitions"
              done={progress.totalRepetitions}
              target={prescribedTotalRepetitions(progress.prescribedSets, progress.prescribedRepetitions)}
            />
          </div>
          {rest ? null : (
            <DevProgressControls
              progress={progress}
              dispatch={handleEvent}
              busy={busy}
              onCompleteExercise={() => onComplete(completionValues(progress), countSource)}
              mode={camera.source === 'camera' ? 'camera' : 'manual'}
              showUndo={camera.enabled}
            />
          )}
        </section>
        {boutsOn ? <AiScoreCard items={scores} variant="live" /> : <MovementQualityCard variant="live" />}
      </div>
      <footer className="action-bar">
        {error ? (
          <p className="message message-error action-bar-error" role="alert">
            {error}
          </p>
        ) : null}
        <button className="btn btn-outline btn-lg action-secondary" onClick={onSkip} disabled={busy}>
          <Icon name="skip" /> Skip Exercise
        </button>
        <button className="btn btn-outline btn-lg action-secondary" onClick={onEnd} disabled={busy}>
          <Icon name="xCircle" /> End Session
        </button>
      </footer>
    </main>
  );
}
