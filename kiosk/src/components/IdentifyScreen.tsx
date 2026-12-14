// Identification and readiness (group sessions). Per slot, three separate
// states: Linked (joined with the app), Identified (face match, or confirmed by
// staff with the admin PIN) and Ready (MIRA sees all 12 body points for 2 s).
// Embeddings of the participants are fetched from face-enrollment and handed
// to the pose service once (POST /v1/participants); the kiosk does not keep
// them. Patients whose consent is recorded but who have no face enrolled can
// be enrolled here (staff, admin PIN). Missing joints never disable Start.

import { useEffect, useMemo, useState } from 'react';

import type { GroupMemberSession, LobbyState } from '../group/lobby';
import {
  assignSupervised,
  captureFace,
  groupSessionKey,
  CAPTURE_FAILURE_TEXT,
  registerParticipants,
  type EnrolledParticipant,
} from '../identity/participants';
import { canStartGroup, deriveSlotReadiness, identityText } from '../identity/readiness';
import { useParticipants } from '../identity/useParticipants';
import type { Mira2Api } from '../mira2/api';
import type { Mira2Flags } from '../mira2/flags';
import type { Slot } from '../mira2/poseClient';
import { Icon } from './Icon';
import { StaffPin } from './StaffPin';
import { READY_TEXT } from './VisibilityCard';
import { VisibilityFigure } from './VisibilityFigure';

export const CONSENT_REMINDER =
  'Only for patients whose therapist has recorded their consent. MIRA takes a few pictures in memory, keeps only an encrypted face code, and never stores the pictures.';

type StaffAction = { kind: 'assign' | 'enroll'; slot: Slot } | { kind: 'manual' } | null;

interface Props {
  api: Mira2Api;
  flags: Mira2Flags;
  lobby: LobbyState;
  members: GroupMemberSession[];
  onReady: (manual: boolean) => void; // manual: start without camera identification (staff)
  onCancel: () => void;
}

export function IdentifyScreen({ api, flags, lobby, members, onReady, onCancel }: Props) {
  // Stable for the group (the members' session ids): after a dashboard reload
  // the pose service sees the SAME session registering again, not a new one.
  const [sessionKey] = useState(() => groupSessionKey(members));
  const [registered, setRegistered] = useState<'pending' | 'ok' | 'failed'>('pending');
  const [enrollment, setEnrollment] = useState<EnrolledParticipant[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [staff, setStaff] = useState<StaffAction>(null);
  const [slotMessage, setSlotMessage] = useState<Partial<Record<Slot, string>>>({});
  const [busySlot, setBusySlot] = useState<Slot | null>(null);
  const participants = useParticipants(api, registered === 'ok');

  // Embeddings (face ID on) -> pose service, slot mapping from the lobby.
  useEffect(() => {
    let active = true;
    void (async () => {
      let enrolled: EnrolledParticipant[] = [];
      if (flags.faceId) {
        const result = await api.enrolledParticipants();
        if (result.ok) enrolled = result.value;
      }
      if (!active) return;
      setEnrollment(enrolled.map((e) => ({ ...e, embeddings: null }))); // statuses only; embeddings go to the service
      const list = members.map((m) => {
        const match = enrolled.find((e) => e.patientId === m.patientId);
        return { slot: m.slot, embeddings: flags.faceId && match?.status === 'active' ? match.embeddings : null };
      });
      const ok = await registerParticipants(api.pose, sessionKey, list);
      if (active) setRegistered(ok ? 'ok' : 'failed');
    })();
    return () => {
      active = false;
    };
  }, [api, flags.faceId, members, sessionKey, attempt]);

  const slots = useMemo(
    () =>
      members.map((m) => {
        const lobbySlot = lobby.slots.find((s) => s.slot === m.slot);
        return {
          member: m,
          label: lobbySlot?.label ?? `Patient ${m.slot}`,
          readiness: deriveSlotReadiness({
            slot: m.slot,
            linked: lobbySlot?.status === 'linked',
            participant: participants.state?.slots.find((p) => p.slot === m.slot) ?? null,
            enrollment: enrollment.find((e) => e.patientId === m.patientId)?.status ?? null,
            faceIdEnabled: flags.faceId,
          }),
        };
      }),
    [members, lobby, participants.state, enrollment, flags.faceId],
  );
  const canStart = canStartGroup(slots.map((s) => s.readiness));

  async function runStaff(action: NonNullable<StaffAction>) {
    setStaff(null);
    if (action.kind === 'manual') {
      onReady(true);
      return;
    }
    const { slot } = action;
    setBusySlot(slot);
    setSlotMessage((m) => ({ ...m, [slot]: undefined }));
    if (action.kind === 'assign') {
      const ok = await assignSupervised(api.pose, slot);
      setSlotMessage((m) => ({ ...m, [slot]: ok ? undefined : 'MIRA could not find a person to confirm. Ask the patient to stand in the middle.' }));
    } else {
      const member = members.find((m) => m.slot === slot);
      const capture = await captureFace(api.pose, slot);
      if (!capture.ok) {
        setSlotMessage((m) => ({ ...m, [slot]: CAPTURE_FAILURE_TEXT[capture.reason] }));
      } else if (member) {
        const stored = await api.storeEnrollment({
          patientId: member.patientId,
          embedding: capture.embedding,
          quality: capture.quality,
          modelVersion: capture.modelVersion,
        });
        setSlotMessage((m) => ({ ...m, [slot]: stored.ok ? 'Face saved. MIRA will recognise this patient next time.' : stored.message }));
        if (stored.ok) setEnrollment((list) => list.map((e) => (e.patientId === member.patientId ? { ...e, status: 'active' } : e)));
      }
    }
    setBusySlot(null);
  }

  return (
    <main className="screen identify">
      <header className="identify-head">
        <h1 className="display">Let MIRA see everyone</h1>
        <p className="lead">Please step back, spread out and face MIRA so I can recognize you.</p>
      </header>

      {registered === 'failed' ? (
        <p className="message message-error identify-message" role="alert">
          <Icon name="alert" /> The camera service is not available, so MIRA cannot recognise anyone right now.
          <button className="btn btn-outline btn-sm" onClick={() => { setRegistered('pending'); setAttempt((n) => n + 1); }}>
            Try again
          </button>
        </p>
      ) : null}

      <ul className={`identify-slots identify-slots-${slots.length}`}>
        {slots.map(({ member, label, readiness: r }) => (
          <li key={member.slot} className="card identify-slot">
            <h2 className="identify-slot-title">
              <span className="lobby-slot-badge" aria-hidden>
                {member.slot}
              </span>
              {label}
            </h2>
            <VisibilityFigure visibility={r.visibility} size="large" className="identify-figure" />
            <ul className="readiness" aria-label={`${label} status`}>
              <li className={`readiness-item ${r.linked ? 'readiness-on' : ''}`}>
                <Icon name={r.linked ? 'checkCircle' : 'replay'} /> {r.linked ? 'Linked' : 'Not linked'}
              </li>
              <li className={`readiness-item ${r.identity === 'identified' ? 'readiness-on' : ''}`}>
                <Icon name={r.identity === 'identified' ? 'checkCircle' : 'user'} /> {identityText(r)}
              </li>
              <li className={`readiness-item ${r.ready ? 'readiness-on' : ''}`}>
                <Icon name={r.ready ? 'checkCircle' : 'eye'} /> {r.ready ? READY_TEXT : (r.hint ?? 'Getting ready…')}
              </li>
            </ul>
            {slotMessage[member.slot] ? <p className="identify-slot-message">{slotMessage[member.slot]}</p> : null}
            <div className="identify-actions">
              {r.identity !== 'identified' && registered === 'ok' ? (
                <button className="btn btn-outline btn-sm" onClick={() => setStaff({ kind: 'assign', slot: member.slot })} disabled={busySlot !== null}>
                  <Icon name="lock" /> Staff: confirm this is {label}
                </button>
              ) : null}
              {r.canEnroll && r.identity === 'identified' ? (
                <>
                  <p className="identify-consent">{CONSENT_REMINDER}</p>
                  <button className="btn btn-outline btn-sm" onClick={() => setStaff({ kind: 'enroll', slot: member.slot })} disabled={busySlot !== null}>
                    {busySlot === member.slot ? (
                      <>
                        <span className="spinner spinner-sm" aria-hidden /> Saving face…
                      </>
                    ) : (
                      <>
                        <Icon name="lock" /> Staff: save face for next time
                      </>
                    )}
                  </button>
                </>
              ) : null}
            </div>
          </li>
        ))}
      </ul>

      <footer className="action-bar">
        <button className="btn btn-outline btn-lg action-secondary" onClick={onCancel}>
          <Icon name="arrowLeft" /> Back
        </button>
        {registered === 'failed' ? (
          <button className="btn btn-primary btn-lg action-primary" onClick={() => setStaff({ kind: 'manual' })}>
            <Icon name="lock" /> Staff: start and count by hand
          </button>
        ) : (
          <button className="btn btn-primary btn-lg action-primary" onClick={() => onReady(false)} disabled={!canStart}>
            {canStart ? 'Start Exercises' : 'Waiting for everyone to be recognised…'} <Icon name="arrowRight" />
          </button>
        )}
      </footer>

      {staff ? (
        <StaffPin
          purpose={
            staff.kind === 'assign'
              ? `the staff confirmation for Patient ${staff.slot}`
              : staff.kind === 'enroll'
                ? `face enrollment for Patient ${staff.slot}`
                : 'manual group counting'
          }
          onConfirmed={() => void runStaff(staff)}
          onCancel={() => setStaff(null)}
        />
      ) : null}
    </main>
  );
}
