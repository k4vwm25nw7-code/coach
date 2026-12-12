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
// dispatched: the GitHub run was started right away (only ever true for an accepted request).
export function reply(claim, dispatched = false) {
  return {
    ok: true,
    requested: !!claim?.claimed,
    requested_at: claim?.requested_at ?? null,
    last_sync_at: claim?.last_sync_at ?? null,
    next_allowed_at: nextAllowed(claim?.requested_at, GAP_MIN),
    reason: claim?.claimed ? null : 'throttled',
    dispatched: !!claim?.claimed && dispatched === true,
  };
}

// Who is calling, from Supabase Auth (GET /auth/v1/user with the caller's JWT). fetch is a parameter for the tests.
// {id} for a valid session; {error: 'unauthorized'} when Auth rejects the token (401/403) or there is none;
// {error: 'server_error'} when Auth itself fails (5xx, 429, network, timeout, a body that is not JSON).
export async function authUser({ fetch, url, anon, jwt, timeoutMs = 10000 }) {
  if (!jwt) return { error: 'unauthorized' };
  let r;
  try {
    r = await fetch(`${url}/auth/v1/user`, { headers: { apikey: anon, Authorization: `Bearer ${jwt}` }, signal: AbortSignal.timeout(timeoutMs) });
  } catch { return { error: 'server_error' }; }
  if (r.status === 401 || r.status === 403) return { error: 'unauthorized' };
  if (!r.ok) return { error: 'server_error' };
  let u;
  try { u = await r.json(); } catch { return { error: 'server_error' }; }
  return typeof u?.id === 'string' && u.id ? { id: u.id } : { error: 'unauthorized' };
}
