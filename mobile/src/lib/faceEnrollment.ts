// MIRA 2.0 optional facial recognition (CONTRACT section 4, Edge Function
// `face-enrollment`; docs/mira2). Consent is recorded by the therapist in this
// app; the face is captured AT MIRA, never on the phone. Pure:
//   node --test mobile/src/lib/faceEnrollment.test.ts

export type FaceStatus = 'none' | 'consented' | 'active' | 'withdrawn';

export const FACE_STATUS_LABELS: Record<FaceStatus, string> = {
  none: 'Not consented',
  consented: 'Consent recorded – enroll at MIRA',
  active: 'Enrolled',
  withdrawn: 'Withdrawn',
};

export interface FaceEnrollment {
  status: FaceStatus;
  consentedAt: string | null;
  enrolledAt: string | null; // set while status is 'active'
}

const STATUSES: readonly FaceStatus[] = ['consented', 'active', 'withdrawn'];

// status / consent / reenroll / withdraw -> { status: 'consented'|'active'|'withdrawn'|'none'|null,
// consented_at?, enrolled_at? }.
// null or 'none' = no enrollment. When a consent / withdraw reply has no
// status, the action's own result is used.
export function parseFaceEnrollment(data: unknown, fallback?: FaceStatus): FaceEnrollment {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error('Invalid face enrollment');
  const r = data as Record<string, unknown>;
  let status: FaceStatus;
  if (r.status === null || r.status === 'none') status = 'none';
  else if (typeof r.status === 'string' && (STATUSES as readonly string[]).includes(r.status)) status = r.status as FaceStatus;
  else if (r.status === undefined && fallback) status = fallback;
  else throw new Error('Invalid face enrollment');
  return {
    status,
    consentedAt: typeof r.consented_at === 'string' ? r.consented_at : null,
    enrolledAt: status === 'active' && typeof r.enrolled_at === 'string' ? r.enrolled_at : null,
  };
}

export const canRecordConsent = (status: FaceStatus) => status === 'none' || status === 'withdrawn';
export const canWithdraw = (status: FaceStatus) => status === 'consented' || status === 'active';
// Therapist only: authorize a new capture of an enrolled face (the old template is deleted).
export const canReenroll = (status: FaceStatus) => status === 'active';

// The status line, e.g. "Enrolled on 15 Dec 2026" (formatDate is injected to keep this pure).
export function faceStatusText(e: FaceEnrollment, formatDate: (iso: string) => string): string {
  if (e.status === 'active' && e.enrolledAt) return `Enrolled on ${formatDate(e.enrolledAt)}`;
  return FACE_STATUS_LABELS[e.status];
}

export const FACE_EXPLANATION_THERAPIST = [
  'Facial recognition is optional. It helps MIRA tell patients apart during a group session, so each result goes to the right person.',
  "With the patient's consent, MIRA captures their face at the robot, not on this phone. No photos are taken or stored on the phone, and MIRA keeps only an encrypted set of numbers, not a picture.",
  "The QR code stays the patient's account sign-in at MIRA. Without facial recognition, staff confirm who is who at the robot (supervised identification).",
];

export const FACE_EXPLANATION_PATIENT = [
  'Facial recognition is optional. It helps MIRA tell people apart during a group session, so your results go to you.',
  'Your face is captured at MIRA with your consent, never on this phone. No photos are taken or stored on the phone, and MIRA keeps only an encrypted set of numbers, not a picture.',
  'You always connect with the QR code. Without facial recognition, staff confirm who is who at MIRA.',
];

export const CONSENT_CONFIRM =
  'Confirm that the patient has agreed to facial recognition after hearing this explanation. Their face is then captured at MIRA.';

export const REENROLL_CONFIRM =
  'This deletes the stored face data and lets MIRA capture the face again the next time the patient links their account at MIRA. Consent stays recorded. Until then, staff confirm who is who.';

export const WITHDRAW_CONFIRM =
  'This withdraws consent and deletes the stored face data. MIRA will use supervised identification instead. Consent can be recorded again later.';
