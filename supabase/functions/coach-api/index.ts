// Coach API: the one endpoint the AI coach reads and writes through. See BOT_API.md.
// POST { action: "ping" | "read" | "write" | "delete", ... } with "Authorization: Bearer <key>".
// Secrets (function secrets): COACH_WRITE_KEY and/or SYNC_WRITE_KEY, COACH_USER_ID.
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase. They never leave this function.
import { bearerKey, keyOk, MAX_BODY, validate, validateDelete } from './validate.js';

const CORS = {
  'Access-Control-Allow-Origin': '*', // no cookies are involved; every call needs the key
  'Access-Control-Allow-Headers': 'authorization, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const STATUS: Record<string, number> = {
  unauthorized: 401, invalid: 400, bad_json: 400, bad_action: 400, bad_mode: 400,
  bad_method: 405, too_large: 413, server_error: 500,
};

const send = (obj: { ok: boolean; error?: string }, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const fail = (error: string, details: string[]) => send({ ok: false, error, details } as never, STATUS[error]);

// Reads the body, giving up as soon as it is over the limit. Returns null if too large.
async function readBody(req: Request): Promise<string | null> {
  if (Number(req.headers.get('content-length')) > MAX_BODY) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const c of req.body ?? []) {
    size += c.length;
    if (size > MAX_BODY) return null;
    chunks.push(c);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.length; }
  return new TextDecoder().decode(all);
}

async function rpc(fn: string, args: Record<string, unknown>) {
  const url = Deno.env.get('SUPABASE_URL'), key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const r = await fetch(`${url}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: key!, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  if (!r.ok) throw new Error(`${fn}: HTTP ${r.status} ${await r.text()}`);
  return await r.json();
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return fail('bad_method', ['Use POST.']);

  const raw = await readBody(req);
  if (raw === null) return fail('too_large', [`Body is over the limit of ${MAX_BODY} bytes.`]);
  let body;
  try { body = JSON.parse(raw || '{}'); } catch (e) { return fail('bad_json', [String(e)]); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail('bad_json', ['Body must be a JSON object.']);

  if (body.action === 'ping') return send({ ok: true, service: 'coach', time: new Date().toISOString() } as never);
  if (!['read', 'write', 'delete'].includes(body.action)) return fail('bad_action', ['action must be "read", "write", "delete" or "ping".']);

  const keys = [Deno.env.get('COACH_WRITE_KEY'), Deno.env.get('SYNC_WRITE_KEY')];
  if (!keyOk(bearerKey(req.headers.get('authorization')) || body.key, keys)) return fail('unauthorized', ['Wrong or missing key.']);

  try {
    const user = Deno.env.get('COACH_USER_ID');
    if (!user) throw new Error('COACH_USER_ID is not set.');

    if (body.action === 'read') {
      const r = await rpc('coach_read', { p_user: user });
      return r.data ? send({ ok: true, data: r.data, updates: r.updates } as never)
                    : send({ ok: true, empty: true, data: null, updates: [] } as never);
    }

    if (body.action === 'delete') {
      const errs = validateDelete(body);
      if (errs.length) return fail('invalid', errs.slice(0, 40));
      return send(await rpc('coach_delete', { p_user: user, p_daily: body.daily ?? [], p_sessions: body.sessions ?? [] }));
    }

    const mode = body.mode || 'full';
    if (mode !== 'full' && mode !== 'merge') return fail('bad_mode', ['mode must be "full" or "merge".']);
    const errs = validate(body.data, mode);
    if (errs.length) return fail('invalid', errs.slice(0, 40));
    return send(await rpc('coach_write', { p_user: user, p_mode: mode, p_data: body.data }));
  } catch (e) {
    console.error(e); // the details stay in the function logs
    return fail('server_error', ['Unexpected failure. Retry once, then tell the athlete.']);
  }
});
