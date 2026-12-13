// Staff-only actions on the MIRA 2.0 screens (supervised identification, face
// capture, skipping one patient, "Mark arrived") go through the existing admin
// PIN, checked by the robot's network agent. The admin session is locked again
// straight after the action; the PIN never leaves PinPrompt.

import { createPortal } from 'react-dom';
import { useEffect, useState } from 'react';

import { loadNetworkAgent } from '../network/agent';
import type { NetworkAgent } from '../network/types';
import { PinPrompt } from './PinPrompt';

interface Props {
  purpose: string; // "Enter the admin PIN to open <purpose>."
  onConfirmed: () => void;
  onCancel: () => void;
}

export function StaffPin({ purpose, onConfirmed, onCancel }: Props) {
  const [agent, setAgent] = useState<NetworkAgent | null>(null);
  useEffect(() => {
    let active = true;
    void loadNetworkAgent().then((a) => active && setAgent(a));
    return () => {
      active = false;
    };
  }, []);
  return createPortal(
    <PinPrompt
      agent={agent}
      purpose={purpose}
      onUnlocked={(session) => {
        if (agent) void agent.lock(session).catch(() => undefined);
        onConfirmed();
      }}
      onCancel={onCancel}
      devBypass={import.meta.env.DEV ? { label: 'Development: continue without PIN', onUse: onConfirmed } : undefined}
    />,
    document.body,
  );
}
