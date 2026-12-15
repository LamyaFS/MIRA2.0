// Identification and readiness (group sessions). Per slot, three separate
// states: Linked (joined with the app), Identified (face match, or confirmed by
// staff with the admin PIN) and Ready (MIRA sees all 12 body points for 2 s).
// Embeddings of the participants are fetched from face-enrollment and handed
// to the pose service once (POST /v1/participants); the kiosk does not keep
// them. Patients whose consent is recorded but who have no face enrolled can
// set up face recognition here (dedicated FaceEnrollment screen, after staff
// confirmed the patient; admin PIN). The new face code is active in this
// session straight away. Missing joints never disable Start.

import { useEffect, useMemo, useState } from 'react';

import type { GroupMemberSession, LobbyState } from '../group/lobby';
import {
  ASSIGN_FAILURE_TEXT,
  assignSupervised,
  groupSessionKey,
  registerParticipants,
  type EnrolledParticipant,
} from '../identity/participants';
import { canStartGroup, deriveSlotReadiness, identityText } from '../identity/readiness';
import { useCameraIssue } from '../identity/useCameraIssue';
import { useParticipants } from '../identity/useParticipants';
import type { Mira2Api } from '../mira2/api';
import type { Mira2Flags } from '../mira2/flags';
import type { Slot } from '../mira2/poseClient';
import { CameraBanner } from './CameraBanner';
import { FaceEnrollment } from './FaceEnrollment';
import { Icon } from './Icon';
import { StaffPin } from './StaffPin';
import { READY_TEXT } from './VisibilityCard';
import { VisibilityFigure } from './VisibilityFigure';

export const CONSENT_REMINDER =
  'Consent recorded by the therapist. MIRA keeps only an encrypted face code, never the pictures.';

// What a first-time patient does on this screen, in order.
const HOW_TO: readonly string[] = [
  'Stand in the same order as the cards, as you face MIRA: A on your left, then B, then C — about 2–3 m from MIRA, with space between you.',
  'Face MIRA so it can see you from head to feet.',
  'Wait until your card says “Identified”. If it does not, staff will confirm you.',
];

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
  const [enrolling, setEnrolling] = useState<Slot | null>(null);
  const participants = useParticipants(api, registered === 'ok');
  const cameraIssue = useCameraIssue(participants.state, participants.fresh, registered === 'ok');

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
    setSlotMessage((m) => ({ ...m, [slot]: undefined }));
    if (action.kind === 'enroll') {
      setEnrolling(slot);
      return;
    }
    setBusySlot(slot);
    const result = await assignSupervised(api.pose, slot);
    setSlotMessage((m) => ({ ...m, [slot]: result.ok ? undefined : ASSIGN_FAILURE_TEXT[result.reason] }));
    setBusySlot(null);
  }

  function enrollmentFinished(slot: Slot, result: { saved: boolean; activeNow: boolean }) {
    setEnrolling(null);
    const member = members.find((m) => m.slot === slot);
    if (!result.saved || !member) return;
    setEnrollment((list) => list.map((e) => (e.patientId === member.patientId ? { ...e, status: 'active' } : e)));
    setSlotMessage((m) => ({ ...m, [slot]: 'Face saved. MIRA recognises this patient from now on.' }));
    // An older pose service does not attach the new face itself: hand the
    // group's face codes over again (same session key, nothing is lost).
    if (!result.activeNow) setAttempt((n) => n + 1);
  }

  const enrollingMember = enrolling ? members.find((m) => m.slot === enrolling) : undefined;
  if (enrolling && enrollingMember) {
    return (
      <FaceEnrollment
        api={api}
        mode="group"
        slot={enrolling}
        patientId={enrollingMember.patientId}
        label={slots.find((s) => s.member.slot === enrolling)?.label ?? `Patient ${enrolling}`}
        onDone={(r) => enrollmentFinished(enrolling, r)}
        onSkip={() => setEnrolling(null)}
      />
    );
  }

  return (
    <main className="screen identify">
      <CameraBanner problem={cameraIssue} slow={participants.state?.lowFrameRate === true} />
      <header className="identify-head">
        <h1 className="display">Let MIRA see everyone</h1>
        <ol className="identify-howto">
          {HOW_TO.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ol>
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
                <Icon name={r.identity === 'identified' ? 'checkCircle' : 'user'} />{' '}
                {r.identity === 'unknown' && cameraIssue === null ? 'Connecting to the camera…' : identityText(r)}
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
                    <Icon name="scan" /> Staff: set up face recognition
                  </button>
                </>
              ) : r.canEnroll ? (
                <p className="identify-consent">Face recognition can be set up once staff have confirmed this patient.</p>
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
                ? `setting up face recognition for Patient ${staff.slot}`
                : 'manual group counting'
          }
          onConfirmed={() => void runStaff(staff)}
          onCancel={() => setStaff(null)}
        />
      ) : null}
    </main>
  );
}
