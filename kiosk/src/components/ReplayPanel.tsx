// TESTING ONLY (staff, behind the admin PIN): replay genuine recorded Kinect data
// through the live models (docs/mira2/replay.md). Pick up to 3 recordings
// (several = group replay, side by side), then play / pause / restart. Sets run
// during a replay are saved as assessment mode "replay": never a patient's
// assessment. KIMORE's clinical TS is shown here as an evaluation reference only.

import { useCallback, useEffect, useState } from 'react';

import { selectCamera, type CameraSourceId } from '../camera/cameras';
import {
  describeRecording,
  fetchReplay,
  MAX_REPLAY_PEOPLE,
  REPLAY_BANNER,
  REPLAY_ERROR_TEXT,
  replayCommand,
  type ReplayAction,
  type ReplayView,
} from '../camera/replay';
import type { PoseClient } from '../mira2/poseClient';
import { Icon } from './Icon';

interface Props {
  pose: PoseClient;
  onClose: () => void;
}

export function ReplayPanel({ pose, onClose }: Props) {
  const [view, setView] = useState<ReplayView | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [filter, setFilter] = useState('');
  const [loop, setLoop] = useState(true);

  const refresh = useCallback(async () => {
    const next = await fetchReplay(pose);
    setView(next);
    setLoading(false);
    if (!next) setError(REPLAY_ERROR_TEXT.unreachable ?? null);
  }, [pose]);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    void refresh();
    const timer = setInterval(() => void refresh(), 2_000);
    return () => clearInterval(timer);
  }, [refresh]);

  async function run(action: ReplayAction) {
    setBusy(true);
    setError(null);
    const r = await replayCommand(pose, action, action === 'select' ? { recording: chosen, loop } : { loop });
    setBusy(false);
    if (r.ok) setView(r.view);
    else setError(REPLAY_ERROR_TEXT[r.code] ?? 'The replay could not be changed.');
  }

  async function backToCamera(source: CameraSourceId) {
    setBusy(true);
    setError(null);
    const r = await selectCamera(pose, source);
    setBusy(false);
    if (!r.ok) setError(r.reason === 'set_active' ? (REPLAY_ERROR_TEXT.set_active ?? null) : 'The camera could not be changed.');
    void refresh();
  }

  const toggle = (id: string) =>
    setChosen((list) => (list.includes(id) ? list.filter((x) => x !== id) : list.length < MAX_REPLAY_PEOPLE ? [...list, id] : list));

  const status = view?.status ?? null;
  const shown = (view?.recordings ?? []).filter((r) => !filter || r.id.toLowerCase().includes(filter.toLowerCase()));

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="replay-title">
      <div className="card replay-panel">
        <h2 id="replay-title" className="admin-panel-title">
          <Icon name="eye" /> Testing: replay
        </h2>
        <p className="admin-panel-sub">
          Genuine recorded Kinect data through the real models. Results are saved as a test, never as a patient assessment.
          People in a replay have no face: confirm them as staff.
        </p>

        {loading ? (
          <p className="camera-note">
            <span className="spinner spinner-sm" aria-hidden /> Loading recordings…
          </p>
        ) : view && !view.configured ? (
          <p className="message message-info">{REPLAY_ERROR_TEXT.replay_unavailable}</p>
        ) : null}

        {status?.active ? (
          <div className="replay-now" role="status">
            <strong>{REPLAY_BANNER}</strong>
            <span>
              {status.recordings.join(' + ')} · {status.state} · {status.positionS.toFixed(1)} / {status.durationS.toFixed(1)} s
              {status.loop ? ' · loop' : ''}
            </span>
            {status.clinicalReference.length > 0 ? (
              <span className="replay-reference">
                Evaluation reference only (KIMORE clinical TS):{' '}
                {status.clinicalReference.map((c) => `${c.recording} ${c.ts ?? '—'}`).join(', ')}
              </span>
            ) : null}
            <div className="replay-controls">
              <button className="btn btn-outline" disabled={busy} onClick={() => void run('play')}>
                Play
              </button>
              <button className="btn btn-outline" disabled={busy} onClick={() => void run('pause')}>
                Pause
              </button>
              <button className="btn btn-outline" disabled={busy} onClick={() => void run('restart')}>
                Restart
              </button>
              <button className="btn btn-outline" disabled={busy} onClick={() => void backToCamera('kinect_v2')}>
                Back to Kinect
              </button>
              <button className="btn btn-outline" disabled={busy} onClick={() => void backToCamera('webcam')}>
                Back to laptop camera
              </button>
            </div>
          </div>
        ) : null}

        {view?.configured ? (
          <>
            <input
              className="replay-filter"
              placeholder="Filter, e.g. E_ID1 or Es3"
              aria-label="Filter recordings"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
            <ul className="replay-list" aria-label="Recordings">
              {shown.map((r) => (
                <li key={r.id}>
                  <label className="replay-item">
                    <input type="checkbox" checked={chosen.includes(r.id)} onChange={() => toggle(r.id)} />
                    <span className="replay-id">{r.id}</span>
                    <span className="replay-desc">{describeRecording(r)}</span>
                  </label>
                </li>
              ))}
            </ul>
            <label className="replay-loop">
              <input type="checkbox" checked={loop} onChange={(event) => setLoop(event.target.checked)} /> Loop
            </label>
            <button className="btn btn-primary" disabled={busy || chosen.length === 0} onClick={() => void run('select')}>
              {chosen.length > 1 ? `Replay ${chosen.length} recordings side by side` : 'Replay this recording'}
            </button>
          </>
        ) : null}

        {error ? (
          <p className="message message-error" role="alert">
            <Icon name="alert" /> {error}
          </p>
        ) : null}
        <button className="btn btn-outline" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}
