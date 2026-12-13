// Kiosk-sized confirmation dialog (large touch targets).

import { useVoiceCommands } from '../voice/registry';

interface Props {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  destructive?: boolean;
}

export function ConfirmDialog({ title, message, confirmLabel, cancelLabel, onConfirm, onCancel, destructive }: Props) {
  useVoiceCommands(
    [
      { id: 'yes', run: onConfirm },
      { id: 'no', run: onCancel },
    ],
    { exclusive: true },
  );
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
      <div className="card dialog">
        <h2 id="confirm-title" className="dialog-title">
          {title}
        </h2>
        <p className="dialog-message">{message}</p>
        <div className="dialog-actions">
          <button className="btn btn-secondary" onClick={onCancel}>
            {cancelLabel}
          </button>
          <button className={`btn ${destructive ? 'btn-danger' : 'btn-primary'}`} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
