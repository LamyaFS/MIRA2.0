// Staff (admin PIN): the EXPERIMENTAL webcam mode. ON by default whenever the laptop
// camera is the active camera; staff may switch it off for the current session (a new
// session turns it on again). Shows the offline evaluation's per-exercise reliability.

import { useCallback, useEffect, useState } from 'react';

import { EXPERIMENTAL_BANNER } from '../camera/cameras';
import {
  EXPERIMENTAL_ERROR_TEXT,
  fetchExperimental,
  reliabilityText,
  setExperimental,
  type ExperimentalView,
} from '../camera/experimental';
import type { PoseClient } from '../mira2/poseClient';
import { EXERCISE_CODES } from '../monitoring/types';
import { Icon } from './Icon';

export function ExperimentalPanel({ pose, onClose }: { pose: PoseClient; onClose: () => void }) {
  const [view, setView] = useState<ExperimentalView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const next = await fetchExperimental(pose);
    setView(next);
    if (!next) setError(EXPERIMENTAL_ERROR_TEXT.unreachable ?? null);
  }, [pose]);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    void refresh();
  }, [refresh]);

  async function toggle(enabled: boolean) {
    setBusy(true);
    setError(null);
    const r = await setExperimental(pose, enabled);
    setBusy(false);
    if (r.ok) setView(r.view);
    else setError(EXPERIMENTAL_ERROR_TEXT[r.code] ?? 'The setting could not be changed.');
  }

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="experimental-title">
      <div className="card replay-panel">
        <h2 id="experimental-title" className="admin-panel-title">
          <Icon name="eye" /> Experimental webcam mode
        </h2>
        <p className="replay-now">{EXPERIMENTAL_BANNER}. Results are saved as a test and never count as a patient assessment.</p>
        {view ? (
          <>
            <p>
              {!view.loaded
                ? 'Not installed (MotionBERT missing): the laptop camera works in limited mode.'
                : view.enabled
                  ? `ON for this session${view.active ? ' (laptop camera active)' : ' (used when the laptop camera is active)'}.`
                  : 'OFF for this session: the laptop camera works in limited mode.'}
            </p>
            {view.loaded ? (
              <div className="replay-controls">
                <button className="btn btn-outline" disabled={busy || !view.enabled} onClick={() => void toggle(false)}>
                  Turn off for this session
                </button>
                <button className="btn btn-outline" disabled={busy || view.enabled} onClick={() => void toggle(true)}>
                  Turn on
                </button>
              </div>
            ) : null}
            <h3>Reliability (offline evaluation, KIMORE recordings seen through a simulated webcam)</h3>
            <ul className="replay-list">
              {EXERCISE_CODES.map((code) => (
                <li key={code} className="replay-reference">
                  {reliabilityText(code, view.exercises[code])}
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {error ? (
          <p className="message message-error" role="alert">
            <Icon name="alert" /> {error}
          </p>
        ) : null}
        <button className="btn btn-primary" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}
