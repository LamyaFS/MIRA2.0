// Navigation mode (VITE_MIRA_NAVIGATION_ENABLED) — SIMULATION ONLY: MIRA does
// not move. Shows a patient's call from the app (navigation-request pending)
// with a prominent simulation label; staff tap "Send MIRA" (admin PIN), a
// simulated trip is shown (progress bar, every line says "simulated"), the
// request is marked "simulated_arrived" and the individual flow follows
// (QR link -> face enrollment if needed -> session). Nothing here implies
// real movement; physical navigation is outside this laptop build.

import { useEffect, useState } from 'react';

import type { Mira2Api } from '../mira2/api';
import { isOpenRequest, SIMULATION_LABEL, TRIP_STAGE_TEXT, tripProgress, type NavigationRequest } from '../navigation/navigation';
import { Icon } from './Icon';
import { StaffPin } from './StaffPin';

const POLL_MS = 3000;

export function SimulationBanner() {
  return (
    <p className="sim-banner" role="note">
      <Icon name="alert" /> {SIMULATION_LABEL}
    </p>
  );
}

interface Props {
  api: Mira2Api;
  onArrived: (request: NavigationRequest) => void;
  onBack: () => void;
}

export function NavigationView({ api, onArrived, onBack }: Props) {
  const [request, setRequest] = useState<NavigationRequest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pin, setPin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tripStartedAt, setTripStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    const poll = async () => {
      const result = await api.pendingNavigation();
      if (!active) return;
      if (result.ok) {
        setRequest(isOpenRequest(result.value) ? result.value : null);
        setError(null);
      } else setError(result.message);
      timer = window.setTimeout(() => void poll(), POLL_MS);
    };
    void poll();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [api]);

  // Simulated trip: progress, then "arrived".
  useEffect(() => {
    if (tripStartedAt === null) return;
    const timer = window.setInterval(() => setNow(Date.now()), 200);
    return () => window.clearInterval(timer);
  }, [tripStartedAt]);
  const trip = tripStartedAt === null ? null : tripProgress(now - tripStartedAt);
  const arrivedNow = trip?.stage === 'arrived';
  useEffect(() => {
    if (arrivedNow) void markArrived();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the simulated trip ends
  }, [arrivedNow]);

  async function markArrived() {
    if (!request || busy) return;
    setBusy(true);
    const result = request.status === 'simulated_arrived' ? { ok: true as const } : await api.markArrived(request.id);
    setBusy(false);
    if (result.ok) onArrived(request);
    else {
      setError(result.message);
      setTripStartedAt(null); // staff can send MIRA again
    }
  }

  // The call was cancelled or answered elsewhere during the trip: stop it.
  const hasRequest = request !== null;
  useEffect(() => {
    if (!hasRequest) setTripStartedAt(null);
  }, [hasRequest]);

  return (
    <main className="screen screen-center nav-screen">
      <SimulationBanner />
      <div className="card status-card nav-card">
        <span className="icon-circle icon-circle-xl">
          <Icon name={request ? 'bolt' : 'phone'} />
        </span>
        {request ? (
          <>
            <h1 className="display">A patient is calling MIRA</h1>
            <p className="lead">
              Location: <strong>{request.locationLabel}</strong>
            </p>
            {trip ? (
              <div className="nav-trip" aria-live="polite">
                <p className="nav-trip-stage">{TRIP_STAGE_TEXT[trip.stage]}</p>
                <div className="enroll-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(trip.fraction * 100)}>
                  <span style={{ width: `${Math.round(trip.fraction * 100)}%` }} />
                </div>
                <p className="nav-note">Simulation: MIRA is not moving. Please bring the patient to MIRA, or take MIRA to the patient.</p>
              </div>
            ) : (
              <>
                <p className="nav-note">This is a simulation. Send MIRA to show the trip, then the patient links with the QR code.</p>
                <button className="btn btn-primary btn-lg" onClick={() => setPin(true)} disabled={busy}>
                  <Icon name="lock" /> Staff: Send MIRA (simulated)
                </button>
              </>
            )}
          </>
        ) : (
          <>
            <h1 className="display">Waiting for a call</h1>
            <p className="lead">Patients can call MIRA from the MIRA app.</p>
          </>
        )}
        {error ? (
          <p className="message message-error" role="alert">
            <Icon name="alert" /> {error}
          </p>
        ) : null}
        <button className="btn btn-outline" onClick={onBack}>
          <Icon name="arrowLeft" /> Back
        </button>
      </div>
      {pin ? (
        <StaffPin
          purpose="sending MIRA to the patient (simulation)"
          onConfirmed={() => {
            setPin(false);
            const t = Date.now();
            setNow(t);
            setTripStartedAt(t);
          }}
          onCancel={() => setPin(false)}
        />
      ) : null}
    </main>
  );
}
