/** @OnlyCurrentDoc */
/**
 * Run & Climb: data backend (Google Apps Script, bound to a Google Sheet).
 *
 * One web-app URL, called with POST and a JSON body (Content-Type: text/plain or application/json):
 *   { "action": "write", "key": "<WRITE_KEY>", "mode": "full" | "merge", "data": { ...coach_data.json... } }
 *     full:  meta (plan, weeks, tests, log...) is replaced; sessions from the earliest date in data.sessions onward are replaced; daily is merged by date.
 *     merge: sessions upserted by date+start+sport, daily by date, tests by test+week; nothing is removed.
 *   { "action": "read",  "password": "<READ_PASSWORD>" }          (the write key may also read)
 *   { "action": "ping" }                                         (no secret; checks the deployment)
 *
 * Secrets live in Project Settings > Script properties: READ_PASSWORD and WRITE_KEY. Never in this file.
 * Make READ_PASSWORD long and random (e.g. `openssl rand -hex 16`), not memorable: the /exec URL is public and there is no rate limit.
 * Apps Script always answers HTTP 200, so the result is in the body: { "ok": true, ... } or { "ok": false, "error", "details" }.
 *
 * Sheet tabs (created on first use):
 *   meta      the coach_data.json fields other than sessions/daily, as JSON split over cells
 *   sessions  one row per session: readable columns + the full item as JSON (the JSON column is what the app reads)
 *   daily     one row per day: readable columns + the full item as JSON
 *   updates   a log of every write
 *   history   the previous meta before each full write (last 30)
 */

const SPORTS = ['run', 'climb', 'strength', 'mobility'];
const STATUS = ['planned', 'done', 'skipped', 'moved'];
const FLAGS = ['green', 'yellow', 'red'];
const CHUNK = 45000; // a cell holds at most 50,000 characters
const MAX_BODY = 5 * 1024 * 1024;
const SES_COLS = ['date', 'start', 'end', 'sport', 'title', 'status', 'planned_min', 'actual_min', 'km', 'avg_hr', 'avg_power', 'load', 'json'];
const DAY_COLS = ['date', 'sleep_score', 'sleep_hours', 'rhr_bpm', 'hrv_overnight_ms', 'training_readiness', 'readiness_flag', 'json'];

function doPost(e) {
  let req;
  try {
    const raw = e && e.postData ? e.postData.contents : '';
    if (raw.length > MAX_BODY) return out_({ ok: false, error: 'too_large', details: [`Body is ${raw.length} bytes; the limit is ${MAX_BODY}.`] });
    req = JSON.parse(raw || '{}');
  } catch (err) {
    return out_({ ok: false, error: 'bad_json', details: [String(err)] });
  }
  try {
    if (req.action === 'ping') return out_({ ok: true, service: 'run-and-climb', time: new Date().toISOString() });
    if (req.action === 'read') return out_(read_(req));
    if (req.action === 'write') return out_(write_(req));
    return out_({ ok: false, error: 'bad_action', details: ['action must be "read", "write" or "ping".'] });
  } catch (err) {
    return out_({ ok: false, error: 'server_error', details: [String(err && err.message || err)] });
  }
}

// A browser opening the URL sees only this note; data needs POST with the password.
function doGet() {
  return out_({ ok: true, service: 'run-and-climb', note: 'Use POST. See the setup guide.' });
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function secret_(name) {
  const v = PropertiesService.getScriptProperties().getProperty(name);
  if (!v) throw new Error(`Script property ${name} is not set.`);
  return v;
}

// Constant-time compare, so a wrong guess takes as long as a right one.
function same_(a, b) {
  a = String(a || ''); b = String(b || '');
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}

// ---------- read ----------
function read_(req) {
  const okRead = same_(req.password, secret_('READ_PASSWORD')) || same_(req.key, secret_('WRITE_KEY'));
  if (!okRead) { Utilities.sleep(1500); return { ok: false, error: 'unauthorized', details: ['Wrong password.'] }; }
  const meta = readMeta_();
  if (!meta) return { ok: true, empty: true, data: null, updates: [] };
  const data = Object.assign({}, meta, { sessions: readItems_('sessions'), daily: readItems_('daily') });
  return { ok: true, data, updates: readUpdates_(10) };
}

// ---------- write ----------
function write_(req) {
  if (!same_(req.key, secret_('WRITE_KEY'))) { Utilities.sleep(1500); return { ok: false, error: 'unauthorized', details: ['Wrong write key.'] }; }
  const mode = req.mode || 'full';
  if (mode !== 'full' && mode !== 'merge') return { ok: false, error: 'bad_mode', details: ['mode must be "full" or "merge".'] };
  const d = req.data;
  const errs = validate_(d, mode);
  if (errs.length) return { ok: false, error: 'invalid', details: errs.slice(0, 40) };

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return { ok: false, error: 'busy', details: ['Another write is in progress. Retry in a few seconds.'] };
  try {
    const oldMeta = readMeta_();
    let ses = readItems_('sessions'), day = readItems_('daily');
    const inS = arr_(d.sessions), inD = arr_(d.daily);
    const sKey = s => [s.date, s.start || '', s.sport || ''].join('|');
    let meta;

    if (mode === 'full') {
      if (oldMeta) snapshot_(oldMeta);
      meta = Object.assign({}, d); delete meta.sessions; delete meta.daily;
      // Sessions: from the payload's earliest session date onward, the payload is the whole truth
      // (planned sessions it no longer lists are removed). Older history is kept.
      if (inS.length) {
        const lo = inS.map(s => s.date).sort()[0];
        ses = ses.filter(s => s.date < lo).concat(inS);
      }
    } else {
      meta = oldMeta || {};
      const m = {}; ses.forEach(s => m[sKey(s)] = s); inS.forEach(s => m[sKey(s)] = s); ses = Object.keys(m).map(k => m[k]);
      if (d.tests) { // merge tests by test + week
        const t = {}; arr_(meta.tests).forEach(x => t[x.test + '|' + x.week] = x); arr_(d.tests).forEach(x => t[x.test + '|' + x.week] = x);
        meta.tests = Object.keys(t).map(k => t[k]);
      }
      if (d.updated) meta.updated = d.updated;
    }
    // Daily: always merged by date (the latest payload wins for a date).
    const dm = {}; day.forEach(x => dm[x.date] = x); inD.forEach(x => dm[x.date] = x); day = Object.keys(dm).map(k => dm[k]);

    ses.sort((a, b) => (a.date + (a.start || '')).localeCompare(b.date + (b.start || '')));
    day.sort((a, b) => a.date.localeCompare(b.date));
    writeMeta_(meta);
    writeItems_('sessions', ses, SES_COLS, s => [s.date, s.start || '', s.end || '', s.sport || '', s.title || '', s.status || '', num_(s.planned_min), num_(s.actual && s.actual.min), num_(s.actual && s.actual.km), num_(s.actual && s.actual.avg_hr), num_(s.actual && s.actual.avg_power), num_(s.actual && s.actual.load)]);
    writeItems_('daily', day, DAY_COLS, x => [x.date, num_(x.sleep_score), num_(x.sleep_hours), num_(x.rhr_bpm), num_(x.hrv_overnight_ms), num_(x.training_readiness), x.readiness_flag || '']);
    const res = { ok: true, mode, updated: meta.updated || null, sessions: ses.length, daily: day.length, received: { sessions: inS.length, daily: inD.length } };
    logUpdate_(res, JSON.stringify(d).length);
    return res;
  } finally {
    lock.releaseLock();
  }
}

// ---------- validation (same rules as the app) ----------
function validate_(d, mode) {
  const E = [], isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s), okD = s => s == null || isDate(s), isNum = v => typeof v === 'number' && isFinite(v);
  if (!d || typeof d !== 'object' || Array.isArray(d)) return ['data must be the coach_data.json object.'];
  if (mode === 'full') {
    if (typeof d.updated !== 'string' || isNaN(Date.parse(d.updated))) E.push('updated: must be an ISO datetime.');
    if (!d.plan || typeof d.plan !== 'object') E.push('plan: required object.');
    else {
      if (!okD(d.plan.start_date)) E.push('plan.start_date: YYYY-MM-DD or null.');
      if (!okD(d.plan.horizon_end)) E.push('plan.horizon_end: YYYY-MM-DD or null.');
      if (d.plan.race != null && (typeof d.plan.race !== 'object' || !okD(d.plan.race.date))) E.push('plan.race: null or {name, date}.');
    }
  }
  ['phases', 'weeks', 'sessions', 'daily', 'tests', 'coach_log'].forEach(k => { if (d[k] != null && !Array.isArray(d[k])) E.push(`${k}: must be an array.`); });
  arr_(d.sessions).forEach((s, i) => {
    if (!s || typeof s !== 'object') return E.push(`sessions[${i}]: not an object.`);
    if (!isDate(s.date)) E.push(`sessions[${i}].date: YYYY-MM-DD required.`);
    if (s.sport != null && SPORTS.indexOf(s.sport) < 0) E.push(`sessions[${i}].sport: "${s.sport}" is not one of ${SPORTS.join('|')}.`);
    if (s.status != null && STATUS.indexOf(s.status) < 0) E.push(`sessions[${i}].status: "${s.status}" is not one of ${STATUS.join('|')}.`);
    if (s.planned_min != null && !isNum(s.planned_min)) E.push(`sessions[${i}].planned_min: number or null.`);
    if (s.actual != null && typeof s.actual !== 'object') E.push(`sessions[${i}].actual: object or null.`);
  });
  const seen = {};
  arr_(d.daily).forEach((x, i) => {
    if (!x || typeof x !== 'object') return E.push(`daily[${i}]: not an object.`);
    if (!isDate(x.date)) E.push(`daily[${i}].date: YYYY-MM-DD required.`);
    else if (seen[x.date]) E.push(`daily[${i}].date: ${x.date} appears twice.`); else seen[x.date] = 1;
    if (x.readiness_flag != null && FLAGS.indexOf(x.readiness_flag) < 0) E.push(`daily[${i}].readiness_flag: green|yellow|red or null.`);
    ['sleep_score', 'sleep_hours', 'rhr_bpm', 'hrv_overnight_ms', 'hrv_7d_ms', 'training_readiness', 'body_battery_charged', 'acute_load'].forEach(k => { if (x[k] != null && !isNum(x[k])) E.push(`daily[${i}].${k}: number or null.`); });
  });
  arr_(d.weeks).forEach((w, i) => { if (!w || !isNum(w.week)) E.push(`weeks[${i}].week: number required.`); else if (!okD(w.start) || !okD(w.end)) E.push(`weeks[${i}]: start/end must be YYYY-MM-DD.`); });
  arr_(d.phases).forEach((p, i) => { if (!p || p.id == null) E.push(`phases[${i}].id: required.`); });
  arr_(d.sessions).concat(arr_(d.daily)).forEach((x, i) => { if (x && JSON.stringify(x).length > CHUNK) E.push(`item ${x.date}: larger than ${CHUNK} characters.`); });
  return E;
}

// ---------- storage ----------
function sheet_(name, header) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) { sh = ss.insertSheet(name); if (header) { sh.appendRow(header); sh.setFrozenRows(1); sh.getRange(1, 1, 1, header.length).setFontWeight('bold'); } }
  return sh;
}
const arr_ = v => Array.isArray(v) ? v : [];
const num_ = v => typeof v === 'number' && isFinite(v) ? v : '';

function readMeta_() {
  const sh = sheet_('meta');
  if (sh.getLastRow() < 1 || sh.getLastColumn() < 1) return null;
  const s = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].join('');
  return s ? JSON.parse(s) : null;
}
function writeMeta_(meta) {
  const sh = sheet_('meta'), s = JSON.stringify(meta), parts = [];
  for (let i = 0; i < s.length; i += CHUNK) parts.push(s.slice(i, i + CHUNK));
  sh.clearContents();
  sh.getRange(1, 1, 1, parts.length).setNumberFormat('@').setValues([parts]);
}
function readItems_(name) {
  const sh = sheet_(name, name === 'sessions' ? SES_COLS : DAY_COLS);
  const n = sh.getLastRow() - 1; if (n < 1) return [];
  const jc = sh.getLastColumn();
  return sh.getRange(2, jc, n, 1).getValues().map(r => r[0]).filter(Boolean).map(s => JSON.parse(s));
}
function writeItems_(name, items, cols, row) {
  const sh = sheet_(name, cols);
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).clearContent();
  if (!items.length) return;
  const rows = items.map(x => row(x).concat([JSON.stringify(x)]));
  sh.getRange(2, 1, rows.length, cols.length).setValues(rows);
}
function snapshot_(meta) {
  const sh = sheet_('history', ['saved_at', 'updated', 'meta_json']), s = JSON.stringify(meta), parts = [];
  for (let i = 0; i < s.length; i += CHUNK) parts.push(s.slice(i, i + CHUNK));
  sh.insertRowAfter(1);
  sh.getRange(2, 1, 1, 2 + parts.length).setNumberFormat('@').setValues([[new Date().toISOString(), meta.updated || ''].concat(parts)]);
  if (sh.getLastRow() > 31) sh.deleteRows(32, sh.getLastRow() - 31);
}
function logUpdate_(res, bytes) {
  const sh = sheet_('updates', ['received_at', 'mode', 'coach_updated', 'sessions_total', 'daily_total', 'sessions_received', 'daily_received', 'bytes']);
  sh.insertRowAfter(1);
  sh.getRange(2, 1, 1, 8).setValues([[new Date().toISOString(), res.mode, res.updated || '', res.sessions, res.daily, res.received.sessions, res.received.daily, bytes]]);
  if (sh.getLastRow() > 501) sh.deleteRows(502, sh.getLastRow() - 501);
}
function readUpdates_(n) {
  const sh = sheet_('updates'); const k = Math.min(n, sh.getLastRow() - 1); if (k < 1) return [];
  return sh.getRange(2, 1, k, 5).getValues().map(r => ({ received_at: r[0], mode: r[1], updated: r[2], sessions: r[3], daily: r[4] }));
}

// ---------- one-time import from the old dashboard ----------
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Run & Climb').addItem('Import JSON…', 'showImport').addToUi();
}
function showImport() {
  const html = HtmlService.createHtmlOutput(
    '<p style="font:14px sans-serif">Paste a full coach_data JSON. It replaces what is stored here.</p>' +
    '<textarea id="t" style="width:100%;height:260px;font:12px monospace"></textarea>' +
    '<p><button onclick="go()">Import</button> <span id="m" style="font:14px sans-serif"></span></p>' +
    '<script>function go(){var m=document.getElementById("m");m.textContent="Importing…";' +
    'google.script.run.withSuccessHandler(function(r){m.textContent=r}).withFailureHandler(function(e){m.textContent="Failed: "+e.message}).importJson(document.getElementById("t").value)}</script>'
  ).setWidth(600).setHeight(420);
  SpreadsheetApp.getUi().showModalDialog(html, 'Import coach data');
}
function importJson(text) {
  const d = JSON.parse(text);
  const errs = validate_(d, 'full');
  if (errs.length) throw new Error(errs.slice(0, 5).join(' '));
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const old = readMeta_(); if (old) snapshot_(old);
    const meta = Object.assign({}, d); delete meta.sessions; delete meta.daily;
    const ses = arr_(d.sessions).slice().sort((a, b) => (a.date + (a.start || '')).localeCompare(b.date + (b.start || '')));
    const day = arr_(d.daily).slice().sort((a, b) => a.date.localeCompare(b.date));
    writeMeta_(meta);
    writeItems_('sessions', ses, SES_COLS, s => [s.date, s.start || '', s.end || '', s.sport || '', s.title || '', s.status || '', num_(s.planned_min), num_(s.actual && s.actual.min), num_(s.actual && s.actual.km), num_(s.actual && s.actual.avg_hr), num_(s.actual && s.actual.avg_power), num_(s.actual && s.actual.load)]);
    writeItems_('daily', day, DAY_COLS, x => [x.date, num_(x.sleep_score), num_(x.sleep_hours), num_(x.rhr_bpm), num_(x.hrv_overnight_ms), num_(x.training_readiness), x.readiness_flag || '']);
    logUpdate_({ mode: 'import', updated: meta.updated, sessions: ses.length, daily: day.length, received: { sessions: ses.length, daily: day.length } }, text.length);
    return `Imported ${ses.length} sessions and ${day.length} days.`;
  } finally { lock.releaseLock(); }
}
