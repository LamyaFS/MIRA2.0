// Minimum presentation time for the branded opening screen.
//
// The app leaves the opening screen only when BOTH are true:
//   A. MIN_SPLASH_MS has elapsed since BrandedSplash mounted (this gate), and
//   B. auth/routing has resolved (AuthProvider's destination is not 'loading').
// The root layout combines the two (app/_layout.tsx). Auth keeps resolving in
// the background meanwhile; nothing here blocks or busy-waits.
//
// The gate opens once per app launch and never closes again, so later
// 'loading' states (e.g. after signing in) pass straight through.

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

export const MIN_SPLASH_MS = 2_000;

interface SplashGateValue {
  minimumElapsed: boolean;
  // Starts the minimum timer; returns a cleanup that cancels it.
  startMinimumTimer: () => () => void;
}

const SplashGateContext = createContext<SplashGateValue | null>(null);

export function SplashGateProvider({ children }: { children: ReactNode }) {
  const [minimumElapsed, setMinimumElapsed] = useState(false);

  const startMinimumTimer = useCallback(() => {
    if (minimumElapsed) return () => undefined;
    const timer = setTimeout(() => setMinimumElapsed(true), MIN_SPLASH_MS);
    return () => clearTimeout(timer);
  }, [minimumElapsed]);

  const value = useMemo(() => ({ minimumElapsed, startMinimumTimer }), [minimumElapsed, startMinimumTimer]);

  return <SplashGateContext.Provider value={value}>{children}</SplashGateContext.Provider>;
}

export function useSplashGate(): SplashGateValue {
  const value = useContext(SplashGateContext);
  if (!value) throw new Error('useSplashGate must be used inside SplashGateProvider');
  return value;
}
