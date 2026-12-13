// Calls a trusted MIRA Edge Function with the current user's session token
// (supabase.functions.invoke attaches it). The backend authenticates and
// authorizes the caller independently. Responses are validated; failures are
// mapped to safe messages. Nothing is logged, except a development-only note
// naming the function when a successful response fails to parse.

import { FunctionsFetchError, FunctionsHttpError } from '@supabase/supabase-js';

import { isRecord } from '@/lib/parse';
import { supabase } from '@/lib/supabase';
import type { ActionResult } from '@/types/actions';

const NETWORK_MESSAGE = 'You appear to be offline. Check your connection and try again.';
const GENERIC_MESSAGE = 'Something went wrong. Please try again.';
const UNEXPECTED_RESPONSE_MESSAGE =
  'MIRA received an unexpected response. Please try again. If this keeps happening, update the app.';

export async function invokeEdgeFunction<T>(
  name: string,
  body: Record<string, unknown>,
  parse: (data: unknown) => T,
): Promise<ActionResult<T>> {
  try {
    const { data, error } = await supabase.functions.invoke(name, { body });

    if (error) {
      if (error instanceof FunctionsHttpError) {
        try {
          const payload: unknown = await error.context.json();
          if (isRecord(payload) && typeof payload.error === 'string' && payload.error) {
            // Edge Functions return deliberately safe, user-facing messages.
            return {
              ok: false,
              message: payload.error,
              code: typeof payload.code === 'string' ? payload.code : null,
            };
          }
        } catch {
          // Fall through to the generic message.
        }
        return { ok: false, message: GENERIC_MESSAGE, code: null };
      }
      if (error instanceof FunctionsFetchError) return { ok: false, message: NETWORK_MESSAGE, code: null };
      return { ok: false, message: GENERIC_MESSAGE, code: null };
    }

    // The function succeeded but its response did not match what this app
    // expects (e.g. an app/backend version mismatch or a client parsing bug).
    // Reported separately from real failures; never logs the body, which may
    // contain one-time codes.
    let parsed: T;
    try {
      parsed = parse(data);
    } catch {
      if (__DEV__) console.warn(`[MIRA] ${name}: response parse failed`);
      return { ok: false, message: UNEXPECTED_RESPONSE_MESSAGE, code: 'unexpected_response' };
    }
    return { ok: true, data: parsed };
  } catch {
    return { ok: false, message: GENERIC_MESSAGE, code: null };
  }
}
