// Wi-Fi signal strength as 0–4 bars. Decorative: callers always show the
// percentage as text next to it.

import { signalBars } from '../network/types';

export function SignalBars({ signal }: { signal: number | null }) {
  const filled = signalBars(signal);
  return (
    <svg className="signal-bars" viewBox="0 0 20 16" aria-hidden="true" focusable="false">
      {[0, 1, 2, 3].map((i) => (
        <rect
          key={i}
          x={i * 5 + 0.5}
          y={12 - i * 4}
          width="3.5"
          height={4 + i * 4}
          rx="1"
          className={i < filled ? 'signal-bar-on' : 'signal-bar-off'}
        />
      ))}
    </svg>
  );
}
