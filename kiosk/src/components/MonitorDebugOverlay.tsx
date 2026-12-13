// TESTING ONLY: shows what the activity model sees on the live exercise screen
// (VITE_MIRA_MONITOR_DEBUG=true, off by default). Labels and numbers only: the
// feed never carries coordinates or images. Rendered only behind a build-time
// check of that flag, so builds without it do not contain this component.

import { createPortal } from 'react-dom';

import type { UncertainReason } from '../monitoring/engine';
import { topLabel } from '../monitoring/engine';
import { EXERCISE_CODES, type RepLimit } from '../monitoring/types';
import type { BoutResult, ExerciseCheck } from '../monitoring/boutAnalysis';
import type { Bout } from '../monitoring/bouts';
import { saveStatusText, type BoutSaveOutcome } from '../monitoring/boutSave';
import type { CameraRepsDebug } from '../monitoring/useCameraReps';
import type { MonitorDebug } from '../monitoring/useActivityMonitor';

// MIRA exercise names (public.exercises), for reading the overlay at a distance.
const NAMES: Record<string, string> = {
  E1: 'Arm Lift',
  E2: 'Lateral Trunk Tilt',
  E3: 'Trunk Rotation',
  E4: 'Pelvic Rotation',
  E5: 'Squat',
};

const REASON: Record<UncertainReason, string> = {
  no_person: 'no person',
  two_people: 'more than one person',
  joints_missing: 'joints not seen often enough',
  not_moving: 'not moving (movement gate)',
  low_confidence: 'confidence below threshold',
};

const STATUS: Record<MonitorDebug['status'], string> = {
  waiting: 'WAITING (no new windows)',
  setup: 'SETUP (mirror check not passed)',
  uncertain: 'UNCERTAIN (window does not count)',
  matching: 'MATCH',
  mismatch: 'MISMATCH',
};

const pct = (value: number) => `${Math.round(value * 100)}%`;

function thresholdText(limit: RepLimit): string {
  const unit = limit.unit === 'deg' ? '°' : limit.unit === 'torso' ? ' torso' : '';
  if (limit.mode === 'up') return `up > ${limit.enter}${unit}, back < ${limit.exit}${unit}`;
  if (limit.mode === 'down') return `down < ${limit.enter}${unit}, back > ${limit.exit}${unit}`;
  return `|swing| > ${limit.enter}${unit}, back < ${limit.exit}${unit} (${limit.mode === 'cycle' ? 'left + right = 1' : 'each side = 1'})`;
}

const NOT_SCORED: Record<string, string> = {
  too_short: 'bout too short',
  too_long: 'bout too long',
  not_visible: 'person not visible enough',
  two_people: 'more than one person',
  different_exercise: 'a different exercise',
  unavailable: 'scoring unavailable',
};

function checkText(check: ExerciseCheck): string {
  if (check.result === 'unavailable' || !check.detected || check.confidence === null) return 'unavailable';
  return `${check.result} · ${check.detected} ${NAMES[check.detected] ?? ''} ${pct(check.confidence)}`;
}

export function MonitorDebugOverlay({
  debug,
  reps = null,
  cameraSource = 'off',
  bout = null,
  stall = null,
}: {
  debug: MonitorDebug | null;
  reps?: CameraRepsDebug | null;
  cameraSource?: string;
  bout?: { bout: Bout; result: BoutResult; save?: BoutSaveOutcome | 'saving' } | null;
  stall?: ExerciseCheck | null;
}) {
  const p = debug?.prediction ?? null;
  const top = p?.probs ? topLabel(p.probs) : null;
  return createPortal(
    <aside className="monitor-debug" aria-label="Activity monitor debug (testing only)">
      <strong>TEST · activity monitor</strong>
      {debug ? (
        <>
          <span>
            Assigned: {debug.expectedCode} {NAMES[debug.expectedCode] ?? ''}
          </span>
          <span className="monitor-debug-big">
            Model: {top ? `${top.code} ${NAMES[top.code] ?? ''} · ${pct(top.confidence)}` : '—'}
          </span>
          {p?.probs ? (
            <span className="monitor-debug-probs">
              {EXERCISE_CODES.map((code, i) => `${code} ${pct(p.probs?.[i] ?? 0)}`).join('   ')}
            </span>
          ) : null}
          <span>Status: {debug.paused ? 'PAUSED (rest between sets)' : STATUS[debug.status]}</span>
          {debug.reason ? <span>Why: {REASON[debug.reason]}</span> : null}
          {p ? (
            <span>
              Motion {p.motion.toFixed(2)} · persons {p.persons} · joints {pct(p.minJointFraction)} · mirror {p.mirrorCheck}
            </span>
          ) : (
            <span>No window received yet</span>
          )}
          <span>
            Window {p ? `${p.windowSeconds} s #${p.seq}` : '—'} · age {debug.ageMs === null ? '—' : `${(debug.ageMs / 1000).toFixed(1)} s`}{' '}
            · streak {debug.streakWindows} · reminders {debug.reminders}
          </span>
        </>
      ) : null}
      {reps ? (
        <>
          <strong>Repetitions · {reps.code} {NAMES[reps.code] ?? ''}{reps.limit?.experimental ? ' (experimental)' : ''}</strong>
          <span className="monitor-debug-big">
            Signal {reps.signal === null ? '—' : reps.signal.toFixed(reps.limit?.unit === 'deg' ? 1 : 2)} · {reps.phase ?? '—'}
          </span>
          <span>{reps.limit ? thresholdText(reps.limit) : 'no thresholds received'}</span>
          <span>
            Counter {reps.counter ?? '—'} · this set +{reps.thisSet ?? '—'} · source {cameraSource} · motion{' '}
            {reps.motion === null ? '—' : reps.motion.toFixed(2)}
          </span>
        </>
      ) : null}
      {bout ? (
        <>
          <strong>
            Last bout · set {bout.bout.setNumber} bout {bout.bout.boutNumber} · AI estimate
          </strong>
          <span className="monitor-debug-big">
            {bout.result.scored
              ? bout.result.model === 'mira15'
                ? `MIRA15 · TS ${bout.result.ts.toFixed(1)} / 50${bout.result.lowConfidence ? ' · low confidence' : ''}`
                : `KIMORE · PO ${bout.result.po === null ? '—' : bout.result.po.toFixed(1)} · CF ${bout.result.cf === null ? '—' : bout.result.cf.toFixed(1)} · TS ${bout.result.ts.toFixed(1)}${bout.result.lowConfidence ? ' · low confidence' : ''}`
              : `Not scored: ${NOT_SCORED[bout.result.reason] ?? bout.result.reason}`}
          </span>
          <span>
            Check {checkText(bout.result.check)} · {((bout.bout.endMs - bout.bout.startMs) / 1000).toFixed(1)} s
            {bout.result.scored ? ` · model ${bout.result.modelSha256.slice(0, 8)}` : ''}
          </span>
          {bout.save ? (
            <span className={typeof bout.save === 'object' && !bout.save.saved ? 'monitor-debug-warn' : undefined}>
              {saveStatusText(bout.save)}
            </span>
          ) : null}
        </>
      ) : null}
      {stall ? <span>Stall check (12 s): {checkText(stall)}</span> : null}
    </aside>,
    document.body,
  );
}
