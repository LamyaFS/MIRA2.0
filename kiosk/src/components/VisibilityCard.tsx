// The figure with its status line: "Ready! We can see you.", a friendly hint,
// or (no camera data) a neutral note. Used on the individual preparation
// screen (large), during the live exercise (small) and per slot in groups.

import type { Hint, JointVisibility } from '../identity/visibility';
import { Icon } from './Icon';
import { VisibilityFigure } from './VisibilityFigure';

export const READY_TEXT = 'Ready! We can see you.';

interface Props {
  visibility: JointVisibility | null;
  ready: boolean;
  hint: Hint | null;
  stale: boolean;
  size?: 'large' | 'small';
  title?: string;
}

export function VisibilityCard({ visibility, ready, hint, stale, size = 'large', title }: Props) {
  const text = stale
    ? 'Camera view not available right now.'
    : ready
      ? READY_TEXT
      : (hint ?? 'Stand where MIRA can see your whole body.');
  return (
    <section className={`vis-card vis-card-${size} ${ready ? 'vis-card-ready' : ''}`} aria-label={title ?? 'Can MIRA see you?'}>
      <VisibilityFigure visibility={stale ? null : visibility} size={size} />
      <div className="vis-card-text">
        {title ? <h2 className="vis-card-title">{title}</h2> : null}
        <p className={`vis-card-status ${ready ? 'vis-card-status-ready' : ''}`} aria-live="polite">
          {ready ? <Icon name="checkCircle" /> : null} {text}
        </p>
        {size === 'large' ? (
          <p className="vis-card-legend">
            <span className="vis-legend-dot vis-legend-visible" aria-hidden /> seen
            <span className="vis-legend-dot vis-legend-hidden" aria-hidden /> not seen
          </p>
        ) : null}
      </div>
    </section>
  );
}
