// Shown by a LINKED robot between sessions. Deliberately shows no patient name
// or details: those appear only after Start (from the robot or the phone).

import type { RobotSession } from '../robot/robotState';
import { useAssistantContext, useVoiceCommands } from '../voice/registry';
import { Icon } from './Icon';

const TEXT: Record<RobotSession, string> = {
  available: 'Your session is ready. Tap Start when you are ready to begin.',
  completed_today: "Today's session is complete. Well done! MIRA will be ready for your next session.",
  none: 'There are no exercises to do right now.',
  active: 'Starting your session…',
};

interface Props {
  session: RobotSession;
  busy: boolean;
  error: string | null;
  onStart: () => void;
  onSetUpFace?: () => void; // MIRA 2.0: consent recorded, no face saved yet
}

export function RobotIdleView({ session, busy, error, onStart, onSetUpFace }: Props) {
  const starting = busy || session === 'active';
  useVoiceCommands([{ id: 'start', run: onStart, enabled: !starting && session === 'available' }]);
  useAssistantContext({
    screen: 'robot idle screen',
    status: `${TEXT[session]}${session === 'available' ? '' : ' A new session is started from the MIRA phone app.'}`,
  });
  return (
    <main className="screen screen-center">
      <div className="card status-card robot-idle">
        <span className={`icon-circle icon-circle-xl ${session === 'completed_today' ? 'robot-idle-done' : ''}`}>
          <Icon name={session === 'completed_today' ? 'checkCircle' : 'heartPulse'} />
        </span>
        <h1 className="display">
          <span className="accent">MIRA</span> is ready
        </h1>
        <p className="lead">{TEXT[session]}</p>
        {error ? (
          <p className="message message-error" role="alert">
            <Icon name="alert" /> {error}
          </p>
        ) : null}
        {session === 'available' || session === 'active' ? (
          <button className="btn btn-primary btn-lg robot-start" onClick={onStart} disabled={starting}>
            {starting ? (
              <>
                <span className="spinner spinner-sm" aria-hidden /> Starting…
              </>
            ) : (
              <>
                Start <Icon name="arrowRight" />
              </>
            )}
          </button>
        ) : null}
        {session === 'available' ? <p className="robot-idle-hint">You can also tap Start on MIRA in the app.</p> : null}
        {onSetUpFace && !starting ? (
          <button className="btn btn-outline robot-face" onClick={onSetUpFace}>
            <Icon name="scan" /> Set up face recognition
          </button>
        ) : null}
      </div>
    </main>
  );
}
