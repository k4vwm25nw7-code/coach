// Garmin sync: the app asks for a sync when it opens; a GitHub Actions workflow pulls the last 3 days from Garmin.
// POST { action: "sync" } with the signed-in user's Supabase JWT (supabase-js functions.invoke sends it).
// POST { action: "done", result } with "Authorization: Bearer <COACH_WRITE_KEY or SYNC_WRITE_KEY>" (the workflow, at the end of each run).
// Secrets (function secrets): COACH_USER_ID, GH_DISPATCH_TOKEN, GH_REPO ("owner/repo"), COACH_WRITE_KEY and/or SYNC_WRITE_KEY.
// SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase. They never leave this function.
import { bearerKey, keyOk } from '../coach-api/validate.js';
import { GAP_MIN, isCoachUser, reply } from './throttle.js';

const CORS = {
  'Access-Control-Allow-Origin': '*', // no cookies are involved; every call needs a JWT or the key
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const STATUS: Record<string, number> = {
  unauthorized: 401, forbidden: 403, bad_json: 400, bad_action: 400, bad_method: 405, too_large: 413,
  dispatch_failed: 502, server_error: 500,
};
const MAX_BODY = 10000;

const send = (obj: { ok: boolean; error?: string }, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const fail = (error: string, details: string[]) => send({ ok: false, error, details } as never, STATUS[error]);

async function rpc(fn: string, args: Record<string, unknown>) {
  const url = Deno.env.get('SUPABASE_URL'), key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const r = await fetch(`${url}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: key!, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  if (!r.ok) throw new Error(`${fn}: HTTP ${r.status} ${await r.text()}`);
  return r.status === 204 ? null : await r.json();
}

// The user id behind a Supabase session JWT, or '' when the token is wrong, expired or missing.
async function userId(jwt: string) {
  if (!jwt) return '';
  const r = await fetch(`${Deno.env.get('SUPABASE_URL')}/auth/v1/user`, {
    headers: { apikey: Deno.env.get('SUPABASE_ANON_KEY')!, Authorization: `Bearer ${jwt}` },
  });
  if (!r.ok) return '';
  const u = await r.json();
  return typeof u?.id === 'string' ? u.id : '';
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return fail('bad_method', ['Use POST.']);
  if (Number(req.headers.get('content-length')) > MAX_BODY) return fail('too_large', [`Body is over the limit of ${MAX_BODY} bytes.`]);

  const raw = await req.text();
  if (raw.length > MAX_BODY) return fail('too_large', [`Body is over the limit of ${MAX_BODY} bytes.`]);
  let body;
  try { body = JSON.parse(raw || '{}'); } catch (e) { return fail('bad_json', [String(e)]); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail('bad_json', ['Body must be a JSON object.']);
  if (!['sync', 'done'].includes(body.action)) return fail('bad_action', ['action must be "sync" or "done".']);

  try {
    const coach = Deno.env.get('COACH_USER_ID');
    if (!coach) throw new Error('COACH_USER_ID is not set.');
    const auth = bearerKey(req.headers.get('authorization'));

    if (body.action === 'done') {
      if (!keyOk(auth, [Deno.env.get('COACH_WRITE_KEY'), Deno.env.get('SYNC_WRITE_KEY')])) return fail('unauthorized', ['Wrong or missing key.']);
      const result = typeof body.result === 'string' && body.result ? body.result.slice(0, 100) : 'error';
      await rpc('garmin_sync_done', { p_user: coach, p_result: result });
      return send({ ok: true });
    }

    const sub = await userId(auth);
    if (!sub) return fail('unauthorized', ['Sign in first.']);
    if (!isCoachUser(sub, coach)) return fail('forbidden', ['This account cannot start a Garmin sync.']);

    const claim = await rpc('garmin_sync_claim', { p_user: coach, p_gap_min: GAP_MIN });
    if (claim.claimed) {
      const r = await fetch(`https://api.github.com/repos/${Deno.env.get('GH_REPO')}/actions/workflows/garmin-sync.yml/dispatches`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${Deno.env.get('GH_DISPATCH_TOKEN')}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'coach-garmin-sync',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ref: 'main' }),
      });
      if (!r.ok) {
        console.error(`dispatch: HTTP ${r.status}`); // the details stay in the function logs
        await rpc('garmin_sync_done', { p_user: coach, p_result: `dispatch_error ${r.status}` });
        return send({ ...reply(claim, new Date()), ok: false, dispatched: false, error: 'dispatch_failed', reason: 'dispatch_error' } as never, STATUS.dispatch_failed);
      }
    }
    return send(reply(claim, new Date()) as never);
  } catch (e) {
    console.error(e);
    return fail('server_error', ['Unexpected failure. Try again later.']);
  }
});
