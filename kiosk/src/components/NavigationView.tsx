// Navigation mode (VITE_MIRA_NAVIGATION_ENABLED) — SIMULATION ONLY: MIRA does
// not move. Shows a patient's call from the app (navigation-request pending)
// with a prominent simulation label; staff tap "Mark arrived" (admin PIN) and
// the individual QR flow follows. Nothing here implies real movement.

import { useEffect, useState } from 'react';

import type { Mira2Api } from '../mira2/api';
import { isOpenRequest, SIMULATION_LABEL, type NavigationRequest } from '../navigation/navigation';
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

  async function markArrived() {
    setPin(false);
    if (!request || busy) return;
    setBusy(true);
    const result = request.status === 'simulated_arrived' ? { ok: true as const } : await api.markArrived(request.id);
    setBusy(false);
    if (result.ok) onArrived(request);
    else setError(result.message);
  }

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
            <p className="nav-note">This is a simulation. Please bring the patient to MIRA, or take MIRA to the patient, then mark it as arrived.</p>
            <button className="btn btn-primary btn-lg" onClick={() => setPin(true)} disabled={busy}>
              <Icon name="lock" /> Staff: Mark arrived
            </button>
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
      {pin ? <StaffPin purpose="marking MIRA as arrived (simulation)" onConfirmed={() => void markArrived()} onCancel={() => setPin(false)} /> : null}
    </main>
  );
}
