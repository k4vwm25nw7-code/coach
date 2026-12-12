// Garmin sync: the app records a sync request; a GitHub Actions run (every 10 min) picks it up and pulls the last 3 days.
// No GitHub token: this function never calls GitHub. Garmin tokens live in public.garmin_tokens (service_role only).
// POST { action: "sync" } with the signed-in user's Supabase JWT (supabase-js functions.invoke sends it).
//   Records a request at most once per 15 min. Answers {ok, requested, requested_at, last_sync_at, next_allowed_at, reason}.
// With "Authorization: Bearer <COACH_WRITE_KEY or SYNC_WRITE_KEY>" (the workflow):
//   { action: "pending", force? }   -> {ok, pending}  (is there a request newer than the last finished run? marks the run started)
//   { action: "done", result }      -> {ok}           (how the run ended)
//   { action: "tokens_get" }        -> {ok, tokens}   (the token JSON string, or null)
//   { action: "tokens_put", tokens } -> {ok}          (tokens: the token JSON string)
// Secrets (function secrets): COACH_USER_ID, COACH_WRITE_KEY and/or SYNC_WRITE_KEY.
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
  bad_tokens: 400, server_error: 500,
};
const MAX_BODY = 20000; // the token JSON is a few KB
const KEY_ACTIONS = ['pending', 'done', 'tokens_get', 'tokens_put'];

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
  if (!r.ok) throw new Error(`${fn}: HTTP ${r.status}`); // no body: it could echo the arguments (tokens)
  const txt = await r.text(); // empty for void functions
  return txt ? JSON.parse(txt) : null;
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
  if (body.action !== 'sync' && !KEY_ACTIONS.includes(body.action)) return fail('bad_action', ['action must be "sync", "pending", "done", "tokens_get" or "tokens_put".']);

  try {
    const coach = Deno.env.get('COACH_USER_ID');
    if (!coach) throw new Error('COACH_USER_ID is not set.');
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

    const sub = await userId(auth);
    if (!sub) return fail('unauthorized', ['Sign in first.']);
    if (!isCoachUser(sub, coach)) return fail('forbidden', ['This account cannot request a Garmin sync.']);

    const claim = await rpc('garmin_sync_claim', { p_user: coach, p_gap_min: GAP_MIN });
    return send(reply(claim) as never);
  } catch (e) {
    // Any RPC or network failure ends here: a clean 500, and only the message (function name, status) in the logs.
    console.error(e instanceof Error ? e.message : 'unknown error');
    return fail('server_error', ['Unexpected failure. Try again later.']);
  }
});
