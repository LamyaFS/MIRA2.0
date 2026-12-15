// What a signed-in robot shows when no session is running:
//   unlinked -> QR code to link it to a patient (renewed before it expires),
//               with the 6-digit code pairing as a fallback;
//   linked   -> "MIRA is ready", and Start when today's session is available.
// It checks its state regularly, so it moves on by itself when the phone links
// the robot or starts the session (the app then shows the running session).
// MIRA 2.0 (face ID on): right after a patient links, if their therapist
// recorded consent and no face is saved yet, the dedicated face enrollment
// screen opens once (Skip always possible; "Set up face recognition" stays on
// the ready screen).

import { useEffect, useRef, useState } from 'react';

import {
  POLL_LINKED_MS,
  POLL_UNLINKED_MS,
  qrRenewDelayMs,
  secondsLeft,
  type RobotState,
} from '../robot/robotState';
import type { Mira2Api } from '../mira2/api';
import { fetchRobotState, requestLinkQr, startLinkedSession } from '../services/kiosk';
import { FaceEnrollment } from './FaceEnrollment';
import { LinkQrView } from './LinkQrView';
import { PairView } from './PairView';
import { RobotIdleView } from './RobotIdleView';
import { StatusView } from './StatusView';

const RETRY_AFTER_ERROR_MS = 10_000;

interface Props {
  // Changes whenever the robot's link may have changed elsewhere (e.g. after an
  // unlink from the admin menu): state is fetched again straight away.
  refreshKey: number;
  onSessionStarted: () => void; // a session is now active: show it
  onLinkedChange: (linked: boolean) => void;
  faceEnrollmentApi?: Mira2Api | null; // MIRA 2.0 with face ID: offer enrollment to the linked patient
}

export function RobotHome({ refreshKey, onSessionStarted, onLinkedChange, faceEnrollmentApi = null }: Props) {
  const [state, setState] = useState<RobotState | null>(null);
  const [offline, setOffline] = useState(false);
  const [useCode, setUseCode] = useState(false);
  const [qr, setQr] = useState<{ payload: string; expiresAt: number } | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);
  const [now, setNow] = useState(0);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [enrollFor, setEnrollFor] = useState<string | null>(null); // patient id with consent and no face yet
  const [enrolling, setEnrolling] = useState(false);
  const offered = useRef<string | null>(null); // auto-opened once per linked patient

  // Robot state: quickly while unlinked, a little slower while linked.
  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    const check = async () => {
      let delay = POLL_UNLINKED_MS;
      try {
        const next = await fetchRobotState();
        if (!active) return;
        setState(next);
        setOffline(false);
        if (next?.linked) delay = POLL_LINKED_MS;
      } catch {
        if (!active) return;
        setOffline(true);
      }
      timer = window.setTimeout(() => void check(), delay);
    };
    void check();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [refreshKey]);

  const linked = state?.linked ?? false;
  useEffect(() => onLinkedChange(linked), [linked, onLinkedChange]);

  // Linked patient with consent but no face yet? (face-enrollment participants:
  // the robot learns only the id and status, never a name.)
  const idle = linked && state?.session !== 'active';
  useEffect(() => {
    if (!faceEnrollmentApi || !idle) return;
    let active = true;
    void faceEnrollmentApi.enrolledParticipants().then((r) => {
      if (!active) return;
      const pending = r.ok ? r.value.filter((p) => p.status === 'consented') : [];
      const id = pending.length === 1 ? pending[0]!.patientId : null;
      setEnrollFor(id);
      if (id && offered.current !== id) {
        offered.current = id;
        setEnrolling(true);
      }
    });
    return () => {
      active = false;
    };
  }, [faceEnrollmentApi, idle, refreshKey]);

  // A session started (here or on the phone): hand over to the session runner.
  const sessionActive = state?.session === 'active';
  useEffect(() => {
    if (sessionActive) onSessionStarted();
  }, [sessionActive, onSessionStarted]);

  // QR code while unlinked, renewed a few seconds before it expires.
  const needsQr = state !== null && !state.linked && !useCode;
  useEffect(() => {
    if (!needsQr) return;
    let active = true;
    let timer: number | undefined;
    const renew = async () => {
      const result = await requestLinkQr();
      if (!active) return;
      if (result.ok) {
        setQr({ payload: result.qr, expiresAt: Date.now() + result.expiresInSeconds * 1000 });
        setNow(Date.now());
        setQrError(null);
        timer = window.setTimeout(() => void renew(), qrRenewDelayMs(result.expiresInSeconds));
      } else if (result.code === 'rate_limited') {
        timer = window.setTimeout(() => void renew(), (result.retryAfterSeconds ?? 5) * 1000);
      } else if (result.code !== 'already_linked') {
        // already_linked: the state check moves on to the linked screen.
        setQr(null);
        setQrError(result.message);
        timer = window.setTimeout(() => void renew(), RETRY_AFTER_ERROR_MS);
      }
    };
    void renew();
    return () => {
      active = false;
      window.clearTimeout(timer);
      setQr(null); // a code is never shown again after this screen leaves
    };
  }, [needsQr, refreshKey]);

  // One-second clock for the "new code in N s" countdown.
  const showingQr = qr !== null;
  useEffect(() => {
    if (!showingQr) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [showingQr]);

  async function start() {
    if (starting) return;
    setStarting(true);
    setStartError(null);
    const result = await startLinkedSession();
    if (result.ok) {
      onSessionStarted();
      return;
    }
    setStarting(false);
    setStartError(result.message);
  }

  if (useCode) {
    return <PairView onPaired={onSessionStarted} onBack={() => setUseCode(false)} />;
  }
  if (state === null) {
    return offline ? (
      <StatusView title="MIRA" message="MIRA cannot reach the server right now. Trying again…" tone="error" />
    ) : (
      <StatusView title="MIRA" message="Starting…" busy />
    );
  }
  if (!state.linked) {
    return (
      <LinkQrView
        qr={qr?.payload ?? null}
        secondsLeft={qr ? secondsLeft(qr.expiresAt, now) : null}
        error={qrError}
        onUseCode={() => setUseCode(true)}
      />
    );
  }
  const offerFor = faceEnrollmentApi && idle ? enrollFor : null;
  if (enrolling && offerFor && faceEnrollmentApi) {
    return (
      <FaceEnrollment
        api={faceEnrollmentApi}
        mode="individual"
        slot="A"
        patientId={offerFor}
        label="You"
        onDone={(r) => {
          setEnrolling(false);
          if (r.saved) setEnrollFor(null);
        }}
        onSkip={() => setEnrolling(false)}
      />
    );
  }
  return (
    <RobotIdleView
      session={state.session}
      busy={starting}
      error={startError}
      onStart={() => void start()}
      onSetUpFace={offerFor ? () => setEnrolling(true) : undefined}
    />
  );
}
