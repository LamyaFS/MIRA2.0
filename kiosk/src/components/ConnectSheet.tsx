// Confirm a Wi-Fi connection, asking for the password when the network needs
// one. The password exists only in this component's state: it is passed once
// to onConnect, never stored, logged or shown unless the admin taps Show, and
// it is discarded when the sheet closes.

import { useEffect, useState, type ChangeEvent } from 'react';

import { INITIAL_KEYBOARD, MAX_INPUT, pressKey, type KeyAction } from '../network/keyboard';
import { needsPassword, SECURITY_LABELS, wifiPasswordProblem, WPA_MAX, WPA_MIN, type WifiNetwork } from '../network/types';
import { Icon } from './Icon';
import { OnScreenKeyboard } from './OnScreenKeyboard';

interface Props {
  network: WifiNetwork;
  currentSsid: string | null;
  onCancel: () => void;
  onConnect: (password: string | null) => void;
}

export function ConnectSheet({ network, currentSsid, onCancel, onConnect }: Props) {
  const passwordNeeded = needsPassword(network);
  const [password, setPassword] = useState('');
  const [keyboard, setKeyboard] = useState(INITIAL_KEYBOARD);
  const [visible, setVisible] = useState(false);
  const problem = passwordNeeded ? wifiPasswordProblem(password) : null;
  const canConnect = !passwordNeeded || problem === null;

  useEffect(() => () => setPassword(''), []); // discard on close

  const onKey = (action: KeyAction) => {
    const next = pressKey(password, keyboard, action);
    setPassword(next.value);
    setKeyboard(next.state);
  };
  // A physical keyboard also works: keep printable ASCII only.
  const onType = (event: ChangeEvent<HTMLInputElement>) => setPassword(event.target.value.replace(/[^\x20-\x7e]/g, '').slice(0, MAX_INPUT));
  const connect = () => {
    if (!canConnect) return;
    const value = passwordNeeded ? password : null;
    setPassword('');
    onConnect(value);
  };

  return (
    <div className="overlay sheet-overlay" role="dialog" aria-modal="true" aria-labelledby="connect-title">
      <div className="card connect-sheet">
        <div className="connect-head">
          <span className="icon-circle">
            <Icon name="wifi" />
          </span>
          <div className="connect-head-text">
            <h2 id="connect-title" className="connect-title">
              {network.ssid}
            </h2>
            <span className="connect-security">
              <Icon name={network.security === 'open' ? 'unlock' : 'lock'} /> {SECURITY_LABELS[network.security]}
              {network.saved ? ' · Saved on this robot' : ''}
            </span>
          </div>
        </div>

        <p className="connect-note">
          {currentSsid
            ? `MIRA will leave “${currentSsid}” while it connects. If the connection fails, it returns to “${currentSsid}”.`
            : 'MIRA is not connected to Wi-Fi at the moment.'}
          {network.security === 'open' ? ' This network is not secured.' : ''}
        </p>

        {passwordNeeded ? (
          <>
            <label className="field connect-field">
              Wi-Fi password
              <span className="password-row">
                <input
                  type={visible ? 'text' : 'password'}
                  value={password}
                  onChange={onType}
                  inputMode="none"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={MAX_INPUT}
                  aria-describedby="password-hint"
                />
                <button type="button" className="btn btn-outline password-toggle" onClick={() => setVisible((v) => !v)} aria-pressed={visible}>
                  <Icon name={visible ? 'eyeOff' : 'eye'} /> {visible ? 'Hide' : 'Show'}
                </button>
              </span>
            </label>
            <p id="password-hint" className={`password-hint ${password && problem ? 'password-hint-problem' : ''}`} aria-live="polite">
              {password.length} characters · {password && problem ? problem : `${WPA_MIN}–${WPA_MAX} characters`}
            </p>
            <OnScreenKeyboard state={keyboard} onKey={onKey} enterLabel="Connect" enterDisabled={!canConnect} onEnter={connect} />
          </>
        ) : null}

        <div className="connect-actions">
          <button className="btn btn-outline btn-lg" onClick={onCancel}>
            Cancel
          </button>
          {/* With a password, Connect is the keyboard's own key. */}
          {passwordNeeded ? null : (
            <button className="btn btn-primary btn-lg" onClick={connect} disabled={!canConnect}>
              <Icon name="wifi" /> Connect
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
