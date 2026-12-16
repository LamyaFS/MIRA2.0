// Which auth events must reset the kiosk to "Starting…" (and so remount the
// running session screen).
//
// supabase-js emits SIGNED_IN not only for a real sign-in but also for the SAME
// user whenever the browser tab becomes visible again (visibility change ->
// session recovery) and when another tab of the same site signs in. Treating
// those as a new sign-in reset a running session to its plan screen in the
// middle of an exercise or rest (seen once, 2026-12-14). Only a different user
// (or a first sign-in) is a real change.
export function isNewSignIn(event: string, previousUserId: string | null, nextUserId: string | null): boolean {
  return event === 'SIGNED_IN' && nextUserId !== null && nextUserId !== previousUserId;
}
