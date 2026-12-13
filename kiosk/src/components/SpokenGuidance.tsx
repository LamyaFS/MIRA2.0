// "Listen to Instructions" card for the preparation screen. Off by default;
// speaks only after Play Audio is tapped, always from the beginning. Purely
// informational: it has no access to the session, exercise progress or the
// video player.

import { Icon } from './Icon';

interface Props {
  supported: boolean;
  hasContent: boolean;
  speaking: boolean;
  unavailable: boolean; // no on-device English voice on this device
  onListen: () => void;
  onStop: () => void;
}

export function SpokenGuidance({ supported, hasContent, speaking, unavailable, onListen, onStop }: Props) {
  if (supported && !hasContent) return null;

  const note = !supported
    ? 'Spoken instructions are not available in this browser. Please read the steps on screen.'
    : speaking
      ? 'Speaking instructions…'
      : unavailable
        ? 'No on-device English voice is available on this device. Please read the steps on screen.'
        : 'Hear a clear, step-by-step explanation of this exercise.';

  return (
    <section className="listen" aria-labelledby="listen-title">
      <span className="icon-circle icon-circle-lg">
        <Icon name="volume" />
      </span>
      <span className="listen-text">
        <strong id="listen-title" className="listen-title">
          Listen to Instructions
        </strong>
        <span className={`listen-note ${speaking ? 'listen-note-on' : ''}`} role="status" aria-live="polite">
          {note}
        </span>
      </span>
      {supported ? (
        speaking ? (
          <button className="btn btn-outline listen-btn" onClick={onStop} aria-label="Stop spoken instructions">
            <Icon name="stop" /> Stop Audio
          </button>
        ) : (
          <button className="btn btn-outline listen-btn" onClick={onListen} aria-label="Play spoken instructions">
            <Icon name="volume" /> Play Audio
          </button>
        )
      ) : null}
    </section>
  );
}
