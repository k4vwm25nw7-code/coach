// Pure helpers for the coach-api function: payload validation and key checks.
// No Deno APIs here, so node can test this file (node --test tests/).

export const SPORTS = ['run', 'climb', 'strength', 'mobility'];
export const STATUS = ['planned', 'done', 'skipped', 'moved'];
export const FLAGS = ['green', 'yellow', 'red'];
export const MAX_BODY = 5 * 1024 * 1024;
export const MAX_ITEM = 45000; // characters of JSON in one session or daily item

const arr = v => Array.isArray(v) ? v : [];
const isNum = v => typeof v === 'number' && isFinite(v);

// YYYY-MM-DD and a real calendar day (2027-02-31 is not).
const isDate = s => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};

// Returns a list of problems; empty means the payload is good. mode is 'full' or 'merge'.
export function validate(d, mode) {
  const E = [], okD = s => s == null || isDate(s);
  if (!d || typeof d !== 'object' || Array.isArray(d)) return ['data must be the coach_data.json object.'];
  if (mode === 'full') {
    if (typeof d.updated !== 'string' || isNaN(Date.parse(d.updated))) E.push('updated: must be an ISO datetime.');
    if (!d.plan || typeof d.plan !== 'object') E.push('plan: required object.');
    else {
      if (!okD(d.plan.start_date)) E.push('plan.start_date: YYYY-MM-DD or null.');
      if (!okD(d.plan.horizon_end)) E.push('plan.horizon_end: YYYY-MM-DD or null.');
      if (d.plan.race != null && (typeof d.plan.race !== 'object' || !okD(d.plan.race.date))) E.push('plan.race: null or {name, date}.');
    }
  } else if (d.updated != null && (typeof d.updated !== 'string' || isNaN(Date.parse(d.updated)))) E.push('updated: must be an ISO datetime.');
  ['phases', 'weeks', 'sessions', 'daily', 'tests', 'coach_log'].forEach(k => { if (d[k] != null && !Array.isArray(d[k])) E.push(`${k}: must be an array.`); });
  arr(d.sessions).forEach((s, i) => {
    if (!s || typeof s !== 'object') return E.push(`sessions[${i}]: not an object.`);
    if (!isDate(s.date)) E.push(`sessions[${i}].date: YYYY-MM-DD required.`);
    if (s.sport != null && !SPORTS.includes(s.sport)) E.push(`sessions[${i}].sport: "${s.sport}" is not one of ${SPORTS.join('|')}.`);
    if (s.status != null && !STATUS.includes(s.status)) E.push(`sessions[${i}].status: "${s.status}" is not one of ${STATUS.join('|')}.`);
    if (s.planned_min != null && !isNum(s.planned_min)) E.push(`sessions[${i}].planned_min: number or null.`);
    if (s.actual != null && typeof s.actual !== 'object') E.push(`sessions[${i}].actual: object or null.`);
  });
  const seen = {};
  arr(d.daily).forEach((x, i) => {
    if (!x || typeof x !== 'object') return E.push(`daily[${i}]: not an object.`);
    if (!isDate(x.date)) E.push(`daily[${i}].date: YYYY-MM-DD required.`);
    else if (seen[x.date]) E.push(`daily[${i}].date: ${x.date} appears twice.`); else seen[x.date] = 1;
    if (x.readiness_flag != null && !FLAGS.includes(x.readiness_flag)) E.push(`daily[${i}].readiness_flag: green|yellow|red or null.`);
    ['sleep_score', 'sleep_hours', 'rhr_bpm', 'hrv_overnight_ms', 'hrv_7d_ms', 'training_readiness', 'body_battery_charged', 'acute_load']
      .forEach(k => { if (x[k] != null && !isNum(x[k])) E.push(`daily[${i}].${k}: number or null.`); });
  });
  arr(d.weeks).forEach((w, i) => { if (!w || !isNum(w.week)) E.push(`weeks[${i}].week: number required.`); else if (!okD(w.start) || !okD(w.end)) E.push(`weeks[${i}]: start/end must be YYYY-MM-DD.`); });
  arr(d.phases).forEach((p, i) => { if (!p || p.id == null) E.push(`phases[${i}].id: required.`); });
  arr(d.sessions).concat(arr(d.daily)).forEach(x => { if (x && JSON.stringify(x).length > MAX_ITEM) E.push(`item ${x.date}: larger than ${MAX_ITEM} characters.`); });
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
