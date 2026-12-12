// Pure helpers for the garmin-sync function: who may sync, and how often.
// No Deno APIs here, so node can test this file (node --test tests/).

export const GAP_MIN = 15; // at most one sync per 15 minutes

// Only the one Coach user may start a sync.
export function isCoachUser(sub, coachId) {
  return typeof sub === 'string' && typeof coachId === 'string' && sub !== '' && sub.toLowerCase() === coachId.toLowerCase();
}

// When the next sync may start (ISO), or null if there was no sync yet.
export function nextAllowed(lastDispatch, gapMin) {
  if (!lastDispatch) return null;
  const t = Date.parse(lastDispatch);
  return isNaN(t) ? null : new Date(t + gapMin * 60000).toISOString();
}

// Is a sync allowed at `now` (a Date), given the row {last_dispatch_at}? A call 15 min or more after the last one is.
export function decide(now, row, gapMin) {
  const next = nextAllowed(row?.last_dispatch_at, gapMin);
  if (next && now.getTime() < Date.parse(next)) return { allowed: false, next_allowed_at: next, reason: 'throttled' };
  return { allowed: true, next_allowed_at: new Date(now.getTime() + gapMin * 60000).toISOString(), reason: null };
}

// The answer for the app, from the result of garmin_sync_claim: {claimed, last_dispatch_at, last_sync_at}.
export function reply(claim, now) {
  const base = { ok: true, last_sync_at: claim?.last_sync_at ?? null };
  if (claim?.claimed) return { ...base, dispatched: true, next_allowed_at: nextAllowed(claim.last_dispatch_at, GAP_MIN), reason: null };
  return { ...base, dispatched: false, next_allowed_at: decide(now, claim, GAP_MIN).next_allowed_at, reason: 'throttled' };
}
