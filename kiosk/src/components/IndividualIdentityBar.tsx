// Individual session with a saved face: a calm card while MIRA is not sure
// who is exercising (counting is paused by the pose service meanwhile), with
// the staff confirmation. Nothing is shown while the patient is recognised.

import { useState } from 'react';

import { ASSIGN_FAILURE_TEXT, assignSupervised, type ParticipantSlot } from '../identity/participants';
import type { Mira2Api } from '../mira2/api';
import { Icon } from './Icon';
import { StaffPin } from './StaffPin';

export function IndividualIdentityBar({ api, slot }: { api: Mira2Api; slot: ParticipantSlot | null }) {
  const [pin, setPin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  if (!slot || slot.identity === 'identified') return null;
  const confirm = async () => {
    setPin(false);
    setBusy(true);
    const r = await assignSupervised(api.pose, 'A');
    setBusy(false);
    setMessage(r.ok ? null : ASSIGN_FAILURE_TEXT[r.reason]);
  };
  return (
    <aside className="identity-bar" role="status" aria-live="polite">
      <p className="identity-bar-title">
        <Icon name="user" /> {slot.identity === 'uncertain' ? 'Checking who you are — counting paused' : 'Looking for you — counting paused'}
      </p>
      <p className="identity-bar-text">Please stand in front of MIRA and look at it for a moment. Only you should be close to MIRA.</p>
      {message ? <p className="identity-bar-text">{message}</p> : null}
      <button className="btn btn-outline btn-sm" onClick={() => setPin(true)} disabled={busy}>
        <Icon name="lock" /> Staff: confirm the patient
      </button>
      {pin ? <StaffPin purpose="confirming the patient" onConfirmed={() => void confirm()} onCancel={() => setPin(false)} /> : null}
    </aside>
  );
}
