// DEVELOPMENT SIMULATION ONLY. Shown when the dashboard runs as
// `vite --mode simulation` (VITE_MIRA_SIMULATION=true in kiosk/.env.simulation)
// against the simulated pose service (pose_service.simulation, port 8779).
// App.tsx loads this file only when import.meta.env.DEV is true, so production
// builds contain neither the banner nor this module.
// It reads /sim/state (speed, paused) and never changes anything.

import type React from 'react';
import { useEffect, useState } from 'react';

const POLL_MS = 1000;
// A normal item at the end of the .app flex column (not an overlay): the
// screens get the remaining height, so the banner never covers a button.
const BAR: React.CSSProperties = {
  order: 99, flex: '0 0 auto', position: 'relative', zIndex: 9999, display: 'flex', gap: '1rem', alignItems: 'center',
  justifyContent: 'center', padding: '0.3rem 1rem', background: 'rgba(180, 83, 9, 0.92)', color: '#fff',
  font: '600 14px/1.3 system-ui, sans-serif', pointerEvents: 'none', letterSpacing: '0.01em',
};

interface SimState {
  speed: number;
  paused: boolean;
}

export default function SimulationBanner({ url }: { url: string }) {
  const [state, setState] = useState<SimState | null>(null);
  useEffect(() => {
    let active = true;
    const tick = async () => {
      try {
        const r = await fetch(`${url}/sim/state`, { headers: { 'X-MIRA-Agent': '1' } });
        const body: unknown = await r.json();
        if (active && body && typeof body === 'object' && 'speed' in body && 'paused' in body) {
          setState({ speed: Number((body as SimState).speed), paused: Boolean((body as SimState).paused) });
        }
      } catch {
        if (active) setState(null);
      }
    };
    void tick();
    const timer = window.setInterval(() => void tick(), POLL_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [url]);

  return (
    <div style={BAR} role="status" aria-label="Development simulation">
      <strong>DEVELOPMENT SIMULATION</strong>
      <span>
        Synthetic patients, synthetic recognition and synthetic scores. Not camera data, not clinical results.
      </span>
      <span style={{ opacity: 0.9 }}>
        {state ? (state.paused ? 'Paused' : `Speed ×${state.speed}`) : 'Simulator not reachable'}
      </span>
    </div>
  );
}
