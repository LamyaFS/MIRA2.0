// Group exercise screen: the same exercise for everyone (demonstration and
// instructions), one progress card per slot. Each slot moves at its own pace,
// with its own rest timer and its own end-of-set check; the group moves on
// when every slot finished or was skipped by staff (admin PIN).
// * Counts: GET /v1/participants per slot (increase since the set start), with
//   -1 / +1 per slot. Without the camera: +1 taps only.
// * Bouts: every 5 counted repetitions per slot -> /v1/bout/<slot>/... ->
//   record_bout_score for that member's session (with its set attempt). A
//   different exercise gives a calm reminder on that card (one warning gate
//   per slot). No scores are ever shown or spoken on this shared screen.
// * Server: kiosk-session start/complete/skip_exercise per member session_id.
// * Recovery, per slot only: an uncertain identity pauses that patient's
//   counting (the pose service never counts it either) until the face matches
//   again or staff confirm (/v1/assign, stays "supervised"); a long stillness
//   (idleSeconds) asks "Still with us?", then offers a break / restart; a
//   break pauses only that patient. The camera banner appears only after a
//   grace period, and stale joints are never shown.

import { useCallback, useEffect, useRef, useState } from 'react';

import { setTargetReached } from '../execution/exerciseProgress';
import { secondsLeft } from '../execution/restBetweenSets';
import { analyzeSlotBout } from '../group/groupBouts';
import {
  addRepetitions,
  beginCheck,
  completeSet,
  correct,
  endRest,
  groupExerciseDone,
  repeatSet,
  restartSet,
  skipSlot,
  slotCompletionValues,
  slotRun,
  startGroupExercise,
  tickRests,
  toReview,
  type GroupExerciseRun,
} from '../group/groupFlow';
import { idleLevel, nextDismissal, type IdleLevel } from '../group/inactivity';
import type { GroupMemberSession } from '../group/lobby';
import { INITIAL_SLOT_REPS, observeSlotReps, rebaselineSlot, type SlotRepsState } from '../group/slotReps';
import { ASSIGN_FAILURE_TEXT, assignSupervised } from '../identity/participants';
import { useCameraIssue } from '../identity/useCameraIssue';
import { useParticipants } from '../identity/useParticipants';
import { INITIAL_TRACKER, observeVisibility, visibilityView, type VisibilityTracker, type VisibilityView } from '../identity/visibility';
import { exerciseTitle } from '../lib/format';
import { instructionSteps } from '../lib/videoMedia';
import type { Mira2Api } from '../mira2/api';
import type { Mira2Flags } from '../mira2/flags';
import type { Slot } from '../mira2/poseClient';
import { boutWarningText, observeRepetitions, startBouts, WarningGate, type BoutTracker } from '../monitoring/bouts';
import { monitorConfig } from '../monitoring/env';
import { browserSpeechEngine } from '../speech/spokenGuidance';
import { useAssistantContext } from '../voice/registry';
import { useStaffAlertSession } from '../voice/staffAlert';
import { SpeechQueue } from '../voice/speechQueue';
import type { KioskSessionExercise } from '../types';
import { verifierDeps } from '../verification/deps';
import { SlotVerifier } from '../verification/slotVerifier';
import type { SetVerification } from '../verification/verify';
import { CameraBanner } from './CameraBanner';
import { DemoOverlay } from './DemoOverlay';
import { ExerciseVideo } from './ExerciseVideo';
import { GroupSlotCard } from './GroupSlotCard';
import { Icon } from './Icon';
import { StaffPin } from './StaffPin';

export interface SlotOutcome {
  status: 'completed' | 'skipped';
  setsCompleted: number;
  repetitionsCompleted: number;
}

interface Props {
  api: Mira2Api;
  flags: Mira2Flags;
  exercise: KioskSessionExercise; // the shared plan entry
  index: number;
  total: number;
  members: GroupMemberSession[];
  labels: Record<Slot, string>;
  manual: boolean; // no camera identification: count by hand
  onDone: (outcomes: Partial<Record<Slot, SlotOutcome>>) => void;
  onEnd: () => void;
}

const NOTICE_MS = 10_000;
const clock = () => Date.now(); // event handlers only

export function GroupExerciseScreen({ api, flags, exercise, index, total, members, labels, manual, onDone, onEnd }: Props) {
  const slots = members.map((m) => m.slot);
  const [run, setRunState] = useState<GroupExerciseRun>(() => startGroupExercise(slots, exercise, Date.now()));
  const runRef = useRef(run);
  const setRun = useCallback((next: GroupExerciseRun) => {
    runRef.current = next;
    setRunState(next);
  }, []);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [visViews, setVisViews] = useState<Partial<Record<Slot, VisibilityView>>>({});
  const [boutsOn] = useState(() => monitorConfig().bouts);
  const [verifyStates, setVerifyStates] = useState<Partial<Record<Slot, SetVerification>>>({});
  const [verifiers] = useState(() => {
    const map = new Map<Slot, SlotVerifier>();
    if (!flags.setVerification) return map;
    const deps = verifierDeps(api);
    for (const m of members) {
      map.set(
        m.slot,
        new SlotVerifier(
          { slot: m.slot, sessionId: m.sessionId, sequenceNumber: exercise.sequenceNumber, exerciseCode: exercise.code, maxRetries: flags.maxRetries },
          deps,
          (state) => setVerifyStates((all) => ({ ...all, [m.slot]: state })),
        ),
      );
    }
    return map;
  });
  const [errors, setErrors] = useState<Partial<Record<Slot, string>>>({});
  const [checkText, setCheckText] = useState<Partial<Record<Slot, string>>>({});
  const [notices, setNotices] = useState<Partial<Record<Slot, { text: string; sinceMs: number }>>>({});
  const [busy, setBusy] = useState<Partial<Record<Slot, boolean>>>({});
  const [staffSkip, setStaffSkip] = useState<Slot | null>(null);
  const [demo, setDemo] = useState(false);
  // One queue for all patients: lines never cut each other off; safety first, stale lines dropped.
  const [voice] = useState(() => new SpeechQueue(browserSpeechEngine()));
  const repsRef = useRef<Partial<Record<Slot, SlotRepsState>>>({});
  const boutRef = useRef<Partial<Record<Slot, BoutTracker>>>({});
  const visRef = useRef<Partial<Record<Slot, VisibilityTracker>>>({});
  const [gates] = useState(() => new Map(slots.map((s) => [s, new WarningGate()])));
  const outcomes = useRef<Partial<Record<Slot, SlotOutcome>>>({});
  const chains = useRef<Partial<Record<Slot, Promise<unknown>>>>({});
  const mounted = useRef(true);
  const participants = useParticipants(api, !manual);
  const cameraIssue = useCameraIssue(participants.state, participants.fresh, !manual);
  const member = (slot: Slot) => members.find((m) => m.slot === slot)!;
  // MIRA 2.0 assistant context for a shared screen: no names, no scores, no per-patient numbers.
  useAssistantContext({
    screen: 'group exercise',
    exercise: exerciseTitle(exercise),
    mode: 'group',
    patients: members.length,
    exerciseDescription: exercise.instructions ?? null,
    exercisesDone: index - 1,
    exercisesTotal: total,
  });
  // Remote staff alerts: any member's session identifies the group (recorded as a group alert, no patient).
  useStaffAlertSession(members[0]?.sessionId);
  // Per-slot recovery state.
  const [paused, setPaused] = useState<Partial<Record<Slot, boolean>>>({});
  const pausedRef = useRef(paused);
  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);
  const [dismissed, setDismissed] = useState<Partial<Record<Slot, number | null>>>({});
  const [forcedRecovery, setForcedRecovery] = useState<Partial<Record<Slot, boolean>>>({});
  const [confirmMsg, setConfirmMsg] = useState<Partial<Record<Slot, string>>>({});
  const [confirming, setConfirming] = useState<Slot | null>(null);
  const [staffConfirm, setStaffConfirm] = useState<Slot | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      voice.stop();
    };
  }, [voice]);

  // One server call at a time per member session.
  const serverCall = useCallback(
    (slot: Slot, call: () => Promise<{ ok: boolean; message?: string }>) => {
      const next = (chains.current[slot] ?? Promise.resolve()).then(async () => {
        const r = await call().catch(() => ({ ok: false, message: 'MIRA could not save this. It will try again.' }));
        if (!mounted.current) return r;
        setErrors((all) => ({ ...all, [slot]: r.ok ? undefined : (r.message ?? 'Not saved.') }));
        return r;
      });
      chains.current[slot] = next;
      return next;
    },
    [],
  );

  // A slot's set starts: counting baseline, bouts and (verification) a new attempt.
  const startSlotSet = useCallback(
    (slot: Slot, setNumber: number) => {
      const now = Date.now();
      repsRef.current[slot] = rebaselineSlot(repsRef.current[slot] ?? INITIAL_SLOT_REPS);
      boutRef.current[slot] = startBouts(setNumber, now);
      void verifiers.get(slot)?.startSet(setNumber);
    },
    [verifiers],
  );

  // Start: start_exercise for every member, then set 1 for that slot once it is
  // saved (start_set_attempt is refused while the exercise is not started).
  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      for (const m of members) {
        void serverCall(m.slot, () => api.updateSession({ action: 'start_exercise', sessionId: m.sessionId, sequenceNumber: exercise.sequenceNumber }))
          .then(() => {
            if (!cancelled) startSlotSet(m.slot, 1);
          });
      }
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      for (const m of members) {
        const s = slotRun(runRef.current, m.slot);
        verifiers.get(m.slot)?.cancel(s?.progress.repetitionsInSet ?? 0);
      }
    };
  }, [api, exercise.sequenceNumber, members, serverCall, startSlotSet, verifiers]);

  const sendBout = useCallback(
    (slot: Slot, bout: { setNumber: number; boutNumber: number; startMs: number; endMs: number }) => {
      if (!boutsOn) return;
      const m = members.find((x) => x.slot === slot);
      if (!m) return;
      const verifier = verifiers.get(slot);
      const key = verifier?.currentKey() ?? null;
      const analysis = analyzeSlotBout(api.pose, { code: exercise.code, slot }, bout.startMs, bout.endMs);
      if (verifier && key) verifier.addBoutCheck(key, analysis.then((r) => r.check));
      const save = analysis.then(async (result) => {
        if (verifier && key) verifier.noteBoutResult(key, result);
        if (result.check.result === 'different_exercise' && mounted.current && gates.get(slot)?.allow(Date.now(), bout.startMs)) {
          const text = boutWarningText(exercise.name);
          setNotices((all) => ({ ...all, [slot]: { text, sinceMs: Date.now() } }));
          voice.say(`${labels[slot]}. ${text}`, { priority: 'identity', key: `${slot}:warning` });
        }
        const attemptId = verifier && key ? await verifier.attemptIdFor(key) : undefined;
        if (verifier && !attemptId) return; // saved only with its attempt
        if (!attemptId && result.experimental) return; // experimental: only as a test set attempt
        await api.recordBoutScore(m.sessionId, exercise.sequenceNumber, bout.setNumber, bout.boutNumber, result, attemptId ?? undefined);
      });
      if (verifier && key) verifier.addBoutSave(key, save);
      void save.catch(() => undefined);
    },
    [api, boutsOn, exercise, gates, labels, verifiers, voice, members],
  );

  const trackBouts = useCallback(
    (slot: Slot, next: GroupExerciseRun) => {
      const s = slotRun(next, slot);
      const tracker = boutRef.current[slot];
      if (!s || !tracker) return;
      const observed = observeRepetitions(tracker, s.progress.repetitionsInSet, Date.now());
      boutRef.current[slot] = observed.tracker;
      observed.bouts.forEach((b) => sendBout(slot, b));
    },
    [sendBout],
  );

  // Camera counts and visibility from /v1/participants.
  useEffect(() => {
    const state = participants.state;
    const now = Date.now();
    let next = runRef.current;
    for (const s of next.slots) {
      const p = state?.slots.find((x) => x.slot === s.slot) ?? null;
      visRef.current[s.slot] = observeVisibility(
        visRef.current[s.slot] ?? INITIAL_TRACKER,
        p ? { visibility: p.visibility, tracking: p.tracking, readyForSeconds: p.readyForSeconds } : null,
        now,
        s.phase === 'resting',
      );
      if (!p) continue;
      // Never under an uncertain identity, and not while this patient is on a break.
      const counting = s.phase === 'exercising' && !setTargetReached(s.progress) && p.identity === 'identified' && !pausedRef.current[s.slot];
      const observed = observeSlotReps(repsRef.current[s.slot] ?? INITIAL_SLOT_REPS, p.reps[exercise.code as keyof typeof p.reps], p.repsEpoch, counting);
      repsRef.current[s.slot] = observed.state;
      if (observed.newReps > 0) {
        next = addRepetitions(next, s.slot, observed.newReps);
        trackBouts(s.slot, next);
      }
    }
    if (next !== runRef.current) setRun(next);
    // A "Continue" stays valid only while the patient keeps still.
    setDismissed((all) => {
      let changed = false;
      const out: Partial<Record<Slot, number | null>> = { ...all };
      for (const [slot, at] of Object.entries(all) as [Slot, number | null][]) {
        const idle = state?.slots.find((x) => x.slot === slot)?.idleSeconds ?? null;
        const kept = nextDismissal(idle, at ?? null);
        if (kept !== at) {
          out[slot] = kept;
          changed = true;
        }
      }
      return changed ? out : all;
    });
  }, [participants.state, exercise.code, setRun, trackBouts]);

  // Rest timers, notices, and moving on once everyone is done.
  const doneSent = useRef(false);
  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      setVisViews(
        Object.fromEntries(
          runRef.current.slots.flatMap((s) => {
            const tracker = visRef.current[s.slot];
            return tracker ? [[s.slot, visibilityView(tracker, now, 'live', s.phase === 'resting')]] : [];
          }),
        ),
      );
      const { run: next, started } = tickRests(runRef.current, now);
      if (started.length > 0) {
        setRun(next);
        for (const slot of started) startSlotSet(slot, slotRun(next, slot)!.progress.currentSet);
        for (const slot of started) voice.say(`${labels[slot]}, next set.`, { key: slot });
      }
      setNotices((all) => {
        const keep = Object.fromEntries(Object.entries(all).filter(([, n]) => n && now - n.sinceMs < NOTICE_MS));
        return Object.keys(keep).length === Object.keys(all).length ? all : keep;
      });
    }, 250);
    return () => window.clearInterval(timer);
  }, [labels, setRun, startSlotSet, voice]);

  useEffect(() => {
    if (!groupExerciseDone(run) || doneSent.current) return;
    doneSent.current = true;
    void Promise.all(Object.values(chains.current)).then(() => mounted.current && onDone(outcomes.current));
  }, [run, onDone]);

  // ------------------------------------------------------------ actions

  const afterSetAccepted = (slot: Slot) => {
    verifiers.get(slot)?.settle();
    const setNumber = slotRun(runRef.current, slot)!.progress.currentSet;
    const next = completeSet(runRef.current, slot, clock());
    setRun(next);
    const s = slotRun(next, slot)!;
    if (s.phase === 'finished') {
      const values = slotCompletionValues(s);
      outcomes.current[slot] = { status: 'completed', ...values };
      const m = member(slot);
      // After this slot's finalize calls: the server refuses to complete an
      // exercise with an attempt in progress (attempts_not_final).
      void serverCall(slot, async () => {
        await verifiers.get(slot)?.flush();
        return api.updateSession({ action: 'complete_exercise', sessionId: m.sessionId, sequenceNumber: exercise.sequenceNumber, ...values });
      });
      voice.say(`${labels[slot]}, well done. You finished this exercise.`, { priority: 'encouragement', key: slot });
    } else if (s.phase === 'exercising') {
      startSlotSet(slot, s.progress.currentSet);
    } else if (s.phase === 'resting') {
      voice.say(`${labels[slot]}, set ${setNumber} complete. Rest now.`, { key: slot });
    }
  }

  const completeSlotSet = async (slot: Slot) => {
    const s = slotRun(runRef.current, slot);
    if (!s || s.phase !== 'exercising' || busy[slot]) return;
    const verifier = verifiers.get(slot);
    if (!verifier) {
      afterSetAccepted(slot);
      return;
    }
    setRun(beginCheck(runRef.current, slot));
    setBusy((b) => ({ ...b, [slot]: true }));
    const setNumber = s.progress.currentSet;
    const outcome = await verifier.complete(s.progress.repetitionsInSet);
    setBusy((b) => ({ ...b, [slot]: false }));
    if (!mounted.current) return;
    if (outcome.kind === 'review') {
      setRun(toReview(runRef.current, slot));
      return;
    }
    if (outcome.kind === 'ignored' && verifier.state.phase.kind !== 'idle') return;
    setCheckText((t) => ({ ...t, [slot]: outcome.outcome === 'verified' ? `Set ${setNumber} checked` : `Set ${setNumber} not checked` }));
    afterSetAccepted(slot);
  }

  const repeatSlotSet = async (slot: Slot) => {
    const verifier = verifiers.get(slot);
    if (!verifier || !(await verifier.repeat())) return;
    if (!mounted.current) return;
    const next = repeatSet(runRef.current, slot, clock());
    setRun(next);
    repsRef.current[slot] = rebaselineSlot(repsRef.current[slot] ?? INITIAL_SLOT_REPS);
    boutRef.current[slot] = startBouts(slotRun(next, slot)!.progress.currentSet, clock());
    setCheckText((t) => ({ ...t, [slot]: undefined }));
  }

  const continueSlot = (slot: Slot) => {
    const verifier = verifiers.get(slot);
    if (!verifier?.continueWithoutScore()) return;
    const setNumber = slotRun(runRef.current, slot)!.progress.currentSet;
    setCheckText((t) => ({ ...t, [slot]: `Set ${setNumber} not scored` }));
    afterSetAccepted(slot);
  }

  const skipRest = (slot: Slot) => {
    const next = endRest(runRef.current, slot, clock());
    if (next === runRef.current) return;
    setRun(next);
    startSlotSet(slot, slotRun(next, slot)!.progress.currentSet);
  }

  const correctSlot = (slot: Slot, delta: 1 | -1) => {
    const next = correct(runRef.current, slot, delta);
    if (next === runRef.current) return;
    setRun(next);
    trackBouts(slot, next);
  }

  // End Session (asks for confirmation next): first let every finalize call finish.
  const [ending, setEnding] = useState(false);
  const endAfterFinalize = async () => {
    setEnding(true);
    await Promise.all([...verifiers.values()].map((v) => v.flush()));
    if (mounted.current) setEnding(false);
    onEnd();
  };

  const staffSkipSlot = (slot: Slot) => {
    setStaffSkip(null);
    const s = slotRun(runRef.current, slot);
    if (!s || s.phase === 'finished' || s.phase === 'skipped') return;
    verifiers.get(slot)?.cancel(s.progress.repetitionsInSet);
    setRun(skipSlot(runRef.current, slot));
    outcomes.current[slot] = { status: 'skipped', setsCompleted: s.progress.setsCompleted, repetitionsCompleted: s.progress.totalRepetitions };
    const m = member(slot);
    void serverCall(slot, async () => {
      await verifiers.get(slot)?.flush(); // earlier sets keep their accepted bouts
      return api.updateSession({ action: 'skip_exercise', sessionId: m.sessionId, sequenceNumber: exercise.sequenceNumber });
    });
  }

  // ------------------------------------------------ per-slot recovery

  const confirmSlot = async (slot: Slot) => {
    setStaffConfirm(null);
    setConfirming(slot);
    setConfirmMsg((m) => ({ ...m, [slot]: undefined }));
    const result = await assignSupervised(api.pose, slot);
    if (!mounted.current) return;
    setConfirming(null);
    setConfirmMsg((m) => ({ ...m, [slot]: result.ok ? undefined : ASSIGN_FAILURE_TEXT[result.reason] }));
  };

  const idleFor = (slot: Slot, phase: GroupExerciseRun['slots'][number]['phase']): IdleLevel => {
    if (forcedRecovery[slot] && phase === 'exercising' && !paused[slot]) return 'recovery';
    const idle = participants.state?.slots.find((x) => x.slot === slot)?.idleSeconds ?? null;
    return idleLevel(idle, phase, paused[slot] === true, dismissed[slot] ?? null);
  };

  const idleContinue = (slot: Slot) => {
    const idle = participants.state?.slots.find((x) => x.slot === slot)?.idleSeconds ?? null;
    setDismissed((d) => ({ ...d, [slot]: idle }));
    setForcedRecovery((f) => ({ ...f, [slot]: false }));
  };

  const takeBreak = (slot: Slot) => {
    setPaused((p) => ({ ...p, [slot]: true }));
    setForcedRecovery((f) => ({ ...f, [slot]: false }));
    voice.say(`${labels[slot]}, take your time. Tap continue when you are ready.`, { key: slot });
  };

  const resume = (slot: Slot) => {
    // Counting starts from the current camera count: nothing during the break counts.
    repsRef.current[slot] = rebaselineSlot(repsRef.current[slot] ?? INITIAL_SLOT_REPS);
    setPaused((p) => ({ ...p, [slot]: false }));
    setDismissed((d) => ({ ...d, [slot]: null }));
  };

  // Start the current set again: the old attempt is abandoned (its bouts are
  // rejected), a new attempt for the same set number starts.
  const restartSlotSet = (slot: Slot) => {
    const s = slotRun(runRef.current, slot);
    if (!s || s.phase !== 'exercising') return;
    verifiers.get(slot)?.cancel(s.progress.repetitionsInSet);
    const next = restartSet(runRef.current, slot, clock());
    setRun(next);
    setPaused((p) => ({ ...p, [slot]: false }));
    setForcedRecovery((f) => ({ ...f, [slot]: false }));
    setDismissed((d) => ({ ...d, [slot]: null }));
    setCheckText((t) => ({ ...t, [slot]: undefined }));
    startSlotSet(slot, slotRun(next, slot)!.progress.currentSet);
  };

  const trackingText = (slot: Slot): string => {
    if (manual) return 'Count by hand';
    const p = participants.state?.slots.find((x) => x.slot === slot);
    if (cameraIssue === 'reconnecting') return 'Camera reconnecting — counting paused';
    if (!p) return cameraIssue === 'unavailable' ? 'Camera not available — count by hand' : 'Starting the camera…';
    if (paused[slot]) return 'On a break';
    if (p.identity !== 'identified') return 'Identity check — counting paused';
    if (p.tracking === 'lost') return 'MIRA cannot see you';
    if (p.tracking === 'uncertain') return 'Please spread out a little';
    return 'MIRA is counting';
  };

  // Camera identification in use and this slot's identity is not confirmed.
  const identityCheckFor = (slot: Slot) => {
    if (manual || cameraIssue !== null) return null;
    const p = participants.state?.slots.find((x) => x.slot === slot);
    if (!p || p.identity === 'identified') return null;
    return { message: confirmMsg[slot] ?? null, busy: confirming === slot };
  };

  const steps = instructionSteps(exercise.instructions).slice(0, 4);

  return (
    <main className="screen group-exec">
      <CameraBanner problem={cameraIssue} slow={participants.state?.lowFrameRate === true} />
      {demo ? <DemoOverlay code={exercise.code} name={exerciseTitle(exercise)} onClose={() => setDemo(false)} /> : null}
      <section className="group-exec-demo">
        <header>
          <p className="exercise-count">
            Exercise {index} of {total} · everyone together
          </p>
          <h1 className="exercise-heading exercise-heading-lg">{exerciseTitle(exercise)}</h1>
        </header>
        <div className="group-exec-media">
          <ExerciseVideo key={exercise.code} code={exercise.code} name={exerciseTitle(exercise)} />
        </div>
        {steps.length > 0 ? (
          <ol className="steps group-exec-steps">
            {steps.map((step, i) => (
              <li key={i} className="step">
                {step}
              </li>
            ))}
          </ol>
        ) : null}
      </section>

      <ul className={`group-exec-slots group-exec-slots-${run.slots.length}`}>
        {run.slots.map((s) => {
          const vis = flags.jointVisibility && !manual ? (visViews[s.slot] ?? null) : null;
          const verify = verifyStates[s.slot] ?? null;
          return (
            <GroupSlotCard
              key={s.slot}
              run={s}
              label={labels[s.slot]}
              exerciseCode={exercise.code}
              restLeft={s.restEndsAtMs ? secondsLeft(s.restEndsAtMs, nowMs) : 0}
              vis={vis}
              tracking={trackingText(s.slot)}
              checkText={checkText[s.slot] ?? null}
              notice={notices[s.slot]?.text ?? null}
              error={errors[s.slot] ?? null}
              verify={verify}
              canRepeat={verifiers.get(s.slot)?.canRepeat() ?? false}
              busy={busy[s.slot] === true}
              onAdd={() => correctSlot(s.slot, 1)}
              onRemove={() => correctSlot(s.slot, -1)}
              onCompleteSet={() => void completeSlotSet(s.slot)}
              onSkipRest={() => skipRest(s.slot)}
              onRepeat={() => void repeatSlotSet(s.slot)}
              onWatchDemo={() => setDemo(true)}
              onContinue={() => continueSlot(s.slot)}
              onStaffSkip={() => setStaffSkip(s.slot)}
              identityCheck={identityCheckFor(s.slot)}
              onStaffConfirm={() => setStaffConfirm(s.slot)}
              idle={idleFor(s.slot, s.phase)}
              paused={paused[s.slot] === true}
              onIdleContinue={() => idleContinue(s.slot)}
              onBreak={() => takeBreak(s.slot)}
              onResume={() => resume(s.slot)}
              onRestartSet={() => restartSlotSet(s.slot)}
              onStaffHelp={() => setForcedRecovery((f) => ({ ...f, [s.slot]: true }))}
            />
          );
        })}
      </ul>

      <footer className="action-bar">
        <button className="btn btn-outline btn-lg action-secondary" onClick={() => void endAfterFinalize()} disabled={ending}>
          <Icon name="xCircle" /> End Session
        </button>
        <p className="group-exec-foot">Each person moves at their own pace. We continue when everyone has finished.</p>
      </footer>

      {staffConfirm ? (
        <StaffPin
          purpose={`confirming that this is ${labels[staffConfirm]}`}
          onConfirmed={() => void confirmSlot(staffConfirm)}
          onCancel={() => setStaffConfirm(null)}
        />
      ) : null}
      {staffSkip ? (
        <StaffPin purpose={`skipping this exercise for ${labels[staffSkip]}`} onConfirmed={() => staffSkipSlot(staffSkip)} onCancel={() => setStaffSkip(null)} />
      ) : null}
    </main>
  );
}
