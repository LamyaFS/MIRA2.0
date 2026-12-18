// A whole group session on one robot (VITE_MIRA_GROUP_SESSIONS_ENABLED):
//   lobby (shared QR) -> identification & readiness -> each shared exercise
//   (GroupExerciseScreen; starts only with the Kinect ready) -> complete_session for every member -> summary.
// With `resume` (dashboard reloaded while the group was running) the lobby is
// skipped: robot-lobby start is idempotent and returns the running sessions,
// and the group continues at identification, then the first unfinished exercise.
// Members are shown by slot ("Patient A"), never by full name. Ending early
// asks for confirmation and ends every member's session.

import { useCallback, useEffect, useMemo, useState } from 'react';

import { resumeIndex, type GroupMemberSession, type LobbyState } from '../group/lobby';
import { clearParticipants } from '../identity/participants';
import { exerciseTitle } from '../lib/format';
import type { Mira2Api } from '../mira2/api';
import type { Mira2Flags } from '../mira2/flags';
import { slotLabel, type Slot } from '../mira2/poseClient';
import { ConfirmDialog } from './ConfirmDialog';
import { GroupExerciseScreen, type SlotOutcome } from './GroupExerciseScreen';
import { GroupLobby } from './GroupLobby';
import { Icon } from './Icon';
import { IdentifyScreen } from './IdentifyScreen';
import { KinectGateScreen } from './KinectStatus';

type Phase =
  | { kind: 'lobby' }
  | { kind: 'resuming' }
  | { kind: 'identify' }
  | { kind: 'exercise'; index: number }
  | { kind: 'finishing' }
  | { kind: 'summary' };

interface Props {
  api: Mira2Api;
  flags: Mira2Flags;
  onClosed: () => void;
  resume?: boolean;
  onAdminAllowedChange?: (allowed: boolean) => void;
}

export function GroupSession({ api, flags, onClosed, resume = false, onAdminAllowedChange }: Props) {
  const [phase, setPhase] = useState<Phase>(resume ? { kind: 'resuming' } : { kind: 'lobby' });
  const [firstIndex, setFirstIndex] = useState(0);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const [resumeTry, setResumeTry] = useState(0);
  const [lobby, setLobby] = useState<LobbyState | null>(null);
  const [members, setMembers] = useState<GroupMemberSession[]>([]);
  const [results, setResults] = useState<Record<number, Partial<Record<Slot, SlotOutcome>>>>({});
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    onAdminAllowedChange?.(phase.kind !== 'exercise');
    return () => onAdminAllowedChange?.(true);
  }, [phase.kind, onAdminAllowedChange]);

  useEffect(() => {
    if (phase.kind !== 'resuming') return;
    let active = true;
    void (async () => {
      const [state, started] = await Promise.all([api.lobbyState(), api.startLobby()]);
      if (!active) return;
      if (state.ok && state.value && started.ok) {
        setLobby(state.value);
        setMembers(started.value);
        setFirstIndex(resumeIndex(started.value));
        setPhase({ kind: 'identify' });
        return;
      }
      setResumeError(!started.ok ? started.message : !state.ok ? state.message : 'The group session could not be found.');
    })();
    return () => {
      active = false;
    };
  }, [api, phase.kind, resumeTry]);

  const plan = useMemo(() => members[0]?.exercises ?? [], [members]);
  const labels = Object.fromEntries(
    members.map((m) => [m.slot, lobby?.slots.find((s) => s.slot === m.slot)?.label ?? slotLabel(m.slot)]),
  ) as Record<Slot, string>;

  const finish = useCallback(async () => {
    setPhase({ kind: 'finishing' });
    setError(null);
    const answers = await Promise.all(members.map((m) => api.updateSession({ action: 'complete_session', sessionId: m.sessionId })));
    void clearParticipants(api.pose);
    const failed = answers.find((a) => !a.ok);
    if (failed && !failed.ok) setError(failed.message);
    setPhase({ kind: 'summary' });
  }, [api, members]);

  const exerciseDone = useCallback(
    (index: number, outcomes: Partial<Record<Slot, SlotOutcome>>) => {
      const exercise = plan[index];
      if (exercise) setResults((r) => ({ ...r, [exercise.sequenceNumber]: outcomes }));
      if (index + 1 < plan.length) setPhase({ kind: 'exercise', index: index + 1 });
      else void finish();
    },
    [plan, finish],
  );

  async function endAll() {
    setConfirmEnd(false);
    await Promise.all(members.map((m) => api.updateSession({ action: 'end_session', sessionId: m.sessionId })));
    void clearParticipants(api.pose);
    void api.closeLobby().catch(() => undefined);
    onClosed();
  }

  let screen;
  if (phase.kind === 'lobby') {
    screen = (
      <GroupLobby
        api={api}
        onStarted={(state, sessions) => {
          setLobby(state);
          setMembers(sessions);
          setPhase({ kind: 'identify' });
        }}
        onCancel={onClosed}
      />
    );
  } else if (phase.kind === 'resuming') {
    screen = (
      <main className="screen screen-center">
        <div className="card status-card">
          {resumeError ? null : <div className="spinner" role="progressbar" aria-label="Resuming" />}
          <h1 className="title">Resuming the group session…</h1>
          {resumeError ? (
            <>
              <p className="message message-error" role="alert">
                {resumeError}
              </p>
              <button
                className="btn btn-primary"
                onClick={() => {
                  setResumeError(null);
                  setResumeTry((n) => n + 1);
                }}
              >
                Try again
              </button>
            </>
          ) : null}
        </div>
      </main>
    );
  } else if (phase.kind === 'identify' && lobby) {
    screen = (
      <IdentifyScreen
        api={api}
        flags={flags}
        lobby={lobby}
        members={members}
        onReady={() => {
          if (firstIndex >= plan.length) void finish();
          else setPhase({ kind: 'exercise', index: firstIndex });
        }}
        onCancel={() => setConfirmEnd(true)}
      />
    );
  } else if (phase.kind === 'exercise' && plan[phase.index]) {
    const index = phase.index;
    screen = (
      <KinectGateScreen key={plan[index]!.sequenceNumber} api={api} onEnd={() => setConfirmEnd(true)}>
        <GroupExerciseScreen
          api={api}
          flags={flags}
          exercise={plan[index]!}
          index={index + 1}
          total={plan.length}
          members={members}
          labels={labels}
          onDone={(outcomes) => exerciseDone(index, outcomes)}
          onEnd={() => setConfirmEnd(true)}
        />
      </KinectGateScreen>
    );
  } else if (phase.kind === 'finishing') {
    screen = (
      <main className="screen screen-center">
        <div className="card status-card">
          <div className="spinner" role="progressbar" aria-label="Saving" />
          <h1 className="title">Saving the session…</h1>
        </div>
      </main>
    );
  } else {
    screen = (
      <main className="screen summary-screen">
        <header className="summary-head">
          <span className="complete-check">
            <Icon name="check" />
          </span>
          <div>
            <h1 className="display">Group Session Complete</h1>
            <p className="lead">Great work, everyone!</p>
          </div>
        </header>
        <section className="card summary-card" aria-label="Group summary">
          <ol className="summary-list">
            {plan.map((exercise) => (
              <li key={exercise.sequenceNumber} className="summary-row group-summary-row">
                <span className="summary-name">{exerciseTitle(exercise)}</span>
                <span className="group-summary-slots">
                  {members.map((m) => {
                    const o = results[exercise.sequenceNumber]?.[m.slot];
                    return (
                      <span key={m.slot} className={`summary-status summary-status-${o?.status ?? 'skipped'}`}>
                        {labels[m.slot]}: {o ? (o.status === 'completed' ? `${o.repetitionsCompleted} reps` : 'Skipped') : 'Not done'}
                      </span>
                    );
                  })}
                </span>
              </li>
            ))}
          </ol>
          {error ? (
            <p className="message message-error" role="alert">
              {error}
            </p>
          ) : null}
        </section>
        <footer className="action-bar">
          <span />
          <button className="btn btn-primary btn-lg action-primary" onClick={onClosed}>
            Finish <Icon name="arrowRight" />
          </button>
        </footer>
      </main>
    );
  }

  return (
    <>
      {screen}
      {confirmEnd ? (
        <ConfirmDialog
          title="End the group session?"
          message="Every member's session will be marked as cancelled. Exercises already completed stay recorded."
          cancelLabel="Continue Session"
          confirmLabel="End Session"
          destructive
          onCancel={() => setConfirmEnd(false)}
          onConfirm={() => void endAll()}
        />
      ) : null}
    </>
  );
}
