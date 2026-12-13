// Pure helpers for the coach-api function: payload validation and key checks.
// No Deno APIs here, so node can test this file (node --test tests/).

export const SPORTS = ['run', 'climb', 'strength', 'mobility'];
export const STATUS = ['planned', 'done', 'skipped', 'moved'];
export const FLAGS = ['green', 'yellow', 'red'];
export const MAX_BODY = 5 * 1024 * 1024;
export const MAX_ITEM = 45000; // characters of JSON in one session or daily item
export const MAX_DELETE = 100; // items per array in one delete request
export const MAX_PLAN = 100;
export const PLAN_REASON_MAX = 500;
export const PLAN_REASON_MIN = 3;
export const ADHERENCE_MAX_DAYS = 120;

const arr = v => Array.isArray(v) ? v : [];
const isNum = v => typeof v === 'number' && isFinite(v);
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
// Quote a supplied value in an error only when it is text: interpolating an object can throw (e.g. {toString: 1}).
const showVal = v => typeof v === 'string' ? `"${v}"` : 'this value';

// YYYY-MM-DD and a real calendar day (2027-02-31 is not).
const isDate = s => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};

// Returns a list of problems; empty means the payload is good. mode is 'full' or 'merge'.
export function validate(d, mode) {
  const E = [], okD = s => s == null || isDate(s), okN = v => v == null || isNum(v);
  const okR = (v, lo, hi) => v == null || (isNum(v) && v >= lo && v <= hi);
  if (!d || typeof d !== 'object' || Array.isArray(d)) return ['data must be the coach_data.json object.'];
  if (mode === 'full') {
    if (typeof d.updated !== 'string' || isNaN(Date.parse(d.updated))) E.push('updated: must be an ISO datetime.');
    if (!d.plan || typeof d.plan !== 'object') E.push('plan: required object.');
    else {
      if (!okD(d.plan.start_date)) E.push('plan.start_date: YYYY-MM-DD or null.');
      if (!okD(d.plan.horizon_end)) E.push('plan.horizon_end: YYYY-MM-DD or null.');
      if (d.plan.race != null && (typeof d.plan.race !== 'object' || !okD(d.plan.race.date))) E.push('plan.race: null or {name, date}.');
      if (d.plan.goals != null && !Array.isArray(d.plan.goals)) E.push('plan.goals: must be an array.');
      const n = d.plan.nutrition;
      if (n != null && !isObj(n)) E.push('plan.nutrition: object or null.');
      else if (n && !okD(n.bulk_from)) E.push('plan.nutrition.bulk_from: YYYY-MM-DD or null.');
    }
  } else if (d.updated != null && (typeof d.updated !== 'string' || isNaN(Date.parse(d.updated)))) E.push('updated: must be an ISO datetime.');
  ['hangboard', 'climbing', 'calisthenics'].forEach(k => { if (d[k] != null && !isObj(d[k])) E.push(`${k}: object or null.`); });
  if (isObj(d.hangboard)) {
    const h = d.hangboard;
    if (!okD(h.starts)) E.push('hangboard.starts: YYYY-MM-DD or null.');
    if (h.sessions != null && !Array.isArray(h.sessions)) E.push('hangboard.sessions: must be an array.');
    arr(h.sessions).forEach((x, i) => {
      if (!isObj(x)) return E.push(`hangboard.sessions[${i}]: not an object.`);
      if (!isDate(x.date)) E.push(`hangboard.sessions[${i}].date: YYYY-MM-DD required.`);
      ['added_kg', 'hang_sec', 'reps', 'sets'].forEach(k => { if (!okN(x[k])) E.push(`hangboard.sessions[${i}].${k}: number or null.`); });
      if (!okR(x.finger_pain, 0, 10)) E.push(`hangboard.sessions[${i}].finger_pain: 0-10 or null.`);
    });
  }
  if (isObj(d.climbing) && d.climbing.projects != null) {
    if (!Array.isArray(d.climbing.projects)) E.push('climbing.projects: must be an array.');
    else d.climbing.projects.forEach((p, i) => { if (!isObj(p)) E.push(`climbing.projects[${i}]: not an object.`); });
  }
  if (isObj(d.calisthenics)) ['paused_until', 'reentry_until'].forEach(k => { if (!okD(d.calisthenics[k])) E.push(`calisthenics.${k}: YYYY-MM-DD or null.`); });
  ['phases', 'weeks', 'sessions', 'daily', 'tests', 'coach_log'].forEach(k => { if (d[k] != null && !Array.isArray(d[k])) E.push(`${k}: must be an array.`); });
  arr(d.sessions).forEach((s, i) => {
    if (!s || typeof s !== 'object') return E.push(`sessions[${i}]: not an object.`);
    if (!isDate(s.date)) E.push(`sessions[${i}].date: YYYY-MM-DD required.`);
    if (s.sport != null && !SPORTS.includes(s.sport)) E.push(`sessions[${i}].sport: ${showVal(s.sport)} is not one of ${SPORTS.join('|')}.`);
    if (s.status != null && !STATUS.includes(s.status)) E.push(`sessions[${i}].status: "${s.status}" is not one of ${STATUS.join('|')}.`);
    if (s.planned_min != null && !isNum(s.planned_min)) E.push(`sessions[${i}].planned_min: number or null.`);
    if (s.garmin_id != null && !(Number.isSafeInteger(s.garmin_id) && s.garmin_id > 0)) E.push(`sessions[${i}].garmin_id: a positive whole number (Garmin's activity id) or null.`);
    if (s.actual != null && typeof s.actual !== 'object') E.push(`sessions[${i}].actual: object or null.`);
    else if (s.actual) {
      if (!okR(s.actual.rpe, 0, 10)) E.push(`sessions[${i}].actual.rpe: 0-10 or null.`);
      if (!okR(s.actual.z2_min, 0, Infinity)) E.push(`sessions[${i}].actual.z2_min: zero or more, or null.`);
    }
  });
  const seen = {};
  arr(d.daily).forEach((x, i) => {
    if (!x || typeof x !== 'object') return E.push(`daily[${i}]: not an object.`);
    if (!isDate(x.date)) E.push(`daily[${i}].date: YYYY-MM-DD required.`);
    else if (seen[x.date]) E.push(`daily[${i}].date: ${x.date} appears twice.`); else seen[x.date] = 1;
    if (x.readiness_flag != null && !FLAGS.includes(x.readiness_flag)) E.push(`daily[${i}].readiness_flag: green|yellow|red or null.`);
    ['sleep_score', 'sleep_hours', 'rhr_bpm', 'hrv_overnight_ms', 'hrv_7d_ms', 'training_readiness', 'body_battery_charged', 'acute_load', 'weight_kg']
      .forEach(k => { if (x[k] != null && !isNum(x[k])) E.push(`daily[${i}].${k}: number or null.`); });
  });
  arr(d.weeks).forEach((w, i) => {
    if (!w || !isNum(w.week)) return E.push(`weeks[${i}].week: number required.`);
    if (!okD(w.start) || !okD(w.end)) E.push(`weeks[${i}]: start/end must be YYYY-MM-DD.`);
    if (w.slot_minutes != null && (!isObj(w.slot_minutes) || !Object.values(w.slot_minutes).every(okN))) E.push(`weeks[${i}].slot_minutes: object of numbers or null.`);
  });
  arr(d.tests).forEach((t, i) => {
    if (!isObj(t) || typeof t.test !== 'string' || !t.test.trim()) return E.push(`tests[${i}].test: a name is required.`);
    if (!okN(t.value)) E.push(`tests[${i}].value: number or null.`);
  });
  arr(d.phases).forEach((p, i) => { if (!p || p.id == null) E.push(`phases[${i}].id: required.`); });
  arr(d.sessions).concat(arr(d.daily)).forEach(x => { if (x && JSON.stringify(x).length > MAX_ITEM) E.push(`item ${x.date}: larger than ${MAX_ITEM} characters.`); });
  return E;
}

// A delete request: {action:"delete", daily:[date], sessions:[{date, start, sport}]}. Returns a list of problems.
export function validateDelete(b) {
  const E = [];
  if (!isObj(b)) return ['Body must be a JSON object.'];
  Object.keys(b).filter(k => !['action', 'daily', 'sessions', 'key'].includes(k)).forEach(k => E.push(`${k}: not allowed in a delete.`));
  // Defaults apply only to omitted fields: an explicit null is an error, not "left out".
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  ['daily', 'sessions'].forEach(k => {
    if (has(b, k) && !Array.isArray(b[k])) E.push(`${k}: must be an array.`);
    else if (arr(b[k]).length > MAX_DELETE) E.push(`${k}: at most ${MAX_DELETE} items.`);
  });
  if (!arr(b.daily).length && !arr(b.sessions).length) E.push('Nothing to delete: give daily dates or sessions.');
  arr(b.daily).forEach((d, i) => { if (!isDate(d)) E.push(`daily[${i}]: YYYY-MM-DD required.`); });
  arr(b.sessions).forEach((s, i) => {
    if (!isObj(s)) return E.push(`sessions[${i}]: not an object.`);
    Object.keys(s).filter(k => !['date', 'start', 'sport'].includes(k)).forEach(k => E.push(`sessions[${i}].${k}: not allowed.`));
    if (!isDate(s.date)) E.push(`sessions[${i}].date: YYYY-MM-DD required.`);
    if (has(s, 'start') && typeof s.start !== 'string') E.push(`sessions[${i}].start: text, or leave it out.`);
    if (has(s, 'sport') && s.sport !== '' && !SPORTS.includes(s.sport)) E.push(`sessions[${i}].sport: ${showVal(s.sport)} is not one of ${SPORTS.join('|')}.`);
  });
  return E;
}

// Constant-time string compare: a wrong guess takes as long as a right one. Empty never matches.
export function sameKey(a, b) {
  a = String(a ?? ''); b = String(b ?? '');
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0 && a.length > 0;
}

// True if `given` equals any non-empty key. Always checks every key, so timing does not show which one matched.
export function keyOk(given, keys) {
  let ok = false;
  for (const k of keys) if (sameKey(given, k)) ok = true;
  return ok;
}

// The key from "Authorization: Bearer <key>", or '' if the header is missing or not a Bearer one.
export function bearerKey(header) {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header || '');
  return m ? m[1] : '';
}

const dayUtc = s => {
  if (!isDate(s)) return null;
  const [y, m, d] = s.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};
const addDays = (s, n) => {
  const t = dayUtc(s); if (t == null) return null;
  const d = new Date(t + n * 864e5);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
};

// {action:"adherence", since?} — since defaults to today-28; at most ADHERENCE_MAX_DAYS back.
export function validateAdherence(b, today) {
  const E = [];
  const defSince = addDays(today, -28);
  if (!isObj(b)) return { errors: ['Body must be a JSON object.'], since: defSince };
  Object.keys(b).filter(k => !['action', 'since', 'key'].includes(k)).forEach(k => E.push(`${k}: not allowed in adherence.`));
  let since = b.since;
  if (since == null || since === '') since = addDays(today, -28);
  else if (!isDate(since)) E.push('since: YYYY-MM-DD required.');
  if (isDate(today) && isDate(since)) {
    const span = Math.round((dayUtc(today) - dayUtc(since)) / 864e5);
    if (span < 0) E.push('since: must be on or before today.');
    else if (span > ADHERENCE_MAX_DAYS) E.push(`since: at most ${ADHERENCE_MAX_DAYS} days before today.`);
  }
  return { errors: E, since };
}

function validatePlanSession(s, i, from) {
  const E = [];
  const p = `sessions[${i}]`;
  if (!isObj(s)) return [`${p}: not an object.`];
  const errs = validate({ sessions: [s] }, 'merge');
  errs.forEach(e => { if (e.startsWith('sessions[0]')) E.push(e.replace('sessions[0]', p)); else if (!e.includes('daily') && !e.includes('plan')) E.push(e); });
  const st = s.status == null || s.status === '' ? 'planned' : s.status;
  if (st !== 'planned') E.push(`${p}.status: must be "planned".`);
  if (!isNum(s.planned_min)) E.push(`${p}.planned_min: number required.`);
  if (isDate(from) && isDate(s.date) && s.date < from) E.push(`${p}.date: must be on or after from.`);
  return E;
}

// {action:"plan", from, reason, sessions[]}
export function validatePlan(b, today) {
  const E = [];
  if (!isObj(b)) return { errors: ['Body must be a JSON object.'], from: null, reason: null, sessions: [] };
  Object.keys(b).filter(k => !['action', 'from', 'reason', 'sessions', 'key'].includes(k)).forEach(k => E.push(`${k}: not allowed in plan.`));
  if (!isDate(b.from)) E.push('from: YYYY-MM-DD required.');
  else if (isDate(today) && b.from < today) E.push('from: must be today or later (Asia/Jerusalem).');
  const reason = typeof b.reason === 'string' ? b.reason : '';
  if (reason.length < PLAN_REASON_MIN || reason.length > PLAN_REASON_MAX) E.push(`reason: ${PLAN_REASON_MIN}–${PLAN_REASON_MAX} characters required.`);
  let sessions = [];
  if (!Object.prototype.hasOwnProperty.call(b, 'sessions') || b.sessions === null || !Array.isArray(b.sessions)) {
    E.push('sessions: array required.');
  } else {
    sessions = b.sessions;
    if (sessions.length > MAX_PLAN) E.push(`sessions: at most ${MAX_PLAN} items.`);
    sessions.forEach((s, i) => E.push(...validatePlanSession(s, i, b.from)));
  }
  return { errors: E, from: b.from, reason, sessions };
}

// Kept sessions (not removed by plan) that collide with new items.
export function planCollisions(stored, from, sessions) {
  const E = [];
  const kept = new Set();
  for (const s of arr(stored)) {
    if (!s || !isDate(s.date)) continue;
    // Only rows with status exactly 'planned' (from `from` on) are replaced; a null status is kept.
    if (!(s.status === 'planned' && s.date >= from)) kept.add(`${s.date}\t${s.start || ''}\t${s.sport || ''}`);
  }
  arr(sessions).forEach((s, i) => {
    if (!isObj(s) || !isDate(s.date)) return;
    const k = `${s.date}\t${s.start || ''}\t${s.sport || ''}`;
    if (kept.has(k)) E.push(`sessions[${i}]: collides with an existing session on ${s.date} ${s.start || ''} ${s.sport || ''}.`);
  });
  return E;
}
