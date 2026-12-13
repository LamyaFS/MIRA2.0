// DEVELOPMENT ONLY: choose a simulated scenario and see the monitor's status.
// Rendered only inside an import.meta.env.DEV branch, so production builds
// never contain it.

import { createPortal } from 'react-dom';

import type { MonitorStatus } from '../monitoring/engine';
import { SCENARIO_LABELS, type Scenario } from '../monitoring/simulatedFeed';
import type { SimulationControls } from '../monitoring/useActivityMonitor';

const STATUS_TEXT: Record<MonitorStatus | 'off', string> = {
  off: 'off',
  waiting: 'waiting for the pose service',
  setup: 'mirror check not passed (no reminders)',
  uncertain: 'uncertain (no reminders)',
  matching: 'correct exercise',
  mismatch: 'different exercise',
};

export function MonitorDevPanel({ simulation, status }: { simulation: SimulationControls; status: MonitorStatus | 'off' }) {
  return createPortal(
    <aside className="monitor-dev" aria-label="Simulated activity monitor (development)">
      <strong>DEV · simulated activity monitor</strong>
      <span>Status: {STATUS_TEXT[status]}</span>
      <div className="monitor-dev-buttons">
        {(Object.keys(SCENARIO_LABELS) as Scenario[]).map((key) => (
          <button
            key={key}
            type="button"
            className={`btn btn-outline btn-sm ${simulation.scenario === key ? 'monitor-dev-on' : ''}`}
            aria-pressed={simulation.scenario === key}
            onClick={() => simulation.setScenario(key)}
          >
            {SCENARIO_LABELS[key]}
          </button>
        ))}
      </div>
    </aside>,
    document.body,
  );
}
