// Hidden admin menu: a faint gear that must be PRESSED AND HELD for ~1.5 s
// (avoids accidental taps by patients). Privileged actions — Wi-Fi Settings,
// unlinking the robot's patient and signing out the kiosk — require the admin
// PIN, checked by the local network agent on the robot. The admin session is
// kept in memory only and ends when the admin screen closes. Before sign-in the
// menu offers only Wi-Fi Settings (see adminItems).

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import type { AdminItem } from '../admin/visibility';
import type { PoseClient } from '../mira2/poseClient';
import { loadNetworkAgent } from '../network/agent';
import type { AdminSession, NetworkAgent } from '../network/types';
import { ConfirmDialog } from './ConfirmDialog';
import { ExperimentalPanel } from './ExperimentalPanel';
import { Icon } from './Icon';
import { PinPrompt } from './PinPrompt';
import { ReplayPanel } from './ReplayPanel';
import { WifiSettings } from './WifiSettings';

const HOLD_MS = 1500;

type View =
  | 'closed'
  | 'menu'
  | 'pin-wifi'
  | 'pin-signout'
  | 'wifi'
  | 'confirm-unlink'
  | 'pin-unlink'
  | 'unlinking'
  | 'unlink-failed'
  | 'pin-replay'
  | 'replay'
  | 'pin-experimental'
  | 'experimental';

type UnlinkResult = { ok: true } | { ok: false; message: string };

interface Props {
  items: readonly AdminItem[];
  deviceName: string | null;
  onSignOut: () => void;
  onUnlink?: () => Promise<UnlinkResult>;
  // Set by the app (e.g. the connection-problem screen) to open Wi-Fi
  // Settings directly; still PIN-protected.
  request?: 'wifi' | null;
  onRequestHandled?: () => void;
  // TESTING: the pose service, for "Testing: replay" (signed-in MIRA 2.0 kiosks only).
  replayPose?: PoseClient | null;
}

export function AdminMenu({ items, deviceName, onSignOut, onUnlink, request = null, onRequestHandled, replayPose = null }: Props) {
  const canSignOut = items.includes('signout');
  const canReplay = canSignOut && replayPose !== null;
  const canUnlink = items.includes('unlink') && onUnlink !== undefined;
  const [view, setView] = useState<View>('closed');
  const [unlinkError, setUnlinkError] = useState<string | null>(null);
  const [agent, setAgent] = useState<NetworkAgent | null>(null);
  const [session, setSession] = useState<AdminSession | null>(null);
  const timer = useRef<number | null>(null);

  const ensureAgent = useCallback(() => {
    void loadNetworkAgent().then(setAgent);
  }, []);

  // External request (protected recovery route).
  useEffect(() => {
    if (request !== 'wifi') return;
    ensureAgent();
    // oxlint-disable-next-line react/set-state-in-effect
    setView('pin-wifi');
    onRequestHandled?.();
  }, [request, ensureAgent, onRequestHandled]);

  const endSession = useCallback(() => {
    if (agent && session) void agent.lock(session).catch(() => undefined);
    setSession(null);
  }, [agent, session]);

  const close = useCallback(() => {
    endSession();
    setView('closed');
  }, [endSession]);

  const startHold = () => {
    timer.current = window.setTimeout(() => {
      ensureAgent();
      setView('menu');
    }, HOLD_MS);
  };
  const cancelHold = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };

  async function runUnlink() {
    if (!onUnlink) return;
    setView('unlinking');
    const result = await onUnlink();
    if (result.ok) {
      setView('closed');
    } else {
      setUnlinkError(result.message);
      setView('unlink-failed');
    }
  }

  return (
    <>
      <button
        className="admin-trigger"
        aria-label="Kiosk administration (press and hold)"
        onPointerDown={startHold}
        onPointerUp={cancelHold}
        onPointerLeave={cancelHold}
        onContextMenu={(event) => event.preventDefault()}
      >
        ⚙
      </button>

      {/* Rendered at the top of the page so no screen content can cover the admin overlays. */}
      {createPortal(
        <>
          {view === 'menu' ? (
            <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="admin-title">
              <div className="card admin-panel">
                <h2 id="admin-title" className="admin-panel-title">
                  <Icon name="shieldCheck" /> Kiosk administration
                </h2>
                <p className="admin-panel-sub">
                  {!canSignOut ? 'Not signed in · Wi-Fi Settings only' : deviceName ? `Signed in as ${deviceName}` : 'Signed in'}
                </p>
                <button className="btn btn-outline admin-item" onClick={() => setView(session && session.expiresAt > Date.now() ? 'wifi' : 'pin-wifi')}>
                  <Icon name="wifi" /> Wi-Fi Settings <Icon name="lock" className="admin-item-lock" />
                </button>
                {canUnlink ? (
                  <button className="btn btn-outline admin-item" onClick={() => setView('confirm-unlink')}>
                    <Icon name="link" /> Unlink patient <Icon name="lock" className="admin-item-lock" />
                  </button>
                ) : null}
                {canReplay ? (
                  <button className="btn btn-outline admin-item" onClick={() => setView('pin-replay')}>
                    <Icon name="eye" /> Testing: replay <Icon name="lock" className="admin-item-lock" />
                  </button>
                ) : null}
                {canReplay ? (
                  <button className="btn btn-outline admin-item" onClick={() => setView('pin-experimental')}>
                    <Icon name="eye" /> Experimental webcam mode <Icon name="lock" className="admin-item-lock" />
                  </button>
                ) : null}
                {canSignOut ? (
                  <button className="btn btn-outline admin-item" onClick={() => setView('pin-signout')}>
                    <Icon name="xCircle" /> Sign out this kiosk <Icon name="lock" className="admin-item-lock" />
                  </button>
                ) : null}
                <button className="btn btn-primary" onClick={close}>
                  Close
                </button>
              </div>
            </div>
          ) : null}

          {view === 'pin-wifi' ? (
            <PinPrompt
              agent={agent}
              purpose="Wi-Fi Settings"
              onCancel={close}
              onUnlocked={(unlocked) => {
                setSession(unlocked);
                setView('wifi');
              }}
            />
          ) : null}

          {view === 'pin-signout' && canSignOut ? (
            <PinPrompt
              agent={agent}
              purpose="sign-out"
              onCancel={close}
              onUnlocked={(unlocked) => {
                if (agent) void agent.lock(unlocked).catch(() => undefined);
                setView('closed');
                onSignOut();
              }}
              devBypass={
                import.meta.env.DEV
                  ? {
                      label: 'Sign out without PIN (development build only)',
                      onUse: () => {
                        setView('closed');
                        onSignOut();
                      },
                    }
                  : undefined
              }
            />
          ) : null}

          {view === 'pin-replay' && canReplay ? (
            <PinPrompt
              agent={agent}
              purpose="Testing: replay"
              onCancel={close}
              onUnlocked={(unlocked) => {
                if (agent) void agent.lock(unlocked).catch(() => undefined);
                setView('replay');
              }}
              devBypass={
                import.meta.env.DEV
                  ? { label: 'Open without PIN (development build only)', onUse: () => setView('replay') }
                  : undefined
              }
            />
          ) : null}

          {view === 'replay' && canReplay && replayPose ? <ReplayPanel pose={replayPose} onClose={close} /> : null}

          {view === 'pin-experimental' && canReplay ? (
            <PinPrompt
              agent={agent}
              purpose="Experimental webcam mode"
              onCancel={close}
              onUnlocked={(unlocked) => {
                if (agent) void agent.lock(unlocked).catch(() => undefined);
                setView('experimental');
              }}
              devBypass={
                import.meta.env.DEV
                  ? { label: 'Open without PIN (development build only)', onUse: () => setView('experimental') }
                  : undefined
              }
            />
          ) : null}

          {view === 'experimental' && canReplay && replayPose ? <ExperimentalPanel pose={replayPose} onClose={close} /> : null}

          {view === 'confirm-unlink' && canUnlink ? (
            <ConfirmDialog
              title="Unlink this MIRA?"
              message="MIRA will no longer be linked to its patient and will show a QR code so it can be linked again. Session history is kept."
              cancelLabel="Cancel"
              confirmLabel="Continue"
              destructive
              onCancel={close}
              onConfirm={() => setView('pin-unlink')}
            />
          ) : null}

          {view === 'pin-unlink' && canUnlink ? (
            <PinPrompt
              agent={agent}
              purpose="Unlink patient"
              onCancel={close}
              onUnlocked={(unlocked) => {
                if (agent) void agent.lock(unlocked).catch(() => undefined);
                void runUnlink();
              }}
              devBypass={
                import.meta.env.DEV
                  ? { label: 'Unlink without PIN (development build only)', onUse: () => void runUnlink() }
                  : undefined
              }
            />
          ) : null}

          {view === 'unlinking' || view === 'unlink-failed' ? (
            <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="unlink-title">
              <div className="card dialog">
                <h2 id="unlink-title" className="dialog-title">
                  {view === 'unlinking' ? 'Unlinking…' : 'MIRA was not unlinked'}
                </h2>
                {view === 'unlinking' ? (
                  <span className="spinner" aria-hidden />
                ) : (
                  <>
                    <p className="dialog-message">{unlinkError}</p>
                    <button className="btn btn-primary btn-lg" onClick={close}>
                      Close
                    </button>
                  </>
                )}
              </div>
            </div>
          ) : null}

          {view === 'wifi' && agent && session ? (
            <WifiSettings
              agent={agent}
              session={session}
              onClose={close}
              onSessionExpired={() => {
                setSession(null);
                setView('pin-wifi');
              }}
            />
          ) : null}
        </>,
        document.body,
      )}
    </>
  );
}
