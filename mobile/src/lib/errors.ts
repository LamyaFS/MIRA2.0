// Classifies data-loading failures into safe, user-facing categories.
// Raw error details (which may contain query text) are never shown or logged.

export type AppErrorKind = 'network' | 'auth' | 'unknown';

export class AppError extends Error {
  constructor(public readonly kind: AppErrorKind) {
    super(kind);
  }
}

function readString(value: unknown, key: string): string {
  if (typeof value !== 'object' || value === null) return '';
  const field = (value as Record<string, unknown>)[key];
  return typeof field === 'string' ? field : '';
}

export function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;

  const code = readString(error, 'code');
  const message = readString(error, 'message').toLowerCase();

  // PostgREST JWT errors (expired/invalid session).
  if (code === 'PGRST301' || code === 'PGRST303' || message.includes('jwt')) {
    return new AppError('auth');
  }
  if (message.includes('network') || message.includes('failed to fetch') || message.includes('timeout')) {
    return new AppError('network');
  }
  return new AppError('unknown');
}

export const ERROR_MESSAGES: Record<AppErrorKind, { title: string; message: string }> = {
  network: {
    title: 'You appear to be offline',
    message: 'Check your internet connection and try again.',
  },
  auth: {
    title: 'Your session has expired',
    message: 'Please sign in again to continue.',
  },
  unknown: {
    title: 'Something went wrong',
    message: 'We could not load this information. Please try again.',
  },
};
