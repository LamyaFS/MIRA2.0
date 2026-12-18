// The Kinect v2 on screen: the status card of the MIRA 2.0 home, the message
// shown wherever a missing Kinect prevents a start, and a gate that holds a
// screen back until the Kinect is ready (camera/cameras.ts kinectGate).

import { useState, type ReactNode } from 'react';

import { capabilityText, KINECT_TITLE, REPLAY_NOTICE, type KinectGate } from '../camera/cameras';
import { useKinect, type KinectView } from '../camera/useKinect';
import type { Mira2Api } from '../mira2/api';
import { Icon } from './Icon';

export function KinectCard({ kinect }: { kinect: KinectView }) {
  const { gate, status } = kinect;
  return (
    <section className="card camera-card" aria-labelledby="camera-card-title">
      <h2 id="camera-card-title" className="card-heading card-heading-icon">
        <span className="icon-circle">
          <Icon name="eye" />
        </span>
        Kinect v2
      </h2>
      {gate.ok ? (
        <>
          <p className="camera-state">
            <Icon name="checkCircle" /> {gate.replay ? 'Replay test' : 'Connected'}
          </p>
          {status && !gate.replay ? <p className="camera-capability">{capabilityText(status)}</p> : null}
          {gate.replay ? <p className="message message-info">{REPLAY_NOTICE}</p> : null}
        </>
      ) : (
        <KinectNotice gate={gate} />
      )}
    </section>
  );
}

// Nothing when the Kinect is ready.
export function KinectNotice({ gate }: { gate: KinectGate }) {
  if (gate.ok) return null;
  if (gate.kind === 'checking') {
    return (
      <p className="camera-note kinect-notice" role="status">
        <span className="spinner spinner-sm" aria-hidden /> {gate.message}
      </p>
    );
  }
  return (
    <p className="message message-error kinect-notice" role="alert">
      <Icon name="alert" />
      <span>
        <strong>{KINECT_TITLE}.</strong> {gate.message}
      </span>
    </p>
  );
}

// Holds `children` back until the Kinect is ready once (a later interruption is
// handled by the running screen itself).
export function KinectGateScreen({ api, children, onEnd }: { api: Mira2Api; children: ReactNode; onEnd: () => void }) {
  const [opened, setOpened] = useState(false);
  const { gate } = useKinect(api, !opened);
  if (!opened && gate.ok) setOpened(true);
  if (opened || gate.ok) return children;
  return (
    <main className="screen screen-center">
      <div className="card status-card">
        <h1 className="title">Waiting for the Kinect</h1>
        <KinectNotice gate={gate} />
        <button className="btn btn-outline" onClick={onEnd}>
          <Icon name="xCircle" /> End Session
        </button>
      </div>
    </main>
  );
}
