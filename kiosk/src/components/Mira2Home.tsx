// MIRA 2.0 home (shown instead of the robot home only when a MIRA 2.0 mode
// flag is on; see mira2/flags.ts):
//   Standalone  — individual (the existing robot-link QR flow, unchanged) or
//                 group sessions (VITE_MIRA_GROUP_SESSIONS_ENABLED)
//   Navigation  — call MIRA to your location, individual only (SIMULATION)
//   Camera card — Kinect v2 / laptop camera (VITE_MIRA_CAMERA_SELECTION_ENABLED)
// Before a mode starts, the camera is checked (never switched silently).

import { useEffect, useState } from 'react';

import { checkBeforeStart } from '../camera/cameras';
import { useCameras } from '../camera/useCameras';
import type { Mira2Api } from '../mira2/api';
import type { Mira2Flags } from '../mira2/flags';
import type { NavigationRequest } from '../navigation/navigation';
import { fetchRobotState } from '../services/kiosk';
import { CameraCard } from './CameraCard';
import { GroupSession } from './GroupSession';
import { Icon } from './Icon';
import { NavigationView, SimulationBanner } from './NavigationView';
import { RobotHome } from './RobotHome';

type Mode = { kind: 'home' } | { kind: 'individual' } | { kind: 'group' } | { kind: 'navigation' } | { kind: 'arrived'; request: NavigationRequest };

interface Props {
  api: Mira2Api;
  flags: Mira2Flags;
  refreshKey: number;
  onSessionStarted: () => void;
  onLinkedChange: (linked: boolean) => void;
  onAdminAllowedChange?: (allowed: boolean) => void;
}

const POLL_MS = 5000;

export function Mira2Home({ api, flags, refreshKey, onSessionStarted, onLinkedChange, onAdminAllowedChange }: Props) {
  const [mode, setMode] = useState<Mode>({ kind: 'home' });
  const [blocked, setBlocked] = useState<string | null>(null);
  const cameras = useCameras(api, flags.cameraSelection && mode.kind === 'home');

  // A session started from the phone while the mode screen is open: hand over.
  useEffect(() => {
    if (api.mock || mode.kind !== 'home') return;
    let active = true;
    let timer: number | undefined;
    const check = async () => {
      try {
        const state = await fetchRobotState();
        if (!active) return;
        if (state?.session === 'active') {
          onSessionStarted();
          return;
        }
      } catch {
        // offline: the individual screens show it
      }
      timer = window.setTimeout(() => void check(), POLL_MS);
    };
    void check();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [api.mock, mode.kind, onSessionStarted]);

  const check = flags.cameraSelection ? checkBeforeStart(cameras.status, cameras.reachable !== false, cameras.remembered) : null;

  function go(next: Mode) {
    if (check && !check.ok) {
      setBlocked(check.message);
      return;
    }
    setBlocked(null);
    setMode(next);
  }

  const back = () => setMode({ kind: 'home' });

  if (mode.kind === 'group') {
    return <GroupSession api={api} flags={flags} onClosed={back} onAdminAllowedChange={onAdminAllowedChange} />;
  }
  if (mode.kind === 'navigation') {
    return <NavigationView api={api} onBack={back} onArrived={(request) => setMode({ kind: 'arrived', request })} />;
  }
  if (mode.kind === 'individual' || mode.kind === 'arrived') {
    const arrived = mode.kind === 'arrived' ? mode.request : null;
    const started = () => {
      if (arrived) void api.completeNavigation(arrived.id);
      onSessionStarted();
    };
    return (
      <>
        {arrived ? <SimulationBanner /> : null}
        {import.meta.env.DEV && api.mock ? (
          <main className="screen screen-center">
            <div className="card status-card">
              <h1 className="title">Individual session</h1>
              <p className="message message-info">
                DEVELOPMENT MOCK: on a robot, the existing robot-link QR flow runs here. It needs the real server, so it is not simulated.
              </p>
              <button className="btn btn-outline" onClick={() => (arrived ? started() : back())}>
                <Icon name="arrowLeft" /> Back
              </button>
            </div>
          </main>
        ) : (
          <RobotHome
            refreshKey={refreshKey}
            onSessionStarted={started}
            onLinkedChange={onLinkedChange}
            faceEnrollmentApi={flags.faceId ? api : null}
          />
        )}
        {!api.mock ? (
          <button className="btn btn-outline mode-back" onClick={back}>
            <Icon name="arrowLeft" /> Modes
          </button>
        ) : null}
      </>
    );
  }

  return (
    <main className={`screen mira2-home ${flags.cameraSelection ? '' : 'mira2-home-no-camera'}`}>
      <header className="mira2-home-head">
        <h1 className="display">
          Welcome to <span className="accent">MIRA 2.0</span>
        </h1>
        <p className="lead">Choose how MIRA works today.</p>
      </header>

      <section className="mode-cards" aria-label="Operating mode">
        <article className="card mode-card">
          <span className="icon-circle icon-circle-lg">
            <Icon name="heartPulse" />
          </span>
          <h2 className="mode-title">Standalone</h2>
          <p className="mode-text">{flags.groupSessions ? 'Individual and group sessions here at MIRA.' : 'Individual sessions here at MIRA.'}</p>
          <div className="mode-actions">
            <button className="btn btn-primary btn-lg" onClick={() => go({ kind: 'individual' })}>
              <Icon name="user" /> Individual session
            </button>
            {flags.groupSessions ? (
              <button className="btn btn-primary btn-lg" onClick={() => go({ kind: 'group' })}>
                <Icon name="dumbbell" /> Group session
              </button>
            ) : null}
          </div>
        </article>
        {flags.navigation ? (
          <article className="card mode-card">
            <span className="icon-circle icon-circle-lg">
              <Icon name="bolt" />
            </span>
            <h2 className="mode-title">Navigation</h2>
            <p className="mode-text">Call MIRA to your location from the app. Individual sessions only.</p>
            <p className="mode-sim">Simulation — MIRA does not move.</p>
            <div className="mode-actions">
              <button className="btn btn-primary btn-lg" onClick={() => go({ kind: 'navigation' })}>
                Wait for calls <Icon name="arrowRight" />
              </button>
            </div>
          </article>
        ) : null}
      </section>

      {flags.cameraSelection ? (
        <aside className="mira2-home-camera">
          <CameraCard
            status={cameras.status}
            reachable={cameras.reachable}
            remembered={cameras.remembered}
            switching={cameras.switching}
            error={cameras.error}
            onChoose={(source) => void cameras.choose(source)}
          />
          {check && check.ok && check.notice ? <p className="message message-info">{check.notice}</p> : null}
        </aside>
      ) : null}

      {blocked ? (
        <p className="message message-error mira2-home-blocked" role="alert">
          <Icon name="alert" /> {blocked}
        </p>
      ) : null}
    </main>
  );
}
