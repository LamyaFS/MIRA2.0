// Camera source card on the MIRA 2.0 home (VITE_MIRA_CAMERA_SELECTION_ENABLED):
// Kinect v2 (RGB and depth) or the laptop camera (RGB only), with the real
// status from the pose service and what each can do. Staff switch it with a
// tap; it never switches by itself and cannot switch during a set.

import { capabilityText, cameraErrorText, SOURCE_NAMES, LIVE_CAMERAS, type CameraSourceId, type CameraStatus } from '../camera/cameras';
import { Icon } from './Icon';

interface Props {
  status: CameraStatus | null;
  reachable: boolean | null;
  remembered: CameraSourceId | null;
  switching: CameraSourceId | null;
  error: string | null;
  disabled?: boolean; // e.g. during an active set
  onChoose: (source: CameraSourceId) => void;
}

const STATE_TEXT = { stopped: 'Stopped', starting: 'Starting…', running: 'Running', failed: 'Not working' } as const;

export function CameraCard({ status, reachable, remembered, switching, error, disabled = false, onChoose }: Props) {
  return (
    <section className="card camera-card" aria-labelledby="camera-card-title">
      <h2 id="camera-card-title" className="card-heading card-heading-icon">
        <span className="icon-circle">
          <Icon name="eye" />
        </span>
        Camera
      </h2>
      {reachable === null ? (
        <p className="camera-note">
          <span className="spinner spinner-sm" aria-hidden /> Checking the camera…
        </p>
      ) : !reachable ? (
        <p className="message message-info camera-note">
          The camera service is not available. Sessions still work: repetitions are counted by hand.
        </p>
      ) : null}
      <div className="camera-options" role="radiogroup" aria-label="Camera source">
        {/* Replay sources are testing only: chosen from the staff panel, never here. */}
        {LIVE_CAMERAS.map((id) => {
          const source = status?.sources.find((s) => s.id === id) ?? null;
          const active = status?.active === id;
          const available = source?.available ?? false;
          return (
            <button
              key={id}
              role="radio"
              aria-checked={active}
              className={`camera-option ${active ? 'camera-option-active' : ''}`}
              onClick={() => onChoose(id)}
              disabled={disabled || !reachable || !available || switching !== null}
            >
              <span className="camera-option-name">{source?.label || SOURCE_NAMES[id]}</span>
              <span className="camera-option-state">
                {switching === id ? (
                  <>
                    <span className="spinner spinner-sm" aria-hidden /> Switching…
                  </>
                ) : active && status ? (
                  <>
                    <Icon name={status.state === 'running' ? 'checkCircle' : 'alert'} /> {STATE_TEXT[status.state]}
                  </>
                ) : reachable && status ? (
                  available ? 'Available' : 'Not found'
                ) : (
                  '—'
                )}
                {remembered === id && !active ? <span className="tag">Last choice</span> : null}
              </span>
            </button>
          );
        })}
      </div>
      {status ? <p className="camera-capability">{capabilityText(status)}</p> : null}
      {status?.state === 'failed' ? (
        <p className="message message-error" role="alert">
          <Icon name="alert" /> {cameraErrorText(status.error)}
        </p>
      ) : null}
      {error ? (
        <p className="message message-error" role="alert">
          <Icon name="alert" /> {error}
        </p>
      ) : null}
    </section>
  );
}
