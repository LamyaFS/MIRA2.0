// Group waiting lobby (VITE_MIRA_GROUP_SESSIONS_ENABLED): the shared robot-lobby
// QR ("MIRA-LOBBY:<token>"), who has joined (by slot, never by full name), and
// Start once everyone present has joined. Absences are marked by the therapist
// on the server; the robot cannot start early. When everyone is connected MIRA
// shows and says EVERYONE_CONNECTED_TEXT.

import { useEffect, useRef, useState } from 'react';

import {
  EVERYONE_CONNECTED_TEXT,
  lobbyHeadline,
  lobbyView,
  memberStatusText,
  type GroupMemberSession,
  type LobbyState,
} from '../group/lobby';
import type { Mira2Api } from '../mira2/api';
import { browserSpeechEngine, SpokenGuidanceController } from '../speech/spokenGuidance';
import { Icon } from './Icon';
import { QrCode } from './QrCode';

const POLL_MS = 2000;
const RETRY_MS = 10_000;
const RATE_LIMIT_RETRY_MS = 5_000; // the server allows one new code per robot every 20 s

interface Props {
  api: Mira2Api;
  onStarted: (lobby: LobbyState, members: GroupMemberSession[]) => void;
  onCancel: () => void;
}

export function GroupLobby({ api, onStarted, onCancel }: Props) {
  const [qr, setQr] = useState<string | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);
  const [state, setState] = useState<LobbyState | null>(null);
  const [stateError, setStateError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [voice] = useState(() => new SpokenGuidanceController(browserSpeechEngine(), () => undefined));
  const announced = useRef(false);

  // The shared QR, renewed a few seconds before it expires.
  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    const open = async () => {
      const result = await api.openLobby();
      if (!active) return;
      if (result.ok) {
        setQr(result.value.qr);
        setQrError(null);
        timer = window.setTimeout(() => void open(), Math.max(20, result.value.expiresInSeconds - 5) * 1000);
      } else if (result.code === 'rate_limited') {
        // A code was issued moments ago (e.g. Back and Group session again): keep
        // what is on screen and ask again shortly, without an error message.
        timer = window.setTimeout(() => void open(), RATE_LIMIT_RETRY_MS);
      } else {
        setQr(null);
        setQrError(result.message);
        timer = window.setTimeout(() => void open(), RETRY_MS);
      }
    };
    void open();
    return () => {
      active = false;
      window.clearTimeout(timer);
      setQr(null); // a code is never shown again after this screen leaves
    };
  }, [api]);

  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    const poll = async () => {
      const result = await api.lobbyState();
      if (!active) return;
      if (result.ok) {
        setState(result.value);
        setStateError(null);
      } else {
        setStateError(result.message);
      }
      timer = window.setTimeout(() => void poll(), POLL_MS);
    };
    void poll();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [api]);

  useEffect(() => () => voice.stop(), [voice]);

  const view = lobbyView(state);
  useEffect(() => {
    if (view.full && !announced.current) {
      announced.current = true;
      voice.speak([EVERYONE_CONNECTED_TEXT]);
    }
  }, [view.full, voice]);

  async function start() {
    if (starting || !state || !view.canStart) return;
    setStarting(true);
    setStartError(null);
    const result = await api.startLobby();
    if (result.ok) {
      onStarted(state, result.value);
      return;
    }
    setStarting(false);
    setStartError(result.message);
  }

  async function cancel() {
    voice.stop();
    await api.closeLobby().catch(() => undefined);
    onCancel();
  }

  return (
    <main className="screen pair link lobby">
      <div className="pair-main">
        <header className="pair-head">
          <h1 className="display">{state?.groupName ?? 'Group session'}</h1>
          <p className="lead">Scan this code with the MIRA app to join the group session.</p>
        </header>
        <section className="card link-qr-card" aria-labelledby="lobby-qr-title">
          <h2 id="lobby-qr-title" className="code-title">
            <span className="icon-circle">
              <Icon name="scan" />
            </span>
            Scan to join
          </h2>
          <div className="link-qr-box">
            {qr ? (
              <QrCode value={qr} label="QR code to join the group session" className="link-qr" />
            ) : (
              <span className="link-qr-placeholder">
                <span className="spinner" aria-hidden />
              </span>
            )}
          </div>
          {qrError ? (
            <p className="message message-error" role="alert">
              <Icon name="alert" /> {qrError}
            </p>
          ) : null}
        </section>
      </div>

      <aside className="pair-aside">
        <section className="card howto lobby-members" aria-labelledby="lobby-members-title">
          <h2 id="lobby-members-title" className="card-heading howto-heading">
            {lobbyHeadline(view)}
            <Icon name="user" className="howto-heading-icon" />
          </h2>
          <p className="lobby-counts" aria-live="polite">
            {view.linked} of {view.expected} connected{view.remaining > 0 ? ` · ${view.remaining} remaining` : ''}
            {view.absent > 0 ? ` · ${view.absent} not attending` : ''}
          </p>
          <ul className="lobby-slots">
            {(state?.slots ?? []).map((member) => (
              <li key={member.slot} className={`lobby-slot lobby-slot-${member.status}`}>
                <span className="lobby-slot-badge" aria-hidden>
                  {member.slot}
                </span>
                <span className="lobby-slot-name">{member.label}</span>
                <span className="lobby-slot-status">
                  <Icon name={member.status === 'linked' ? 'checkCircle' : member.status === 'absent' ? 'xCircle' : 'replay'} />
                  {memberStatusText(member.status)}
                </span>
              </li>
            ))}
          </ul>
          {view.full ? (
            <p className="lobby-full" role="status">
              {EVERYONE_CONNECTED_TEXT}
            </p>
          ) : null}
          {stateError ? (
            <p className="message message-error" role="alert">
              {stateError}
            </p>
          ) : null}
          {startError ? (
            <p className="message message-error" role="alert">
              {startError}
            </p>
          ) : null}
        </section>
        <button className="btn btn-primary btn-lg" onClick={() => void start()} disabled={!view.canStart || starting}>
          {starting ? 'Starting…' : 'Continue'} <Icon name="arrowRight" />
        </button>
      </aside>

      <button className="btn btn-outline pair-back" onClick={() => void cancel()}>
        <Icon name="arrowLeft" /> Back
      </button>
    </main>
  );
}
