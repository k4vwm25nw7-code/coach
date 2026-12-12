// Garmin sync: the app records a sync request; this function then starts the GitHub Actions run right away
// (workflow_dispatch). The run's 10-minute schedule is the fallback when the dispatch fails.
// Garmin tokens live in public.garmin_tokens (service_role only).
// POST { action: "sync" } with the signed-in user's Supabase JWT (supabase-js functions.invoke sends it).
//   Records a request at most once per 15 min; an accepted request dispatches the workflow.
//   Answers {ok, requested, requested_at, last_sync_at, next_allowed_at, reason, dispatched}.
// With "Authorization: Bearer <COACH_WRITE_KEY or SYNC_WRITE_KEY>" (the workflow):
//   { action: "pending", force? }   -> {ok, pending}  (is there a request newer than the last finished run? marks the run started)
//   { action: "done", result }      -> {ok}           (how the run ended)
//   { action: "tokens_get" }        -> {ok, tokens}   (the token JSON string, or null)
//   { action: "tokens_put", tokens } -> {ok}          (tokens: the token JSON string)
// Secrets (function secrets): COACH_USER_ID, COACH_WRITE_KEY and/or SYNC_WRITE_KEY, GH_DISPATCH_TOKEN (fine-grained,
// this repo only, Actions: write) and GH_REPO (owner/repo). Without the GH ones, requests wait for the schedule.
// SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase. They never leave this function.
// Logs hold fixed messages and status codes only: never tokens, keys, bodies or error messages.
import { bearerKey, keyOk } from '../coach-api/validate.js';
import { GAP_MIN, authUser, isCoachUser, reply } from './throttle.js';
import { dispatchSync, shouldDispatch } from './dispatch.js';

const CORS = {
  'Access-Control-Allow-Origin': '*', // no cookies are involved; every call needs a JWT or the key
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const STATUS: Record<string, number> = {
  unauthorized: 401, forbidden: 403, bad_json: 400, bad_action: 400, bad_method: 405, too_large: 413,
  bad_tokens: 400, server_error: 500,
};
const MAX_BODY = 20000; // the token JSON is a few KB
const KEY_ACTIONS = ['pending', 'done', 'tokens_get', 'tokens_put'];

const send = (obj: { ok: boolean; error?: string }, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const fail = (error: string, details: string[], status = STATUS[error]) => send({ ok: false, error, details } as never, status);

// An error whose message is fixed text (a function name and a status code), so it is safe to log.
class SafeError extends Error {}

async function rpc(fn: string, args: Record<string, unknown>) {
  const url = Deno.env.get('SUPABASE_URL'), key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  let r: Response;
  try {
    r = await fetch(`${url}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: { apikey: key!, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
  } catch { throw new SafeError(`${fn}: network error`); }
  if (!r.ok) {
    try { await r.body?.cancel(); } catch { /* never read: it could echo the arguments (tokens) */ }
    throw new SafeError(`${fn}: HTTP ${r.status}`);
  }
  let txt: string;
  try { txt = await r.text(); } catch { throw new SafeError(`${fn}: body read failed`); }
  if (!txt) return null; // void functions
  try { return JSON.parse(txt); } catch { throw new SafeError(`${fn}: bad JSON`); } // the parse error quotes the body
}

Deno.serve(async (req) => {
  // One error boundary for everything, the body read included.
  try {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (req.method !== 'POST') return fail('bad_method', ['Use POST.']);
    if (Number(req.headers.get('content-length')) > MAX_BODY) return fail('too_large', [`Body is over the limit of ${MAX_BODY} bytes.`]);

    let raw: string;
    try { raw = await req.text(); } catch { return fail('bad_json', ['Could not read the body.']); }
    if (raw.length > MAX_BODY) return fail('too_large', [`Body is over the limit of ${MAX_BODY} bytes.`]);
    let body;
    try { body = JSON.parse(raw || '{}'); } catch { return fail('bad_json', ['Body is not valid JSON.']); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return fail('bad_json', ['Body must be a JSON object.']);
    if (body.action !== 'sync' && !KEY_ACTIONS.includes(body.action)) return fail('bad_action', ['action must be "sync", "pending", "done", "tokens_get" or "tokens_put".']);

    const coach = Deno.env.get('COACH_USER_ID');
    if (!coach) throw new SafeError('COACH_USER_ID is not set');
    const auth = bearerKey(req.headers.get('authorization'));

    if (KEY_ACTIONS.includes(body.action)) {
      if (!keyOk(auth, [Deno.env.get('COACH_WRITE_KEY'), Deno.env.get('SYNC_WRITE_KEY')])) return fail('unauthorized', ['Wrong or missing key.']);
      if (body.action === 'pending') {
        const r = await rpc('garmin_sync_start', { p_user: coach, p_force: body.force === true });
        return send({ ok: true, pending: !!r?.pending } as never);
      }
      if (body.action === 'done') {
        const result = typeof body.result === 'string' && body.result ? body.result.slice(0, 100) : 'error';
        await rpc('garmin_sync_done', { p_user: coach, p_result: result });
        return send({ ok: true });
      }
      if (body.action === 'tokens_get') {
        const tokens = await rpc('garmin_tokens_get', { p_user: coach });
        return send({ ok: true, tokens: typeof tokens === 'string' ? tokens : null } as never);
      }
      // tokens_put: a JSON object as a string. Never logged.
      let parsed;
      try { parsed = typeof body.tokens === 'string' ? JSON.parse(body.tokens) : null; } catch { parsed = null; }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Object.keys(parsed).length) {
        return fail('bad_tokens', ['tokens must be a JSON object, sent as a string.']);
      }
      await rpc('garmin_tokens_put', { p_user: coach, p_tokens: body.tokens });
      return send({ ok: true });
    }

    // sync: Auth rejecting the JWT is a 401; Auth being down is a server error (502), not "sign in again".
    const who = await authUser({ fetch, url: Deno.env.get('SUPABASE_URL'), anon: Deno.env.get('SUPABASE_ANON_KEY'), jwt: auth });
    if (who.error === 'unauthorized') return fail('unauthorized', ['Sign in first.']);
    if (who.error) {
      console.error('garmin-sync: auth upstream failure');
      return fail('server_error', ['Could not check the sign-in. Try again later.'], 502);
    }
    if (!isCoachUser(who.id, coach)) return fail('forbidden', ['This account cannot request a Garmin sync.']);

    const claim = await rpc('garmin_sync_claim', { p_user: coach, p_gap_min: GAP_MIN });
    // The request is recorded. Start the run now; if that fails, the schedule picks the request up within 10 min.
    const dispatched = shouldDispatch(claim)
      ? await dispatchSync({ fetch, token: Deno.env.get('GH_DISPATCH_TOKEN'), repo: Deno.env.get('GH_REPO') })
      : false;
    return send(reply(claim, dispatched) as never);
  } catch (e) {
    // Any RPC or network failure ends here: a clean 500. Only fixed messages reach the logs.
    console.error(e instanceof SafeError ? `garmin-sync: ${e.message}` : 'garmin-sync: unexpected error');
    return fail('server_error', ['Unexpected failure. Try again later.']);
  }
});
