// What a signed-in robot shows when no session is running:
//   unlinked -> QR code to link it to a patient (renewed before it expires),
//               with the 6-digit code pairing as a fallback;
//   linked   -> "MIRA is ready", and Start when today's session is available.
// It checks its state regularly, so it moves on by itself when the phone links
// the robot or starts the session (the app then shows the running session).

import { useEffect, useState } from 'react';

import {
  POLL_LINKED_MS,
  POLL_UNLINKED_MS,
  qrRenewDelayMs,
  secondsLeft,
  type RobotState,
} from '../robot/robotState';
import { fetchRobotState, requestLinkQr, startLinkedSession } from '../services/kiosk';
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
}

export function RobotHome({ refreshKey, onSessionStarted, onLinkedChange }: Props) {
  const [state, setState] = useState<RobotState | null>(null);
  const [offline, setOffline] = useState(false);
  const [useCode, setUseCode] = useState(false);
  const [qr, setQr] = useState<{ payload: string; expiresAt: number } | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);
  const [now, setNow] = useState(0);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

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
  return <RobotIdleView session={state.session} busy={starting} error={startError} onStart={() => void start()} />;
}
