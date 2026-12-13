// Top bar on every kiosk screen: MIRA mark and name, live clock, and a status
// pill derived from the app's real state (never a decorative "ready" claim).

import { useEffect, useState, type ReactNode } from 'react';

import mark from '../assets/branding/mira-mark.png';
import { formatClockTime, formatLongDate } from '../lib/format';

export type HeaderTone = 'ready' | 'connected' | 'busy' | 'offline' | 'setup';

interface Props {
  status: { tone: HeaderTone; label: string };
  children?: ReactNode; // admin trigger
  version?: string; // "2.0" when MIRA 2.0 features are on
}

function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    // Tick on each minute boundary so the clock never lags by most of a minute.
    let timer: number;
    const schedule = () => {
      timer = window.setTimeout(() => {
        setNow(new Date());
        schedule();
      }, 60_000 - (Date.now() % 60_000) + 50);
    };
    schedule();
    return () => window.clearTimeout(timer);
  }, []);
  return now;
}

export function KioskHeader({ status, children, version }: Props) {
  const now = useNow();
  return (
    <header className="topbar">
      <div className="brand">
        <img className="brand-mark" src={mark} alt="" />
        <div className="brand-text">
          <span className="brand-name">
            MIRA{version ? <span className="brand-version"> {version}</span> : null}
          </span>
          <span className="brand-tagline">Mobile Interactive Rehabilitation Assessment</span>
        </div>
      </div>
      <div className="topbar-end">
        <div className="clock">
          <time className="clock-time" dateTime={now.toISOString()}>
            {formatClockTime(now)}
          </time>
          <span className="clock-date">{formatLongDate(now)}</span>
        </div>
        <div className={`status-pill status-${status.tone}`} role="status">
          <span className="status-dot" aria-hidden />
          {status.label}
        </div>
        {children}
      </div>
    </header>
  );
}
