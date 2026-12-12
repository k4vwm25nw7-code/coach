// Meal photo: the signed-in athlete photographs a meal; Gemini lists the foods; the app saves them into that day's
// daily[].nutrition. POST {action: "analyze" | "save", ...} with "Authorization: Bearer <Supabase access token>".
// Secrets (function secrets): GEMINI_API_KEY, COACH_USER_ID. SUPABASE_URL, SUPABASE_ANON_KEY and
// SUPABASE_SERVICE_ROLE_KEY are provided by Supabase. Logs carry error codes only: never the body, the image or a key.
import { buildMeal, ERRORS, geminiBody, isJpegB64, makeLimiter, MAX_BODY, mergeMeal, parseGemini, validateSave } from './meal.js';
import { bearerKey, validate } from '../coach-api/validate.js';

const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent';
const CORS = {
  'Access-Control-Allow-Origin': '*', // every call needs the user's token
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
// Per isolate, so best effort only.
const analyzeLimit = makeLimiter({ perMin: 10, perDay: 100 });
const saveLimit = makeLimiter({ perMin: 30 });

const send = (obj: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const fail = (error: string, extra: Record<string, unknown> = {}) => {
  console.error(error);
  const [status, message] = (ERRORS as Record<string, [number, string]>)[error];
  return send({ ok: false, error, message, ...extra }, status);
};

// Reads the body, giving up as soon as it is over the limit. Returns null if too large. (As in coach-api.)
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

const env = (k: string) => Deno.env.get(k) || '';

// PostgREST with the service role. Errors carry the status only.
async function rest(path: string, body?: unknown) {
  const key = env('SUPABASE_SERVICE_ROLE_KEY');
  const r = await fetch(`${env('SUPABASE_URL')}/rest/v1/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`rest ${r.status}`);
  return await r.json();
}

async function analyze(body: Record<string, unknown>) {
  const key = env('GEMINI_API_KEY');
  if (!key) return fail('not_configured');
  const b64 = body.image_base64;
  if (!isJpegB64(b64)) return fail('bad_image');
  const lim = analyzeLimit.hit();
  if (!lim.ok) return fail('rate_limited', { retry_after_s: lim.retry_after_s });
  const ac = new AbortController(), to = setTimeout(() => ac.abort(), 45_000);
  let json;
  try {
    const r = await fetch(GEMINI_URL, {
      method: 'POST',
      headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify(geminiBody(b64 as string)),
      signal: ac.signal,
    });
    if (r.status === 429) return fail('ai_busy');
    if (!r.ok) return fail('ai_unavailable');
    try { json = await r.json(); } catch (e) { if (ac.signal.aborted) throw e; return fail('ai_bad_response'); }
  } catch {
    return fail(ac.signal.aborted ? 'ai_timeout' : 'ai_unavailable');
  } finally { clearTimeout(to); }
  const p = parseGemini(json);
  if (p.error) return fail(p.error);
  return send({ ok: true, confidence: p.confidence, items: p.items });
}

async function save(body: Record<string, unknown>, user: string) {
  const lim = saveLimit.hit();
  if (!lim.ok) return fail('rate_limited', { retry_after_s: lim.retry_after_s });
  const errs = validateSave(body, new Date().toISOString().slice(0, 10));
  if (errs.length) return fail('invalid', { details: errs });
  const meal = buildMeal(body), date = body.date as string;
  for (let attempt = 0; attempt < 2; attempt++) {
    const rows = await rest(`daily?user_id=eq.${encodeURIComponent(user)}&date=eq.${date}&select=item`);
    const old = rows[0]?.item ?? null;
    const item = mergeMeal(old, date, meal);
    const bad = validate({ daily: [item] }, 'merge');
    if (bad.length) return fail('invalid', { details: bad });
    const r = await rest('rpc/coach_daily_swap', { p_user: user, p_date: date, p_expect: old, p_item: item });
    if (r?.ok) {
      const n = item.nutrition;
      return send({ ok: true, date, meal, totals: { kcal_in: n.kcal_in, protein_g: n.protein_g, carbs_g: n.carbs_g, fat_g: n.fat_g } });
    }
    if (r?.error !== 'conflict') throw new Error('swap');
  }
  return fail('conflict');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return fail('bad_method');
  try {
    const user = env('COACH_USER_ID');
    if (!env('SUPABASE_URL') || !env('SUPABASE_ANON_KEY') || !env('SUPABASE_SERVICE_ROLE_KEY') || !user) return fail('not_configured');

    // Auth first: before the body is read and before Gemini is called.
    const token = bearerKey(req.headers.get('authorization'));
    if (!token) return fail('unauthorized');
    const u = await fetch(`${env('SUPABASE_URL')}/auth/v1/user`, { headers: { apikey: env('SUPABASE_ANON_KEY'), Authorization: `Bearer ${token}` } });
    if (u.status !== 200) return fail('unauthorized');
    if ((await u.json())?.id !== user) return fail('forbidden');

    const raw = await readBody(req);
    if (raw === null) return fail('too_large');
    let body;
    try { body = JSON.parse(raw); } catch { return fail('bad_json'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return fail('bad_json');

    if (body.action === 'analyze') return await analyze(body);
    if (body.action === 'save') return await save(body, user);
    return fail('bad_action');
  } catch {
    return fail('server_error');
  }
});
