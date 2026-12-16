// MIRA kiosk: a small state machine.
//   loading -> signed-out | not-kiosk | ready (robot home: link QR or "MIRA is ready")
//           | connected (run session) | error
// The kiosk's identity is its own Supabase Auth user; role and session come
// from the database (never from the UI). On start/refresh it recovers its own
// active session via get_my_active_kiosk_session().

import type { Session } from '@supabase/supabase-js';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';

import { adminItems } from './admin/visibility';
import { AdminMenu } from './components/AdminMenu';
import { useTestCamera } from './camera/useReplayActive';
import { ExperimentalBanner } from './components/ExperimentalBanner';
import { ReplayBanner } from './components/ReplayBanner';
import { Backdrop } from './components/Backdrop';
import { KioskHeader, type HeaderTone } from './components/KioskHeader';
import { LoginView } from './components/LoginView';
import { GroupSession } from './components/GroupSession';
import { Mira2Home } from './components/Mira2Home';
import type { Mira2Api } from './mira2/api';
import { Mira2ApiContext } from './mira2/context';
import { mira2Flags } from './mira2/env';
import { anyMira2, usesMira2Home } from './mira2/flags';
import { realApi } from './services/mira2';
import { RobotHome } from './components/RobotHome';
import { SessionRunner } from './components/SessionRunner';
import { isNewSignIn } from './lib/authEvents';
import { StatusView } from './components/StatusView';
import { useFitToScreen } from './lib/fitToScreen';
import { configError, supabase } from './lib/supabase';
import { fetchMyActiveSession, fetchMyKioskName, fetchMyRole, signOut, unlinkRobot } from './services/kiosk';
import type { KioskView } from './types';

// DEVELOPMENT SIMULATION banner (`vite --mode simulation`): never in production
// builds, where import.meta.env.DEV is false and the import is dropped.
const SimulationBanner =
  import.meta.env.DEV && import.meta.env.VITE_MIRA_SIMULATION === 'true' ? lazy(() => import('./simulation/SimulationBanner')) : null;

// Header status pill: reflects the real state of this kiosk.
function headerStatus(view: KioskView): { tone: HeaderTone; label: string } {
  switch (view.kind) {
    case 'ready':
      return { tone: 'ready', label: 'System Ready' };
    case 'connected':
      return { tone: 'connected', label: 'Session Connected' };
    case 'loading':
      return { tone: 'busy', label: 'Starting…' };
    case 'error':
      return { tone: 'offline', label: 'Connection Problem' };
    default:
      return { tone: 'setup', label: 'Setup Required' };
  }
}

// MIRA 2.0 flags (all off = MIRA behaviour).
const flags = mira2Flags();

export default function App() {
  const [view, setView] = useState<KioskView>(
    configError ? { kind: 'config-error', message: configError } : { kind: 'loading' },
  );
  const [authSession, setAuthSession] = useState<Session | null>(null);
  // TESTING: replay of recorded Kinect data (MIRA 2.0 camera selection only): the
  // staff panel and the permanent banner (docs/mira2/replay.md).
  const replayPose = flags.cameraSelection && !configError ? realApi().pose : null;
  const testCamera = useTestCamera(replayPose);
  const replayActive = testCamera.replay;
  const [deviceName, setDeviceName] = useState<string | null>(null);
  // Whether this robot is linked to a patient (reported by the robot home
  // screen); offers "Unlink patient" in the admin menu while idle.
  const [robotLinked, setRobotLinked] = useState(false);
  // Bumped after an unlink so the robot home screen re-checks straight away.
  const [robotRefresh, setRobotRefresh] = useState(0);
  // Admin gear: hidden by the session runner during countdown / live exercise.
  const [adminAllowed, setAdminAllowed] = useState(true);
  // Protected recovery route: the connection-problem screen can open Wi-Fi
  // Settings (still behind the admin PIN).
  const [adminRequest, setAdminRequest] = useState<'wifi' | null>(null);
  const clearAdminRequest = useCallback(() => setAdminRequest(null), []);
  // DEVELOPMENT ONLY (VITE_MIRA2_MOCK): the MIRA 2.0 screens on simulated data.
  const [mockApi, setMockApi] = useState<Mira2Api | null>(null);
  const openMockPreview = useCallback(() => {
    if (!import.meta.env.DEV || !flags.mock) return;
    void import('./mira2/mock.ts').then(({ createMockApi }) => setMockApi(createMockApi()));
  }, []);
  const requestId = useRef(0);
  const appRef = useRef<HTMLDivElement>(null);
  useFitToScreen(appRef);

  // Single auth listener.
  useEffect(() => {
    if (configError) return;
    let active = true;
    // The signed-in user, to tell a real sign-in from supabase-js repeating
    // SIGNED_IN for the same user (lib/authEvents.ts).
    let knownUserId: string | null = null;
    supabase.auth.getSession().then(({ data }) => {
      if (!active) return;
      knownUserId = data.session?.user.id ?? null;
      setAuthSession(data.session);
      setView(data.session ? { kind: 'loading' } : { kind: 'signed-out' });
    });
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (!active) return;
      const nextUserId = session?.user.id ?? null;
      const newSignIn = isNewSignIn(event, knownUserId, nextUserId);
      knownUserId = nextUserId;
      setAuthSession(session);
      if (!session) setView({ kind: 'signed-out' });
      else if (newSignIn) setView({ kind: 'loading' });
    });
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, []);

  // Resolve role + active session for the signed-in kiosk. Callers that start
  // from a user action switch to the loading view first (see reload()).
  const resolve = useCallback(async () => {
    const id = ++requestId.current;
    try {
      const role = await fetchMyRole();
      if (id !== requestId.current) return;
      if (role !== 'kiosk') {
        setView({ kind: 'not-kiosk' });
        return;
      }
      const session = await fetchMyActiveSession();
      if (id !== requestId.current) return;
      setView(session ? { kind: 'connected', session } : { kind: 'ready' });
    } catch {
      if (id === requestId.current) {
        setView({ kind: 'error', message: 'MIRA could not reach the server. Check the connection and try again.' });
      }
    }
  }, []);

  const userId = authSession?.user.id ?? null;
  useEffect(() => {
    if (!userId) return;
    // Async fetch from the server: state is only set after awaiting the
    // responses (external-system synchronization), never synchronously here.
    // oxlint-disable-next-line react/set-state-in-effect
    void resolve();
    void fetchMyKioskName(userId).then(setDeviceName).catch(() => setDeviceName(null));
  }, [userId, resolve]);

  const reload = useCallback(() => {
    setView({ kind: 'loading' });
    void resolve();
  }, [resolve]);

  const handleSignOut = useCallback(() => {
    requestId.current++;
    void signOut();
  }, []);

  // Admin "Unlink patient" (after the admin PIN). The server refuses while a
  // session is running; on success the robot goes back to its link QR code.
  const handleUnlink = useCallback(async () => {
    const result = await unlinkRobot();
    if (result.ok) setRobotRefresh((n) => n + 1);
    return result;
  }, []);

  let content;
  switch (view.kind) {
    case 'config-error':
      content = <StatusView title="Kiosk not configured" message={view.message} tone="error" />;
      break;
    case 'loading':
      content = <StatusView title="MIRA" message="Starting…" busy />;
      break;
    case 'signed-out':
      content = <LoginView />;
      break;
    case 'not-kiosk':
      content = (
        <StatusView title="Not a kiosk account" message="This account cannot be used on the MIRA kiosk." tone="error">
          <button className="btn btn-secondary" onClick={handleSignOut}>
            Sign out
          </button>
        </StatusView>
      );
      break;
    case 'ready':
      content = usesMira2Home(flags) ? (
        <Mira2Home
          api={realApi()}
          flags={flags}
          refreshKey={robotRefresh}
          onSessionStarted={reload}
          onLinkedChange={setRobotLinked}
          onAdminAllowedChange={setAdminAllowed}
        />
      ) : (
        <RobotHome refreshKey={robotRefresh} onSessionStarted={reload} onLinkedChange={setRobotLinked} />
      );
      break;
    case 'connected':
      // Keyed by session: a new session always starts with fresh runner state.
      // onClosed re-asks the server (normally: no active session -> robot home).
      // A member session of a running group (dashboard reloaded): resume the
      // group; one member's session never runs as an individual session.
      content =
        view.session.groupSessionId && flags.groupSessions ? (
          <GroupSession
            key={view.session.groupSessionId}
            api={realApi()}
            flags={flags}
            resume
            onClosed={reload}
            onAdminAllowedChange={setAdminAllowed}
          />
        ) : (
          <SessionRunner key={view.session.sessionId} session={view.session} onClosed={reload} onAdminAllowedChange={setAdminAllowed} />
        );
      break;
    case 'error':
      content = (
        <StatusView title="Connection problem" message={view.message} tone="error">
          <button className="btn btn-primary" onClick={reload}>
            Try again
          </button>
          <button className="btn btn-outline" onClick={() => setAdminRequest('wifi')}>
            Wi-Fi Settings (admin)
          </button>
        </StatusView>
      );
      break;
  }

  if (import.meta.env.DEV && mockApi) {
    content = (
      <Mira2ApiContext.Provider value={mockApi}>
        <p className="dev-banner mock-banner" role="note">
          DEVELOPMENT MOCK — simulated camera, people and server. Nothing here is a real result.
          <button className="btn btn-outline btn-sm" onClick={() => setMockApi(null)}>
            Close mock
          </button>
        </p>
        <Mira2Home api={mockApi} flags={flags} refreshKey={0} onSessionStarted={() => setMockApi(null)} onLinkedChange={() => undefined} />
      </Mira2ApiContext.Provider>
    );
  }

  const signedIn = authSession !== null && view.kind !== 'signed-out' && view.kind !== 'config-error';
  const adminMenuItems = adminItems(view.kind, signedIn, adminAllowed, robotLinked);

  return (
    <div className="app" ref={appRef}>
      {SimulationBanner ? (
        <Suspense fallback={null}>
          <SimulationBanner url={import.meta.env.VITE_MIRA_MONITOR_URL ?? 'http://127.0.0.1:8779'} />
        </Suspense>
      ) : null}
      <Backdrop />
      <ReplayBanner active={replayActive} />
      <ExperimentalBanner active={testCamera.experimental} />
      <KioskHeader status={headerStatus(view)} version={anyMira2(flags) ? '2.0' : undefined}>
        {adminMenuItems.length > 0 ? (
          <AdminMenu
            items={adminMenuItems}
            deviceName={signedIn ? deviceName : null}
            onSignOut={handleSignOut}
            onUnlink={handleUnlink}
            request={adminRequest}
            onRequestHandled={clearAdminRequest}
            replayPose={replayPose}
          />
        ) : null}
      </KioskHeader>
      {content}
      {import.meta.env.DEV && flags.mock && !mockApi ? (
        <button className="btn btn-outline btn-sm mock-open" onClick={openMockPreview}>
          MIRA 2.0 mock preview (development)
        </button>
      ) : null}
    </div>
  );
}
