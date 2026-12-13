// Wi-Fi Settings (admin only, opened after the admin PIN). Shows the robot's
// Wi-Fi status and nearby networks, and connects, disconnects and reconnects
// through the local network agent — the kiosk never manages Wi-Fi itself.
//
// Development data from the simulated agent is labelled on screen. The admin
// session and any password are held in memory only; the screen closes itself
// after IDLE_MS without interaction.

import { useCallback, useEffect, useRef, useState } from 'react';

import {
  AGENT_ERROR_MESSAGES,
  agentErrorCode,
  FAILURE_MESSAGES,
  SECURITY_LABELS,
  type AdminSession,
  type AgentErrorCode,
  type Connectivity,
  type FailureReason,
  type NetworkAgent,
  type WifiNetwork,
  type WifiStatus,
} from '../network/types';
import { ConfirmDialog } from './ConfirmDialog';
import { ConnectSheet } from './ConnectSheet';
import { Icon } from './Icon';
import { SignalBars } from './SignalBars';

const IDLE_MS = 2 * 60_000;
const POLL_MS = 1000;
const ATTEMPT_LIMIT_MS = 90_000;

type Attempt =
  | { phase: 'connecting'; ssid: string; previous: string | null }
  | { phase: 'connected'; ssid: string; connectivity: Connectivity }
  | { phase: 'failed'; ssid: string; reason: FailureReason; previousRestored: boolean; previous: string | null };

interface Props {
  agent: NetworkAgent;
  session: AdminSession;
  onClose: () => void;
  onSessionExpired: () => void;
}

const CONNECTIVITY_TEXT: Record<Connectivity, string> = {
  full: 'Internet available',
  limited: 'Limited — the network may need a sign-in page',
  none: 'No internet',
  unknown: 'Internet status unknown',
};

// Development-only controls offered by the simulated agent.
interface SimulationControls {
  setOffline: (offline: boolean) => void;
  isOffline: () => boolean;
}
function simulationControls(agent: NetworkAgent): SimulationControls | null {
  // Removed from production builds (import.meta.env.DEV is false there).
  if (!import.meta.env.DEV || agent.kind !== 'simulated') return null;
  const candidate = agent as unknown as Partial<SimulationControls>;
  return typeof candidate.setOffline === 'function' && typeof candidate.isOffline === 'function' ? (candidate as SimulationControls) : null;
}

export function WifiSettings({ agent, session, onClose, onSessionExpired }: Props) {
  const [status, setStatus] = useState<WifiStatus | null>(null);
  const [networks, setNetworks] = useState<WifiNetwork[]>([]);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<AgentErrorCode | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selected, setSelected] = useState<WifiNetwork | null>(null);
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  const sim = simulationControls(agent);
  const [simOffline, setSimOffline] = useState(sim?.isOffline() ?? false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const fail = useCallback(
    (e: unknown) => {
      if (!mounted.current) return;
      const code = agentErrorCode(e);
      if (code === 'session_expired') onSessionExpired();
      else if (code === 'rate_limited' || code === 'busy') setNotice(AGENT_ERROR_MESSAGES[code]);
      else setError(code);
    },
    [onSessionExpired],
  );

  const refresh = useCallback(async () => {
    try {
      const [nextStatus, nextNetworks] = await Promise.all([agent.status(session), agent.networks(session)]);
      if (!mounted.current) return;
      setStatus(nextStatus);
      setNetworks(nextNetworks);
      setError(null);
    } catch (e) {
      fail(e);
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [agent, session, fail]);

  // Initial load; the external agent is the source of truth.
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    void refresh();
  }, [refresh]);

  // Close after a period without interaction (also discards the admin session).
  useEffect(() => {
    let timer = setTimeout(onClose, IDLE_MS);
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(onClose, IDLE_MS);
    };
    window.addEventListener('pointerdown', reset);
    window.addEventListener('keydown', reset);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pointerdown', reset);
      window.removeEventListener('keydown', reset);
    };
  }, [onClose]);

  async function scan() {
    if (scanning) return;
    setScanning(true);
    setNotice(null);
    try {
      await agent.scan(session);
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      if (mounted.current) setScanning(false);
    }
  }

  // Start a connection attempt and follow it until it finishes.
  async function follow(ssid: string, start: () => Promise<{ attemptId: string }>) {
    const previous = status?.state === 'connected' ? status.ssid : null;
    setSelected(null);
    setNotice(null);
    setAttempt({ phase: 'connecting', ssid, previous });
    try {
      const { attemptId } = await start();
      const deadline = Date.now() + ATTEMPT_LIMIT_MS;
      while (mounted.current) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        if (!mounted.current) return;
        const result = await agent.attempt(session, attemptId);
        if (result.state === 'connected') {
          setAttempt({ phase: 'connected', ssid, connectivity: result.connectivity });
          break;
        }
        if (result.state === 'failed') {
          setAttempt({ phase: 'failed', ssid, reason: result.reason, previousRestored: result.previousRestored, previous });
          break;
        }
        if (Date.now() > deadline) {
          setAttempt({ phase: 'failed', ssid, reason: 'timeout', previousRestored: false, previous });
          break;
        }
      }
    } catch (e) {
      setAttempt(null);
      fail(e);
    }
    await refresh();
  }

  async function disconnect() {
    setConfirmDisconnect(false);
    setBusy(true);
    try {
      await agent.disconnect(session);
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  const connected = status?.state === 'connected';
  const savedInRange = networks.filter((n) => n.saved && !n.inUse && n.security !== 'enterprise');
  // Production builds never show development data or controls.
  const simulated = import.meta.env.DEV && agent.kind === 'simulated';

  function toggleSimOffline() {
    if (!sim) return;
    const next = !simOffline;
    sim.setOffline(next);
    setSimOffline(next);
    setError(null);
    setLoading(true);
    void refresh();
  }

  return (
    <div className="admin-screen" role="dialog" aria-modal="true" aria-labelledby="wifi-title">
      <header className="admin-screen-head">
        <span className="icon-circle icon-circle-lg">
          <Icon name="wifi" />
        </span>
        <div>
          <h1 id="wifi-title" className="admin-screen-title">
            Wi-Fi Settings
          </h1>
          <p className="admin-screen-sub">Administrator · changes apply to this robot only</p>
        </div>
        <button className="btn btn-outline admin-close" onClick={onClose}>
          <Icon name="xCircle" /> Close
        </button>
      </header>

      {simulated ? (
        <div className="dev-banner" role="note">
          <strong>Development data</strong> — simulated networks for testing on a laptop. No real Wi-Fi is changed.
          {sim ? (
            <button className="btn btn-outline btn-sm" onClick={toggleSimOffline}>
              {simOffline ? 'Simulate service online' : 'Simulate service offline'}
            </button>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <section className="card wifi-unavailable" role="alert">
          <span className="icon-circle icon-circle-lg">
            <Icon name="wifiOff" />
          </span>
          <h2 className="card-heading">{error === 'agent_unavailable' ? 'Network service unavailable' : 'Something went wrong'}</h2>
          <p className="body-text">{AGENT_ERROR_MESSAGES[error]}</p>
          {error === 'agent_unavailable' ? (
            <p className="wifi-help">Wi-Fi can only be changed on the robot, where the MIRA network service runs.</p>
          ) : null}
          <button
            className="btn btn-primary"
            onClick={() => {
              setLoading(true);
              void refresh();
            }}
          >
            <Icon name="replay" /> Try again
          </button>
        </section>
      ) : (
        <div className="wifi-layout">
          <section className="card wifi-status" aria-labelledby="wifi-status-title" aria-busy={loading}>
            <h2 id="wifi-status-title" className="card-heading">
              Current connection
            </h2>
            {loading && !status ? (
              <p className="wifi-loading">
                <span className="spinner spinner-sm" aria-hidden /> Reading Wi-Fi status…
              </p>
            ) : status ? (
              <>
                <div className={`wifi-current ${connected ? 'wifi-current-on' : ''}`}>
                  <span className="icon-circle icon-circle-lg">
                    <Icon name={connected ? 'wifi' : 'wifiOff'} />
                  </span>
                  <div className="wifi-current-text">
                    <span className="wifi-current-state">
                      {status.state === 'connected' ? 'Connected' : status.state === 'connecting' ? 'Connecting…' : status.state === 'unavailable' ? 'Wi-Fi unavailable' : 'Not connected'}
                    </span>
                    {status.ssid ? <strong className="wifi-current-ssid">{status.ssid}</strong> : null}
                  </div>
                </div>
                {connected ? (
                  <dl className="wifi-facts">
                    <div>
                      <dt>Signal</dt>
                      <dd>
                        <SignalBars signal={status.signal} /> {status.signal ?? '—'}%
                      </dd>
                    </div>
                    <div>
                      <dt>Security</dt>
                      <dd>{status.security ? SECURITY_LABELS[status.security] : '—'}</dd>
                    </div>
                    <div>
                      <dt>Internet</dt>
                      <dd className={`connectivity-${status.connectivity}`}>{CONNECTIVITY_TEXT[status.connectivity]}</dd>
                    </div>
                  </dl>
                ) : null}
                <div className="wifi-status-actions">
                  {connected ? (
                    <button className="btn btn-outline" onClick={() => setConfirmDisconnect(true)} disabled={busy || attempt?.phase === 'connecting'}>
                      <Icon name="wifiOff" /> Disconnect
                    </button>
                  ) : savedInRange.length > 0 ? (
                    <button
                      className="btn btn-primary"
                      onClick={() => void follow(savedInRange[0]!.ssid, () => agent.reconnect(session, savedInRange[0]!.ssid))}
                      disabled={busy || attempt?.phase === 'connecting'}
                    >
                      <Icon name="replay" /> Reconnect to {savedInRange[0]!.ssid}
                    </button>
                  ) : null}
                </div>
              </>
            ) : null}
          </section>

          <section className="card wifi-networks" aria-labelledby="wifi-networks-title">
            <div className="wifi-networks-head">
              <h2 id="wifi-networks-title" className="card-heading">
                Available networks
              </h2>
              <button className="btn btn-outline btn-sm" onClick={() => void scan()} disabled={scanning || loading}>
                {scanning ? <span className="spinner spinner-sm" aria-hidden /> : <Icon name="replay" />} {scanning ? 'Scanning…' : 'Scan'}
              </button>
            </div>
            {notice ? (
              <p className="message message-info wifi-notice" role="status">
                {notice}
              </p>
            ) : null}
            {networks.length === 0 && !loading ? (
              <p className="wifi-empty">No networks found. Tap Scan to search again.</p>
            ) : (
              <ul className="wifi-list">
                {networks.map((network) => {
                  const unsupported = network.security === 'enterprise';
                  return (
                    <li key={network.ssid}>
                      <button
                        className={`wifi-row ${network.inUse ? 'wifi-row-current' : ''}`}
                        onClick={() => setSelected(network)}
                        disabled={network.inUse || unsupported || attempt?.phase === 'connecting'}
                        aria-label={`${network.ssid}, signal ${network.signal} percent, ${SECURITY_LABELS[network.security]}${network.inUse ? ', connected' : ''}${network.saved ? ', saved' : ''}`}
                      >
                        <SignalBars signal={network.signal} />
                        <span className="wifi-row-text">
                          <span className="wifi-row-ssid">{network.ssid}</span>
                          <span className="wifi-row-meta">
                            <Icon name={network.security === 'open' ? 'unlock' : 'lock'} /> {SECURITY_LABELS[network.security]} · {network.signal}%
                          </span>
                        </span>
                        <span className="wifi-row-tags">
                          {network.inUse ? <span className="tag tag-on">Connected</span> : null}
                          {network.saved && !network.inUse ? <span className="tag">Saved</span> : null}
                          {network.simulated ? <span className="tag tag-dev">DEV</span> : null}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      )}

      {attempt ? (
        <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="attempt-title">
          <div className="card attempt-card" aria-live="polite">
            {attempt.phase === 'connecting' ? (
              <>
                <span className="spinner" aria-hidden />
                <h2 id="attempt-title" className="dialog-title">
                  Connecting to {attempt.ssid}…
                </h2>
                <p className="dialog-message">
                  {attempt.previous ? `If this fails, MIRA returns to “${attempt.previous}”.` : 'This can take up to a minute.'}
                </p>
              </>
            ) : attempt.phase === 'connected' ? (
              <>
                <span className="complete-check">
                  <Icon name="check" />
                </span>
                <h2 id="attempt-title" className="dialog-title">
                  Connected to {attempt.ssid}
                </h2>
                <p className="dialog-message">{CONNECTIVITY_TEXT[attempt.connectivity]}.</p>
                <button className="btn btn-primary" onClick={() => setAttempt(null)}>
                  Done
                </button>
              </>
            ) : (
              <>
                <span className="icon-circle icon-circle-lg attempt-failed-icon">
                  <Icon name="alert" />
                </span>
                <h2 id="attempt-title" className="dialog-title">
                  Could not connect to {attempt.ssid}
                </h2>
                <p className="dialog-message">{FAILURE_MESSAGES[attempt.reason]}</p>
                <p className="dialog-message">
                  {attempt.previousRestored && attempt.previous
                    ? `MIRA is connected to “${attempt.previous}” again.`
                    : attempt.previous
                      ? `MIRA could not return to “${attempt.previous}”. Check the Wi-Fi status.`
                      : 'MIRA is still not connected.'}
                </p>
                <div className="dialog-actions">
                  <button className="btn btn-outline" onClick={() => setAttempt(null)}>
                    Close
                  </button>
                  {attempt.reason === 'wrong_password' || attempt.reason === 'timeout' ? (
                    <button
                      className="btn btn-primary"
                      onClick={() => {
                        const network = networks.find((n) => n.ssid === attempt.ssid) ?? null;
                        setAttempt(null);
                        setSelected(network);
                      }}
                    >
                      Try again
                    </button>
                  ) : null}
                </div>
              </>
            )}
          </div>
        </div>
      ) : null}

      {selected ? (
        <ConnectSheet
          network={selected}
          currentSsid={connected ? (status?.ssid ?? null) : null}
          onCancel={() => setSelected(null)}
          onConnect={(password) => {
            const network = selected;
            void follow(network.ssid, () =>
              network.saved && password === null ? agent.reconnect(session, network.ssid) : agent.connect(session, network.ssid, password),
            );
          }}
        />
      ) : null}

      {confirmDisconnect ? (
        <ConfirmDialog
          title="Disconnect from Wi-Fi?"
          message={`MIRA will leave “${status?.ssid ?? 'this network'}” and stay offline until you reconnect. Patient sessions need a connection.`}
          cancelLabel="Stay connected"
          confirmLabel="Disconnect"
          destructive
          onCancel={() => setConfirmDisconnect(false)}
          onConfirm={() => void disconnect()}
        />
      ) : null}
    </div>
  );
}
