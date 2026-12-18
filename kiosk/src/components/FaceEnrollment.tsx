// Dedicated face enrollment screen (identity/enrollment.ts has the rules).
// Before rehabilitation, for an individual patient linked with the QR code
// (mode "individual": this screen registers slot A itself and binds the one
// person standing alone in view) or for one member of a group (mode "group":
// the identification screen registered the group; the slot must already be
// confirmed by staff). Steps: instructions -> live checks -> capture with
// progress -> save -> "Face saved". Every rejection says what to do; Retry
// and Skip are always possible. No image is ever shown or kept here.

import { useEffect, useRef, useState } from 'react';

import {
  DONE_TEXT,
  ENROLL_INSTRUCTIONS,
  enrollChecks,
  PRIVACY_NOTE,
  shouldBindAlone,
  storeRefusalText,
  type EnrollMode,
  type EnrollStep,
} from '../identity/enrollment';
import { assignSupervised, captureFace, CAPTURE_FAILURE_TEXT, clearParticipants, registerParticipants, unassign } from '../identity/participants';
import { useParticipants } from '../identity/useParticipants';
import type { Mira2Api } from '../mira2/api';
import type { Slot } from '../mira2/poseClient';
import { useKinect } from '../camera/useKinect';
import { Icon } from './Icon';
import { KinectNotice } from './KinectStatus';

interface Props {
  api: Mira2Api;
  mode: EnrollMode;
  slot: Slot;
  patientId: string;
  label: string; // "Patient B" / the patient's first name; never shown with medical data
  onDone: (result: { saved: boolean; activeNow: boolean }) => void;
  onSkip: () => void;
}

const CAPTURE_SECONDS = 4; // progress only; the pose service decides when it has enough samples

export function FaceEnrollment({ api, mode, slot, patientId, label, onDone, onSkip }: Props) {
  const [step, setStep] = useState<EnrollStep>({ kind: 'intro' });
  const [registered, setRegistered] = useState(mode === 'group');
  const [progress, setProgress] = useState(0);
  const participants = useParticipants(api, registered);
  const aloneSince = useRef<number | null>(null);
  const binding = useRef(false);
  const { checks, ready: checksPassed } = enrollChecks(participants.state, slot, mode);
  // A face is saved from the live Kinect only: never without it, never from a replay.
  const { gate } = useKinect(api, step.kind !== 'done');
  const kinectReady = gate.ok && !gate.replay;
  const ready = checksPassed && kinectReady;

  // Individual: slot A for this patient only, from "I am ready" until this
  // screen closes (nothing is registered while the instructions are read).
  const started = step.kind !== 'intro';
  useEffect(() => {
    if (mode !== 'individual' || !started) return;
    let active = true;
    void registerParticipants(api.pose, `enroll:${patientId}`, [{ slot: 'A', embeddings: null }]).then((ok) => {
      if (active) {
        if (ok) setRegistered(true);
        else setStep({ kind: 'refused', message: CAPTURE_FAILURE_TEXT.unavailable });
      }
    });
    return () => {
      active = false;
      void clearParticipants(api.pose);
    };
  }, [api, mode, patientId, started]);

  // Individual: bind the one person who stood alone in view; unbind if someone joins.
  useEffect(() => {
    if (mode !== 'individual' || step.kind === 'capturing' || step.kind === 'saving' || step.kind === 'done') return;
    const s = participants.state;
    const now = Date.now();
    if (!s || s.persons !== 1) aloneSince.current = null;
    else aloneSince.current ??= now;
    const a = s?.slots.find((x) => x.slot === 'A');
    if (s && s.persons > 1 && a?.identity === 'identified' && !binding.current) {
      binding.current = true;
      void unassign(api.pose, 'A').finally(() => (binding.current = false));
      return;
    }
    if (shouldBindAlone(s, aloneSince.current, now) && !binding.current) {
      binding.current = true;
      void assignSupervised(api.pose, 'A').finally(() => (binding.current = false));
    }
  }, [api, mode, participants.state, step.kind]);

  // Capture progress bar (time-based; the result decides success).
  useEffect(() => {
    if (step.kind !== 'capturing') return;
    const started = Date.now();
    const timer = window.setInterval(() => setProgress(Math.min(0.95, (Date.now() - started) / (CAPTURE_SECONDS * 1000))), 100);
    return () => window.clearInterval(timer);
  }, [step.kind]);

  async function capture() {
    if (!kinectReady) return;
    setProgress(0);
    setStep({ kind: 'capturing' });
    const result = await captureFace(api.pose, slot, { requireSinglePerson: mode === 'individual' });
    if (!result.ok) {
      setStep({ kind: 'failed', reason: result.reason });
      return;
    }
    setProgress(1);
    setStep({ kind: 'saving' });
    const stored = await api.storeEnrollment({ patientId, embedding: result.embedding, quality: result.quality, modelVersion: result.modelVersion });
    if (!stored.ok) {
      setStep({ kind: 'refused', message: storeRefusalText(stored.code, stored.message) });
      return;
    }
    setStep({ kind: 'done', activeNow: result.attached });
  }

  const busy = step.kind === 'capturing' || step.kind === 'saving';

  return (
    <main className="screen enroll" aria-labelledby="enroll-title">
      <header className="enroll-head">
        <span className="icon-circle icon-circle-lg">
          <Icon name={step.kind === 'done' ? 'checkCircle' : 'scan'} />
        </span>
        <h1 id="enroll-title" className="display">
          {step.kind === 'done' ? 'Face saved' : 'Set up face recognition'}
        </h1>
        <p className="lead">
          {step.kind === 'done'
            ? DONE_TEXT(step.activeNow || mode === 'individual')
            : mode === 'group'
              ? `${label}: MIRA will save your face so it can recognise you in every session.`
              : 'MIRA will save your face so it can recognise you in every session.'}
        </p>
      </header>

      {step.kind === 'intro' ? (
        <section className="card enroll-card">
          <h2 className="title">How to stand</h2>
          <ol className="steps">
            {ENROLL_INSTRUCTIONS.map((t) => (
              <li key={t} className="step">
                {t}
              </li>
            ))}
          </ol>
          <p className="enroll-privacy">
            <Icon name="shieldCheck" /> {PRIVACY_NOTE}
          </p>
        </section>
      ) : null}

      {step.kind === 'positioning' || step.kind === 'failed' ? (
        <section className="card enroll-card" aria-live="polite">
          <ul className="readiness enroll-checks" aria-label="Checks before saving the face">
            {checks.map((c) => (
              <li key={c.id} className={`readiness-item ${c.ok ? 'readiness-on' : ''}`}>
                <Icon name={c.ok ? 'checkCircle' : 'eye'} /> {c.text}
              </li>
            ))}
          </ul>
          {step.kind === 'failed' ? (
            <p className="message message-error" role="alert">
              <Icon name="alert" /> {CAPTURE_FAILURE_TEXT[step.reason]}
            </p>
          ) : (
            <p className="enroll-hint">{ready ? 'All set. Look at MIRA and press Save my face.' : 'Please follow the steps above.'}</p>
          )}
        </section>
      ) : null}

      {busy ? (
        <section className="card enroll-card" aria-live="polite">
          <p className="enroll-hint">{step.kind === 'capturing' ? 'Look at MIRA and stand still…' : 'Saving…'}</p>
          <div className="enroll-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
            <span style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
        </section>
      ) : null}

      {step.kind === 'refused' ? (
        <section className="card enroll-card">
          <p className="message message-info" role="status">
            <Icon name="alert" /> {step.message}
          </p>
        </section>
      ) : null}

      <footer className="action-bar">
        {step.kind !== 'done' && !busy && !kinectReady ? (
          <div className="action-bar-error">
            {gate.ok ? (
              <p className="message message-info">A face cannot be saved during a replay test. Go back to the Kinect first.</p>
            ) : (
              <KinectNotice gate={gate} />
            )}
          </div>
        ) : null}
        {step.kind === 'done' ? (
          <span />
        ) : (
          <button className="btn btn-outline btn-lg action-secondary" onClick={onSkip} disabled={busy}>
            {step.kind === 'refused' ? <Icon name="arrowLeft" /> : null} {step.kind === 'refused' ? 'Back' : 'Skip for now'}
          </button>
        )}
        {step.kind === 'intro' ? (
          <button className="btn btn-primary btn-lg action-primary" onClick={() => setStep({ kind: 'positioning' })} disabled={!kinectReady}>
            I am ready <Icon name="arrowRight" />
          </button>
        ) : step.kind === 'positioning' || step.kind === 'failed' ? (
          <button className="btn btn-primary btn-lg action-primary" onClick={() => void capture()} disabled={!ready}>
            <Icon name="scan" /> {step.kind === 'failed' ? 'Try again' : 'Save my face'}
          </button>
        ) : step.kind === 'done' ? (
          <button className="btn btn-primary btn-lg action-primary" onClick={() => onDone({ saved: true, activeNow: step.activeNow })}>
            Continue <Icon name="arrowRight" />
          </button>
        ) : (
          <span />
        )}
      </footer>
    </main>
  );
}
