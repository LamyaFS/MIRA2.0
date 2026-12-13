// Shared HTTP helpers for MIRA Edge Functions.
// Responses never include secrets, stack traces or internal database errors.

export const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
      // Responses may carry one-time credentials; never cache them.
      "Cache-Control": "no-store",
    },
  });
}

export function errorResponse(status: number, message: string, correlationId: string): Response {
  return jsonResponse(status, { error: message, correlation_id: correlationId });
}

export class RequestError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

// Parses a JSON object body and rejects any key outside the allow-list, so a
// client can never smuggle privileged fields (role, therapist_id, ...).
export async function readJsonBody(
  req: Request,
  allowedKeys: readonly string[],
): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new RequestError(400, "Request body must be valid JSON.");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new RequestError(400, "Request body must be a JSON object.");
  }
  const unexpected = Object.keys(body).filter((key) => !allowedKeys.includes(key));
  if (unexpected.length > 0) {
    throw new RequestError(400, "Request contains unsupported fields.");
  }
  return body as Record<string, unknown>;
}

// Structured log line without secrets or personal data. Callers must never
// pass passwords, emails or tokens in `details`.
export function logEvent(
  level: "info" | "error",
  correlationId: string,
  stage: string,
  details: Record<string, unknown> = {},
): void {
  const line = JSON.stringify({ level, correlation_id: correlationId, stage, ...details });
  if (level === "error") console.error(line);
  else console.log(line);
}
