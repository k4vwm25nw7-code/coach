// Pure helpers for the garmin-sync function: who may sync, and how often.
// No Deno APIs here, so node can test this file (node --test tests/).

export const GAP_MIN = 15; // at most one sync request per 15 minutes

// Only the one Coach user may request a sync.
export function isCoachUser(sub, coachId) {
  return typeof sub === 'string' && typeof coachId === 'string' && sub !== '' && sub.toLowerCase() === coachId.toLowerCase();
}

// When the next request may be recorded (ISO): the stored request time + gapMin. Null if there was no request yet.
export function nextAllowed(lastRequest, gapMin) {
  if (!lastRequest) return null;
  const t = Date.parse(lastRequest);
  return isNaN(t) ? null : new Date(t + gapMin * 60000).toISOString();
}

// Is a request allowed at `now` (a Date), given the row {requested_at}? One 15 min or more after the last one is.
// The same rule as garmin_sync_claim in SQL (which is the one that counts). When allowed, `now` becomes the stored time.
export function decide(now, row, gapMin) {
  const next = nextAllowed(row?.requested_at, gapMin);
  if (next && now.getTime() < Date.parse(next)) return { allowed: false, next_allowed_at: next, reason: 'throttled' };
  return { allowed: true, next_allowed_at: nextAllowed(now.toISOString(), gapMin), reason: null };
}

// The answer for the app, from the result of garmin_sync_claim: {claimed, requested_at, last_sync_at}.
// next_allowed_at always comes from the stored requested_at, never from this server's clock.
export function reply(claim) {
  return {
    ok: true,
    requested: !!claim?.claimed,
    requested_at: claim?.requested_at ?? null,
    last_sync_at: claim?.last_sync_at ?? null,
    next_allowed_at: nextAllowed(claim?.requested_at, GAP_MIN),
    reason: claim?.claimed ? null : 'throttled',
  };
}
