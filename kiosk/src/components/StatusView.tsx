import type { ReactNode } from 'react';

interface Props {
  title: string;
  message?: string;
  tone?: 'info' | 'error';
  busy?: boolean;
  children?: ReactNode;
}

// Loading / error / unavailable states.
export function StatusView({ title, message, tone = 'info', busy = false, children }: Props) {
  return (
    <main className="screen" aria-live="polite">
      <div className="card status-card">
        {busy ? <div className="spinner" role="progressbar" aria-label="Loading" /> : null}
        <h1 className="title">{title}</h1>
        {message ? <p className={`message ${tone === 'error' ? 'message-error' : 'message-info'}`}>{message}</p> : null}
        {children}
      </div>
    </main>
  );
}
