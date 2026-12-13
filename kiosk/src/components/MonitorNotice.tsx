// Calm on-screen reminder from the activity monitor. Shown only after a
// confirmed, sustained mismatch; hides when the right exercise is seen again
// or after a few seconds. Drawn above the page (portal) so it never changes
// the exercise screen's layout.

import { createPortal } from 'react-dom';

import { Icon } from './Icon';

export function MonitorNotice({ text }: { text: string | null }) {
  if (!text) return null;
  return createPortal(
    <div className="monitor-notice" role="status" aria-live="polite">
      <Icon name="alert" />
      <span>{text}</span>
    </div>,
    document.body,
  );
}
