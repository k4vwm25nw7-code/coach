{
// ---------- helpers ----------
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SPORTS = ['run', 'climb', 'strength', 'mobility'];
const STATUS = ['planned', 'done', 'skipped', 'moved'];
const FLAGS = ['green', 'yellow', 'red'];
const SPORT_WORD = { run: 'Run', climb: 'Climb', strength: 'Calisthenics', mobility: 'Mobility' };
const SPORT_ICON = { run: '🏃‍♂️', climb: '🧗‍♂️', strength: '🏋🏽‍♂️', mobility: '🧘‍♂️' };
const SPORT_NAME = Object.fromEntries(Object.keys(SPORT_WORD).map(k => [k, SPORT_ICON[k] + ' ' + SPORT_WORD[k]]));
// Other names a coach might write, folded into the four sports.
const SPORT_ALIAS = { climbing: 'climb', bouldering: 'climb', boulder: 'climb', rings: 'strength', gym: 'strength', yoga: 'mobility' };
const sc = s => SPORTS.includes(s) ? `var(--${s})` : 'var(--mute)';
const pd = s => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || ''); return m ? new Date(+m[1], m[2] - 1, +m[3]) : null; };
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addD = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const today = () => ymd(new Date());
const fd = (s, o = { weekday: 'short', day: 'numeric', month: 'short' }) => { const d = pd(s); return d ? d.toLocaleDateString('en-GB', o) : '—'; };
const isNum = v => typeof v === 'number' && isFinite(v);
const ND = '<span class="nd">No data</span>';
// All durations show as H:MM (4:45), never as decimal hours.
const hm = m => { if (!isNum(m)) return null; const t = Math.round(m); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
const hh = h => isNum(h) ? hm(h * 60) : null;
const hrs = m => hm(m);
const mss = s => { if (!isNum(s)) return null; const t = Math.round(s); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
const QUAL = /interval|tempo|threshold|vo2|test|race pace|hill|fartlek|quality|max|limit|project/i;
const isQ = s => s.quality === true || (s.quality !== false && QUAL.test(`${s.title || ''}`));
const arr = v => Array.isArray(v) ? v : [];
// slot_minutes keys are slot names (long_run, easy_run, climb1, strength_each…): map them to a sport.
const slotSport = k => /run/i.test(k) ? 'run' : /climb|boulder|lead|board/i.test(k) ? 'climb' : /strength|gym|ring/i.test(k) ? 'strength' : /mobil|yoga|stretch/i.test(k) ? 'mobility' : null;
const spName = k => Object.hasOwn(SPORT_NAME, k) ? SPORT_NAME[k] : slotName(k); // own keys only: a "constructor" slot is not Object's
const slotName = k => String(k).replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()).replace(/ ([a-z])$/, (_, c) => ' ' + c.toUpperCase()); // climb_a -> Climb A

// ---------- models (tune here) ----------
// Form: fitness and fatigue are exponentially weighted averages of daily training load.
const FORM = {
  fitDays: 42,          // Fitness = 42-day weighted average of daily load
  fatDays: 7,           // Fatigue = 7-day weighted average of daily load
  over: -30, build: -10, fresh: 5, // Form < -30 overreaching · -30…-10 building · -10…+5 steady · > +5 fresh
  rampWarn: 7,          // Fitness rising more than this per week = ramping too fast
  minDays: 14,          // fewer days of training than this: no verdict yet
  raceLineDays: 112,    // show the race-day line on the main screens only in the last 16 weeks
  loadPerMin: { run: 1.2, climb: 0.8, strength: 0.6, mobility: 0.2 }, // when my own history has too few sessions with load
};
// Race-time prediction (run only). The race distance is plan.race.distance_km; a marathon if it is missing.
const RACE_MODEL = {
  defaultKm: 42.195,
  weeksBack: 8,           // use runs from the last 8 weeks
  minRuns: 3, minKm: 5,   // at least 3 runs of 5 km or more
  riegel: 1.06,           // time2 = time1 × (d2 / d1)^1.06
  longEnough: 0.7,        // long runs of 70% of race distance or more: no extra fade
  shortLongFade: 0.05,    // otherwise the conservative end is 5% slower
  roundTo: 1,             // headline rounded to the minute
};
// Heat: Garmin temperature when the session has it, else Open-Meteo for APP_LOCATION (config.js).
const HEAT = {
  hot: 27,                // feels-like °C at or above this = hot
  hrUp: 3,                // bpm above my usual for that sport = "higher HR"
  paceDown: 0.03,         // 3% slower than my usual = "slower pace"
  indoor: /indoor|trainer|turbo|zwift|treadmill|pool|gym|rollers/i,
  openWater: /open.?water|sea|lake|ocean/i,
};

// ---------- state ----------
let D = null, SRC = 'loading', NOTE = '', UPD = [];
let weekSel = null, planOpen = null, range = '12w';
const ROs = [];

function norm() {
  D.sessions = arr(D.sessions).filter(s => s && pd(s.date)).map(s => ({ ...s, sport: SPORT_ALIAS[s.sport] || s.sport })).sort((a, b) => (a.date + (a.start || '')).localeCompare(b.date + (b.start || '')));
  D.daily = arr(D.daily).filter(x => x && pd(x.date)).sort((a, b) => a.date.localeCompare(b.date));
  D.weeks = arr(D.weeks).filter(w => w && isNum(w.week)).sort((a, b) => a.week - b.week);
  D.phases = arr(D.phases).filter(Boolean);
}
function useSample(msg) { D = makeSample(); norm(); SRC = 'sample'; NOTE = msg; render(); }

// ---------- derived ----------
function weekRange(n) {
  const w = D.weeks.find(x => x.week === n);
  if (w && pd(w.start)) return [w.start, w.end || ymd(addD(pd(w.start), 6))];
  const s = pd(D.plan?.start_date); if (!s) return [null, null];
  return [ymd(addD(s, (n - 1) * 7)), ymd(addD(s, n * 7 - 1))];
}
function curWeekNo() {
  const t = today();
  const w = D.weeks.find(x => x.start && x.end && x.start <= t && t <= x.end);
  if (w) return w.week;
  if (isNum(D.current?.week)) return D.current.week;
  const s = pd(D.plan?.start_date); return s ? Math.max(1, Math.floor((pd(t) - s) / 864e5 / 7) + 1) : 1;
}
const phaseById = id => D.phases.find(p => p.id === id) || null;
const phaseIdx = id => Math.max(0, D.phases.findIndex(p => p.id === id));
const PH_COL = ['#64748b', '#93a4ba', '#c8d3e0', '#f1f5f9', '#cbd5e1', '#94a3b8'];
const phCol = id => PH_COL[phaseIdx(id) % PH_COL.length];
const sesIn = (a, b) => D.sessions.filter(s => s.date >= a && s.date <= b);
const doneMin = s => s.status === 'done' ? (isNum(s.actual?.min) ? s.actual.min : (isNum(s.planned_min) ? s.planned_min : 0)) : 0;
const lastDaily = () => { const t = today(); for (let i = D.daily.length - 1; i >= 0; i--) if (D.daily[i].date <= t) return D.daily[i]; return null; };
// Race UI (prediction, longest run, race countdown) only exists when the coach has set plan.race.
const hasRace = () => !!D.plan?.race;
const isDeload = w => !!w && (w.recovery_week === true || /deload/i.test(String(w.phase || '')));
// Planned hours of a week: target_hours, else the sum of its slot minutes.
const wkHours = w => { if (isNum(w?.target_hours)) return w.target_hours; const m = Object.values(w?.slot_minutes || {}).filter(isNum); return m.length ? m.reduce((a, b) => a + b, 0) / 60 : null; };
// "23 days to mass gain", or "Mass gain · week 2" once plan.nutrition.bulk_from has passed. '' without the date.
function bulkTxt() {
  const days = Calc.daysBetween(today(), D.plan?.nutrition?.bulk_from);
  return days == null ? '' : days > 0 ? `${days} day${days > 1 ? 's' : ''} to mass gain` : `Mass gain · week ${Math.floor(-days / 7) + 1}`;
}

// ---------- header ----------
function header() {
  $('#tName').textContent = D.plan?.name || 'Training';
  const n = curWeekNo(), w = D.weeks.find(x => x.week === n);
  const ph = phaseById(w?.phase ?? D.current?.phase);
  const rec = isDeload(w || D.current);
  $('#tWeek').dataset.dd = 'wk:' + n;
  $('#tWeek').textContent = `Week ${n}${D.weeks.length ? ' of ' + D.weeks.length : ''}${ph ? ' · ' + ph.name : ''}${rec && !/deload/i.test(ph?.name || '') ? ' · Deload' : ''}`;
  const bulk = bulkTxt(), tgt = hasRace() && D.plan.race.date ? pd(D.plan.race.date) : null;
  const days = tgt ? Math.ceil((tgt - pd(today())) / 864e5) : null;
  $('#tCd').textContent = bulk || (days != null && days >= 0 ? `${days} days to ${D.plan.race.name || 'race'}` : '');
  $('#tCd').dataset.dd = !bulk && tgt ? 'race' : 'goals';
}

// ---------- session card ----------
// ---------- planned workout: clear layout ----------
// Uses session.workout when the coach sends it (see BOT_API.md); otherwise reads the plain description as best it can.
// Each step gets chips (zone, HR, power, pace, RPE, cadence) and its rest; zone ranges come from D.zones when only a zone is given.
const WK_KIND = { warmup: 'Warm-up', work: 'Main set', main: 'Main set', drills: 'Drills', recovery: 'Easy', steady: 'Steady', set: 'Set', climb: 'Climbing', project: 'Projecting', hangboard: 'Hangboard', strength: 'Strength', mobility: 'Mobility', cooldown: 'Cool-down' };
const ZCOL = ['#64748b', '#60a5fa', '#22c55e', '#facc15', '#fb923c', '#ef4444'];
const dashes = t => String(t).replace(/\s*-\s*(?=\d)/g, '–').replace(/<=\s*/g, '≤ ').replace(/>=\s*/g, '≥ ');
const rng = (v, u) => Array.isArray(v) ? (v.filter(isNum).length === 2 ? `${v[0]}–${v[1]} ${u}` : null) : isNum(v) ? `≤ ${v} ${u}` : (v ? dashes(v) + (/\d$/.test(String(v)) ? ` ${u}` : '') : null);
const zNum = z => { const m = String(z || '').match(/Z\s*([1-5])/i); return m ? +m[1] : null; };
const secOf = t => { if (isNum(t)) return t; const m = String(t || '').match(/(\d+(?:\.\d+)?)\s*(min|m(?![a-z])|s|sec)/i); return m ? (+m[1]) * (/^m/i.test(m[2]) ? 60 : 1) : null; };
const secTxt = s => s >= 60 ? (s % 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} min` : `${s / 60} min`) : `${s} s`;
// HR and power for a zone, from the zones the coach keeps in D.zones.
function zoneFill(sport, z) {
  const Z = D.zones || {}, k = 'z' + z, o = {};
  if (!z) return o;
  if (sport === 'run' && Array.isArray(Z.run?.hr_zones_bpm?.[k])) o.hr = Z.run.hr_zones_bpm[k];
  if (sport === 'run' && Z.run?.pace_zones?.[k]) o.pace = Z.run.pace_zones[k];
  if (sport !== 'run' && Array.isArray(Z.run?.hr_zones_bpm?.[k])) o.hr = Z.run.hr_zones_bpm[k]; // one set of HR zones for every sport
  return o;
}
// One step, as the view draws it: chips + rest + a level for the intensity graph.
function mkStep(sport, x) {
  const ch = [], z = zNum(x.zone), zf = zoneFill(sport, z);
  if (z) ch.push(['Zone', `Z${z}`, ZCOL[z]]);
  const hr = x.hr_bpm ?? x.hr ?? zf.hr; if (hr != null && hr !== '') ch.push(['HR', rng(hr, 'bpm')]);
  const ftp = D.zones?.bike?.ftp_w;
  const pw = x.power_w ?? x.power ?? (Array.isArray(x.pct_ftp) && isNum(ftp) ? x.pct_ftp.map(p => Math.round(p / 100 * ftp)) : null) ?? zf.w;
  if (pw != null && pw !== '') ch.push(['Power', Array.isArray(pw) ? rng(pw, 'W') : isNum(pw) ? `${pw} W` : dashes(pw)]);
  if (Array.isArray(x.pct_ftp)) ch.push(['FTP', `${x.pct_ftp[0]}–${x.pct_ftp[1]}%`]);
  const pace = x.pace || zf.pace; if (pace) ch.push(['Pace', dashes(pace)]);
  if (x.rpe != null && x.rpe !== '') ch.push(['RPE', dashes(x.rpe)]);
  if (x.cadence_rpm != null) ch.push([sport === 'run' ? 'Cadence' : 'RPM', Array.isArray(x.cadence_rpm) ? `${x.cadence_rpm[0]}–${x.cadence_rpm[1]}` : String(x.cadence_rpm)]);
  if (x.grade) ch.push(['Grade', dashes(x.grade)]);
  if (x.sets != null) ch.push(['Sets', String(x.sets)]);
  if (x.reps_each != null) ch.push(['Reps', dashes(x.reps_each)]);
  if (x.load_kg != null) ch.push(['Load', isNum(x.load_kg) ? `${x.load_kg} kg` : dashes(x.load_kg)]);
  if (x.target) ch.push(['Target', dashes(x.target)]);
  const reps = isNum(x.reps) && x.reps > 1 ? x.reps : 1;
  const own = isNum(x.min) ? x.min * 60 : isNum(x.sec) ? x.sec : isNum(x.m) ? x.m * 1.3 : isNum(x.km) ? x.km * 330 : secOf(x.amt);
  const restS = isNum(x.rest_sec) ? x.rest_sec : secOf(x.rest);
  const rest = x.rest || (isNum(x.rest_sec) ? secTxt(x.rest_sec) : '');
  const kind = WK_KIND[x.kind] ? x.kind : 'work';
  const time = Calc.repeatTime({ kind, sport, text: x.text, reps: isNum(x.reps) ? x.reps : null, sec: own, rest: restS }); // the step's own reps: an explicit 1 is not inferred
  const rpeN = parseFloat(String(x.rpe ?? '').split(/[-–]/).pop());
  const lvl = z || (isNum(rpeN) ? Math.max(1, Math.min(5, Math.round(rpeN / 2))) : { warmup: 1.6, cooldown: 1.2, recovery: 1.2, drills: 2.2, steady: 2.4, set: 3, mobility: 1.4, strength: 3, hangboard: 4, climb: 3.4, project: 4.2, work: 4 }[kind]);
  return { kind, kl: x.label || x.kl || '', amt: x.amt || '', text: x.text || '', ch, rest, note: x.note || '', reps, time, lvl, z };
}
function wkOf(s) {
  const w = s.workout, sp = s.sport;
  if (w && typeof w === 'object') {
    const T = w.targets || {}, tg = [];
    if (T.hr_bpm != null) tg.push(['HR', rng(T.hr_bpm, 'bpm')]);
    if (T.pace) tg.push(['Pace', dashes(T.pace)]);
    if (T.power_w != null) tg.push(['Power', Array.isArray(T.power_w) ? rng(T.power_w, 'W') : isNum(T.power_w) ? `${T.power_w} W` : dashes(T.power_w)]);
    if (T.zone) tg.push(['Zone', String(T.zone)]);
    if (T.rpe != null) tg.push(['RPE', dashes(T.rpe)]);
    if (T.rounds != null) tg.push(['Rounds', String(T.rounds)]);
    if (T.reps != null) tg.push(['Reps', dashes(T.reps)]);
    if (T.rest != null) tg.push(['Rest', isNum(T.rest) ? secTxt(T.rest) : dashes(T.rest)]);
    if (isNum(T.distance_m)) tg.push(['Distance', `${T.distance_m.toLocaleString('en-US')} m`]);
    if (isNum(T.distance_km)) tg.push(['Distance', `${T.distance_km} km`]);
    const steps = arr(w.steps).filter(Boolean).map(x => {
      const unit = isNum(x.min) ? `${x.min} min` : isNum(x.sec) ? `${x.sec} s` : isNum(x.m) ? `${x.m} m` : isNum(x.km) ? `${x.km} km` : '';
      return mkStep(sp, { ...x, amt: (isNum(x.reps) && x.reps > 1 ? `${x.reps} × ` : '') + unit });
    });
    return { goal: w.goal || '', tg: tg.filter(x => x[1]), steps, cond: arr(w.conditions).filter(Boolean), notes: arr(w.notes).filter(Boolean), garmin: w.garmin || '' };
  }
  return wkParse(s.description || '', sp);
}
function wkParse(text, sport) {
  let t = String(text), garmin = '', m;
  t = t.replace(/\s*\(Garmin:\s*([^)]+)\)\s*/i, (_, g) => { garmin = g.trim(); return ' '; }).trim();
  const tg = [];
  if ((m = t.match(/~\s*([\d,]{3,6})\s*m\b/))) tg.push(['Distance', `${m[1]} m`]);
  const sents = t.split(/(?<=\.)\s+(?=[A-Z(])/).map(x => x.trim()).filter(Boolean);
  const steps = [], notes = [], cond = []; let goal = '';
  for (let x of sents) {
    // Strength/rings: "(1) a + b; (2) c + d ..."
    const sets = [...x.matchAll(/\((\d+)\)\s*([^;()]+?)\s*(?=;|\(\d+\)|\.?$)/g)];
    if (sets.length >= 2) { sets.forEach(k => steps.push(mkStep(sport, { kind: 'set', label: `Superset ${k[1]}`, text: cap1(k[2].replace(/\.$/, '')) }))); continue; }
    let body = x.replace(/\.$/, ''), lab = '';
    const pm = body.match(/^([A-Za-z][^:]{0,40}):\s*(.+)$/); if (pm) { lab = pm[1]; body = pm[2]; }
    if (/supersets?|rounds|reps per/i.test(x) && /^\d/.test(body)) {
      if ((m = body.match(/(\d+)\s*rounds/i))) tg.push(['Rounds', m[1]]);
      if ((m = body.match(/(\d+\s*[-–]\s*\d+|\d+)\s*reps/i))) tg.push(['Reps', dashes(m[1].replace(/\s/g, ''))]);
      if ((m = body.match(/(\d+)\s*supersets?/i))) tg.push(['Supersets', m[1]]);
      if (lab) goal = goal || lab;
      continue;
    }
    const parts = body.split(/;\s*|,\s+(?=~?\d)/).map(p => p.trim()).filter(Boolean);
    const st = parts.filter(p => /^~?\d/.test(p));
    if (st.length && /^~?\d/.test(parts[0]) && st.length >= parts.length - 1) {
      if (lab && !/^(swim|run|bike|ride)\b/i.test(lab)) goal = goal || lab;
      parts.forEach(p => { if (/^~?\d/.test(p)) steps.push(stepOf(p, sport)); else notes.push(cap1(p)); });
      continue;
    }
    // Loose targets in a note ("No aids, RPE 5") belong to the whole session.
    if ((m = x.match(/RPE\s*(\d+(?:\s*[-–]\s*\d+)?)/i))) tg.push(['RPE', dashes(m[1])]);
    (/\bonly after\b|\botherwise\b|\bif not\b|\bmoves? to\b|\bshifts?\b/i.test(x) ? cond : notes).push(x.replace(/\.$/, ''));
  }
  if (steps.length > 2 && steps[steps.length - 1].kind === 'recovery') steps[steps.length - 1].kind = 'cooldown';
  return { goal, tg, steps, cond, notes, garmin };
}
const cap1 = x => x ? x[0].toUpperCase() + x.slice(1) : x;
// "3 x 400 @ 2:00/100 m (CSS+8 s) with 30 s rest" -> amount, target, rest, plus zone/HR/power/RPE read from the text.
function stepOf(p, sport) {
  let x = p.replace(/\.$/, ''), rest = '', target = '', note = '', m;
  const all = p.toLowerCase(), o = {};
  if ((m = p.match(/\bZ([1-5])\b(?!\s*\+)/))) o.zone = 'Z' + m[1];
  if ((m = p.match(/HR\s*(<=|≤|<)\s*(\d{2,3})/i))) o.hr = +m[2];
  else if ((m = p.match(/HR\s*(\d{2,3})\s*[-–]\s*(\d{2,3})/i))) o.hr = [+m[1], +m[2]];
  if ((m = p.match(/(\d{2,3})\s*[-–]\s*(\d{2,3})\s*W\b/))) o.power = [+m[1], +m[2]];
  else if ((m = p.match(/(\d{2,3})\s*W\b/))) o.power = +m[1];
  if (/watts? (are|is) whatever|ignore (the )?watts|no power target/i.test(p)) o.power = ''; // coach says power doesn't matter here
  if ((m = p.match(/RPE\s*(\d+(?:\s*[-–]\s*\d+)?)/i))) o.rpe = m[1].replace(/\s/g, '');
  if ((m = p.match(/(\d:\d\d(?:\s*[-–]\s*\d:\d\d)?)\s*\/\s*(km|100\s*m)/))) o.pace = dashes(m[1].replace(/\s/g, '')) + (m[2] === 'km' ? ' /km' : ' /100m');
  x = x.replace(/\s*\bwith\s+(.+?)\s+rest\b/i, (_, r) => { rest = r; return ''; });
  const at = x.indexOf('@'); if (at >= 0) { target = x.slice(at + 1).trim(); x = x.slice(0, at).trim(); const tc = target.indexOf(', '); if (tc > 0) { note = target.slice(tc + 2); target = target.slice(0, tc); } }
  const cm = x.indexOf(', '); if (cm > 0) { note = [x.slice(cm + 2), note].filter(Boolean).join(', '); x = x.slice(0, cm); }
  // Targets already shown as chips don't need repeating in the note or target text.
  const strip = t => t.replace(/\bHR\s*(<=|≤|<)?\s*\d{2,3}(\s*[-–]\s*\d{2,3})?/gi, '').replace(/\bZ[1-5]\b(?!\s*\+)/g, '').replace(/\d:\d\d(\s*[-–]\s*\d:\d\d)?\s*\/\s*(km|100\s*m)/g, '').replace(/RPE\s*\d+(\s*[-–]\s*\d+)?/gi, '').replace(/^[\s,;·]+|[\s,;·]+$/g, '').replace(/\s*,\s*,/g, ',');
  const tgt = strip(target).replace(/^\(|\)$/g, '');
  note = strip(note);
  const mm = x.match(/^~?((?:\d+\s*[x×]\s*)?\d[\d,.]*(?:\s*(?:min|sec|s|m|km)\b)?)\s*(.*)$/i);
  let amt = mm ? mm[1].replace(/\s*[x×]\s*/, ' × ') : '', label = mm ? strip(mm[2]) : strip(x);
  if (sport === 'swim' && amt && !/[a-z]$/i.test(amt)) amt += ' m';
  const kind = /warm/.test(all) ? 'warmup' : /cool/.test(all) ? 'cooldown' : /drill/.test(all) ? 'drills' : /×| x |@|max|hard|threshold|tempo|interval|effort/.test(all) ? 'work' : /\beasy\b|recover/.test(all) ? 'recovery' : 'steady';
  label = label.replace(/^(warm-?up|cool-?down)\b\s*/i, '').trim();
  const rm = amt.match(/^(\d+)\s*×\s*(.+)$/), reps = rm ? +rm[1] : null, one = rm ? rm[2] : amt;
  const om = one.match(/^([\d,.]+)\s*(min|sec|s|m|km)?$/i), n = om ? parseFloat(om[1].replace(',', '')) : null, u = om ? (om[2] || (sport === 'swim' ? 'm' : 'min')).toLowerCase() : null;
  return mkStep(sport, { ...o, kind, amt, text: label, target: tgt && tgt !== o.pace ? tgt : '', rest: rest ? dashes(rest) : '', note: note ? dashes(note) : '', reps,
    min: u === 'min' ? n : undefined, sec: u === 's' || u === 'sec' ? n : undefined, m: u === 'm' ? n : undefined, km: u === 'km' ? n : undefined });
}
const stepCol = x => x.kind === 'strength' ? 'var(--strength)' : x.kind === 'mobility' ? 'var(--mobility)' : x.z ? ZCOL[x.z] : x.kind === 'warmup' ? ZCOL[1] : x.kind === 'cooldown' || x.kind === 'recovery' ? ZCOL[0] : x.kind === 'drills' ? '#a78bfa' : ZCOL[Math.min(5, Math.round(x.lvl))];
// Intensity graph, like the watch's workout screen: width = time, height = effort, colour = zone.
function wkProfile(steps) {
  const segs = [];
  for (const x of steps) for (let i = 0, t = x.time; i < t.n; i++) {
    segs.push({ d: t.dur, l: x.lvl, c: stepCol(x) });
    if (t.rest && i < t.n - 1) segs.push({ d: t.rest, l: .7, c: '#475569' });
  }
  const tot = segs.reduce((a, s) => a + s.d, 0); if (!tot || segs.length < 2) return '';
  let xx = 0;
  const bars = segs.map(s => { const w = s.d / tot * 100, h = Math.max(10, s.l / 5 * 100); const r = `<rect x="${xx}" y="${100 - h}" width="${Math.max(.3, w - .25)}" height="${h}" rx=".6" fill="${s.c}"/>`; xx += w; return r; }).join('');
  return `<svg class="wprof" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${bars}</svg>`;
}
function wkView(s, compact) {
  const w = wkOf(s);
  if (!w.steps.length && !w.tg.length) return s.description ? `<div class="desc">${esc(s.description)}</div>` : '';
  const col = x => x.kind === 'set' && !x.z ? sc(s.sport) : stepCol(x);
  const chip = ([k, v, c]) => `<span class="sc"${c ? ` style="--zc:${c}"` : ''}><small>${esc(k)}</small>${esc(v)}</span>`;
  return `<div class="wo">
    ${w.goal ? `<div class="wgoal">${esc(w.goal)}</div>` : ''}
    ${w.tg.length ? `<div class="tgs">${w.tg.map(([k, v]) => `<span class="tg"><small>${esc(k)}</small><b>${esc(v)}</b></span>`).join('')}</div>` : ''}
    ${w.steps.length ? wkProfile(w.steps) : ''}
    ${w.steps.length ? `<ol class="stp">${w.steps.map(x => `<li style="--k:${col(x)}"><span class="kl">${esc(x.kl || WK_KIND[x.kind] || '')}</span>
      <div class="sm">${x.amt ? `<b>${esc(x.amt)}</b> ` : ''}${esc(x.text)}</div>
      ${x.ch.length ? `<div class="scs">${x.ch.map(chip).join('')}</div>` : ''}
      ${x.note ? `<div class="sx">${esc(x.note)}</div>` : ''}
      ${x.rest ? `<div class="rs"><span>Rest</span> ${esc(x.rest)}${x.reps > 1 ? ' between reps' : ''}</div>` : ''}</li>`).join('')}</ol>` : ''}
    ${w.cond.map(c => `<div class="cond">${esc(c)}</div>`).join('')}
    ${!compact && w.notes.length ? `<ul class="wn">${w.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
    ${!compact && w.garmin ? `<div class="gm">On your watch: <b>${esc(w.garmin)}</b></div>` : ''}
  </div>`;
}
// ---------- coach review of a done session (session.review) ----------
const VERDICT = { on_target: ['On target', 'var(--green)'], harder: ['Harder than planned', 'var(--bike)'], easier: ['Easier than planned', 'var(--moved)'], partial: ['Partly done', 'var(--yellow)'], missed: ['Missed', 'var(--skipped)'] };
function reviewView(s) {
  const r = s.review; if (!r || typeof r !== 'object') return '';
  const v = VERDICT[r.verdict];
  return `<div class="rv">
    <div class="vh">${v ? `<span class="pill" style="color:${v[1]}">${v[0]}</span>` : ''}${isNum(r.score) ? `<span class="pill" style="color:var(--mute)">${esc(r.score)}/10</span>` : ''}</div>
    ${r.headline ? `<div class="hl">${esc(r.headline)}</div>` : ''}
    ${r.summary ? `<p>${esc(r.summary)}</p>` : ''}
    ${arr(r.went_well).length || arr(r.next_time).length ? `<ul>${arr(r.went_well).map(x => `<li class="g"><i>✓</i>${esc(x)}</li>`).join('')}${arr(r.next_time).map(x => `<li class="n"><i>→</i>${esc(x)}</li>`).join('')}</ul>` : ''}
    <div class="by">Coach review</div>
  </div>`;
}
// ---------- done workouts: per set / lap ----------
// actual.laps (from the coach, out of Garmin): one entry per lap or rep, optionally tied to a planned step.
const clock = t => { t = Math.round(t); const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), ss = String(t % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`; };
const lapSec = l => isNum(l.sec) ? l.sec : isNum(l.min) ? l.min * 60 : null;
const lapKm = l => isNum(l.km) ? l.km : isNum(l.m) ? l.m / 1000 : null;
function lapPace(sp, l) { // s per km (run), s per 100 m (swim), km/h (bike)
  if (sp === 'run' && isNum(l.pace_s_per_km)) return l.pace_s_per_km;
  if (sp === 'swim' && isNum(l.pace_s_per_100m)) return l.pace_s_per_100m;
  const t = lapSec(l), k = lapKm(l); if (!t || !k) return null;
  return sp === 'bike' ? k / (t / 3600) : sp === 'swim' ? t / (k * 10) : t / k;
}
function hrZone(sp, hr) {
  const zs = (sp === 'bike' ? D.zones?.bike?.hr_zones_bpm : null) || D.zones?.run?.hr_zones_bpm; if (!zs || !isNum(hr)) return null;
  for (let z = 5; z >= 1; z--) { const r = zs['z' + z]; if (Array.isArray(r) && hr >= r[0]) return z; } return 1;
}
// Turn a target like [165,172], 135 (max) or "4:30-4:35 /km" into [lo, hi] numbers.
function tRange(v) {
  if (Array.isArray(v) && v.filter(isNum).length === 2) return v;
  if (isNum(v)) return [0, v];
  const t = String(v || ''), p = [...t.matchAll(/(\d+):(\d\d)/g)].map(m => +m[1] * 60 + +m[2]);
  if (p.length) return [p[0], p[1] ?? p[0]];
  const n = [...t.matchAll(/\d{2,3}/g)].map(m => +m[0]); if (!n.length) return null;
  return /≤|<=|</.test(t) ? [0, n[0]] : [n[0], n[1] ?? n[0]];
}
// ✓ in range, ↑ / ↓ outside it (for pace, lower is faster, so the arrow says faster/slower).
function hit(v, rg, isPace) {
  if (!isNum(v) || !rg) return '';
  const tol = isPace ? 2 : 1;
  if (v >= rg[0] - tol && v <= rg[1] + tol) return '<i class="hk ok">✓</i>';
  const hi = v > rg[1];
  return `<i class="hk off">${isPace ? (hi ? 'slower' : 'faster') : hi ? 'above' : 'below'}</i>`;
}
function lapsBlock(s) {
  const L = arr(s.actual?.laps).filter(Boolean); if (!L.length) return '';
  const sp = s.sport, W = s.workout && typeof s.workout === 'object' ? arr(s.workout.steps) : [];
  const zcol = z => z ? ZCOL[z] : '#475569';
  const pf = v => !isNum(v) ? null : sp === 'bike' ? `${r1(v)} km/h` : `${mss(v)} /${sp === 'swim' ? '100m' : 'km'}`;
  // graph: width = lap time, height = avg HR, colour = HR zone; power as a white tick on bike laps
  const tot = L.reduce((a, l) => a + (lapSec(l) || 60), 0), hrs = L.map(l => l.avg_hr).filter(isNum), pws = L.map(l => l.avg_power).filter(isNum);
  const lo = hrs.length ? Math.min(...hrs) - 12 : 0, hi = hrs.length ? Math.max(...hrs) + 4 : 1, phi = pws.length ? Math.max(...pws) * 1.1 : 1;
  let x = 0;
  const bars = L.map(l => { const w = (lapSec(l) || 60) / tot * 100, rest = l.kind === 'rest' || l.kind === 'recovery';
    const h = isNum(l.avg_hr) ? Math.max(8, (l.avg_hr - lo) / (hi - lo) * 100) : 8;
    let r = `<rect x="${x}" y="${100 - h}" width="${Math.max(.3, w - .3)}" height="${h}" rx=".6" fill="${zcol(hrZone(sp, l.avg_hr))}" opacity="${rest ? .45 : 1}"/>`;
    if (isNum(l.avg_power)) { const py = 100 - l.avg_power / phi * 100; r += `<rect x="${x}" y="${py - 1.5}" width="${Math.max(.3, w - .3)}" height="3" fill="#f8fafc"/>`; }
    x += w; return r; }).join('');
  const graph = hrs.length ? `<svg class="wprof lprof" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${bars}</svg>
    <div class="lg" style="margin:4px 0 8px">${[1, 2, 3, 4, 5].map(z => `<span><i style="background:${ZCOL[z]}"></i>Z${z}</span>`).join('')}${pws.length ? '<span><i style="background:#f8fafc"></i>Power</span>' : ''}</div>` : '';
  let n = 0, lastSt = null; const grp = {};
  const rows = L.map((l, i) => {
    const st = isNum(l.step) ? W[l.step - 1] : null, rest = l.kind === 'rest' || l.kind === 'recovery';
    if (!rest) n++;
    const z = hrZone(sp, l.avg_hr), pc = lapPace(sp, l), t = lapSec(l), k = lapKm(l);
    const head = l.label || (st ? (st.label || WK_KIND[st.kind] || '') : rest ? 'Rest' : `Lap ${n}`);
    const tHr = st ? tRange(st.hr_bpm ?? st.hr ?? zoneFill(sp, zNum(st.zone)).hr) : null;
    const tPw = st ? tRange(st.power_w ?? st.power ?? zoneFill(sp, zNum(st.zone)).w) : null;
    const tPc = st && sp !== 'bike' ? tRange(st.pace ?? zoneFill(sp, zNum(st.zone)).pace) : null;
    const tk = [t ? clock(t) : '', isNum(k) ? (sp === 'swim' ? `${Math.round(k * 1000)} m` : `${r1(k)} km`) : ''].filter(Boolean).join(' · ');
    if (rest) { const pr = lastSt ? (isNum(lastSt.rest_sec) ? clock(lastSt.rest_sec) : lastSt.rest || '') : '';
      return `<li class="lrest" style="--k:#475569"><div class="lh"><span class="kl">${esc(l.label || 'Rest')}</span><span class="sx">${[pr ? `plan ${esc(pr)}` : '', isNum(l.avg_hr) ? `HR ${l.avg_hr}` : ''].filter(Boolean).join(' · ')}</span><span class="lt">${tk}</span></div></li>`; }
    if (st) lastSt = st;
    if (st && isNum(l.step)) { const g = grp[l.step] = grp[l.step] || { st, n: 0, ok: 0, chk: 0, hr: [], pc: [], pw: [] }; g.n++; if (isNum(l.avg_hr)) g.hr.push(l.avg_hr); if (isNum(pc)) g.pc.push(pc); if (isNum(l.avg_power)) g.pw.push(l.avg_power);
      const ins = [[sp === 'swim' ? null : l.avg_hr, tHr], [l.avg_power, tPw], [sp !== 'bike' ? pc : null, tPc, true]].filter(([v, r]) => isNum(v) && r); if (ins.length) { g.chk++; if (ins.every(([v, r, ip]) => v >= r[0] - (ip ? 2 : 1) && v <= r[1] + (ip ? 2 : 1))) g.ok++; } }
    // Planned vs actual, one row per measure; a row shows when either side has a value.
    const zf = st ? zoneFill(sp, zNum(st.zone)) : {}, ftp = D.zones?.bike?.ftp_w;
    const P = st ? {
      time: isNum(st.min) ? clock(st.min * 60) : isNum(st.sec) ? clock(st.sec) : null,
      dist: isNum(st.m) ? `${st.m} m` : isNum(st.km) ? `${st.km} km` : null,
      hr: (() => { const v = st.hr_bpm ?? st.hr ?? zf.hr; return v != null && v !== '' ? rng(v, '') : null; })(),
      pw: (() => { const v = st.power_w ?? st.power ?? (Array.isArray(st.pct_ftp) && isNum(ftp) ? st.pct_ftp.map(p => Math.round(p / 100 * ftp)) : null) ?? zf.w; return v != null && v !== '' ? (Array.isArray(v) ? rng(v, 'W') : isNum(v) ? `${v} W` : dashes(v)) : Array.isArray(st.pct_ftp) ? `${st.pct_ftp[0]}–${st.pct_ftp[1]}% FTP` : null; })(),
      pace: st.pace || zf.pace ? dashes(st.pace || zf.pace) : null,
      cad: Array.isArray(st.cadence_rpm) ? `${st.cadence_rpm[0]}–${st.cadence_rpm[1]}` : isNum(st.cadence_rpm) ? String(st.cadence_rpm) : null,
      rpe: st.rpe != null && st.rpe !== '' ? dashes(st.rpe) : null,
      zone: zNum(st.zone) } : {};
    const R = [
      ['Time', P.time, t ? esc(clock(t)) : null],
      ['Distance', P.dist, isNum(k) ? (sp === 'swim' ? `${Math.round(k * 1000)} m` : `${r1(k)} km`) : null],
      ['HR', P.hr ? `${P.zone ? `<span class="zt" style="color:${ZCOL[P.zone]}">Z${P.zone}</span> ` : ''}${esc(P.hr)}` : null, isNum(l.avg_hr) ? `<span style="color:${z ? ZCOL[z] : 'inherit'}">${l.avg_hr}</span>${isNum(l.max_hr) ? ` <small>max ${l.max_hr}</small>` : ''}${hit(l.avg_hr, tHr)}` : null],
      ['Power', P.pw ? esc(P.pw) : null, isNum(l.avg_power) ? `${l.avg_power} W${isNum(l.np) ? ` <small>NP ${l.np}</small>` : ''}${hit(l.avg_power, tPw)}` : null],
      [sp === 'bike' ? 'Speed' : 'Pace', sp === 'bike' ? null : P.pace ? esc(P.pace) : null, isNum(pc) ? `${esc(pf(pc))}${sp !== 'bike' ? hit(pc, tPc, true) : ''}` : null],
      [sp === 'run' ? 'Cadence' : sp === 'swim' ? 'Strokes' : 'RPM', P.cad, isNum(l.cadence) ? String(l.cadence) : null],
      ['Reps', null, isNum(l.reps) ? String(l.reps) : null],
      ['RPE', P.rpe, null]
    ];
    // What matters per sport: run = pace + HR, bike = watts + HR. Time and distance stay in the header line.
    const KEEP = { run: ['Pace', 'HR'], bike: ['Power', 'HR'], swim: ['Pace'] }[sp] || ['HR', 'Reps', 'Time'];
    R.splice(0, R.length, ...KEEP.map(m => R.find(r => r[0] === m)).filter(r => r && (r[1] != null || r[2] != null)));
    const tbl = st ? `<div class="pva"><span></span><b>Planned</b><b>Actual</b>${R.map(([m, p, a]) => `<span class="m">${m}</span><span class="p">${p ?? '—'}</span><span class="a">${a ?? '—'}</span>`).join('')}</div>`
      : `<div class="pva one"><span></span><b>Actual</b>${R.filter(r => r[2] != null).map(([m, , a]) => `<span class="m">${m}</span><span class="a">${a}</span>`).join('')}</div>`;
    return `<li style="--k:${zcol(z)}"><div class="lh"><span class="kl">${esc(head)}</span><span class="lt">${tk}</span></div>${tbl}${l.note ? `<div class="sx">${esc(l.note)}</div>` : ''}</li>`;
  }).join('');
  // One summary per repeated step: how the reps went against the target.
  const sum = Object.values(grp).filter(g => g.n > 1).map(g => `<div class="lsum"><b>${esc(g.st.label || WK_KIND[g.st.kind] || 'Set')} · ${g.n} reps</b>
    <span>${[g.hr.length && sp !== 'swim' ? `avg HR ${Math.round(avg(g.hr))}` : '', g.pw.length ? `avg ${Math.round(avg(g.pw))} W` : '', g.pc.length ? `avg ${esc(pf(avg(g.pc)))}` : ''].filter(Boolean).join(' · ')}</span>
    ${g.chk ? `<span class="${g.ok === g.chk ? 'up' : 'eq'}">${g.ok} of ${g.chk} on target</span>` : ''}</div>`).join('');
  return h3(`Sets and laps · ${L.length}`) + graph + sum + `<ol class="stp laps">${rows}</ol>`;
}
// ---------- climbing: routes and grades (actual.climbs, from Garmin's climbing activity) ----------
// Each climb: { grade, type: "boulder" | "rope", result: "send" | "flash" | "onsight" | "attempt", sec, avg_hr, max_hr, attempts, falls, note }.
// Grades: boulders in V (V4) or Font (6B+); ropes in French (6c+) or YDS (5.11a). Font is turned into V and YDS into French for comparing.
const FR = ['3', '4a', '4b', '4c', '5a', '5b', '5c', '6a', '6a+', '6b', '6b+', '6c', '6c+', '7a', '7a+', '7b', '7b+', '7c', '7c+', '8a', '8a+', '8b', '8b+', '8c', '8c+', '9a', '9a+', '9b'];
const YDS = { '5.6': '4b', '5.7': '4c', '5.8': '5b', '5.9': '5c', '5.10a': '6a', '5.10b': '6a+', '5.10c': '6b', '5.10d': '6b+', '5.11a': '6c', '5.11b': '6c+', '5.11c': '7a', '5.11d': '7a+', '5.12a': '7a+', '5.12b': '7b', '5.12c': '7b+', '5.12d': '7c', '5.13a': '7c+', '5.13b': '8a', '5.13c': '8a+', '5.13d': '8b', '5.14a': '8b+', '5.14b': '8c', '5.14c': '8c+', '5.14d': '9a' };
const FONT = { '3': 0, '4': 0, '4+': 0, '5': 1, '5+': 2, '6A': 3, '6A+': 3, '6B': 4, '6B+': 4, '6C': 5, '6C+': 5, '7A': 6, '7A+': 7, '7B': 8, '7B+': 8, '7C': 9, '7C+': 10, '8A': 11, '8A+': 12, '8B': 13, '8B+': 14, '8C': 15 };
const isBoulder = c => c.type ? /boulder/i.test(c.type) : /^V\d|^\d[ABC]\+?$/.test(String(c.grade || '').trim());
// A climb's grade as a number on one scale per type: V number for boulders, index in FR for ropes. null if unreadable.
function gradeNum(c) {
  const g = String(c.grade || '').trim(); let m;
  if (isBoulder(c)) { if ((m = g.match(/^V(\d{1,2})/i))) return +m[1]; const f = FONT[g.toUpperCase()]; return f ?? null; }
  if (YDS[g.toLowerCase()]) return FR.indexOf(YDS[g.toLowerCase()]);
  const i = FR.indexOf(g.toLowerCase()); return i >= 0 ? i : null;
}
const gradeTxt = (n, boulder) => !isNum(n) ? null : boulder ? `V${Math.round(n)}` : FR[Math.max(0, Math.min(FR.length - 1, Math.round(n)))];
const SENT = /send|sent|flash|onsight|top|done|complete/i;
const climbsOf = s => arr(s.actual?.climbs).filter(Boolean);
// Hardest sent grade in a session, per type. Also used for the grade trend on the Progress tab.
function topSent(s, boulder) {
  const n = climbsOf(s).filter(c => isBoulder(c) === boulder && SENT.test(c.result || '')).map(gradeNum).filter(isNum);
  return n.length ? Math.max(...n) : null;
}
function climbsBlock(s) {
  const C = climbsOf(s); if (!C.length) return '';
  const sends = C.filter(c => SENT.test(c.result || '')).length, bT = topSent(s, true), rT = topSent(s, false);
  const ico = r => /flash|onsight/i.test(r || '') ? '<span style="color:var(--yellow)">⚡</span>' : SENT.test(r || '') ? '<span style="color:var(--green)">✓</span>' : '<span style="color:var(--mute)">○</span>';
  const head = sts([st('Climbs', String(C.length)), st('Sent', `${sends} of ${C.length}`), bT != null ? st('Top boulder', gradeTxt(bT, true)) : '', rT != null ? st('Top route', gradeTxt(rT, false)) : ''].filter(Boolean));
  const rows = C.map((c, i) => `<div class="mini"><span class="mm">${i + 1}</span><span class="tt">${ico(c.result)} <b>${esc(c.grade || '?')}</b> <small class="sub">${esc(isBoulder(c) ? 'boulder' : 'route')}${isNum(c.attempts) && c.attempts > 1 ? ` · ${c.attempts} tries` : ''}${isNum(c.falls) && c.falls ? ` · ${c.falls} falls` : ''}</small>${c.note ? `<br><small class="sub">${esc(c.note)}</small>` : ''}</span><span class="mm">${[isNum(c.sec) ? clock(c.sec) : '', isNum(c.max_hr) ? `max ${c.max_hr}` : isNum(c.avg_hr) ? `HR ${c.avg_hr}` : ''].filter(Boolean).join(' · ')}</span></div>`).join('');
  return h3(`Climbs · ${C.length}`) + head + `<div class="lg" style="margin:6px 0">${'<span>✓ sent</span><span>⚡ flash / onsight</span><span>○ not sent</span>'}</div>` + rows;
}
// Strength for climbers: shown on a climbing session when the coach did not plan a strength block in it.
// The coach can replace these by putting steps with kind "strength" in the session's workout.
const STRENGTH_IDEAS = [
  ['Push-ups or dips', '3 × 8–12', 'Balances all the pulling; protects the shoulders'],
  ['Reverse wrist curls + finger extensions (band)', '2 × 15', 'Antagonists for the forearms; helps elbows'],
  ['Shoulder external rotation (band)', '2 × 12 each side', 'Rotator cuff health'],
  ['Hollow body hold or hanging knee raises', '3 × 20–30 s / 8–10', 'Core tension for steep moves'],
  ['Single-leg squat or step-ups', '2 × 8 each leg', 'Legs and balance; also helps running'],
];
function strengthIdeas(s) {
  if (s.sport !== 'climb') return '';
  if (arr(s.workout?.steps).some(x => x && (x.kind === 'strength' || x.kind === 'hangboard'))) return '';
  return h3('Strength after climbing') + `<p class="sub" style="margin:0 0 6px">15–20 min after climbing, 2–3 times a week. Your coach can replace these with a plan of its own.</p>`
    + STRENGTH_IDEAS.map(([n, d, w]) => `<div class="mini"><span class="dot" style="background:var(--strength)"></span><span class="tt">${esc(n)}<br><small class="sub">${esc(w)}</small></span><span class="mm">${esc(d)}</span></div>`).join('');
}
function sesCard(s, full = true) {
  const a = s.actual || null, q = isQ(s);
  const cl = climbsOf(s), bT = cl.length ? topSent(s, true) : null, rT = cl.length ? topSent(s, false) : null;
  const bits = a ? [['Time', hm(a.min), 'min'], ['Climbs', cl.length ? `${cl.filter(c => SENT.test(c.result || '')).length}/${cl.length} sent` : null, 'sends'], ['Top', [gradeTxt(bT, true), gradeTxt(rT, false)].filter(Boolean).join(' · ') || null, bT != null ? 'top_boulder' : 'top_rope'], ['Distance', isNum(a.km) ? `${a.km} km` : null, 'km'], [paceLbl(s.sport), smFmt(s.sport, 'pace', paceOf(s)), 'pace'], ['Avg HR', isNum(a.avg_hr) ? `${a.avg_hr} bpm` : null, 'avg_hr'], ['Power', isNum(a.avg_power) ? `${a.avg_power} W` : null, 'avg_power'], ['Load', isNum(a.load) ? a.load : null, 'load']].filter(x => x[1] != null) : [];
  return `<article class="ses${q ? ' isq' : ''}"${ddA('s:' + sesId(s))}>
    <div class="h"><span class="chip" style="--c0:${sc(s.sport)}"><span class="dot"></span>${esc(SPORT_NAME[s.sport] || s.sport || 'Session')}</span>
      <span class="pill s-${STATUS.includes(s.status) ? s.status : 'planned'}">${esc(s.status || 'planned')}</span>${q ? '<span class="pill q">Quality</span>' : ''}
      <span class="time">${s.start ? esc(s.start) + (s.end ? '–' + esc(s.end) : '') : ''}${isNum(s.planned_min) ? ' · ' + hm(s.planned_min) : ''}</span>${wxChip(s)}</div>
    <div class="ti">${esc(s.title || 'Untitled session')}</div>${(n => n ? `<p class="hotl">${ico(SUN, 'var(--st-tired)', 16)}<span>${esc(n)}</span></p>` : '')(heatNote(s, wxFor(s)))}
    ${full && s.status !== 'done' ? wkView(s, full === 'compact') : full && s.review?.headline ? `<div class="rvs">${VERDICT[s.review.verdict] ? `<span class="pill" style="color:${VERDICT[s.review.verdict][1]}">${VERDICT[s.review.verdict][0]}</span>` : ''}<b>${esc(s.review.headline)}</b></div>` : full && s.description ? `<div class="desc2">${esc(s.description)}</div>` : ''}
    ${bits.length ? `<div class="act">${bits.map(([k, v, m]) => `<span class="lk"${ddA(`sm:${s.sport}:${m}`)}>${esc(k)} <b>${esc(v)}</b></span>`).join('')}${arr(a.laps).length && !cl.length ? `<span class="lpk">${arr(a.laps).length} laps ›</span>` : ''}</div>` : (s.status === 'done' ? '<div class="act"><span class="nd">No activity data synced</span></div>' : '')}
  </article>`;
}

// ---------- screens ----------
function delta(v, base, unit, goodUp) {
  if (!isNum(v) || !isNum(base)) return '<span class="d eq">No baseline</span>';
  const d = Math.round((v - base) * 10) / 10;
  const cls = d === 0 ? 'eq' : (d > 0) === goodUp ? 'up' : 'dn';
  return `<span class="d ${cls}">${d > 0 ? '+' : ''}${d}${unit} vs ${esc(Math.round(base * 10) / 10)}${unit}</span>`;
}
function tile(k, v, unit, sub, dd) {
  return `<div class="card"${dd ? ddA(dd) : ''}><div class="k">${k}</div><div class="v">${v == null ? ND : esc(v) + (unit ? `<small>${unit}</small>` : '')}</div><div>${sub || ''}</div></div>`;
}
function scrToday() {
  const t = today(), dy = D.daily.find(x => x.date === t) || null, ld = dy || lastDaily();
  const m = dy || {};
  const fl = FLAGS.includes(m.readiness_flag) ? m.readiness_flag : 'none';
  const ftxt = { green: 'Ready to train', yellow: 'Train with care', red: 'Prioritise recovery', none: 'No readiness data yet' }[fl];
  const fcol = { green: 'var(--green)', yellow: 'var(--yellow)', red: 'var(--red)', none: 'var(--faint)' }[fl];
  const sess = D.sessions.filter(s => s.date === t);
  const next = D.sessions.find(s => s.date > t && s.status === 'planned');
  const b = D.baselines || {};
  const mx = (l, v, sub, dd) => `<div${ddA(dd)}><small>${l}</small><b>${v ?? '—'}</b><span>${sub || '&nbsp;'}</span></div>`;
  const hrvD = isNum(m.hrv_overnight_ms) && isNum(m.hrv_7d_ms) ? Math.round(m.hrv_overnight_ms - m.hrv_7d_ms) : null;
  return `<div class="rf"><div><h1>Today</h1><p class="h1s">${esc(fd(t, { weekday: 'long', day: 'numeric', month: 'long' }))}</p></div>${hasSess() ? `<div style="text-align:right">${refreshBtn()}${gsTxt()}</div>` : ''}</div>
  ${massCard()}
  ${todayFood()}
  <h2>Recovery</h2>
  <section class="card rd">
    <div class="rt"${ddA('m:training_readiness')}><div class="ring" style="--p:${isNum(m.training_readiness) ? m.training_readiness : fl !== 'none' ? 100 : 0};--c:${fcol}"><b${!isNum(m.training_readiness) && fl !== 'none' ? ` style="color:${fcol}"` : ''}>${isNum(m.training_readiness) ? esc(m.training_readiness) : { green: '✓', yellow: '!', red: '!', none: '—' }[fl]}</b></div>
      <div><div class="rl">${ftxt}</div><div class="rs2">${m.training_status ? esc(cap1(String(m.training_status).toLowerCase())) : !dy && ld ? `Last Garmin sync ${esc(fd(ld.date))}` : 'Readiness'}</div></div></div>
    ${m.note ? `<p class="note">${esc(m.note)}</p>` : ''}
    <div class="mx">
      ${mx('Sleep', isNum(m.sleep_hours) ? esc(hh(m.sleep_hours)) : null, isNum(m.sleep_score) ? `score ${esc(m.sleep_score)}` : '', 'm:sleep_hours')}
      ${mx('HRV', isNum(m.hrv_overnight_ms) ? esc(m.hrv_overnight_ms) : null, hrvD != null ? `${hrvD >= 0 ? '+' : ''}${hrvD} vs 7d` : 'ms', 'm:hrv_overnight_ms')}
      ${mx('Resting HR', isNum(m.rhr_bpm) ? esc(m.rhr_bpm) : null, isNum(b.rhr_28d) && isNum(m.rhr_bpm) ? (d => `${d >= 0 ? '+' : ''}${d} vs 28d`)(Math.round(m.rhr_bpm - b.rhr_28d)) : 'bpm', 'm:rhr_bpm')}
      ${mx('Battery', isNum(m.body_battery_charged) ? '+' + esc(m.body_battery_charged) : null, 'charged', 'm:body_battery_charged')}
    </div>
  </section>
  ${ld && !isNum(ld.sleep_hours) ? `<div class="warn" role="status">${ico(WARN_ICO, 'var(--yellow)', 20)}<span><b>No sleep data</b> for ${esc(dayAgo(ld.date))}. Check that the watch synced.</span></div>` : ''}
  ${painAlert()}
  ${formCard()}
  <h2>${sess.length > 1 ? 'Today’s training' : 'Today’s workout'}</h2>
  ${sess.length ? sess.map(s => sesCard(s)).join('') : '<div class="empty">Rest day. Recover well.</div>'}
  ${next ? `<h2>Up next <span class="h2s">${esc(dayWord(next.date))}</span></h2><div class="nx">${sesCard(next, 'compact')}</div>` : ''}
  ${latestPlanReason()}${adherCard()}${weekGlance()}`;
}
// ---------- body weight (daily[].weight_kg) and the mass-gain target (plan.nutrition) ----------
const weights = () => D.daily.filter(x => isNum(x.weight_kg) && x.date <= today()).map(x => ({ date: x.date, v: x.weight_kg }));
const kgw = v => isNum(v) ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}` : null;
const bandTxt = b => b.hi - b.lo < .05 ? `${b.lo.toFixed(1)} kg` : `${b.lo.toFixed(1)}–${b.hi.toFixed(1)} kg`;
// Target rate on a date in kg/week: hold (0) before bulk_from, then bulk_rate_kg_per_month per week. null without a plan.
function targetRate(date) {
  const n = D.plan?.nutrition, r = arr(n?.bulk_rate_kg_per_month);
  if (!pd(n?.bulk_from) || !isNum(r[0]) || !isNum(r[1])) return null;
  return date < n.bulk_from ? [0, 0] : [r[0] * 7 / 30.44, r[1] * 7 / 30.44];
}
const rateTxt = tr => !tr ? null : tr[1] > 0 ? `${kgw(tr[0])} to ${kgw(tr[1])}` : 'Hold';
function massCard() {
  const W = weights(), bulk = bulkTxt(); if (!W.length && !bulk) return '';
  const t = today(), last = W[W.length - 1], ma = Calc.movingAvg(W), a7 = ma[ma.length - 1], rate = Calc.rateKgPerWeek(W);
  const band = Calc.targetBand(D.plan?.nutrition, W, t), tr = targetRate(t);
  const ok = isNum(rate) && tr && tr[1] > 0 ? rate >= tr[0] && rate <= tr[1] : null;
  return `<section class="card mass"${ddA('m:weight_kg')}>
    <div class="k">Body weight${last ? ' · ' + esc(dayAgo(last.date)) : ''}</div>
    <div class="v">${last ? esc(last.v.toFixed(1)) + '<small>kg</small>' : ND}</div>
    <div class="mx3">
      <div><small>7-day avg</small><b>${isNum(a7) ? a7.toFixed(1) : '—'}</b><span>kg</span></div>
      <div><small>Rate</small><b${ok == null ? '' : ` style="color:${ok ? 'var(--green)' : 'var(--yellow)'}"`}>${kgw(rate) ?? '—'}</b><span>kg / week</span></div>
      <div><small>Target</small><b>${esc(rateTxt(tr) ?? '—')}</b><span>${band ? esc(bandTxt(band)) + ' today' : 'kg / week'}</span></div>
    </div>
    ${bulk ? `<p class="mcd">${esc(bulk)}</p>` : ''}
  </section>`;
}
// Food targets: the day's nutrition.targets, else plan.nutrition.
function nutTargets(n) {
  const t = n?.targets || {}, p = D.plan?.nutrition || {};
  return { kcal: isNum(t.kcal_in) ? t.kcal_in : isNum(p.kcal_target) ? p.kcal_target : null, protein: isNum(t.protein_g) ? t.protein_g : isNum(p.protein_target_g) ? p.protein_target_g : null };
}
const vsBar = (l, v, tg, u) => `<div class="nb"><div class="nbl"><span>${l}</span><b>${kc(v) ?? '—'}<small> ${u}${isNum(tg) ? ` of ${kc(tg)}` : ''}</small></b></div><div class="track"><i style="width:${isNum(v) && isNum(tg) && tg > 0 ? Math.min(100, v / tg * 100) : 0}%;background:var(--tint)"></i></div></div>`;
function todayFood() {
  const x = D.daily.find(d => d.date === today()), n = x?.nutrition && typeof x.nutrition === 'object' ? x.nutrition : null, T = nutTargets(n);
  if (!n && T.kcal == null && T.protein == null) return '';
  return `<h2>Today’s food</h2><a class="card fdc" href="#food">${vsBar('Calories', n?.kcal_in, T.kcal, 'kcal')}${vsBar('Protein', n?.protein_g, T.protein, 'g')}${n ? '' : '<p class="sub" style="margin:8px 0 0">Nothing logged yet today.</p>'}</a>`;
}
// A red alert when the latest hangboard session had finger pain (any value above 0).
function painAlert() {
  const S = arr(D.hangboard?.sessions).filter(x => x && pd(x.date)).sort((a, b) => a.date.localeCompare(b.date)), l = S[S.length - 1];
  if (!l || !isNum(l.finger_pain) || l.finger_pain <= 0) return '';
  return `<div class="alert" role="alert">${ico(WARN_ICO, 'var(--red)', 20)}<span><b>Finger pain ${esc(l.finger_pain)}/10</b> on the last hangboard session (${esc(fd(l.date, { day: 'numeric', month: 'short' }))}). ${esc(D.hangboard.rule || 'Stop hangboarding and tell the coach.')}</span></div>`;
}
// "Tomorrow", or the weekday and date for later days.
function dayWord(d) {
  const t = today(), tm = ymd(addD(pd(t), 1));
  return d === tm ? 'Tomorrow' : fd(d, { weekday: 'long', day: 'numeric', month: 'short' });
}
// This week at a glance on Today: total done vs target, then sessions done per slot or sport. Taps open the week.
function weekGlance() {
  const n = curWeekNo(), [a, b] = weekRange(n), w = D.weeks.find(x => x.week === n);
  if (!a) return '';
  const ss = sesIn(a, b);
  const totP = ss.reduce((x, s) => x + (isNum(s.planned_min) ? s.planned_min : 0), 0), totD = ss.reduce((x, s) => x + doneMin(s), 0);
  const tgt = isNum(w?.target_hours) ? w.target_hours * 60 : null, ref = tgt || totP || 0, pct = ref ? Math.round(totD / ref * 100) : null;
  return `<h2>This week <span class="h2s">Week ${esc(n)}</span>${isDeload(w) ? ' <span class="pill dl">Deload</span>' : ''}</h2>
  <div class="card"${ddA('wk:' + n)}>
    <div class="k">Done</div>
    <div class="v">${esc(hrs(totD))}${pct != null ? `<small>· ${pct}% of ${tgt ? 'target' : 'planned'}</small>` : ''}</div>
    <div class="d eq" style="margin-top:2px">${tgt ? `target ${esc(hrs(tgt))} · ` : ''}${esc(hrs(totP))} planned</div>
    ${ref ? `<div class="meter" style="margin:10px 0 6px"><i style="width:${Math.min(100, totD / ref * 100)}%;background:var(--done)"></i></div>` : ''}
    ${planRows(ss, w)}
  </div>`;
}
// Sessions done / planned per slot (sessions[].slot) or, without one, per sport.
// ---------- plan adherence (past planned sessions) ----------
let ADH_META = null;
function adherCache() {
  if (ADH_META || typeof Adherence === 'undefined' || !D) return ADH_META;
  const t = Adherence.jerusalemToday(), since7 = ymd(addD(pd(t), -7));
  const full = Adherence.adherence(D.sessions, t);
  const week = Adherence.adherence(D.sessions, t, { since: since7 });
  const map = new Map();
  for (const d of full.days) for (const it of d.items) map.set(`${it.date}\t${it.start}\t${it.sport}`, it);
  const judged = week.summary.done + week.summary.partial + week.summary.missed;
  ADH_META = { map, summary: week.summary, show: judged > 0 || week.summary.planned_min > 0 };
  return ADH_META;
}
function adherBadge(date, start, sport) {
  const t = typeof Adherence !== 'undefined' ? Adherence.jerusalemToday() : today();
  if (!date || date >= t) return '';
  const c = adherCache(); if (!c) return '';
  const it = c.map.get(`${date}\t${start || ''}\t${sport || ''}`);
  if (!it) return '';
  if (it.status === 'missed') return '<span class="pill adh ad-m">Missed</span>';
  if (it.status === 'partial') return `<span class="pill adh ad-p">Partial ${Math.round((it.ratio || 0) * 100)}%</span>`;
  if (it.status === 'extra') return '<span class="pill adh ad-x">Extra</span>';
  return '';
}
function adherCard() {
  const c = adherCache(); if (!c || !c.show) return '';
  const s = c.summary;
  return `<div class="card adher"><div class="k">Last 7 days</div>
    <p class="adh-line">Done ${esc(s.done)} · Partial ${esc(s.partial)} · Missed ${esc(s.missed)} · Extra ${esc(s.extra)}</p>
    <p class="sub" style="margin:6px 0 0">${esc(hrs(s.done_min) ?? '—')} done of ${esc(hrs(s.planned_min) ?? '—')} planned</p></div>`;
}
function latestPlanReason() {
  const u = UPD.find(x => x.mode === 'plan');
  const reason = u?.summary?.reason;
  return typeof reason === 'string' && reason.trim() ? `<p class="sub plan-reason">${esc('Plan updated: ' + reason.trim())}</p>` : '';
}

function planRows(ss, w, link) {
  const ord = r => SPORTS.includes(r.sport) ? SPORTS.indexOf(r.sport) : SPORTS.length;
  const rows = Calc.weekPlanVsDone(ss, w?.slot_minutes).sort((x, y) => ord(x) - ord(y) || x.key.localeCompare(y.key));
  return rows.map(r => `<div class="srow${link && r.sport ? ' lk' : ''}"${link && r.sport ? ddA('sp:' + r.sport) : ''}><span class="chip" style="--c0:${sc(r.sport)}"><span class="dot"></span>${esc(spName(r.key))}</span>
    <div class="track"><i class="pl" style="width:100%;background:${sc(r.sport)}"></i><i style="width:${Math.min(100, r.done / r.planned * 100)}%;background:${sc(r.sport)}"></i></div>
    <span class="n"><b>${r.done}</b> / ${r.planned}${r.done >= r.planned ? ' <span class="ok">✓</span>' : ''}</span></div>`).join('') || '<div class="nd">No sessions this week</div>';
}

function scrWeek() {
  const cur = curWeekNo(), maxW = D.weeks.length ? D.weeks[D.weeks.length - 1].week : cur;
  const n = weekSel ?? cur;
  const [a, b] = weekRange(n), w = D.weeks.find(x => x.week === n), ph = phaseById(w?.phase);
  const ss = a ? sesIn(a, b) : [];
  const totP = ss.reduce((x, s) => x + (isNum(s.planned_min) ? s.planned_min : 0), 0), totD = ss.reduce((x, s) => x + doneMin(s), 0);
  const tgt = isNum(w?.target_hours) ? w.target_hours * 60 : null;
  const t = today(), days = [];
  for (let i = 0; i < 7 && a; i++) days.push(ymd(addD(pd(a), i)));
  return `<div class="wnav"><button data-wk="${n - 1}" ${n <= 1 ? 'disabled' : ''} aria-label="Previous week">‹</button>
    <div class="mid"><b>Week ${n}${isDeload(w) ? ' <span class="pill dl">Deload</span>' : ''}</b><span class="sub">${a ? esc(fd(a, { day: 'numeric', month: 'short' })) + ' – ' + esc(fd(b, { day: 'numeric', month: 'short' })) : ''}${ph ? ' · ' + esc(ph.name) : ''}</span></div>
    <button data-wk="${n + 1}" ${n >= maxW ? 'disabled' : ''} aria-label="Next week">›</button></div>
  ${latestPlanReason()}${adherCard()}
  ${n !== cur ? `<p style="text-align:center;margin:0 0 8px"><button class="btn ghost" data-wk="${cur}">Back to this week</button></p>` : ''}
  ${(() => { const ref = tgt || totP || 0, pct = ref ? Math.round(totD / ref * 100) : null; return `<div class="card" style="margin:10px 0"${ddA('wk:' + n)}>
    <div class="k">Done this week</div>
    <div class="v">${esc(hrs(totD))}${pct != null ? `<small>· ${pct}% of ${tgt ? 'target' : 'planned'}</small>` : ''}</div>
    <div class="d eq" style="margin-top:2px">of ${esc(hrs(totP))} planned${tgt ? ` · target ${esc(hrs(tgt))}` : ''}</div>
    ${ref ? `<div class="meter" style="margin-top:10px"><i style="width:${Math.min(100, totD / ref * 100)}%;background:var(--done)"></i></div>` : ''}
  </div>`; })()}
  <div class="card"><div class="k" style="margin-bottom:4px">Sessions done / planned, by type</div>
    ${planRows(ss, w, true)}
  </div>
  <h2>Days</h2>
  ${days.map(dd => { const ds = ss.filter(s => s.date === dd), d = pd(dd); return `<div class="day${dd === t ? ' today' : ''}"><div class="dl lk"${ddA('day:' + dd)}>${d.getDate()}<small>${d.toLocaleDateString('en-GB', { weekday: 'short' })}</small></div>
    <div>${ds.length ? ds.map(s => `<div class="mini lk"${ddA('s:' + sesId(s))}><span class="dot" style="background:${sc(s.sport)}"></span><span class="tt">${esc(s.title ? (SPORT_ICON[s.sport] ? SPORT_ICON[s.sport] + ' ' : '') + s.title : SPORT_NAME[s.sport] || 'Session')}${isQ(s) ? ' <span class="pill q">Quality</span>' : ''}</span><span class="mm">${hm(s.status === 'done' && isNum(s.actual?.min) ? s.actual.min : s.planned_min) ?? ''}</span>${adherBadge(dd, s.start, s.sport)}<span class="pill s-${STATUS.includes(s.status) ? s.status : 'planned'}">${esc(s.status || 'planned')}</span></div>`).join('') : '<span class="nd">Rest</span>'}</div></div>`; }).join('')}`;
}

// ---------- goals (plan.goals) and the nutrition plan (plan.nutrition) ----------
function goalsBlock() {
  const pr = g => isNum(g.priority) ? g.priority : Infinity;
  const G = arr(D.plan?.goals).filter(g => g && typeof g === 'object').sort((a, b) => pr(a) - pr(b));
  if (!G.length) return '';
  return `<div class="lgrp">${G.map(g => { const det = [isNum(g.weight_kg) ? `${g.weight_kg} kg` : '', isNum(g.height_cm) ? `${g.height_cm} cm` : ''].filter(Boolean).join(' · ');
    return `<div class="meal"><div><b>${esc(g.goal || 'Goal')}</b>${det ? `<p>${esc(det)}</p>` : ''}</div>${isNum(g.priority) ? `<em>#${esc(g.priority)}</em>` : ''}</div>`; }).join('')}</div>`;
}
function nutPlanBlock() {
  const n = D.plan?.nutrition; if (!n || typeof n !== 'object') return '';
  const r = arr(n.bulk_rate_kg_per_month);
  return `<div class="card">${n.note ? `<p class="note" style="margin:0">${esc(n.note)}</p>` : ''}${sts([
    st('Mass gain from', pd(n.bulk_from) ? fd(n.bulk_from, { day: 'numeric', month: 'short', year: 'numeric' }) : null, null, esc(bulkTxt())),
    st('Calories', isNum(n.kcal_target) ? `${kc(n.kcal_target)} kcal` : null), st('Protein', isNum(n.protein_target_g) ? `${n.protein_target_g} g` : null),
    st('Rate', isNum(r[0]) && isNum(r[1]) ? `+${r[0]}–${r[1]} kg / month` : null),
    ...(isNum(n.start_weight_kg) ? [st('Start weight', `${n.start_weight_kg} kg`)] : [])])}</div>`;
}
const phaseList = () => D.phases.map(p => `<div class="mini lk"${ddA('ph:' + p.id)}><span class="dot" style="background:${phCol(p.id)}"></span><span class="tt">${esc(p.name)}</span><span class="mm">W${esc(p.week_from)}–${esc(p.week_to)}</span><span class="mm">${esc(fd(p.start, { day: 'numeric', month: 'short' }))}</span></div>`).join('') || '<div class="nd">No phases yet.</div>';
function ddGoals() {
  return ddH(esc(D.plan?.name || 'Goals'), esc(bulkTxt()))
    + h3('Goals') + (goalsBlock() || '<div class="nd">No goals set by the coach yet.</div>')
    + h3('Nutrition plan') + (nutPlanBlock() || '<div class="nd">No nutrition plan yet.</div>')
    + h3('Phases') + phaseList()
    + (hasRace() ? `<p><button class="btn ghost"${ddA('race')}>${esc(D.plan.race.name || 'Race')} ›</button></p>` : '');
}
function scrPlan() {
  const cur = curWeekNo(), W = D.weeks;
  const gl = (goalsBlock() ? `<h2>Goals</h2>${goalsBlock()}` : '') + (nutPlanBlock() ? `<h2>Nutrition plan</h2>${nutPlanBlock()}` : '');
  if (!W.length) return `<h1>Full plan</h1>${gl}<div class="empty" style="margin-top:12px">The coach has not sent the week plan yet.</div>`;
  const mxH = Math.max(1, ...W.map(w => wkHours(w) ?? 0));
  const ph = D.phases.length ? D.phases : [], phTot = ph.reduce((a, p) => a + ((p.week_to - p.week_from + 1) || 1), 0) || 1;
  return `<h1>${esc(D.plan?.name || 'Full plan')}</h1>
  <p class="sub">${esc(fd(D.plan?.start_date, { day: 'numeric', month: 'short', year: 'numeric' }))} → ${esc(fd(D.plan?.horizon_end, { day: 'numeric', month: 'short', year: 'numeric' }))}${hasRace() ? ` · Race: ${esc(D.plan.race.name || '')} ${esc(fd(D.plan.race.date, { day: 'numeric', month: 'short', year: 'numeric' }))}` : ''}</p>
  ${gl}
  <h2>Weeks</h2>
  <div class="phases">${ph.map(p => { const n = (p.week_to - p.week_from + 1) || 1, narrow = n / phTot < 0.25, nm = String(p.name ?? p.id ?? ''); return `<div${narrow ? ' class="nar"' : ''} style="flex:${n};background:${phCol(p.id)}" title="${esc(nm)}"${ddA('ph:' + p.id)}><b>${esc(narrow ? nm.slice(0, 3) : nm)}</b>${narrow ? '' : `W${esc(p.week_from)}–${esc(p.week_to)}`}</div>`; }).join('')}</div>
  ${ph.some(p => ((p.week_to - p.week_from + 1) || 1) / phTot < 0.25) ? `<p class="sub">${ph.map(p => esc(p.name) + ' W' + esc(p.week_from) + '–' + esc(p.week_to)).join(' · ')}</p>` : ''}
  <div class="bars" aria-label="Planned hours per week">${W.map(w => `<i class="${isDeload(w) ? 'rc' : ''}${w.week === cur ? ' cur' : ''}" style="height:${(wkHours(w) ?? 0) / mxH * 100}%;background:${phCol(w.phase)}" title="Week ${w.week}: ${wkHours(w) != null ? hh(wkHours(w)) : 'no plan'}"${ddA('wk:' + w.week)}></i>`).join('')}</div>
  <div class="lg"><span>Bar height = planned hours</span><span>Striped = deload week</span><span>Outlined = this week</span></div>
  ${ph.map(p => `<h2>${esc(p.name)} <span class="sub">${esc(fd(p.start, { day: 'numeric', month: 'short' }))} – ${esc(fd(p.end, { day: 'numeric', month: 'short' }))}</span></h2>
    ${W.filter(w => w.phase === p.id).map(w => weekRow(w, cur, mxH)).join('')}`).join('')}
  ${W.filter(w => !ph.some(p => p.id === w.phase)).map(w => weekRow(w, cur, mxH)).join('')}
  <h2>More</h2>
  <div class="lgrp"><a class="lrow" href="#tests">Zones and tests</a><a class="lrow" href="#log">Coach log and data</a></div>`;
}
function weekRow(w, cur, mxH) {
  const open = planOpen === w.week;
  let x = '';
  if (open) {
    const [a, b] = weekRange(w.week), ss = a ? sesIn(a, b) : [];
    const sm = w.slot_minutes || {};
    x = `<div class="wkx">${Object.keys(sm).length ? `<div class="lg" style="margin-bottom:10px">${Object.keys(sm).map(k => `<span><i style="background:${sc(SPORTS.includes(k) ? k : slotSport(k))}"></i>${esc(spName(k))} ${hm(sm[k]) ?? '—'}</span>`).join('')}</div>` : ''}
      ${ss.length ? ss.map(s => `<div class="mini lk"${ddA('s:' + sesId(s))}><span class="dot" style="background:${sc(s.sport)}"></span><span class="mm">${esc(fd(s.date, { weekday: 'short' }))}</span><span class="tt">${esc(s.title || '')}${isQ(s) ? ' <span class="pill q">Quality</span>' : ''}</span><span class="mm">${hm(s.planned_min) ?? ''}</span>${adherBadge(s.date, s.start, s.sport)}<span class="pill s-${STATUS.includes(s.status) ? s.status : 'planned'}">${esc(s.status || 'planned')}</span></div>`).join('') : '<span class="nd">Sessions not planned yet. The coach plans them closer to the week.</span>'}
      <p style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn ghost" data-goweek="${w.week}">Open in week view</button><button class="btn ghost"${ddA('wk:' + w.week)}>Week details ›</button></p></div>`;
  }
  const hrsW = wkHours(w);
  return `<button class="wk${w.week === cur ? ' cur' : ''}" data-pw="${w.week}" aria-expanded="${open}"><span class="wn">W${esc(w.week)}</span>
    <span><span class="wd">${esc(fd(w.start, { day: 'numeric', month: 'short' }))}${isDeload(w) ? ' · <span class="rec">Deload</span>' : ''}</span><div class="hb" style="width:${(hrsW ?? 0) / mxH * 100}%;background:${phCol(w.phase)}"></div></span>
    <span class="hh">${hrsW != null ? esc(hh(hrsW)) : '—'}</span></button>${x}`;
}

// ---------- charts ----------
function niceTicks(lo, hi, n = 4) {
  const span = hi - lo || 1, step0 = span / n, mag = 10 ** Math.floor(Math.log10(step0)), st = [1, 2, 2.5, 5, 10].map(x => x * mag).find(x => x >= step0);
  const out = []; for (let v = Math.ceil(lo / st) * st; v <= hi + 1e-9; v += st) out.push(+v.toFixed(6)); return out;
}
function lineSvg(W, H, xs, series, opt = {}) {
  const L = 34, R = 8, T = 8, B = 22, iw = W - L - R, ih = H - T - B;
  const all = series.flatMap(s => (s.vals || []).concat(s.flat != null ? [s.flat] : [], s.lo || [])).filter(isNum);
  if (!all.length || xs.length < 1) return `<text x="${W / 2}" y="${H / 2}" fill="var(--faint)" text-anchor="middle" font-size="13">No data in this range</text>`;
  let lo = Math.min(...all), hi = Math.max(...all); const pad = (hi - lo) * .12 || 2; lo -= pad; hi += pad; if (opt.zero) lo = 0;
  const hasBars = series.some(s => s.bars); // bars need half a slot of room at each end
  const X = i => L + (xs.length === 1 ? iw / 2 : hasBars ? (i + .5) / xs.length * iw : i / (xs.length - 1) * iw), Y = v => opt.inv ? T + (v - lo) / (hi - lo) * ih : T + ih - (v - lo) / (hi - lo) * ih;
  let g = niceTicks(lo, hi).map(v => `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="${L - 6}" y="${Y(v) + 4}" fill="var(--faint)" font-size="11" text-anchor="end">${esc(opt.fmt ? opt.fmt(v) : v)}</text>`).join('');
  const nl = Math.min(W < 520 ? 3 : 5, xs.length); // never more labels than points
  for (let k = 0; k < nl; k++) { const i = nl > 1 ? Math.round(k / (nl - 1) * (xs.length - 1)) : 0; g += `<text x="${X(i)}" y="${H - 4}" fill="var(--faint)" font-size="11" text-anchor="${nl === 1 ? 'middle' : k === 0 ? 'start' : k === nl - 1 ? 'end' : 'middle'}">${esc(opt.xl ? opt.xl[i] : fd(xs[i], { day: 'numeric', month: 'short' }))}</text>`; }
  for (const s of series) {
    if (!s.vals && !isNum(s.flat)) continue; // e.g. a baseline the coach has not set
    if (s.lo) { // a band between s.lo and s.vals; a zero-height band still shows as a line
      let seg = [];
      const pt = (i, v) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`;
      const flush = () => { if (seg.length) g += `<path d="M${seg.map(i => pt(i, s.vals[i])).join('L')}L${seg.slice().reverse().map(i => pt(i, s.lo[i])).join('L')}Z" fill="${s.color}" fill-opacity=".18" stroke="${s.color}" stroke-opacity=".55" stroke-width="1"/>`; seg = []; };
      s.vals.forEach((v, i) => { if (isNum(v) && isNum(s.lo[i])) seg.push(i); else flush(); }); flush();
      continue;
    }
    if (s.flat != null && isNum(s.flat)) {
      const fy = Y(s.flat);
      if (s.band) g += `<rect x="${L}" y="${fy}" width="${iw}" height="${Math.max(0, T + ih - fy)}" fill="${s.band}" opacity=".13"/>`;
      g += `<line x1="${L}" x2="${W - R}" y1="${fy}" y2="${fy}" stroke="${s.color}" stroke-dasharray="4 4" stroke-width="1.5" opacity=".8"/>`;
      if (s.fl) g += `<text x="${W - R}" y="${fy - 5}" fill="${s.color}" font-size="11" font-weight="600" text-anchor="end" stroke="var(--panel)" stroke-width="4" paint-order="stroke">${esc(s.fl)}</text>`;
      continue;
    }
    if (s.bars) { const bw = Math.max(1, iw / xs.length * .7); s.vals.forEach((v, i) => { if (!isNum(v)) return; g += `<rect x="${X(i) - bw / 2}" y="${Y(v)}" width="${bw}" height="${Math.max(0, T + ih - Y(v))}" rx="1.5" fill="${s.bc ? s.bc(v) : s.color}" opacity=".8"/>`;
      if (s.lab && xs.length <= 14) g += `<text x="${X(i)}" y="${Y(v) - 4}" fill="var(--ink)" font-size="11" font-weight="600" text-anchor="middle">${esc((s.f || (v => r1(v)))(v))}</text>`; }); continue; }
    if (s.line !== false) {
      let d = '', on = false; s.vals.forEach((v, i) => { if (isNum(v)) { d += `${on ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`; on = true; } else if (s.join === false) on = false; });
      g += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.w || 2}" stroke-linejoin="round" stroke-linecap="round" opacity="${s.op || 1}"/>`;
    }
    if (s.dots && Calc.showDots(s.vals)) s.vals.forEach((v, i) => { if (isNum(v)) g += `<circle cx="${X(i)}" cy="${Y(v)}" r="${s.r || 2.4}" fill="${s.dc ? s.dc(v) : s.color}" opacity="${s.dop || 1}"/>`; });
    if (s.end) { let k = s.vals.length - 1; while (k >= 0 && !isNum(s.vals[k])) k--;
      if (k >= 0) { const x = X(k), y = Y(s.vals[k]); g += `<circle cx="${x}" cy="${y}" r="4" fill="${s.color}" stroke="var(--panel)" stroke-width="2"/>${s.end === 'dot' ? '' : `<text x="${x > W - 50 ? x - 2 : x}" y="${y - 9}" fill="${s.color}" stroke="var(--panel)" stroke-width="4" paint-order="stroke" font-size="12" font-weight="700" text-anchor="${x > W - 50 ? 'end' : x < L + 30 ? 'start' : 'middle'}">${esc(s.ef ? s.ef(s.vals[k], k) : (opt.fmt || s.f || (v => `${r1(v)}`))(s.vals[k]))}</text>`}`; } }
  }
  // Where each point is, so a tap on the chart can show its values.
  const vf = s => s.f || (opt.fmt ? opt.fmt : v => `${r1(v)}`);
  HIT = { T, B: T + ih, x: xs.map((_, i) => X(i)), rows: xs.map((d, i) => ({
    t: opt.titles?.[i] ?? fd(d, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }),
    dd: opt.dd ? opt.dd[i] : 'day:' + d,
    v: series.map(s => { const v = s.flat != null ? s.flat : s.vals?.[i]; return isNum(v) ? { c: s.color, l: s.l || '', v: vf(s)(v, i), y: s.flat != null ? null : Y(v) } : null; }).filter(Boolean) })) };
  return g;
}
function stackSvg(W, H, labels, stacks, marker, opt = {}) {
  const L = 34, R = 8, T = 8, B = 22, iw = W - L - R, ih = H - T - B;
  const tot = labels.map((_, i) => stacks.reduce((a, s) => a + (s.vals[i] || 0), 0));
  const hi = Math.max(1, ...tot, ...marker.filter(isNum)) * 1.08;
  if (!labels.length) return `<text x="${W / 2}" y="${H / 2}" fill="var(--faint)" text-anchor="middle" font-size="13">No data in this range</text>`;
  const bw = iw / labels.length, Y = v => T + ih - v / hi * ih;
  let g = niceTicks(0, hi).map(v => `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="${L - 6}" y="${Y(v) + 4}" fill="var(--faint)" font-size="11" text-anchor="end">${hh(v)}</text>`).join('');
  labels.forEach((lb, i) => {
    let y0 = T + ih; const x = L + i * bw + bw * .15, w = Math.max(1, bw * .7);
    for (const s of stacks) { const v = s.vals[i] || 0; if (!v) continue; const h = v / hi * ih; y0 -= h; g += `<rect x="${x}" y="${y0}" width="${w}" height="${h}" fill="${s.color}"/>`; }
    if (isNum(marker[i])) g += `<line x1="${x - 2}" x2="${x + w + 2}" y1="${Y(marker[i])}" y2="${Y(marker[i])}" stroke="var(--ink)" stroke-width="2"/>`;
    const every = Math.ceil(labels.length / (W < 520 ? 4 : 8));
    if (i % every === 0) g += `<text x="${x + w / 2}" y="${H - 4}" fill="var(--faint)" font-size="11" text-anchor="middle">${esc(lb)}</text>`;
  });
  HIT = { T, B: T + ih, x: labels.map((_, i) => L + i * bw + bw / 2), rows: labels.map((lb, i) => ({
    t: opt.titles?.[i] ?? lb, dd: opt.dd?.[i] ?? null,
    v: [...(stacks.length > 1 ? [{ c: 'var(--ink)', l: 'Total', v: hh(tot[i]), y: Y(tot[i]) }] : []),
      ...stacks.filter(s => s.vals[i]).map(s => ({ c: s.color, l: s.l || 'Time', v: hh(s.vals[i]), y: stacks.length > 1 ? null : Y(s.vals[i]) })),
      ...(isNum(marker[i]) ? [{ c: 'var(--faint)', l: 'Target', v: hh(marker[i]), y: null }] : [])] })) };
  return g;
}
// ---------- chart tooltips (tap or drag, like a watch app) ----------
let HIT = null;
function tipAt(el, ev) {
  const h = el._hit; if (!h || !h.x.length || ev.target.closest?.('.tip')) return;
  const px = ev.clientX - el.getBoundingClientRect().left;
  let i = 0, bd = Infinity; h.x.forEach((x, j) => { const d = Math.abs(x - px); if (d < bd) { bd = d; i = j; } });
  if (el._ti === i && el.querySelector('.ov')) return;
  el._ti = i;
  const row = h.rows[i], x = h.x[i], W = el.clientWidth;
  let ov = el.querySelector('.ov'); if (!ov) { ov = document.createElement('div'); ov.className = 'ov'; el.appendChild(ov); }
  ov.innerHTML = `<i class="xl" style="left:${x}px;top:${h.T}px;height:${h.B - h.T}px"></i>${row.v.filter(p => p.y != null).map(p => `<i class="pt" style="left:${x}px;top:${p.y}px;background:${p.c}"></i>`).join('')}
    <div class="tip" style="${x > W / 2 ? `right:${W - x + 10}px` : `left:${x + 10}px`}"><b>${esc(row.t)}</b>${row.v.length ? row.v.map(p => `<div class="r"><i style="background:${p.c}"></i><span>${esc(p.l)}</span><b>${esc(p.v ?? '—')}</b></div>`).join('') : '<div class="nd">No data</div>'}${row.dd ? `<button class="tb"${ddA(row.dd)}>Details ›</button>` : ''}</div>`;
}
const tipHide = el => { el.querySelector('.ov')?.remove(); el._ti = null; };
document.addEventListener('pointerdown', e => { if (!e.target.closest('.fig')) document.querySelectorAll('.fig .ov').forEach(o => tipHide(o.parentNode)); });
const charts = [];
function chartBox(id, title, latest, legend, dd) {
  return `<section class="card ch"${dd ? ddA(dd) : ''}><div class="hd"><b>${title}</b><span class="lv">${latest ?? ND}</span></div><div class="fig" id="${id}"><svg></svg></div>${legend ? `<div class="lg">${legend}</div>` : ''}</section>`;
}
// Several small charts under one title (one per sport), easier to read than crossing lines.
function multiBox(title, latest, parts, legend, dd) {
  return `<section class="card ch"${dd ? ddA(dd) : ''}><div class="hd"><b>${title}</b>${latest ? `<span class="lv">${latest}</span>` : ''}</div>${parts.map(p => `<div class="ml">${p.label}${p.val ? `<b class="mv">${p.val}</b>` : ''}</div><div class="fig sm" id="${p.id}"><svg></svg></div>`).join('')}${legend ? `<div class="lg">${legend}</div>` : ''}</section>`;
}
// Average of the last k values that exist, at each point that has a value (smooths week-to-week noise).
const rollAvg = (vals, k = 4) => { const buf = []; return vals.map(v => { if (!isNum(v)) return null; buf.push(v); if (buf.length > k) buf.shift(); return avg(buf); }); };
const lgd = (c, t) => `<span><i style="width:9px;height:9px;border-radius:50%;background:${c}"></i>${t}</span>`;
const lgi = (c, t, dash) => `<span><i style="background:${dash ? `repeating-linear-gradient(90deg,${c} 0 4px,transparent 4px 7px)` : c}"></i>${t}</span>`;

// ---------- form (fitness / fatigue) ----------
// Daily load from done sessions (Garmin load, or estimated from time × effort), smoothed into Fitness (42 d) and Fatigue (7 d).
// Form = yesterday's Fitness − yesterday's Fatigue. Everything is computed here from D.sessions; nothing new is stored.
const FSTATE = {
  over: { w: 'Overreaching', c: 'var(--st-over)', tip: 'Rest or go very easy today.', ico: '<path d="M12 3 2 20h20L12 3z"/><path d="M12 10v4M12 17.5v.5"/>' },
  build: { w: 'Building', c: 'var(--st-build)', tip: 'Keep easy days truly easy.', ico: '<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>' },
  steady: { w: 'Steady', c: 'var(--st-steady)', tip: 'Good day for a hard session.', ico: '<path d="M4 9h16M4 15h16"/>' },
  fresh: { w: 'Fresh', c: 'var(--st-fresh)', tip: 'Fresh legs. Go hard or race.', ico: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>' },
};
const ico = (p, c, s = 22) => `<svg class="ico" viewBox="0 0 24 24" width="${s}" height="${s}" aria-hidden="true" style="color:${c}">${p}</svg>`;
const WARN_ICO = '<path d="M12 3 2 20h20L12 3z"/><path d="M12 10v4M12 17.5v.5"/>';
const formState = v => !isNum(v) ? null : v < FORM.over ? 'over' : v < FORM.build ? 'build' : v <= FORM.fresh ? 'steady' : 'fresh';
const sgn1 = v => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(Math.round(v));
const raceDate = () => { const r = D.plan?.race; const d = typeof r === 'string' ? r : r?.date; return pd(d) ? d.slice(0, 10) : null; };
// Load per minute for each sport, learned from my own sessions that have both load and time (last 120 days).
function loadRates() {
  const from = ymd(addD(pd(today()), -120)), out = {}, hr = {};
  for (const sp of SPORTS) {
    const ss = D.sessions.filter(s => s.sport === sp && s.status === 'done' && s.date >= from && isNum(s.actual?.load) && isNum(s.actual?.min) && s.actual.min > 0);
    const m = ss.reduce((a, s) => a + s.actual.min, 0), l = ss.reduce((a, s) => a + s.actual.load, 0);
    out[sp] = ss.length >= 3 && m ? { v: l / m, n: ss.length, own: true } : { v: FORM.loadPerMin[sp] ?? .8, n: ss.length, own: false };
    const h = D.sessions.filter(s => s.sport === sp && s.status === 'done' && s.date >= from && isNum(s.actual?.avg_hr)).map(s => s.actual.avg_hr).sort((a, b) => a - b);
    hr[sp] = h.length >= 3 ? h[Math.floor(h.length / 2)] : null;
  }
  return { lpm: out, medHr: hr };
}
// One session's load: Garmin's if present, else time × my load-per-minute × effort (RPE, else HR vs my usual HR).
function sesLoad(s, R) {
  const a = s.actual; if (!a) return null;
  if (isNum(a.load)) return { v: a.load, est: false };
  if (!isNum(a.min) || a.min <= 0) return null;
  const r = R.lpm[s.sport]?.v ?? .8, rpe = isNum(a.rpe) ? a.rpe : isNum(s.rpe) ? s.rpe : null, mh = R.medHr[s.sport];
  const f = isNum(rpe) ? Math.max(.3, Math.min(2, rpe / 5)) : isNum(a.avg_hr) && mh ? Math.max(.6, Math.min(1.6, (a.avg_hr / mh) ** 2)) : 1;
  return { v: a.min * r * f, est: true };
}
let FM = null, FM_KEY = null;
function formModel() {
  const t = today(); if (FM && FM_KEY === D && FM.t === t) return FM;
  const R = loadRates(), done = D.sessions.filter(s => s.status === 'done' && s.date <= t);
  const byDay = {}, estDay = {}; let nEst = 0;
  for (const s of done) { const L = sesLoad(s, R); if (!L) continue; byDay[s.date] = (byDay[s.date] || 0) + L.v; if (L.est) { estDay[s.date] = 1; nEst++; } }
  const first = Object.keys(byDay).sort()[0];
  const m = { t, R, nEst, first, days: [], load: [], est: [], fit: [], fat: [], form: [] };
  if (!first) return (FM = m, FM_KEY = D, m);
  const kF = 1 - Math.exp(-1 / FORM.fitDays), kA = 1 - Math.exp(-1 / FORM.fatDays);
  // Start both averages at the first two weeks' mean daily load, so the start of the data doesn't read as a big jump in load.
  let seed = 0; for (let i = 0; i < 14; i++) seed += byDay[ymd(addD(pd(first), i))] || 0;
  let c = seed / 14, a = seed / 14;
  for (let d = pd(first); ymd(d) <= t; d = addD(d, 1)) {
    const k = ymd(d), L = byDay[k] || 0;
    m.days.push(k); m.load.push(L); m.est.push(!!estDay[k]); m.form.push(c - a); // form uses yesterday's values
    c += (L - c) * kF; a += (L - a) * kA; m.fit.push(c); m.fat.push(a);
  }
  const n = m.days.length, y = n - 2; // y = yesterday
  m.span = n;
  m.now = { fit: y >= 0 ? m.fit[y] : 0, fat: y >= 0 ? m.fat[y] : 0, form: m.form[n - 1] };
  m.ramp = y >= 7 ? m.fit[y] - m.fit[y - 7] : null;
  m.state = n >= FORM.minDays ? formState(m.now.form) : null;
  m.proj = projectForm(m, R);
  FM = m; FM_KEY = D; return m;
}
// Forward to race day: planned sessions where the coach has them, else the week's slot minutes spread over 7 days.
function projectForm(m, R) {
  const rd = raceDate(), t = today(); if (!rd || rd <= t || !m.days.length) return null;
  const kF = 1 - Math.exp(-1 / FORM.fitDays), kA = 1 - Math.exp(-1 / FORM.fatDays);
  let c = m.fit[m.fit.length - 1], a = m.fat[m.fat.length - 1];
  const planned = {}; for (const s of D.sessions) if (s.status === 'planned' && s.date > t && s.date <= rd && isNum(s.planned_min)) planned[s.date] = (planned[s.date] || 0) + s.planned_min * (R.lpm[s.sport]?.v ?? .8);
  const hasSes = w => D.sessions.some(s => s.date >= w.start && s.date <= w.end && s.date > t);
  const out = { days: [], fit: [], fat: [], form: [], fromWeeks: 0 };
  for (let d = addD(pd(t), 1); ymd(d) <= rd; d = addD(d, 1)) {
    const k = ymd(d); let L = planned[k] || 0;
    if (!planned[k]) { const w = D.weeks.find(x => x.start <= k && k <= x.end); if (w && !hasSes(w)) { const sm = w.slot_minutes && typeof w.slot_minutes === 'object' ? w.slot_minutes : null;
      L = sm ? Object.entries(sm).reduce((x, [kk, mm]) => x + (isNum(mm) ? mm * (R.lpm[slotSport(kk)]?.v ?? .8) : 0), 0) / 7 : isNum(w.target_hours) ? w.target_hours * 60 * .8 / 7 : 0; if (L) out.fromWeeks++; } }
    out.days.push(k); out.form.push(c - a); c += (L - c) * kF; a += (L - a) * kA; out.fit.push(c); out.fat.push(a);
  }
  out.race = out.form[out.form.length - 1]; out.state = formState(out.race); out.date = rd;
  out.days2 = Math.round((pd(rd) - pd(t)) / 864e5);
  return out;
}
const raceLine = p => !p ? '' : p.state === 'fresh' ? 'On track to be fresh on race day.' : p.state === 'steady' ? 'Race day looks steady. Taper a little more?' : 'Plan more taper before race day.';
// The verdict block, shared by Today and Progress.
function formVerdict(m, big) {
  if (!m.state) return `<div class="fmh"><b>Form</b></div><p class="fmt">Needs two weeks of training to read.</p>`;
  const S = FSTATE[m.state], warn = isNum(m.ramp) && m.ramp > FORM.rampWarn;
  const showRace = m.proj && m.proj.days2 <= FORM.raceLineDays;
  return `<div class="fmh">${ico(S.ico, S.c, big ? 28 : 24)}<b style="color:${S.c}">${S.w}</b><span class="fmk">Form</span></div>
    <p class="fmt">${S.tip}</p>
    ${warn ? `<p class="fmw">${ico(WARN_ICO, 'var(--st-tired)', 18)}<span>Load rising fast. Plan an easy day.</span></p>` : ''}
    ${showRace ? `<p class="fmr">${ico(FSTATE[m.proj.state].ico, FSTATE[m.proj.state].c, 18)}<span>${raceLine(m.proj)}</span></p>` : ''}`;
}
const formAria = m => !m.state ? 'Form: not enough training yet to read.' : `Form: ${FSTATE[m.state].w}. ${FSTATE[m.state].tip}${isNum(m.ramp) && m.ramp > FORM.rampWarn ? ' Load rising fast.' : ''} Tap for details.`;
function formCard() {
  const m = formModel(); if (!m.days.length) return '';
  return `<section class="card fm"${ddA('fit')} aria-label="${esc(formAria(m))}">${formVerdict(m)}</section>`;
}
let FCID = 0;
// Smooth line through points (Catmull-Rom as cubic Béziers).
function smoothPath(p) {
  if (!p.length) return ''; const f = v => v.toFixed(1);
  let d = `M${f(p[0][0])},${f(p[0][1])}`;
  for (let i = 0; i < p.length - 1; i++) { const a = p[i - 1] || p[i], b = p[i], c = p[i + 1], e = p[i + 2] || c;
    d += `C${f(b[0] + (c[0] - a[0]) / 6)},${f(b[1] + (c[1] - a[1]) / 6)} ${f(c[0] - (e[0] - b[0]) / 6)},${f(c[1] - (e[1] - b[1]) / 6)} ${f(c[0])},${f(c[1])}`; }
  return d;
}
// Fitness and Fatigue lines, Form shaded around zero (green above, blue below). Direct labels at the right end.
// fut (optional): index from which the lines are a projection (drawn dashed).
function formSvg(W, H, xs, fit, fat, form, fut) {
  const L = 6, R = 84, T = 12, B = 22, iw = W - L - R, ih = H - T - B, n = xs.length;
  const all = [...fit, ...fat, ...form, 0].filter(isNum); if (n < 2 || all.length < 3) return `<text x="${W / 2}" y="${H / 2}" fill="var(--mute)" text-anchor="middle" font-size="14">Not enough data in this range</text>`;
  const lo = Math.min(...all) - 4, hi = Math.max(...all) + 4;
  const X = i => L + i / (n - 1) * iw, Y = v => T + ih - (v - lo) / (hi - lo) * ih, y0 = Y(0);
  const pts = v => v.map((x, i) => isNum(x) ? [X(i), Y(x)] : null).filter(Boolean);
  const cut = isNum(fut) ? fut : n;
  const seg = (v, a, b) => smoothPath(pts(v.map((x, i) => i >= a && i <= b ? x : null)));
  const id = 'fc' + (++FCID);
  const fp = pts(form); const area = fp.length ? `${smoothPath(fp)}L${fp[fp.length - 1][0].toFixed(1)},${y0}L${fp[0][0].toFixed(1)},${y0}Z` : '';
  let g = `<defs><clipPath id="${id}a"><rect x="0" y="0" width="${W}" height="${y0}"/></clipPath><clipPath id="${id}b"><rect x="0" y="${y0}" width="${W}" height="${H}"/></clipPath></defs>`;
  g += `<path d="${area}" fill="var(--st-fresh)" opacity=".22" clip-path="url(#${id}a)"/><path d="${area}" fill="var(--st-build)" opacity=".22" clip-path="url(#${id}b)"/>`;
  g += `<line x1="${L}" x2="${L + iw}" y1="${y0}" y2="${y0}" stroke="var(--line)"/>`;
  for (const [v, col, w] of [[fat, 'var(--st-tired)', 2], [fit, 'var(--st-build)', 2.5]]) {
    g += `<path d="${seg(v, 0, cut - 1)}" fill="none" stroke="${col}" stroke-width="${w}" stroke-linecap="round"/>`;
    if (cut < n) g += `<path d="${seg(v, cut - 1, n - 1)}" fill="none" stroke="${col}" stroke-width="${w}" stroke-dasharray="3 5" stroke-linecap="round" opacity=".85"/>`;
  }
  if (cut < n) g += `<line x1="${X(cut - 1)}" x2="${X(cut - 1)}" y1="${T}" y2="${T + ih}" stroke="var(--mute)" stroke-dasharray="2 4"/><text x="${X(cut - 1) + 4}" y="${T + 4}" fill="var(--mute)" font-size="13">Plan →</text>`;
  // direct labels, nudged apart so they never overlap
  const lab = [['Fitness', fit, 'var(--st-build)'], ['Fatigue', fat, 'var(--st-tired)'], ['Form', form, 'var(--ink)']].map(([t, v, c]) => { let k = v.length - 1; while (k >= 0 && !isNum(v[k])) k--; return k < 0 ? null : { t: `${t} ${t === 'Form' ? sgn1(v[k]) : Math.round(v[k])}`, y: Y(v[k]), c }; }).filter(Boolean).sort((a, b) => a.y - b.y);
  for (let i = 1; i < lab.length; i++) if (lab[i].y - lab[i - 1].y < 16) lab[i].y = lab[i - 1].y + 16;
  const over = lab.length ? lab[lab.length - 1].y - (T + ih) : 0; if (over > 0) lab.forEach(l => l.y -= over);
  g += lab.map(l => `<text x="${L + iw + 8}" y="${l.y + 5}" fill="${l.c}" font-size="14" font-weight="600">${esc(l.t)}</text>`).join('');
  for (const i of [0, Math.round((n - 1) / 2), n - 1]) g += `<text x="${X(i)}" y="${H - 4}" fill="var(--mute)" font-size="13" text-anchor="${i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}">${esc(fd(xs[i], { day: 'numeric', month: 'short' }))}</text>`;
  HIT = { T, B: T + ih, x: xs.map((_, i) => X(i)), rows: xs.map((d, i) => ({ t: fd(d, { weekday: 'short', day: 'numeric', month: 'short' }) + (i >= cut ? ' · planned' : ''), dd: 'fit',
    v: [isNum(fit[i]) && { c: 'var(--st-build)', l: 'Fitness', v: Math.round(fit[i]), y: Y(fit[i]) }, isNum(fat[i]) && { c: 'var(--st-tired)', l: 'Fatigue', v: Math.round(fat[i]), y: Y(fat[i]) }, isNum(form[i]) && { c: 'var(--ink)', l: 'Form', v: sgn1(form[i]), y: null }].filter(Boolean) })) };
  return g;
}
function formChartAria(m, a) {
  const i0 = m.days.indexOf(a), k = m.days.length - 1; if (k < 1) return 'Fitness and fatigue chart.';
  const df = m.fit[k] - m.fit[Math.max(0, i0)];
  return `Fitness ${Math.abs(df) < 1 ? 'held steady' : df > 0 ? `rose by ${Math.round(df)}` : `fell by ${Math.round(-df)}`} in this range; form is now ${m.state ? FSTATE[m.state].w.toLowerCase() : 'not yet readable'}.`;
}
function formTrendsCard(from, t) {
  const m = formModel(); if (!m.days.length) return '';
  const a = from > m.first ? from : m.first, i0 = Math.max(0, m.days.indexOf(a));
  const xs = m.days.slice(i0), sl = v => v.slice(i0);
  charts.push(['cForm', (W, H) => formSvg(W, H, xs, sl(m.fit), sl(m.fat), sl(m.form))]);
  return `<section class="card fm"${ddA('fit')} aria-label="${esc(formAria(m))}">${formVerdict(m, true)}
    <div class="fig fmc" id="cForm"><svg role="img" aria-label="${esc(formChartAria(m, a))}"></svg></div></section>`;
}
function ddForm() {
  const m = formModel(); if (!m.days.length) return ddH('Form') + '<div class="empty">No training load yet.</div>';
  const S = m.state ? FSTATE[m.state] : null, p = m.proj;
  const rows = [['fresh', `above ${sgn1(FORM.fresh)}`], ['steady', `${sgn1(FORM.build)} to ${sgn1(FORM.fresh)}`], ['build', `${sgn1(FORM.over)} to ${sgn1(FORM.build)}`], ['over', `below ${sgn1(FORM.over)}`]];
  const rates = SPORTS.filter(sp => m.R.lpm[sp].own).map(sp => `${SPORT_NAME[sp]} ${Math.round(m.R.lpm[sp].v * 60)}`).join(' · ');
  let h = ddH('Form', 'How fresh you are, from your training load');
  h += S ? `<div class="fmh" style="margin:6px 0 2px">${ico(S.ico, S.c, 28)}<b style="color:${S.c}">${S.w}</b></div><p class="fmt">${S.tip}</p>` : `<p class="fmt">Needs ${FORM.minDays} days of training to read. You have ${m.span}.</p>`;
  h += '<div class="wrapst">' + sts([st('Fitness', `${Math.round(m.now.fit)}`, null, 'Your 6-week average load'), st('Fatigue', `${Math.round(m.now.fat)}`, null, 'Your 1-week average load'), st('Form', sgn1(m.now.form), null, 'Fitness minus fatigue, as of yesterday'),
    st('Ramp', isNum(m.ramp) ? `${sgn1(m.ramp)} / week` : null, null, isNum(m.ramp) && m.ramp > FORM.rampWarn ? `<span style="color:var(--st-tired)">Faster than the safe +${FORM.rampWarn}</span>` : `How fast fitness grows. Safe up to +${FORM.rampWarn}`)]) + '</div>';
  h += h3('How to read it') + rows.map(([k, r]) => `<div class="mini">${ico(FSTATE[k].ico, FSTATE[k].c, 20)}<b style="color:${FSTATE[k].c};min-width:108px">${FSTATE[k].w}</b><span class="sub">${r}</span></div>`).join('')
    + `<p class="sub" style="margin-top:8px">Hard training lowers form for a while. That is how fitness is built. Form above zero means you have absorbed it.</p>`;
  if (p) {
    const back = Math.max(0, m.days.length - 43), xs = m.days.slice(back).concat(p.days), cut = m.days.length - back;
    ddCharts.push(['ddcForm', (W, H) => formSvg(W, H, xs, m.fit.slice(back).concat(p.fit), m.fat.slice(back).concat(p.fat), m.form.slice(back).concat(p.form), cut)]);
    const PS = FSTATE[p.state];
    h += h3(`Race day · ${esc(fd(p.date, { day: 'numeric', month: 'short', year: 'numeric' }))}`)
      + `<div class="mini">${ico(PS.ico, PS.c, 20)}<b style="color:${PS.c}">${PS.w}</b><span class="sub">projected form ${sgn1(p.race)}</span></div><p class="fmt" style="margin:2px 0 6px">${raceLine(p)}</p>`
      + `<div class="fig" id="ddcForm" style="height:200px"><svg role="img" aria-label="${esc(`Projected form on race day: ${sgn1(p.race)}, ${PS.w.toLowerCase()}.`)}"></svg></div>`
      + `<p class="sub">Dashed = projection from the plan: planned sessions first, then each week's target minutes. Aim for form between +5 and +25 on race day.</p>`;
  }
  h += h3('Based on') + `<p class="sub">${m.span} days of training since ${esc(fd(m.first, { day: 'numeric', month: 'short', year: 'numeric' }))}${m.span < FORM.fitDays ? '. Fitness is still settling: it needs about 6 weeks of data' : ''}.<br>`
    + `${m.nEst ? `${m.nEst} session${m.nEst > 1 ? 's' : ''} had no Garmin load and ${m.nEst > 1 ? 'were' : 'was'} estimated from time and effort.<br>` : ''}`
    + `${rates ? `Load per hour from your sessions: ${esc(rates)}.` : 'Load per hour uses default values until you have more sessions.'}</p>`;
  return h;
}

// ---------- race-time prediction ----------
// Riegel's formula on my own recent runs: time2 = time1 × (distance2 / distance1)^1.06 (see RACE_MODEL at the top).
// Optimistic end = my best recent effort; conservative end = the median of my 3 best, plus a fade when my long runs are still short.
const median = a => { const v = a.filter(isNum).sort((x, y) => x - y); return v.length ? v[Math.floor(v.length / 2)] : null; };
const raceKm = () => isNum(D.plan?.race?.distance_km) ? D.plan.race.distance_km : RACE_MODEL.defaultKm;
const raceLabel = km => Math.abs(km - 42.195) < .3 ? 'marathon' : Math.abs(km - 21.1) < .3 ? 'half marathon' : `${r1(km)} km`;
function predictAt(d) {
  const M = RACE_MODEL, from = ymd(addD(pd(d), -M.weeksBack * 7)), km = raceKm();
  const runs = D.sessions.filter(s => s.sport === 'run' && s.status === 'done' && s.date > from && s.date <= d && isNum(s.actual?.min) && isNum(s.actual?.km) && s.actual.km >= M.minKm && s.actual.min > 0);
  if (runs.length < M.minRuns) return { ok: false, n: runs.length };
  const eq = runs.map(s => ({ s, t: s.actual.min * Math.pow(km / s.actual.km, M.riegel) })).sort((x, y) => x.t - y.t);
  const best = eq[0], top = eq.slice(0, 3), longest = Math.max(...runs.map(s => s.actual.km));
  const fade = longest >= M.longEnough * km ? 0 : M.shortLongFade;
  const lo = best.t, hi = median(top.map(x => x.t)) * (1 + fade);
  return { ok: true, lo, hi: Math.max(lo, hi), mid: (lo + Math.max(lo, hi)) / 2, best, n: runs.length, longest, fade, km };
}
const roundTo = (m, k) => Math.round(m / k) * k;
function predCard() {
  const t = today(), p = predictAt(t), name = cap1(raceLabel(raceKm()));
  if (!p.ok) return `<section class="card pr"${ddA('pred')} aria-label="Race-time prediction: not enough data yet. Tap for details."><div class="prk">Predicted ${esc(name.toLowerCase())} time</div><p class="fmt">Not enough data to predict yet.</p><p class="sub" style="margin:2px 0 0">Needs ${RACE_MODEL.minRuns} runs of ${RACE_MODEL.minKm} km or more in the last ${RACE_MODEL.weeksBack} weeks.</p></section>`;
  const q = predictAt(ymd(addD(pd(t), -28)));
  const dm = q.ok ? Math.round(p.mid - q.mid) : null;
  const chg = dm == null ? '' : Math.abs(dm) < 2 ? 'About the same as last month.' : `${Math.abs(dm)} min ${dm < 0 ? 'faster' : 'slower'} than last month.`;
  const big = hm(roundTo(p.mid, RACE_MODEL.roundTo));
  const goal = D.plan?.race?.goal_min, gap = isNum(goal) ? Math.round(p.mid - goal) : null;
  const gl = gap == null ? '' : `<p class="sub" style="margin:0">Goal ${hm(goal)} · ${Math.abs(gap) < 2 ? 'on track' : gap > 0 ? `${gap} min to find` : `${-gap} min ahead`}</p>`;
  return `<section class="card pr"${ddA('pred')} aria-label="${esc(`Predicted ${name} time about ${big.replace(':', ' hours ')} minutes. ${chg} Tap for details.`)}">
    <div class="prk">Predicted ${esc(name.toLowerCase())} time</div><div class="prt">~${big}</div>${gl}${chg ? `<p class="sub" style="margin:0">${chg}</p>` : ''}${p.fade ? `<p class="sub" style="margin:0">Rough until your long runs get longer.</p>` : ''}</section>`;
}
function ddPred() {
  const t = today(), p = predictAt(t), M = RACE_MODEL, rd = raceDate(), km = raceKm();
  let h = ddH('Race prediction', rd ? `${esc(D.plan?.race?.name || 'Race')} · ${esc(fd(rd, { day: 'numeric', month: 'long', year: 'numeric' }))}` : cap1(raceLabel(km)));
  const rg = (a, b) => `${hm(Math.round(a))}–${hm(Math.round(b))}`;
  if (!p.ok) return h + `<p class="fmt">Not enough data to predict yet.</p><p class="sub">Needs ${M.minRuns} runs of ${M.minKm} km or more in the last ${M.weeksBack} weeks (you have ${p.n}).</p>`;
  h += `<div class="prt" style="margin-top:4px">~${hm(roundTo(p.mid, M.roundTo))}</div><p class="sub" style="margin:0 0 8px">Range ${rg(p.lo, p.hi)}, optimistic to conservative · ${mss(p.mid * 60 / km)} /km</p>`;
  if (isNum(D.plan?.race?.goal_min)) h += sts([st('Goal', hm(D.plan.race.goal_min)), st('Goal pace', `${mss(D.plan.race.goal_min * 60 / km)} /km`)]);
  h += h3('Based on') + `<p class="sub">Your best recent run: ${r1(p.best.s.actual.km)} km in ${hm(p.best.s.actual.min)} (${esc(fd(p.best.s.date, { day: 'numeric', month: 'short' }))}), and your ${Math.min(3, p.n)} best of ${p.n} runs from the last ${M.weeksBack} weeks. Longest run: ${r1(p.longest)} km.</p>`;
  h += h3('Assumptions') + `<p class="sub">Riegel's formula (exponent ${M.riegel}). Easy training runs make it conservative; a race or time trial makes it sharper.${p.fade ? ` Your longest run is under ${Math.round(M.longEnough * 100)}% of the race distance, so the conservative end adds ${Math.round(p.fade * 100)}%.` : ''} Flat course, normal weather.</p>`;
  return h;
}

// ---------- heat ----------
// Weather per session: Garmin fields first (actual.temp_c / avg_temperature / feels_like_c / humidity_pct), else hourly
// Open-Meteo data at the middle of the session, cached per day in localStorage. Offline or blocked: no chip, no error.
const LOC = Object.assign({ lat: 32.08, lon: 34.78, name: 'Tel Aviv' }, window.APP_LOCATION || {});
const WX = {}, WXK = d => `im_wx:${LOC.lat},${LOC.lon}:${d}`;
let wxBusy = false, wxFail = false; const wxTried = new Set();
const isOutdoor = s => !HEAT.indoor.test(s.title || '') && (s.sport === 'run' || s.sport === 'bike' || (s.sport === 'swim' && HEAT.openWater.test(s.title || '')));
function garminWx(s) {
  const a = s.actual || {}, t = [a.temp_c, a.avg_temperature, a.temperature, a.temp].find(isNum);
  if (!isNum(t)) return null;
  const h = [a.humidity_pct, a.humidity].find(isNum), f = [a.feels_like_c, a.apparent_temp_c].find(isNum);
  return { t, h: h ?? null, a: f ?? t, src: 'From your Garmin' };
}
function wxFor(s) {
  const g = garminWx(s); if (g) return g;
  if (!isOutdoor(s)) return null;
  const w = WX[s.date] || (() => { try { const c = localStorage.getItem(WXK(s.date)); return c ? (WX[s.date] = JSON.parse(c)) : null; } catch { return null; } })();
  if (!w) return null;
  const [hh0, mm0] = String(s.start || '12:00').split(':').map(Number), dur = isNum(s.actual?.min) ? s.actual.min : isNum(s.planned_min) ? s.planned_min : 60;
  const k = Math.max(0, Math.min(23, Math.round(((hh0 || 0) * 60 + (mm0 || 0) + dur / 2) / 60)));
  return isNum(w.a?.[k]) ? { t: w.t[k], h: w.h[k], a: w.a[k], hour: k, src: `Open-Meteo, ${LOC.name}` } : null;
}
// Fetch whatever outdoor session days are missing: one request for the last ~3 months + next week, one for older days.
async function ensureWx() {
  if (wxBusy || wxFail || !D) return;
  const t = today(), lo90 = ymd(addD(pd(t), -90)), hi = ymd(addD(pd(t), 7)), lo = ymd(addD(pd(t), -365));
  const need = [...new Set(D.sessions.filter(s => s.date >= lo && s.date <= hi && isOutdoor(s) && !garminWx(s) && !wxTried.has(s.date) && !wxFor(s)).map(s => s.date))];
  if (!need.length) return;
  need.forEach(d => wxTried.add(d)); wxBusy = true;
  const base = `latitude=${LOC.lat}&longitude=${LOC.lon}&hourly=temperature_2m,relative_humidity_2m,apparent_temperature&timezone=auto`;
  const reqs = [];
  if (need.some(d => d >= lo90)) reqs.push(`https://api.open-meteo.com/v1/forecast?${base}&past_days=92&forecast_days=8`);
  const old = need.filter(d => d < lo90).sort(); if (old.length) reqs.push(`https://archive-api.open-meteo.com/v1/archive?${base}&start_date=${old[0]}&end_date=${old[old.length - 1]}`);
  let got = 0;
  for (const u of reqs) {
    try {
      const j = await (await fetch(u)).json(), H = j.hourly; if (!H?.time) continue;
      const by = {};
      H.time.forEach((ts, i) => { const d = ts.slice(0, 10); (by[d] ??= { t: [], h: [], a: [] }); by[d].t.push(H.temperature_2m[i]); by[d].h.push(H.relative_humidity_2m[i]); by[d].a.push(H.apparent_temperature[i]); });
      for (const [d, w] of Object.entries(by)) { if (!w.a.some(isNum)) continue; WX[d] = w; got++; if (d < t && need.includes(d)) try { localStorage.setItem(WXK(d), JSON.stringify(w)); } catch {} }
    } catch { wxFail = true; }
  }
  wxBusy = false;
  if (got) { wxFail = wxFail || need.every(d => !WX[d]); render(); } else wxFail = true;
}
// My usual HR / pace for that sport on cooler days (last 90 days, easy sessions).
const usual = (s, k) => median(D.sessions.filter(o => o !== s && o.sport === s.sport && o.status === 'done' && !isQ(o) && o.actual && okAct(o.actual, 15) && o.date >= ymd(addD(pd(s.date), -90)) && o.date <= s.date && !((wxFor(o)?.a ?? 0) >= HEAT.hot)).map(o => k === 'hr' ? o.actual.avg_hr : paceOf(o)));
// "Hot day" line: only when it was hot and HR was up (or pace down) against my usual for that sport.
function heatNote(s, w) {
  if (!w || w.a < HEAT.hot || s.status !== 'done' || !s.actual) return '';
  const hr = s.actual.avg_hr, uh = usual(s, 'hr');
  if (isNum(hr) && isNum(uh) && hr >= uh + HEAT.hrUp) return 'Hot day — higher HR is expected.';
  const p = paceOf(s), up = usual(s, 'pace');
  if (isNum(p) && isNum(up) && (s.sport === 'bike' ? p <= up * (1 - HEAT.paceDown) : p >= up * (1 + HEAT.paceDown))) return 'Hot day — slower pace is expected.';
  return '';
}
const SUN = '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>';
const THERMO = '<path d="M10 13.5V5a2 2 0 1 1 4 0v8.5a4 4 0 1 1-4 0z"/>';
function wxChip(s) {
  const w = wxFor(s); if (!w) return '';
  const hot = w.a >= HEAT.hot, v = Math.round(w.a);
  return `<span class="wx${hot ? ' hot' : ''}" role="img" aria-label="${s.status === 'done' ? 'Felt like' : 'Forecast feels like'} ${v} degrees${hot ? ', hot' : ''}">${ico(hot ? SUN : THERMO, hot ? 'var(--st-tired)' : 'var(--mute)', 16)}${v}°</span>`;
}
function wxBlock(s) {
  const w = wxFor(s); if (!w) return '';
  const n = heatNote(s, w);
  return h3('Weather') + sts([st('Temperature', `${Math.round(w.t)}°C`), st('Feels like', `${Math.round(w.a)}°C`, null, w.a >= HEAT.hot ? `<span style="color:var(--st-tired)">Hot</span>` : ''), st('Humidity', isNum(w.h) ? `${Math.round(w.h)}%` : null)])
    + `<p class="sub">${n ? `${esc(n)} Heat raises heart rate for the same effort. ` : ''}${esc(w.src)}${isNum(w.hour) ? `, around ${String(w.hour).padStart(2, '0')}:00` : ''}.</p>`;
}
// Trends drill-down: easy-run HR against feels-like temperature, with a fitted line.
function heatPts() {
  return D.sessions.filter(s => s.sport === 'run' && s.status === 'done' && !isQ(s) && s.actual && okAct(s.actual, 15)).map(s => { const w = wxFor(s); return w ? { x: w.a, y: s.actual.avg_hr, s } : null; }).filter(Boolean);
}
function fitLine(p) { const n = p.length; if (n < 2) return null; const mx = avg(p.map(q => q.x)), my = avg(p.map(q => q.y)); let a = 0, b = 0; for (const q of p) { a += (q.x - mx) * (q.y - my); b += (q.x - mx) ** 2; } return b ? { k: a / b, c: my - a / b * mx } : null; }
function heatSvg(W, H, p, f) {
  const L = 34, R = 10, T = 10, B = 24, iw = W - L - R, ih = H - T - B;
  const xs = p.map(q => q.x).concat(HEAT.hot), ys = p.map(q => q.y);
  const x0 = Math.floor(Math.min(...xs) / 5) * 5, x1 = Math.ceil(Math.max(...xs) / 5) * 5, y0 = Math.min(...ys) - 4, y1 = Math.max(...ys) + 4;
  const X = v => L + (v - x0) / (x1 - x0 || 1) * iw, Y = v => T + ih - (v - y0) / (y1 - y0 || 1) * ih;
  let g = niceTicks(y0, y1, 3).map(v => `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="${L - 6}" y="${Y(v) + 4}" fill="var(--mute)" font-size="13" text-anchor="end">${v}</text>`).join('');
  for (let v = x0; v <= x1; v += 5) g += `<text x="${X(v)}" y="${H - 6}" fill="var(--mute)" font-size="13" text-anchor="middle">${v}°</text>`;
  g += `<line x1="${X(HEAT.hot)}" x2="${X(HEAT.hot)}" y1="${T}" y2="${T + ih}" stroke="var(--st-tired)" stroke-dasharray="3 4"/><text x="${X(HEAT.hot) + 4}" y="${T + 10}" fill="var(--st-tired)" font-size="13">Hot</text>`;
  if (f) g += `<line x1="${X(x0)}" x2="${X(x1)}" y1="${Y(f.c + f.k * x0)}" y2="${Y(f.c + f.k * x1)}" stroke="var(--run)" stroke-width="2" opacity=".8"/>`;
  g += p.map(q => `<circle cx="${X(q.x)}" cy="${Y(q.y)}" r="4" fill="${q.x >= HEAT.hot ? 'var(--st-tired)' : 'var(--run)'}" opacity=".85"/>`).join('');
  return g;
}
function ddHeat() {
  const p = heatPts(), f = p.length >= 6 ? fitLine(p) : null;
  const take = !f ? `Not enough easy runs with weather yet (${p.length} of 6).` : Math.abs(f.k) < .3 ? 'Heat has barely changed your easy-run heart rate.' : `Your easy-run heart rate rises about ${r1(Math.abs(f.k))} bpm for each degree hotter.`;
  let h = ddH('Heat', 'Easy runs: heart rate vs feels-like temperature') + `<p class="fmt" style="margin:4px 0 8px">${esc(take)}</p>`;
  if (p.length >= 2) { ddCharts.push(['ddcHeat', (W, H) => heatSvg(W, H, p, f)]); h += `<div class="fig" id="ddcHeat" style="height:220px"><svg role="img" aria-label="${esc(take)}"></svg></div>`; }
  h += `<p class="sub">Each dot is one easy run. Amber = hot (feels like ${HEAT.hot}°C or more). On hot days, slow down to keep the same heart rate, and drink more.</p>`
    + h3('Based on') + `<p class="sub">Temperature from your Garmin when it has it, otherwise from Open-Meteo for ${esc(LOC.name)} at the time of the run.</p>`;
  return h;
}

// ---------- sleep vs easy heart rate ----------
// Each easy session's HR is compared with my usual HR for that sport (median, last 120 days), so runs and rides can be pooled.
// The night before = sleep_hours of that day's Garmin entry. Hot sessions are left out so heat does not blur the answer.
const SLEEP = { short: 7, minEach: 3, days: 120, flat: 2 };
function sleepModel() {
  const t = today(), from = ymd(addD(pd(t), -SLEEP.days)), byDate = {};
  for (const x of D.daily) if (isNum(x.sleep_hours)) byDate[x.date] = x.sleep_hours;
  const easy = D.sessions.filter(s => (s.sport === 'run' || s.sport === 'bike') && s.status === 'done' && s.date >= from && s.date <= t && !isQ(s) && s.actual && okAct(s.actual, 15) && !((wxFor(s)?.a ?? 0) >= HEAT.hot));
  const med = {}; for (const sp of ['run', 'bike']) med[sp] = median(easy.filter(s => s.sport === sp).map(s => s.actual.avg_hr));
  const pts = easy.filter(s => isNum(byDate[s.date]) && isNum(med[s.sport])).map(s => ({ s, sl: byDate[s.date], d: s.actual.avg_hr - med[s.sport] }));
  const lo = pts.filter(p => p.sl < SLEEP.short), hi = pts.filter(p => p.sl >= SLEEP.short);
  const ok = lo.length >= SLEEP.minEach && hi.length >= SLEEP.minEach;
  return { lo, hi, ok, diff: ok ? avg(lo.map(p => p.d)) - avg(hi.map(p => p.d)) : null };
}
function sleepVerdict(m) {
  if (!m.ok) return null;
  const d = Math.round(m.diff);
  return Math.abs(m.diff) < SLEEP.flat ? 'Short nights have not changed your easy heart rate.'
    : `After nights under ${SLEEP.short} hours, your easy heart rate is ${Math.abs(d)} bpm ${d > 0 ? 'higher' : 'lower'}.`;
}
function sleepCard() {
  const m = sleepModel(), v = sleepVerdict(m);
  const need = `Needs ${SLEEP.minEach} easy sessions after short nights and ${SLEEP.minEach} after good ones. So far: ${m.lo.length} and ${m.hi.length}.`;
  return `<section class="card pr"${ddA('sleep')} aria-label="${esc(`Sleep and easy heart rate. ${v || 'Not enough data yet.'} Tap for details.`)}">
    <div class="prk">Sleep and easy heart rate</div>${v ? `<p class="fmt">${esc(v)}</p>` : `<p class="fmt">Not enough data yet.</p><p class="sub" style="margin:2px 0 0">${esc(need)}</p>`}</section>`;
}
function ddSleep() {
  const m = sleepModel(), v = sleepVerdict(m), sg = x => x == null ? null : (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(Math.round(x));
  let h = ddH('Sleep and easy heart rate', `Easy runs and rides, last ${SLEEP.days} days`) + `<p class="fmt" style="margin:4px 0 8px">${esc(v || 'Not enough data yet.')}</p>`;
  h += `<div class="wrapst">${sts([
    st(`Under ${SLEEP.short} h`, m.lo.length ? `${sg(avg(m.lo.map(p => p.d)))} bpm` : null, null, `${m.lo.length} sessions`),
    st(`${SLEEP.short} h or more`, m.hi.length ? `${sg(avg(m.hi.map(p => p.d)))} bpm` : null, null, `${m.hi.length} sessions`)])}</div>`;
  h += h3('How to read it') + `<p class="sub">Each number is how far your heart rate was from your usual easy heart rate for that sport. A higher heart rate at the same easy effort means the body is still recovering. After a short night, keep the session easy, or swap it for rest.</p>`
    + h3('Based on') + `<p class="sub">Sleep from your Garmin for the night before. Hot sessions (feels like ${HEAT.hot}°C or more) are left out.</p>`;
  return h;
}

// ---------- performance (the Progress tab) ----------
// In goal order: weight, nutrition, bouldering, hangboard, calisthenics, running, consistency, volume, recovery (folded).
// Everything comes from the data the coach already sends. Race cards come last, and only when plan.race is set.
let recOpen = false;
const doneIn = (w, sp) => sesIn(w.start, w.end).filter(s => s.status === 'done' && s.actual && (!sp || s.sport === sp));
const okAct = (a, minMin) => isNum(a.min) && a.min >= minMin && isNum(a.avg_hr) && a.avg_hr >= 80;
// Climbing: hardest grade sent in the week (per type).
const wkTop = (w, boulder) => { const n = doneIn(w, 'climb').map(s => topSent(s, boulder)).filter(isNum); return n.length ? Math.max(...n) : null; };
const md = d => fd(d, { day: 'numeric', month: 'short' });
// Weight chart: each weigh-in as a dot, the 7-day average as a line, and the target band from plan.nutrition.
function weightChart(id, from, t) {
  const W = weights(); if (!W.length) return '';
  const lo = from > W[0].date ? from : W[0].date, xs = dayXs(lo, t), by = Object.fromEntries(W.map(p => [p.date, p.v]));
  const pre = dayXs(ymd(addD(pd(lo), -6)), t), ma = Calc.movingAvg(pre.map(d => ({ date: d, v: by[d] ?? null }))).slice(6);
  const B = xs.map(d => Calc.targetBand(D.plan?.nutrition, W, d)), hi = B.map(b => b ? b.hi : null), bl = B.map(b => b ? b.lo : null);
  const kg = v => `${r1(v)} kg`, C = '#64d2ff';
  charts.push([id, (Wd, H) => lineSvg(Wd, H, xs, [
    { l: 'Target', vals: hi, lo: bl, color: 'var(--tint)', f: (v, i) => bandTxt({ lo: bl[i], hi: v }) },
    { l: 'Weight', f: kg, vals: xs.map(d => by[d] ?? null), color: C, line: false, dots: true, r: 2.6, dop: .7 },
    { l: '7-day avg', f: kg, vals: ma, color: C, w: 2.5, end: true }], { fmt: v => r1(v) })]);
  const last = W[W.length - 1];
  return chartBox(id, 'Weight', `${esc(last.v.toFixed(1))} kg <span class="sub">${esc(md(last.date))}</span>`,
    lgd(C, 'Each weigh-in') + lgi(C, '7-day average') + (B.some(Boolean) ? lgi('color-mix(in srgb,var(--tint) 35%,transparent)', 'Target') : ''), 'm:weight_kg');
}
// Bouldering projects (climbing.projects) against climbing.goal_grade.
function projectsBlock() {
  const P = arr(D.climbing?.projects).filter(p => p && typeof p === 'object'); if (!P.length) return '';
  const g = D.climbing.goal_grade ? gradeNum({ grade: D.climbing.goal_grade, type: 'boulder' }) : null;
  return `<div class="lgrp">${P.map(p => { const n = gradeNum({ grade: p.grade, type: 'boulder' }), d = isNum(n) && isNum(g) ? n - g : null, sent = p.status === 'sent';
    const det = [sent && pd(p.sent_date) ? `sent ${md(p.sent_date)}` : '', isNum(p.sessions) ? `${p.sessions} sessions` : '', d == null ? '' : d === 0 ? 'at goal grade' : d > 0 ? `${d} above goal` : `${-d} below goal`, p.note || ''].filter(Boolean).join(' · ');
    return `<div class="meal"><div><b>${esc(p.name || 'Project')} <span>${esc(p.grade || '')}</span></b>${det ? `<p>${esc(det)}</p>` : ''}</div><em><span class="pill ${sent ? 's-done' : 's-planned'}">${sent ? 'Sent' : 'Project'}</span></em></div>`; }).join('')}</div>`;
}
// Hangboard: setup, start date, the rule, and the log. Rows with finger pain are red.
function hangBlock() {
  const h = D.hangboard; if (!h || typeof h !== 'object') return '';
  const S = arr(h.sessions).filter(x => x && pd(x.date)).sort((a, b) => b.date.localeCompare(a.date)), sd = Calc.daysBetween(today(), h.starts);
  const setup = [h.edge, h.board, h.protocol].filter(Boolean).join(' · ');
  const info = (setup ? `<div>${esc(setup)}</div>` : '') + (sd != null && sd > 0 ? `<p class="sub" style="margin:6px 0 0">Starts in ${sd} day${sd > 1 ? 's' : ''} · ${esc(md(h.starts))}</p>` : '') + (h.rule ? `<p class="note">${esc(h.rule)}</p>` : '');
  const hang = x => [isNum(x.hang_sec) ? `${x.hang_sec} s` : '', isNum(x.reps) ? `${x.reps} reps` : '', isNum(x.sets) ? `${x.sets} sets` : ''].filter(Boolean).join(' · ') || '—';
  return painAlert() + (info ? `<div class="card">${info}</div>` : '')
    + (S.length ? `<table class="hbt"><thead><tr><th>Date</th><th>Added</th><th>Hangs</th><th>Pain</th></tr></thead><tbody>${S.map(x => `<tr${isNum(x.finger_pain) && x.finger_pain > 0 ? ' class="pain"' : ''}><td>${esc(md(x.date))}</td><td>${isNum(x.added_kg) ? `${x.added_kg > 0 ? '+' : ''}${esc(x.added_kg)} kg` : '—'}</td><td>${esc(hang(x))}${x.note ? `<br><span class="sub">${esc(x.note)}</span>` : ''}</td><td>${isNum(x.finger_pain) ? esc(x.finger_pain) + '/10' : '—'}</td></tr>`).join('')}</tbody></table>`
      : '<div class="nd" style="margin-top:8px">No hangboard sessions logged yet.</div>');
}
// Calisthenics: a status chip (paused / gradual / active) and the latest value of each exercise.
function caliBlock() {
  const c = D.calisthenics, S = Calc.calisthenicsStatus(c, today()), ex = arr(c?.exercises).filter(e => e && e.name);
  if (!S && !ex.length) return '';
  const L = { paused: ['Paused', 'var(--yellow)'], gradual: ['Gradual return', 'var(--moved)'], active: ['Active', 'var(--green)'] }[S?.status];
  return `<div class="card">${L ? `<span class="schip" style="--sc:${L[1]}">${L[0]}${S.until ? ' until ' + esc(md(S.until)) : ''}</span>` : ''}
    ${ex.map(e => { const lg = arr(e.log).filter(x => x && isNum(x.value) && pd(x.date)).sort((a, b) => a.date.localeCompare(b.date)), l = lg[lg.length - 1];
      return `<div class="mini"><span class="tt">${esc(e.name)}</span><span class="mm">${l ? `${esc(l.value)} ${esc(e.unit || '')} · ${esc(md(l.date))}` : '—'}</span></div>`; }).join('')}</div>`;
}
// This week's easy running: zone-2 minutes, time-weighted HR against the easy ceiling, number of runs. No distance or pace.
// wk is the week whose dates contain today (the same pick as the climbing cards); only sessions through today count.
function runCard(cap, z2, wk, t) {
  if (!wk) return '';
  const w = Calc.weekRun(sesIn(wk.start, t < wk.end ? t : wk.end), cap, z2), er = D.zones?.run?.easy_hr_range_bpm;
  const ceil = Array.isArray(er) && er.filter(isNum).length === 2 ? `${er[0]}–${er[1]}` : isNum(cap) ? `${cap}` : null;
  const hc = isNum(w.hr) && isNum(cap) ? ` style="color:${w.hr > cap ? 'var(--red)' : 'var(--green)'}"` : '';
  return `<div class="card"${ddA('sp:run')}><div class="k">This week · easy running</div><div class="mx3">
    <div><small>Zone 2</small><b>${esc(hm(w.z2))}</b><span>h:mm</span></div>
    <div><small>Avg HR</small><b${hc}>${isNum(w.hr) ? Math.round(w.hr) : '—'}</b><span>${ceil ? `ceiling ${esc(ceil)}` : 'bpm'}</span></div>
    <div><small>Runs</small><b>${w.runs}</b><span>done</span></div></div></div>`;
}
const note = t => `<p class="sub chn">${t}</p>`;
function raceCard() {
  const t = today(), from = ymd(addD(pd(t), -27)), km = raceKm();
  const done = D.sessions.filter(s => s.sport === 'run' && s.status === 'done' && isNum(s.actual?.km) && s.date <= t);
  const best = done.reduce((m, s) => !m || s.actual.km > m.actual.km ? s : m, null);
  const rec = done.filter(s => s.date >= from).reduce((m, s) => !m || s.actual.km > m.actual.km ? s : m, null);
  const p = rec ? Math.min(100, rec.actual.km / km * 100) : 0;
  return `<div class="card rcard"><div class="k" style="margin-bottom:4px">Longest run in the last 4 weeks vs race distance</div>
    <div class="srow lk"${ddA('sp:run')}><span class="chip" style="--c0:${sc('run')}"><span class="dot"></span>${SPORT_NAME.run}</span>
      <div class="track"><i class="pl" style="width:100%;background:${sc('run')}"></i><i style="width:${p}%;background:${sc('run')}"></i></div>
      <span class="n"><b>${rec ? r1(rec.actual.km) : '—'}</b> / ${r1(km)} km</span></div>
    <div class="sub rcx">${rec ? `${Math.round(rec.actual.km / km * 100)}% of race distance · ${esc(fd(rec.date, { day: 'numeric', month: 'short' }))}` : 'No runs in the last 4 weeks'}${best ? ` · longest ever ${r1(best.actual.km)} km (${esc(fd(best.date, { day: 'numeric', month: 'short', year: '2-digit' }))})` : ''}</div></div>`;
}
function adherenceCard(from, t) {
  const p0 = D.plan?.start_date || D.weeks[0]?.start; if (!p0) return '';
  const lo = from > p0 ? from : p0, ss = D.sessions.filter(s => s.date >= lo && s.date <= t && s.status !== 'planned');
  const planned = ss.filter(s => isNum(s.planned_min));
  const c = st => planned.filter(s => s.status === st).length;
  const q = planned.filter(isQ), qd = q.filter(s => s.status === 'done').length;
  const skip = {}; planned.filter(s => s.status === 'skipped').forEach(s => skip[s.sport] = (skip[s.sport] || 0) + 1);
  const skipTxt = Object.entries(skip).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${SPORT_NAME[k] || k} ${n}`).join(' · ');
  const pct = planned.length ? Math.round(c('done') / planned.length * 100) : null;
  return `<div class="card">
    <div class="k">Planned sessions done${lo === p0 ? ' since the plan started' : ' in this range'}</div>
    <div class="v">${pct != null ? pct + '<small>%</small>' : ND}</div>
    <div class="d eq">${c('done')} done · ${c('skipped')} skipped · ${c('moved')} moved, of ${planned.length}</div>
    ${q.length ? `<div class="d eq" style="margin-top:6px">Quality sessions: <b>${qd} of ${q.length}</b> done</div>` : ''}
    ${skipTxt ? `<div class="d eq" style="margin-top:6px">Most skipped: ${esc(skipTxt)}</div>` : ''}
  </div>`;
}
function scrTrends() {
  const t = today(), days = { '4w': 28, '12w': 84, '1y': 365 }[range];
  const first = [D.daily[0]?.date, D.sessions[0]?.date, D.plan?.start_date].filter(Boolean).sort()[0] || t;
  let from = days ? ymd(addD(pd(t), -days + 1)) : t;
  if (first > from || !days) from = first < t ? first : t;
  charts.length = 0;
  const u = s => v => `${r1(v)} ${s}`;
  const wks = volWeeks(from, t), wx = wks.map(w => w.start), wo = wkOpt(wks);
  const Z = D.zones || {}, runCap = (Array.isArray(Z.run?.easy_hr_range_bpm) ? Z.run.easy_hr_range_bpm[1] : null) ?? Z.run?.easy_cap_bpm ?? null;
  const z2 = Array.isArray(Z.run?.hr_zones_bpm?.z2) ? Z.run.hr_zones_bpm.z2 : null;
  const pf = v => `${Math.round(v)}%`;
  const lastV = a => { for (let i = a.length - 1; i >= 0; i--) if (isNum(a[i])) return a[i]; return null; };

  // 1. weight and weekly nutrition against the plan's targets
  const wt = weightChart('cWeight', from, t), P = D.plan?.nutrition || {};
  const wn = wks.map(w => Calc.weekNutrition(D.daily.filter(x => x.date >= w.start && x.date <= w.end)));
  const nSer = (k, l, unit, tg, col) => [{ l, f: v => `${kc(v)} ${unit}`, vals: wn.map(x => x[k]), color: col, bars: true }, { l: 'Target', f: v => `${kc(v)} ${unit}`, flat: isNum(tg) ? tg : null, color: 'var(--faint)', fl: isNum(tg) ? `Target ${kc(tg)}` : '' }];
  charts.push(['cWkKcal', (W, H) => lineSvg(W, H, wx, nSer('kcal', 'Avg calories', 'kcal', P.kcal_target, 'var(--tint)'), { zero: true, fmt: kc, ...wo })]);
  charts.push(['cWkProt', (W, H) => lineSvg(W, H, wx, nSer('protein', 'Avg protein', 'g', P.protein_target_g, '#ff6b81'), { zero: true, fmt: kc, ...wo })]);
  const wnL = lastV(wn.map(x => x.kcal)), wpL = lastV(wn.map(x => x.protein));

  // 2. bouldering: grade trend against the goal grade, and weekly load (RPE × minutes)
  const gB = wks.map(w => wkTop(w, true)), gR = wks.map(w => wkTop(w, false)), cl = wks.map(w => Calc.climbLoad(doneIn(w, 'climb')));
  const goal = D.climbing?.goal_grade || null, goalN = goal ? gradeNum({ grade: goal, type: 'boulder' }) : null;
  charts.push(['cGradeB', (W, H) => lineSvg(W, H, wx, [{ l: 'Boulder', f: v => gradeTxt(v, true), vals: gB, color: 'var(--climb)', dots: true, w: 2.5, end: 'dot' }, { l: 'Goal', f: v => gradeTxt(v, true), flat: goalN, color: 'var(--faint)', fl: goal ? `Goal ${goal}` : '' }], { fmt: v => Math.abs(v - Math.round(v)) < .01 ? gradeTxt(v, true) : '', ...wo })]);
  charts.push(['cGradeR', (W, H) => lineSvg(W, H, wx, [{ l: 'Route', f: v => gradeTxt(v, false), vals: gR, color: 'var(--yellow)', dots: true, w: 2.5, end: 'dot' }], { fmt: v => Math.abs(v - Math.round(v)) < .01 ? gradeTxt(v, false) : '', ...wo })]);
  charts.push(['cClimbLoad', (W, H) => lineSvg(W, H, wx, [{ l: 'Load', f: v => String(Math.round(v)), vals: cl, color: 'var(--climb)', bars: true }], { zero: true, fmt: v => String(Math.round(v)), ...wo })]);
  // "This week" is the week whose dates contain today, never just the last week in the list.
  const ci = wks.findIndex(w => w.start <= t && t <= w.end), topNow = ci >= 0 ? wkTop(wks[ci], true) : null, clNow = ci >= 0 ? cl[ci] : null;

  // 3. consistency: weekly % of planned minutes done. Running: easy-session HR against the cap
  const adh = wks.map(w => { if (w.pre) return null; const ss = sesIn(w.start, w.end), p = ss.reduce((x, s) => x + (isNum(s.planned_min) && (s.date < t || (s.date === t && s.status !== "planned")) ? s.planned_min : 0), 0); return p ? Math.min(150, ss.reduce((x, s) => x + doneMin(s), 0) / p * 100) : null; });
  const aw = wks.map((w, i) => i).filter(i => !wks[i].pre), awo = wkOpt(aw.map(i => wks[i]));
  charts.push(['cAdh', (W, H) => lineSvg(W, H, aw.map(i => wx[i]), [{ l: 'Done', f: pf, vals: aw.map(i => adh[i]), color: 'var(--done)', bars: true, lab: true, bc: v => v >= 80 ? 'var(--done)' : v >= 50 ? 'var(--yellow)' : 'var(--red)' }, { l: 'Plan', f: pf, flat: 100, color: 'var(--faint)', fl: '100%' }], { zero: true, fmt: pf, ...awo })]);
  const p0 = D.plan?.start_date || D.weeks[0]?.start || t;
  // Easy sessions: one dot per day with an easy session, green under the coach's cap, red over it.
  const dx = []; for (let d = pd(from); ymd(d) <= t; d = addD(d, 1)) dx.push(ymd(d));
  const easyDay = sp => { const m = {}; for (const s of D.sessions) if (s.sport === sp && s.status === 'done' && s.date >= from && s.date <= t && !isQ(s) && s.actual && okAct(s.actual, 15)) (m[s.date] = m[s.date] || []).push(s.actual.avg_hr); return dx.map(d => m[d] ? Math.round(avg(m[d])) : null); };
  for (const [sp, cap] of [['run', runCap]]) charts.push(['cEasy_' + sp, (W, H) => lineSvg(W, H, dx, [{ l: 'Avg HR', f: u('bpm'), vals: easyDay(sp), color: sc(sp), line: false, dots: true, r: 4, dc: v => !isNum(cap) ? sc(sp) : v <= cap ? 'var(--green)' : 'var(--red)' }, { l: 'Cap', f: u('bpm'), flat: cap, color: 'var(--green)', band: 'var(--green)', fl: isNum(cap) ? `Cap ${cap}` : '' }])]);
  const easyIn = D.sessions.filter(s => s.date >= (from > p0 ? from : p0) && s.date <= t && s.status === 'done' && !isQ(s) && s.actual && okAct(s.actual, 15));
  const under = (sp, cap) => { const e = easyIn.filter(s => s.sport === sp); return isNum(cap) && e.length ? `${SPORT_NAME[sp]} ${e.filter(s => s.actual.avg_hr <= cap).length}/${e.length}` : null; };
  const disc = [under('run', runCap)].filter(Boolean).join(' · ');

  // 4. volume (and form, below it)
  const labels = wks.map(wkLabel);
  const stacks = SPORTS.map(sp => ({ color: sc(sp), sp, l: SPORT_NAME[sp], vals: wks.map(w => wkMin(w, sp) / 60) }));
  const marker = wks.map(wkHours);
  charts.push(['cVol', (W, H) => stackSvg(W, H, labels, stacks, marker, wo)]);
  const lastW = wks.length ? stacks.reduce((a, s) => a + s.vals[s.vals.length - 1], 0) : null;
  const pw = D.weeks.filter(w => w.start <= t);
  let cd = 0, ct = 0; const cumD = [], cumT = [];
  // Target hours come from target_hours or the planned slot minutes; with neither, there is no target to show.
  const hasT = pw.some(w => wkHours(w) != null);
  for (const w of pw) { const th = wkHours(w); cd += wkMin(w) / 60; ct += th != null ? (w.end <= t ? th : th * Math.min(1, (pd(t) - pd(w.start)) / 864e5 / 7 + 1 / 7)) : 0; cumD.push(cd); cumT.push(hasT ? ct : null); }
  charts.push(['cCum', (W, H) => lineSvg(W, H, pw.map(w => w.start), [{ l: 'Target', f: hh, vals: cumT, color: 'var(--faint)', w: 1.5 },{ l: 'Done', f: hh, vals: cumD, color: 'var(--done)', w: 2.5, dots: true, end: true }], { zero: true, fmt: hh, ...wkOpt(pw) })]);

  // 5. recovery (folded)
  const xs = []; for (let d = pd(from); ymd(d) <= t; d = addD(d, 1)) xs.push(ymd(d));
  const by = Object.fromEntries(D.daily.map(x => [x.date, x]));
  const col = k => xs.map(d => by[d] && isNum(by[d][k]) ? by[d][k] : null);
  const lastOf = k => { for (let i = xs.length - 1; i >= 0; i--) if (by[xs[i]] && isNum(by[xs[i]][k])) return by[xs[i]][k]; return null; };
  const b = D.baselines || {};
  charts.push(['cHrv', (W, H) => lineSvg(W, H, xs, [{ l: 'Overnight', f: u('ms'), vals: col('hrv_overnight_ms'), color: '#7dd3fc', line: false, dots: true, dop: .6 }, { l: '7-day avg', f: u('ms'), vals: col('hrv_7d_ms'), color: 'var(--accent)', w: 2.5, end: true }, { l: 'Baseline', f: u('ms'), flat: b.hrv_baseline, color: 'var(--yellow)' }])]);
  charts.push(['cRhr', (W, H) => lineSvg(W, H, xs, [{ l: 'Resting HR', f: u('bpm'), vals: col('rhr_bpm'), color: 'var(--run)', line: false, dots: true, dop: .6 }, { l: '7-day avg', f: u('bpm'), vals: rollAvg(col('rhr_bpm'), 7), color: 'var(--run)', w: 2.5, end: true }, { l: '28d baseline', f: u('bpm'), flat: b.rhr_28d, color: 'var(--yellow)' }])]);
  charts.push(['cSlh', (W, H) => lineSvg(W, H, xs, [{ l: 'Sleep', f: hh, vals: col('sleep_hours'), color: '#818cf8', bars: true }, { l: 'Goal', f: hh, flat: 8, color: 'var(--faint)' }], { zero: true, fmt: hh })]);
  charts.push(['cLoad', (W, H) => lineSvg(W, H, xs, [{ l: 'Acute load', vals: col('acute_load'), color: 'var(--bike)', w: 2.5, end: true }])]);
  const hv = lastOf('hrv_overnight_ms'), h7 = lastOf('hrv_7d_ms'), rh = lastOf('rhr_bpm'), sh = lastOf('sleep_hours'), al = lastOf('acute_load');

  // 6. race (only with plan.race): weekly longest run as % of race distance
  let race = '';
  if (hasRace()) {
    const km = wks.map(w => { const k = doneIn(w, 'run').map(s => s.actual.km).filter(isNum); return k.length ? Math.max(...k) : null; });
    const RK = raceKm(), kf = (v, i) => `${pf(v)} · ${km[i].toFixed(1)} km`, lk = lastV(km);
    charts.push(['cLong_run', (W, H) => lineSvg(W, H, wx, [{ l: SPORT_NAME.run, f: kf, vals: km.map(k => isNum(k) ? k / RK * 100 : null), color: sc('run'), dots: true, w: 2.5, end: 'dot' }], { zero: true, fmt: pf, ...wo })]);
    race = `<h2>Race goal</h2>${predCard()}${raceCard()}
      ${chartBox('cLong_run', 'Longest run each week', isNum(lk) ? `${Math.round(lk / RK * 100)}% <span class="sub">· ${lk.toFixed(1)} km</span>` : null, '', 'sp:run')}
      ${note(`Your longest run of each week, as a share of the race distance (${r1(RK)} km). 100% = race distance.`)}`;
  }

  const gBv = lastV(gB), gRv = lastV(gR), ad = adh.filter(isNum), hb = hangBlock(), ca = caliBlock(), pj = projectsBlock();
  return `<h1>Progress</h1><p class="h1s">How you are moving towards your goals</p>
  <div class="seg" role="group" aria-label="Range">${['4w', '12w', '1y', 'all'].map(r => `<button data-range="${r}" aria-pressed="${range === r}">${r === 'all' ? 'All' : r}</button>`).join('')}</div>
  ${wt ? `<h2>Weight</h2>${wt}` : ''}
  ${wn.some(x => x.days) ? `<h2>Weekly nutrition</h2>${multiBox('Daily averages per week', '', [
    { id: 'cWkKcal', label: '<span class="dot" style="background:var(--tint)"></span>Calories', val: kc(wnL) ? `${kc(wnL)} kcal` : '' },
    { id: 'cWkProt', label: '<span class="dot" style="background:#ff6b81"></span>Protein', val: kc(wpL) ? `${kc(wpL)} g` : '' }], '', null)}
    ${note('Averages over the days with food logged. The dashed line is the plan’s daily target.')}` : ''}
  <h2>Bouldering</h2>
  ${sts([st('Hardest sent this week', gradeTxt(topNow, true), 'sp:climb'), st('Goal grade', goal), st('Climbing load this week', isNum(clNow) ? String(Math.round(clNow)) : null, null, 'RPE × minutes')])}
  ${gB.some(isNum) ? chartBox('cGradeB', 'Hardest boulder sent each week', gradeTxt(gBv, true), '', 'sp:climb') : ''}
  ${gR.some(isNum) ? chartBox('cGradeR', 'Hardest route sent each week', gradeTxt(gRv, false), '', 'sp:climb') : ''}
  ${pj ? `<h3>Projects${goal ? ` · goal ${esc(goal)}` : ''}</h3>${pj}` : ''}
  ${cl.some(isNum) ? chartBox('cClimbLoad', 'Climbing load each week', isNum(clNow) ? `${Math.round(clNow)} <span class="sub">this week</span>` : null, '', 'sp:climb') + note('Session RPE × minutes, summed per week. Sessions without an RPE are left out.') : ''}
  ${hb ? `<h2>Hangboard</h2>${hb}` : ''}
  ${ca ? `<h2>Calisthenics</h2>${ca}` : ''}
  <h2>Running</h2>
  ${runCard(runCap, z2, ci >= 0 ? wks[ci] : null, t)}
  ${multiBox('Easy sessions: average heart rate', disc ? `<span style="font-size:15px">${esc(disc)} <span class="sub">under cap</span></span>` : '', [['run', 'Easy runs']].map(([sp, l]) => ({ id: 'cEasy_' + sp, label: `<span class="dot" style="background:${sc(sp)}"></span>${l}` })), lgd('var(--green)', 'Under the cap') + lgd('var(--red)', 'Over the cap'), 'heat')}
  ${note('Each dot is one easy session. The green zone is below the coach\'s heart-rate cap, where easy sessions should stay. The count above is since the plan started (or for this range).')}
  ${sleepCard()}
  <h2>Consistency</h2>
  ${adherenceCard(from, t)}
  ${chartBox('cAdh', 'Planned time done each week', ad.length ? `${Math.round(ad[ad.length - 1])}% <span class="sub">this week so far</span>` : null, lgd('var(--done)', '80%+') + lgd('var(--yellow)', '50–79%') + lgd('var(--red)', 'under 50%'), null)}
  ${note('Minutes done against minutes planned up to today. Weeks before the plan have no plan, so no bar.')}
  <h2>Volume</h2>
  ${chartBox('cVol', 'Weekly volume by sport', lastW != null ? hh(lastW) + ' <span class="sub">this week</span>' : null, SPORTS.map(s => lgi(sc(s), SPORT_NAME[s])).join('') + '<span>White tick = target hours</span>', 'vol')}
  ${chartBox('cCum', 'Hours since the plan started', cumD.length ? `${hh(cd)}${hasT ? ` <span class="sub">of ${hh(ct)} target</span>` : ''}` : null, lgi('var(--done)', 'Done') + (hasT ? lgi('var(--faint)', 'Target') : ''), null)}
  ${note('Running total of training hours against the plan\'s weekly targets (the current week counts pro rata).')}
  ${formTrendsCard(from, t)}
  <details class="fold" id="recFold"${recOpen ? ' open' : ''}><summary>Recovery <span class="sub">HRV, resting HR, sleep, load (also in Garmin)</span></summary>
  ${chartBox('cHrv', 'HRV', h7 != null ? `${esc(h7)} ms <span class="sub">7d avg</span>` : (hv != null ? esc(hv) + ' ms' : null), lgd('#7dd3fc', 'Each night') + lgi('var(--accent)', '7-day average') + lgi('var(--yellow)', 'Baseline', 1), 'm:hrv_overnight_ms')}
  ${chartBox('cRhr', 'Resting HR', rh != null ? esc(rh) + ' bpm' : null, lgd('var(--run)', 'Each morning') + lgi('var(--run)', '7-day average') + lgi('var(--yellow)', '28-day baseline', 1), 'm:rhr_bpm')}
  ${chartBox('cSlh', 'Sleep', sh != null ? esc(hh(sh)) : null, lgi('#818cf8', 'Hours') + lgi('var(--faint)', '8:00', 1) + (isNum(b.sleep_hours_7d) ? `<span>7-day avg ${esc(hh(b.sleep_hours_7d))}</span>` : ''), 'm:sleep_hours')}
  ${chartBox('cLoad', 'Acute load', al != null ? esc(al) : null, '', 'm:acute_load')}
  </details>
  ${race}`;
}
document.addEventListener('toggle', e => { if (e.target.id === 'recFold') recOpen = e.target.open; }, true);
function scrTests() {
  const z = D.zones || {};
  const zcard = (sp, o) => `<div class="card"${ddA('z:' + sp)}><span class="chip" style="--c0:${sc(sp)}"><span class="dot"></span>${SPORT_NAME[sp]} ›</span>
    ${o && typeof o === 'object' && Object.keys(o).length ? Object.entries(o).map(zrow).join('') : `<div style="margin-top:10px">${ND}</div>`}</div>`;
  const T = arr(D.tests).filter(x => x && x.test);
  const types = [...new Set(T.map(x => x.test))];
  const cur = curWeekNo();
  const html = types.map((ty, k) => {
    // Undated results are placed by week label or by order, so two numeric results always make a chart.
    const rows = testsOf(ty), tp = Calc.testPoints(rows);
    const dated = tp.every(p => p.date), xl = tp.map(p => p.date ? fd(p.date, { day: 'numeric', month: 'short' }) : p.label);
    const topt = dated ? {} : { xl, titles: tp.map(p => p.date ? fd(p.date, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : p.label) };
    // One series per unit: each point keeps its own unit, and values in different units are never joined.
    const units = [...new Set(tp.map(p => p.unit))], last = tp[tp.length - 1], wu = (v, un) => `${r1(v)}${un ? ' ' + un : ''}`;
    if (tp.length >= 2) charts.push(['cTest' + k, (W, H) => lineSvg(W, H, tp.map(p => p.date || p.label), units.map(un => ({ l: units.length > 1 ? `${ty} (${un || 'no unit'})` : ty, f: v => wu(v, un), vals: tp.map(p => p.unit === un ? p.value : null), color: sc(testSport(ty)), dots: true, w: 2.5, end: un === last.unit })), { fmt: v => r1(v), dd: tp.map(() => 'test:' + ty), ...topt })]);
    return `<h2>${esc(ty)}</h2>${tp.length >= 2 ? chartBox('cTest' + k, esc(ty), esc(`${last.value}${last.unit ? ' ' + last.unit : ''}`), '', 'test:' + ty) : ''}
    <table><thead><tr><th>When</th><th>Status</th><th>Result</th></tr></thead><tbody>${rows.map(x => `<tr${ddA('test:' + ty)}><td style="white-space:nowrap">${isNum(x.week) ? `W${esc(x.week)}` : esc(fd(tDate(x), { day: 'numeric', month: 'short' }))}</td><td>${tDone(x) ? `<span class="pill s-done">Done${pd(tDate(x)) ? ' ' + esc(fd(tDate(x), { day: 'numeric', month: 'short' })) : ''}</span>` : `<span class="pill ${isNum(x.week) && x.week < cur ? 's-skipped' : 's-planned'}">${isNum(x.week) && x.week < cur ? 'Not done' : 'Planned'}</span>`}</td><td>${tRes(x) ? esc(tRes(x)) : ND}</td></tr>`).join('')}</tbody></table>`; }).join('');
  return `<p style="margin:0"><a class="sub" href="#plan" style="color:var(--tint);text-decoration:none">‹ Plan</a></p><h1>Zones and tests</h1>
  <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(min(100%,200px),1fr))">${zcard('run', z.run)}${z.climb ? zcard('climb', z.climb) : ''}</div>
  ${html || '<div class="empty" style="margin-top:12px">No tests yet.</div>'}`;
}
// tests[]: {test, week?, date?, value?, unit?, result?, sport?, done?}
const tDate = x => x.date || x.done || null;
const tRes = x => isNum(x.value) ? `${x.value}${x.unit ? ' ' + x.unit : ''}` : x.result || null;
const tDone = x => !!(x.done || tRes(x));
const testsOf = ty => arr(D.tests).filter(x => x && x.test === ty).sort((a, b) => (a.week ?? 0) - (b.week ?? 0) || String(tDate(a) || '').localeCompare(String(tDate(b) || '')));
const testSport = ty => (Object.hasOwn(TEST_SPORT, ty) ? TEST_SPORT[ty] : null) ||testsOf(ty).find(x => SPORTS.includes(x.sport))?.sport || null;

function scrLog() {
  const L = arr(D.coach_log).filter(x => x && (x.change || x.date)).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const upd = D.updated ? new Date(D.updated) : null;
  return `<p style="margin:0"><a class="sub" href="#plan" style="color:var(--tint);text-decoration:none">‹ Plan</a></p><h1>Coach log</h1>
  ${L.length ? `<ol class="log">${L.map(x => `<li><time>${esc(fd(x.date, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }))}</time><p>${esc(x.change || '')}</p></li>`).join('')}</ol>` : '<div class="empty">No plan changes logged yet.</div>'}
  <h2>Data</h2>
  <div class="card">
    <div class="k">Source</div><div>${SRC === 'api' ? 'Coach database' : SRC === 'cache' ? 'Saved copy on this phone (offline)' : SRC === 'sample' ? 'Sample data (nothing from the coach yet)' : 'Loading'}</div>
    <div class="k" style="margin-top:8px">Coach last updated</div><div>${upd && !isNaN(upd) ? esc(upd.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })) : ND}</div>
    ${hasSess() ? `${UPD.length ? `<div class="k" style="margin-top:8px">Recent updates</div><div class="sub">${UPD.slice(0, 8).map(u => esc(new Date(u.received_at).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })) + ` · ${esc(u.mode)} · ${esc(u.sessions)} sessions, ${esc(u.daily)} days`).join('<br>')}</div>` : ''}
    <p style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px"><button class="btn ghost" id="reload">Refresh now</button><button class="btn ghost" id="logout">Sign out</button></p>` : ''}
    <details><summary>Copy current data as JSON</summary><p><button class="btn ghost" id="cpy">Copy to clipboard</button> <span class="msg" id="cpyMsg"></span></p></details>
  </div>`;
}

// ---------- drill-down ----------
// Every number on the screens opens a sheet with its history and detail. Keys:
// m:<daily field> · day:<date> · s:<session id> · sm:<sport>:<metric> · sp:<sport> · wk:<n> · vol · ph:<id> · z:<sport> · test:<type> · race
const MET = {
  training_readiness: { l: 'Training readiness', up: true, c: 'var(--green)' },
  sleep_score: { l: 'Sleep score', u: '/100', up: true, c: '#818cf8' },
  sleep_hours: { l: 'Sleep time', f: hh, up: true, base: 'sleep_hours_7d', bl: '7-day avg (coach)', c: '#818cf8', zero: true },
  hrv_overnight_ms: { l: 'HRV overnight', u: 'ms', up: true, base: 'hrv_baseline', bl: 'Baseline', c: '#7dd3fc' },
  hrv_7d_ms: { l: 'HRV 7-day avg', u: 'ms', up: true, base: 'hrv_baseline', bl: 'Baseline', c: 'var(--accent)' },
  rhr_bpm: { l: 'Resting HR', u: 'bpm', up: false, base: 'rhr_28d', bl: '28-day baseline', c: 'var(--run)' },
  body_battery_charged: { l: 'Body battery charged', up: true, c: 'var(--mobility)' },
  acute_load: { l: 'Acute load', up: null, c: 'var(--bike)' },
  weight_kg: { l: 'Weight', u: 'kg', up: null, c: '#64d2ff' },
};
const mFmt = (k, v) => !isNum(v) ? null : MET[k]?.f ? MET[k].f(v) : `${r1(v)}${MET[k]?.u ? ' ' + MET[k].u : ''}`;
const SMET = { min: 'Time', km: 'Distance', pace: 'Pace', avg_hr: 'Avg HR', avg_power: 'Avg power', load: 'Load', sends: 'Climbs sent', top_boulder: 'Top boulder sent', top_rope: 'Top route sent' };
const r1 = v => isNum(v) ? Math.round(v * 10) / 10 : null;
const avg = a => { const v = a.filter(isNum); return v.length ? v.reduce((x, y) => x + y, 0) / v.length : null; };
const sesId = s => [s.date, s.start || '', s.sport || '', s.title || ''].join('|');
const findSes = id => D.sessions.find(s => sesId(s) === id) || null;
// Pace is worked out from the synced time and distance: s/km (run), s/100 m (swim), km/h (bike).
function paceOf(s) {
  const a = s.actual || {}; if (!isNum(a.min) || !isNum(a.km) || a.km <= 0 || a.min <= 0) return null;
  return s.sport === 'run' ? a.min * 60 / a.km : s.sport === 'swim' ? a.min * 60 / (a.km * 10) : s.sport === 'bike' ? a.km / (a.min / 60) : null;
}
const paceLbl = sp => sp === 'bike' ? 'Speed' : 'Pace';
const smVal = (s, k) => k === 'pace' ? paceOf(s) : k === 'sends' ? (climbsOf(s).length ? climbsOf(s).filter(c => SENT.test(c.result || '')).length : null) : k === 'top_boulder' ? topSent(s, true) : k === 'top_rope' ? topSent(s, false) : (isNum(s.actual?.[k]) ? s.actual[k] : null);
const smFmt = (sp, k, v) => !isNum(v) ? null : k === 'top_boulder' ? gradeTxt(v, true) : k === 'top_rope' ? gradeTxt(v, false) : k === 'sends' ? String(Math.round(v)) : k === 'pace' ? (sp === 'bike' ? `${r1(v)} km/h` : `${mss(v)} /${sp === 'swim' ? '100m' : 'km'}`) : k === 'min' ? hm(v) : k === 'km' ? `${r1(v)} km` : k === 'avg_hr' ? `${Math.round(v)} bpm` : k === 'avg_power' ? `${Math.round(v)} W` : `${r1(v)}`;
const smLbl = (sp, k) => k === 'pace' ? paceLbl(sp) : SMET[k] || k;
const higherBetter = (sp, k) => k === 'pace' ? sp === 'bike' : k === 'avg_hr' ? null : true;
const TEST_SPORT = { LTHR: 'run', '5K': 'run', '10K': 'run', 'Max hang': 'climb' };
const zlbl = k => k === 'css_s_per_100' ? 'CSS pace' : k.replace(/_/g, ' ').replace(/\bw\b/, '(W)').replace(/\bbpm\b/, '(bpm)').replace(/\bftp\b/i, 'FTP').replace(/\bz(\d)\b/i, 'Z$1').replace(/\bhr\b/i, 'HR').replace(/\blthr\b/i, 'LTHR').replace(/^./, c => c.toUpperCase());
const zfmt = v => Array.isArray(v) ? v.map(x => esc(x)).join('–') : (v && typeof v === 'object' ? esc(JSON.stringify(v)) : esc(v));
function zrow([k, v]) {
  if (v == null) return `<div style="margin-top:10px"><div class="k">${esc(zlbl(k))}</div><div>${ND}</div></div>`;
  if (typeof v === 'string' && v.length > 24) return `<p class="sub" style="margin:12px 0 0">${esc(zlbl(k))}: ${esc(v)}</p>`;
  if (typeof v === 'object' && !Array.isArray(v)) return `<div style="margin-top:10px"><div class="k">${esc(zlbl(k))}</div>${Object.entries(v).map(([a, b]) => `<div class="mini"><span class="tt">${esc(zlbl(a))}</span><span class="mm">${zfmt(b)}</span></div>`).join('')}</div>`;
  return `<div style="margin-top:10px"><div class="k">${esc(zlbl(k))}</div><div class="v" style="font-size:26px">${k === 'css_s_per_100' && isNum(v) ? esc(mss(v)) + '<small>/100m</small>' : zfmt(v)}</div></div>`;
}
// Weeks for weekly charts: plan weeks, and calendar weeks (Sunday start, marked pre) wherever no plan week covers
// the range: before the plan, after it ends, or with no plan weeks at all. Calendar weeks are cut at plan weeks.
function volWeeks(from, t) {
  const plan = D.weeks.filter(w => pd(w.start) && pd(w.end) && w.end >= from && w.start <= t).map(w => ({ ...w }));
  const out = [];
  const fill = (a, b, cut) => { // calendar weeks covering a..b; with cut, the first one starts at a, not on Sunday
    for (let s = addD(pd(a), -pd(a).getDay()); ymd(s) <= b; s = addD(s, 7)) {
      const st = cut && ymd(s) < a ? a : ymd(s), e = ymd(addD(s, 6));
      out.push({ start: st, end: e < b ? e : b, pre: true });
    }
  };
  let next = from, first = true;
  for (const w of plan) {
    if (w.start > next) fill(next, ymd(addD(pd(w.start), -1)), !first);
    out.push(w); first = false;
    const after = ymd(addD(pd(w.end), 1)); if (after > next) next = after;
  }
  if (next <= t) fill(next, ymd(addD(pd(t), 6 - pd(t).getDay())), !first); // through the Saturday of this week
  return out;
}
const wkLabel = w => w.pre ? fd(w.start, { day: 'numeric', month: 'short' }) : 'W' + w.week;
const wkMin = (w, sp) => sesIn(w.start, w.end).filter(s => !sp || s.sport === sp).reduce((a, s) => a + doneMin(s), 0);
const wkOpt = wks => ({ titles: wks.map(w => w.pre ? 'Week of ' + fd(w.start, { day: 'numeric', month: 'short', year: 'numeric' }) : `Week ${w.week} · ${fd(w.start, { day: 'numeric', month: 'short' })}`), dd: wks.map(w => w.pre ? null : 'wk:' + w.week) });
const weekOf = date => D.weeks.find(w => w.start && w.end && w.start <= date && date <= w.end)?.week ?? null;

// sheet state: a stack of keys, mirrored in browser history so the phone's back gesture closes a level.
let DDS = [];
const ddCharts = [], ddROs = [];
const ddA = key => ` data-dd="${esc(key)}" role="button" tabindex="0"`;
function ddOpen(key) { DDS.push(key); try { history.pushState({ dd: DDS.length }, ''); } catch {} ddDraw(); }
function ddClose() { const n = DDS.length; if (!n) return; DDS = []; ddDraw(); try { history.go(-n); } catch {} }
function ddBack() { if (DDS.length <= 1) return ddClose(); DDS.pop(); ddDraw(); try { history.back(); } catch {} }
window.addEventListener('popstate', () => { const n = history.state?.dd || 0; if (n < DDS.length) { DDS.length = n; ddDraw(); } });
function mount(list, ros, root) {
  for (const [id, fn] of list) {
    const el = root.querySelector('#' + id); if (!el) continue;
    const svg = el.querySelector('svg');
    const draw = () => { const W = el.clientWidth, H = el.clientHeight; if (!W) return; svg.setAttribute('viewBox', `0 0 ${W} ${H}`); HIT = null; svg.innerHTML = fn(W, H); el._hit = HIT; tipHide(el); };
    const ro = new ResizeObserver(draw); ro.observe(el); ros.push(ro);
    el.onpointerdown = el.onpointermove = ev => { if (ev.pointerType !== 'mouse' && ev.type === 'pointermove' && !el.querySelector('.ov')) return; tipAt(el, ev); };
    el.onpointerleave = ev => { if (ev.pointerType === 'mouse') tipHide(el); };
  }
}
function ddDraw(keep) {
  ddROs.forEach(r => r.disconnect()); ddROs.length = 0; ddCharts.length = 0;
  const el = $('#dd'); if (!el) return;
  if (!DDS.length || !D) { el.hidden = true; el.innerHTML = ''; document.body.style.overflow = ''; return; }
  const top = keep ? el.querySelector('.pn')?.scrollTop || 0 : 0;
  let html; try { html = ddBody(DDS[DDS.length - 1]); } catch (e) { console.error(e); html = `<div class="empty">This detail could not be drawn.<br><span class="sub">${esc(e.message)}</span></div>`; }
  el.innerHTML = `<div class="pn" role="dialog" aria-modal="true" aria-label="Detail"><div class="bar">${DDS.length > 1 ? '<button class="ib" data-ddback aria-label="Back">‹</button>' : '<span class="ib0"></span>'}<span class="grab"></span><button class="ib" data-ddclose aria-label="Close">✕</button></div>${html}</div>`;
  el.hidden = false; document.body.style.overflow = 'hidden';
  el.querySelector('.pn').scrollTop = top;
  mount(ddCharts, ddROs, el);
  if (!keep) el.querySelector('.ib')?.focus({ preventScroll: true });
}
function ddBody(key) {
  const i = key.indexOf(':'), t = i < 0 ? key : key.slice(0, i), a = i < 0 ? '' : key.slice(i + 1);
  const F = { m: ddMetric, day: ddDay, s: ddSes, sm: ddSesMetric, sp: ddSport, wk: ddWeek, vol: ddVol, ph: ddPhase, z: ddZone, test: ddTest, race: hasRace() ? ddRace : ddGoals, goals: ddGoals, fit: ddForm, pred: hasRace() ? ddPred : ddGoals, heat: ddHeat, sleep: ddSleep }[t];
  return F ? F(a) : '<div class="empty">Nothing to show.</div>';
}
const ddc = (fn, h = 180) => { const id = 'ddc' + ddCharts.length; ddCharts.push([id, fn]); return `<div class="fig" id="${id}" style="height:${h}px"><svg></svg></div>`; };
const ddH = (title, sub, color) => `<h2 class="ddt">${color ? `<span class="dot" style="background:${color}"></span>` : ''}${title}</h2>${sub ? `<p class="sub ddsub">${sub}</p>` : ''}`;
const st = (k, v, dd, sub) => `<div class="st"${dd ? ddA(dd) : ''}><div class="k">${esc(k)}</div><div class="v2">${v == null ? ND : esc(v)}</div>${sub ? `<div class="d">${sub}</div>` : ''}</div>`;
const sts = cells => `<div class="sts">${cells.join('')}</div>`;
const h3 = t => `<h3>${t}</h3>`;
const dlt = (v, ref, fmt, goodUp) => { if (!isNum(v) || !isNum(ref)) return ''; const d = v - ref; if (Math.abs(d) < 1e-9) return '<span class="eq">same</span>'; const cls = goodUp == null ? 'eq' : (d > 0) === goodUp ? 'up' : 'dn'; return `<span class="${cls}">${d > 0 ? '+' : '−'}${esc(fmt(Math.abs(d)))}</span>`; };
const sesRow = (s, right) => `<div class="mini lk"${ddA('s:' + sesId(s))}><span class="dot" style="background:${sc(s.sport)}"></span><span class="mm">${esc(fd(s.date, { day: 'numeric', month: 'short', year: '2-digit' }))}</span><span class="tt">${esc(s.title ? (SPORT_ICON[s.sport] ? SPORT_ICON[s.sport] + ' ' : '') + s.title : SPORT_NAME[s.sport] || 'Session')}${isQ(s) ? ' <span class="pill q">Quality</span>' : ''}</span>${right != null ? `<span class="mm">${esc(right)}</span>` : `<span class="mm">${hm(s.status === 'done' && isNum(s.actual?.min) ? s.actual.min : s.planned_min) ?? ''}</span><span class="pill s-${STATUS.includes(s.status) ? s.status : 'planned'}">${esc(s.status || 'planned')}</span>`}</div>`;
const dayXs = (a, b) => { const xs = []; for (let d = pd(a); ymd(d) <= b; d = addD(d, 1)) xs.push(ymd(d)); return xs; };

function ddMetric(k) {
  const M = MET[k] || { l: zlbl(k) }, f = v => mFmt(k, v);
  const rows = D.daily.filter(x => isNum(x[k]));
  if (!rows.length) return ddH(esc(M.l)) + `<div class="empty">No data yet for ${esc(M.l.toLowerCase())}.</div>`;
  const last = rows[rows.length - 1], end = last.date;
  const win = n => rows.filter(x => x.date > ymd(addD(pd(end), -n))).map(x => x[k]);
  const a7 = avg(win(7)), a28 = avg(win(28)), w90 = win(90);
  const base = M.base ? D.baselines?.[M.base] : null;
  const xs = dayXs([ymd(addD(pd(end), -89)), rows[0].date].sort()[1], end);
  const by = Object.fromEntries(rows.map(x => [x.date, x[k]]));
  const vals = xs.map(d => isNum(by[d]) ? by[d] : null), roll = xs.map((_, i) => avg(vals.slice(Math.max(0, i - 6), i + 1)));
  const fmtAxis = M.f ? M.f : v => r1(v);
  const ser = [{ l: M.l, f, vals, color: M.c || 'var(--accent)', dots: true, w: 1.2, op: .7 }, { l: '7-day avg', f, vals: roll, color: 'var(--accent)', w: 2.5 }];
  if (isNum(base)) ser.push({ l: M.bl, f, flat: base, color: 'var(--yellow)' });
  let flags = '';
  if (k === 'training_readiness') {
    const c = { green: 0, yellow: 0, red: 0 }; D.daily.filter(x => x.date > ymd(addD(pd(end), -28))).forEach(x => { if (c[x.readiness_flag] != null) c[x.readiness_flag]++; });
    flags = h3('Readiness flags · last 28 days') + sts(FLAGS.map(fl => st(fl[0].toUpperCase() + fl.slice(1), `${c[fl]} days`)));
  }
  const recent = rows.slice(-14).reverse();
  return ddH(esc(M.l), `Latest: ${esc(fd(last.date, { weekday: 'short', day: 'numeric', month: 'short' }))}`, M.c)
    + sts([st('Latest', f(last[k]), 'day:' + last.date, dlt(last[k], a28, f, M.up) ? dlt(last[k], a28, f, M.up) + ' vs 28d avg' : ''),
      st('7-day avg', f(a7), null, dlt(a7, a28, f, M.up) ? dlt(a7, a28, f, M.up) + ' vs 28d' : ''), st('28-day avg', f(a28)),
      st('90-day range', w90.length ? `${f(Math.min(...w90))} – ${f(Math.max(...w90))}` : null),
      ...(M.base ? [st(M.bl, f(base), null, isNum(base) ? dlt(last[k], base, f, M.up) + ' latest vs this' : 'Not set by the coach yet')] : []),
      st('Days with data', `${rows.length}`, null, `since ${esc(fd(rows[0].date, { day: 'numeric', month: 'short', year: '2-digit' }))}`)])
    + h3('Last 90 days') + ddc((W, H) => lineSvg(W, H, xs, ser, { fmt: fmtAxis, zero: M.zero }))
    + `<div class="lg">${lgi(M.c || 'var(--accent)', 'Daily')}${lgi('var(--accent)', '7-day rolling avg')}${isNum(base) ? lgi('var(--yellow)', M.bl, 1) : ''}</div>`
    + flags
    + h3('Day by day') + `<table><thead><tr><th>Date</th><th>${esc(M.l)}</th><th>vs 28d avg</th></tr></thead><tbody>${recent.map(x => `<tr${ddA('day:' + x.date)}><td>${esc(fd(x.date))}</td><td><b>${esc(f(x[k]))}</b></td><td>${dlt(x[k], a28, f, M.up) || '—'}</td></tr>`).join('')}</tbody></table>`;
}

function ddDay(date) {
  const x = D.daily.find(d => d.date === date) || null, ss = D.sessions.filter(s => s.date === date);
  const prev = ymd(addD(pd(date), -1)), next = ymd(addD(pd(date), 1));
  const nav = `<div class="ddnav"><button class="btn ghost"${ddA('day:' + prev)}>‹ ${esc(fd(prev, { day: 'numeric', month: 'short' }))}</button>${next <= today() ? `<button class="btn ghost"${ddA('day:' + next)}>${esc(fd(next, { day: 'numeric', month: 'short' }))} ›</button>` : ''}</div>`;
  let body;
  if (!x) body = `<div class="empty">No Garmin data for this day.</div>`;
  else {
    const fl = FLAGS.includes(x.readiness_flag) ? x.readiness_flag : null;
    const extra = Object.entries(x).filter(([k, v]) => !MET[k] && !['date', 'readiness_flag', 'note'].includes(k) && v != null && typeof v !== 'object');
    body = (fl ? `<p><span class="pill" style="color:var(--${fl})">${fl[0].toUpperCase() + fl.slice(1)} readiness</span></p>` : '')
      + sts(Object.keys(MET).map(k => st(MET[k].l, mFmt(k, x[k]), isNum(x[k]) ? 'm:' + k : null)))
      + (extra.length ? sts(extra.map(([k, v]) => st(zlbl(k), String(v)))) : '')
      + (x.note ? `<p class="sub">${esc(x.note)}</p>` : '');
  }
  return ddH(esc(fd(date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })), weekOf(date) ? `Week ${weekOf(date)}` : '') + nav + body
    + h3('Sessions') + (ss.length ? ss.map(s => sesRow(s)).join('') : '<div class="nd">No sessions this day.</div>');
}

function ddSes(id) {
  const s = findSes(id); if (!s) return '<div class="empty">This session is no longer in the data.</div>';
  const a = s.actual || {}, sp = s.sport;
  const keys = ['min', 'km', 'pace', 'sends', 'top_boulder', 'top_rope', 'avg_hr', 'load'].filter(k => isNum(smVal(s, k)));
  const prev = D.sessions.filter(o => o.sport === sp && o.status === 'done' && o !== s && (o.date + (o.start || '')) < (s.date + (s.start || '')) && o.actual).slice(-8);
  const cmp = keys.filter(k => k !== 'load').map(k => { const pv = avg(prev.map(o => smVal(o, k))); return [k, pv]; });
  const wn = weekOf(s.date), dy = D.daily.find(d => d.date === s.date);
  const pl = isNum(s.planned_min) && isNum(a.min) ? Math.round(a.min / s.planned_min * 100) : null;
  return ddH(esc(s.title ? (SPORT_ICON[sp] ? SPORT_ICON[sp] + ' ' : '') + s.title : SPORT_NAME[sp] || 'Session'), `${esc(fd(s.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))}${s.start ? ' · ' + esc(s.start) + (s.end ? '–' + esc(s.end) : '') : ''}`, sc(sp))
    + `<p style="display:flex;gap:6px;flex-wrap:wrap"><span class="chip lk"${ddA('sp:' + sp)} style="--c0:${sc(sp)}"><span class="dot"></span>${esc(SPORT_NAME[sp] || sp || 'Session')} ›</span><span class="pill s-${STATUS.includes(s.status) ? s.status : 'planned'}">${esc(s.status || 'planned')}</span>${isQ(s) ? '<span class="pill q">Quality</span>' : ''}${wn ? `<span class="pill lk eq"${ddA('wk:' + wn)}>Week ${wn} ›</span>` : ''}</p>`
    + (s.review ? `<div class="ddrv">${reviewView(s)}</div>` : '')
    + (isNum(s.planned_min) || isNum(a.min) ? sts([st('Planned', hm(s.planned_min)), st('Done', hm(a.min), null, pl != null ? `<span class="${pl >= 90 ? 'up' : 'eq'}">${pl}% of plan</span>` : '')]) : '')
    + (keys.length ? h3('Activity · tap for history') + sts(keys.map(k => st(smLbl(sp, k), smFmt(sp, k, smVal(s, k)), 'sm:' + sp + ':' + k))) : (s.status === 'done' ? '<div class="nd">No activity data synced.</div>' : ''))
    + (climbsOf(s).length ? climbsBlock(s) : lapsBlock(s))
    + strengthIdeas(s)
    + wxBlock(s)
    + (s.status === 'done' && !s.workout && s.description ? (s.review ? `<details class="dfull"><summary>Coach's notes</summary><div class="desc ddesc">${esc(s.description)}</div></details>` : h3("Coach's notes") + `<div class="desc ddesc">${esc(s.description)}</div>`) : '')
    + ((s.status !== 'done' || s.workout) && (s.description || s.workout) ? h3(s.status === 'done' ? 'What was planned' : 'Workout') + `<div class="ddwo">${wkView(s)}</div>` + (s.description && (s.workout || wkOf(s).steps.length || wkOf(s).tg.length) ? `<details class="dfull"><summary>Coach's full text</summary><div class="desc ddesc">${esc(s.description)}</div></details>` : '') : '')
    + (prev.length && cmp.length ? h3(prev.length === 1 ? `Compared with your previous ${esc((SPORT_WORD[sp] || sp).toLowerCase())} session` : `Compared with your last ${prev.length} ${esc((SPORT_WORD[sp] || sp).toLowerCase())} sessions`) + sts(cmp.map(([k, pv]) => st(smLbl(sp, k) + ' avg', smFmt(sp, k, pv), null, dlt(smVal(s, k), pv, v => smFmt(sp, k, v) ?? '', higherBetter(sp, k)) ? dlt(smVal(s, k), pv, v => smFmt(sp, k, v) ?? '', higherBetter(sp, k)) + ' this one' : ''))) : '')
    + (dy ? h3('That morning') + sts(['training_readiness', 'sleep_hours', 'hrv_overnight_ms', 'rhr_bpm'].map(k => st(MET[k].l, mFmt(k, dy[k]), 'day:' + s.date))) : '')
    + (prev.length ? h3('Previous sessions') + prev.slice().reverse().map(o => sesRow(o)).join('') : '');
}

function ddSesMetric(arg) {
  const [sp, k] = arg.split(':');
  const ss = D.sessions.filter(s => s.sport === sp && s.status === 'done' && isNum(smVal(s, k)));
  const L = smLbl(sp, k), f = v => smFmt(sp, k, v);
  if (!ss.length) return ddH(`${esc(SPORT_NAME[sp] || sp)} · ${esc(L)}`, '', sc(sp)) + `<div class="empty">No ${esc(L.toLowerCase())} data for this sport yet.</div>`;
  const vals = ss.map(s => smVal(s, k)), t = today();
  const in4 = ss.filter(s => s.date > ymd(addD(pd(t), -28))).map(s => smVal(s, k));
  const hb = higherBetter(sp, k);
  const best = hb == null ? null : ss.reduce((b, s) => b == null || (hb ? smVal(s, k) > smVal(b, k) : smVal(s, k) < smVal(b, k)) ? s : b, null);
  const last = ss.slice(-60), xs = last.map(s => s.date), lv = last.map(s => smVal(s, k));
  const roll = lv.map((_, i) => avg(lv.slice(Math.max(0, i - 4), i + 1)));
  const axis = k === 'pace' ? (sp === 'bike' ? r1 : mss) : k === 'min' ? hm : r1;
  return ddH(`${esc(SPORT_NAME[sp] || sp)} · ${esc(L)}`, `${ss.length} sessions with data`, sc(sp))
    + sts([st('Latest', f(vals[vals.length - 1]), 's:' + sesId(ss[ss.length - 1]), esc(fd(ss[ss.length - 1].date, { day: 'numeric', month: 'short' }))),
      st('Avg · last 4 weeks', f(avg(in4)), null, in4.length ? `${in4.length} sessions` : 'no sessions'), st('Avg · all', f(avg(vals))),
      best ? st(hb ? 'Best' : 'Fastest', f(smVal(best, k)), 's:' + sesId(best), esc(fd(best.date, { day: 'numeric', month: 'short', year: '2-digit' }))) : st('Range', `${f(Math.min(...vals))} – ${f(Math.max(...vals))}`)])
    + h3(`Per session · last ${last.length}`) + ddc((W, H) => lineSvg(W, H, xs, [{ l: L, f, vals: lv, color: sc(sp), dots: true, w: 1.2, op: .75 }, { l: '5-session avg', f, vals: roll, color: 'var(--accent)', w: 2.5 }], { fmt: axis, zero: k === 'min' || k === 'km', dd: last.map(s => 's:' + sesId(s)), titles: last.map(s => fd(s.date, { weekday: 'short', day: 'numeric', month: 'short', year: '2-digit' }) + ' · ' + (s.title || '')) }))
    + `<div class="lg">${lgi(sc(sp), 'Each session')}${lgi('var(--accent)', '5-session avg')}${k === 'pace' && sp !== 'bike' ? '<span>Lower = faster</span>' : ''}</div>`
    + h3('Sessions') + ss.slice(-20).reverse().map(s => sesRow(s, f(smVal(s, k)))).join('');
}

function ddSport(sp) {
  const all = D.sessions.filter(s => s.sport === sp), done = all.filter(s => s.status === 'done'), t = today();
  if (!all.length) return ddH(esc(SPORT_NAME[sp] || sp), '', sc(sp)) + '<div class="empty">No sessions for this sport yet.</div>';
  const since = ymd(addD(pd(t), -83)), d12 = done.filter(s => s.date >= since);
  const sum = (a, k) => a.reduce((x, s) => x + (isNum(s.actual?.[k]) ? s.actual[k] : 0), 0);
  const wks = volWeeks(ymd(addD(pd(t), -26 * 7)), t), lab = wks.map(wkLabel), vals = wks.map(w => wkMin(w, sp) / 60);
  const keys = ['pace', 'avg_hr', 'avg_power', 'km', 'min'].filter(k => done.some(s => isNum(smVal(s, k))));
  const longest = done.filter(s => isNum(s.actual?.min)).sort((a, b) => b.actual.min - a.actual.min)[0];
  const farthest = done.filter(s => isNum(s.actual?.km)).sort((a, b) => b.actual.km - a.actual.km)[0];
  const skipped = all.filter(s => s.status === 'skipped').length;
  return ddH(esc(SPORT_NAME[sp] || sp), `${done.length} sessions done since ${esc(fd(done[0]?.date || all[0].date, { day: 'numeric', month: 'short', year: 'numeric' }))}`, sc(sp))
    + sts([st('Last 12 weeks', hm(d12.reduce((a, s) => a + doneMin(s), 0)), null, `${d12.length} sessions`), st('Per week · 12w', hm(d12.reduce((a, s) => a + doneMin(s), 0) / 12)),
      st('Distance · 12w', sum(d12, 'km') ? `${r1(sum(d12, 'km'))} km` : null), st('All time', hm(done.reduce((a, s) => a + doneMin(s), 0)), null, sum(done, 'km') ? `${esc(r1(sum(done, 'km')))} km` : ''),
      ...(longest ? [st('Longest', hm(longest.actual.min), 's:' + sesId(longest), esc(fd(longest.date, { day: 'numeric', month: 'short', year: '2-digit' })))] : []),
      ...(farthest ? [st('Farthest', `${r1(farthest.actual.km)} km`, 's:' + sesId(farthest), esc(fd(farthest.date, { day: 'numeric', month: 'short', year: '2-digit' })))] : []),
      ...(skipped ? [st('Skipped', `${skipped}`)] : [])])
    + h3('Weekly time · last 26 weeks') + ddc((W, H) => stackSvg(W, H, lab, [{ color: sc(sp), l: SPORT_NAME[sp] || sp, vals }], wks.map(() => null), wkOpt(wks)))
    + (keys.length ? h3('Metrics · tap for history') + sts(keys.map(k => { const v = done.filter(s => isNum(smVal(s, k))); return st(smLbl(sp, k), smFmt(sp, k, avg(v.slice(-5).map(s => smVal(s, k)))), 'sm:' + sp + ':' + k, 'avg of last 5'); })) : '')
    + (['swim', 'bike', 'run'].includes(sp) ? `<p><button class="btn ghost"${ddA('z:' + sp)}>${esc(SPORT_NAME[sp])} zones and tests ›</button></p>` : '')
    + h3('Recent sessions') + all.filter(s => s.date <= t).slice(-15).reverse().map(s => sesRow(s)).join('')
    + (all.some(s => s.date > t) ? h3('Coming up') + all.filter(s => s.date > t).slice(0, 6).map(s => sesRow(s)).join('') : '');
}

function ddWeek(nS) {
  const n = +nS, [a, b] = weekRange(n), w = D.weeks.find(x => x.week === n), ph = phaseById(w?.phase);
  if (!a) return '<div class="empty">This week is not in the plan.</div>';
  const ss = sesIn(a, b), tgt = isNum(w?.target_hours) ? w.target_hours * 60 : null;
  const totP = ss.reduce((x, s) => x + (isNum(s.planned_min) ? s.planned_min : 0), 0), totD = ss.reduce((x, s) => x + doneMin(s), 0);
  const per = {}; for (const s of ss) { const k = s.sport || 'other'; per[k] ??= { p: 0, d: 0 }; per[k].p += isNum(s.planned_min) ? s.planned_min : 0; per[k].d += doneMin(s); }
  const cnt = q => ss.filter(s => (s.status || 'planned') === q).length;
  const [pa, pb] = weekRange(n - 1), prevD = pa ? sesIn(pa, pb).reduce((x, s) => x + doneMin(s), 0) : null;
  const dd = D.daily.filter(x => x.date >= a && x.date <= b), da = k => avg(dd.map(x => x[k]));
  const past = D.weeks.filter(x => x.start <= today()), lab = past.map(x => 'W' + x.week);
  const stacks = SPORTS.map(sp => ({ color: sc(sp), l: SPORT_NAME[sp], vals: past.map(x => wkMin(x, sp) / 60) })), mk = past.map(x => isNum(x.target_hours) ? x.target_hours : null);
  const maxW = D.weeks.length ? D.weeks[D.weeks.length - 1].week : n;
  return ddH(`Week ${n}`, `${esc(fd(a, { day: 'numeric', month: 'short' }))} – ${esc(fd(b, { day: 'numeric', month: 'short', year: 'numeric' }))}${ph ? ' · ' + esc(ph.name) : ''}${w?.recovery_week ? ' · Recovery week' : ''}`)
    + `<div class="ddnav">${n > 1 ? `<button class="btn ghost"${ddA('wk:' + (n - 1))}>‹ Week ${n - 1}</button>` : ''}${n < maxW ? `<button class="btn ghost"${ddA('wk:' + (n + 1))}>Week ${n + 1} ›</button>` : ''}${ph ? `<button class="btn ghost"${ddA('ph:' + ph.id)}>${esc(ph.name)} ›</button>` : ''}</div>`
    + sts([st('Done', hm(totD), null, tgt ? `${Math.round(totD / tgt * 100)}% of target` : totP ? `${Math.round(totD / totP * 100)}% of planned` : ''), st('Planned', hm(totP)), st('Target', tgt ? hm(tgt) : null),
      st('vs previous week', prevD != null ? dlt(totD, prevD, hm, true).replace(/<[^>]+>/g, '') || 'same' : null),
      st('Sessions', `${cnt('done')} done`, null, `${cnt('planned')} planned · ${cnt('skipped')} skipped${cnt('moved') ? ` · ${cnt('moved')} moved` : ''}`), st('Quality sessions', `${ss.filter(isQ).length}`)])
    + h3('By sport · tap for history') + (Object.keys(per).sort((x, y) => SPORTS.indexOf(x) - SPORTS.indexOf(y)).map(k => `<div class="srow lk"${ddA('sp:' + k)}><span class="chip" style="--c0:${sc(k)}"><span class="dot"></span>${esc(SPORT_NAME[k] || k)}</span>
      <div class="track"><i class="pl" style="width:100%;background:${sc(k)}"></i><i style="width:${per[k].p ? Math.min(100, per[k].d / per[k].p * 100) : (per[k].d ? 100 : 0)}%;background:${sc(k)}"></i></div>
      <span class="n"><b>${hm(per[k].d)}</b> / ${hm(per[k].p)}</span></div>`).join('') || '<div class="nd">No sessions this week.</div>')
    + h3('Recovery this week') + (dd.length ? sts(['sleep_hours', 'sleep_score', 'hrv_overnight_ms', 'rhr_bpm', 'training_readiness'].map(k => st(MET[k].l + ' avg', mFmt(k, da(k)), isNum(da(k)) ? 'm:' + k : null))) : '<div class="nd">No Garmin data for this week.</div>')
    + (past.length ? h3('Done vs target · every plan week so far') + ddc((W, H) => stackSvg(W, H, lab, stacks, mk, wkOpt(past)), 170) + '<div class="lg"><span>White tick = target hours</span></div>' : '')
    + h3('Sessions') + (ss.length ? ss.map(s => sesRow(s)).join('') : '<div class="nd">No sessions planned yet.</div>');
}

function ddVol() {
  const t = today(), first = [D.sessions[0]?.date, D.plan?.start_date].filter(Boolean).sort()[0] || t;
  const wks = volWeeks(first, t), tot = wks.map(w => wkMin(w));
  const lastN = n => avg(tot.slice(-n)), peak = tot.length ? Math.max(...tot) : null, pi = tot.indexOf(peak);
  const recent = wks.slice(-52);
  return ddH('Weekly volume', `Every week since ${esc(fd(first, { day: 'numeric', month: 'short', year: 'numeric' }))}`)
    + sts([st('This week', hm(tot[tot.length - 1])), st('Avg · 4 weeks', hm(lastN(4))), st('Avg · 12 weeks', hm(lastN(12))), st('Peak week', hm(peak), wks[pi] && !wks[pi].pre ? 'wk:' + wks[pi].week : null, wks[pi] ? esc(wkLabel(wks[pi])) : ''), st('Weeks trained', `${tot.filter(v => v > 0).length}`, null, `of ${tot.length}`)])
    + h3('Last 52 weeks') + ddc((W, H) => stackSvg(W, H, recent.map(wkLabel), SPORTS.map(sp => ({ color: sc(sp), l: SPORT_NAME[sp], vals: recent.map(w => wkMin(w, sp) / 60) })), recent.map(wkHours), wkOpt(recent)), 200)
    + `<div class="lg">${SPORTS.map(s => `<span class="lk"${ddA('sp:' + s)}>${lgi(sc(s), SPORT_NAME[s] + ' ›').replace(/^<span>|<\/span>$/g, '')}</span>`).join('')}</div>`
    + h3('Week by week') + `<table><thead><tr><th>Week</th><th>Done</th><th>Target</th><th>By sport</th></tr></thead><tbody>${wks.slice().reverse().map((w, i) => { const m = tot[tot.length - 1 - i]; return `<tr${w.pre ? '' : ddA('wk:' + w.week)}><td style="white-space:nowrap">${esc(wkLabel(w))}${w.pre ? '' : ` <span class="sub">${esc(fd(w.start, { day: 'numeric', month: 'short' }))}</span>`}</td><td><b>${esc(hm(m))}</b></td><td>${wkHours(w) != null ? esc(hh(wkHours(w))) : '—'}</td><td>${SPORTS.map(sp => { const v = wkMin(w, sp); return v ? `<span class="dot" style="display:inline-block;background:${sc(sp)}" title="${esc(SPORT_NAME[sp])} ${esc(hm(v))}"></span> ` : ''; }).join('')}</td></tr>`; }).join('')}</tbody></table>`;
}

function ddPhase(id) {
  const p = phaseById(id); if (!p) return '<div class="empty">This phase is not in the plan.</div>';
  const W = D.weeks.filter(w => w.phase === id), t = today();
  const hasT = W.some(w => wkHours(w) != null), tgt = hasT ? W.reduce((a, w) => a + (wkHours(w) ?? 0), 0) * 60 : null;
  const pastW = W.filter(w => w.start <= t), tgtSoFar = pastW.reduce((a, w) => a + (wkHours(w) ?? 0), 0) * 60;
  const doneSoFar = pastW.reduce((a, w) => a + wkMin(w), 0);
  const extra = Object.entries(p).filter(([k, v]) => !['id', 'name', 'week_from', 'week_to', 'start', 'end'].includes(k) && v != null);
  const mx = Math.max(1, ...W.map(w => wkHours(w) ?? 0));
  return ddH(esc(p.name), `Weeks ${esc(p.week_from)}–${esc(p.week_to)} · ${esc(fd(p.start, { day: 'numeric', month: 'short', year: 'numeric' }))} – ${esc(fd(p.end, { day: 'numeric', month: 'short', year: 'numeric' }))}`, phCol(id))
    + sts([st('Weeks', `${W.length}`, null, `${pastW.length} started`), st('Target hours', hm(tgt)), st('Target so far', hasT && pastW.length ? hm(tgtSoFar) : null), st('Done so far', pastW.length ? hm(doneSoFar) : null, null, tgtSoFar ? `${Math.round(doneSoFar / tgtSoFar * 100)}% of target` : ''), st('Recovery weeks', `${W.filter(w => w.recovery_week).length}`)])
    + extra.map(([k, v]) => `<p class="sub"><b>${esc(zlbl(k))}:</b> ${esc(typeof v === 'object' ? JSON.stringify(v) : v)}</p>`).join('')
    + h3('Weeks') + W.map(w => `<div class="mini lk"${ddA('wk:' + w.week)}><span class="mm" style="width:40px">W${esc(w.week)}</span><span class="tt"><span class="hb2" style="width:${(wkHours(w) ?? 0) / mx * 100}%;background:${phCol(id)}"></span></span><span class="mm">${w.start <= t ? esc(hm(wkMin(w))) + ' / ' : ''}${wkHours(w) != null ? esc(hh(wkHours(w))) : '—'}</span>${w.recovery_week ? '<span class="pill eq">Recovery</span>' : ''}</div>`).join('');
}

function ddZone(sp) {
  const z = D.zones?.[sp];
  const types = Object.keys(TEST_SPORT).filter(k => TEST_SPORT[k] === sp);
  const T = arr(D.tests).filter(x => x && (types.includes(x.test) || x.sport === sp)).sort((a, b) => (a.week ?? 0) - (b.week ?? 0));
  const k = sp === 'bike' ? 'avg_power' : sp === 'run' ? 'avg_hr' : 'pace';
  return ddH(`${esc(SPORT_NAME[sp])} zones`, '', sc(sp))
    + `<div class="card">${z && typeof z === 'object' && Object.keys(z).length ? Object.entries(z).map(zrow).join('') : ND}</div>`
    + h3('Tests') + (T.length ? T.map(x => `<div class="mini lk"${ddA('test:' + x.test)}><span class="mm">W${esc(x.week ?? '?')}</span><span class="tt">${esc(x.test)}${tRes(x) ? ' · ' + esc(tRes(x)) : ''}</span>${tDone(x) ? `<span class="pill s-done">Done${pd(tDate(x)) ? ' ' + esc(fd(tDate(x), { day: 'numeric', month: 'short' })) : ''}</span>` : '<span class="pill s-planned">Planned</span>'}</div>`).join('') : '<div class="nd">No tests for this sport.</div>')
    + `<p><button class="btn ghost"${ddA('sm:' + sp + ':' + k)}>${esc(SPORT_NAME[sp])} ${esc(smLbl(sp, k).toLowerCase())} history ›</button> <button class="btn ghost"${ddA('sp:' + sp)}>All ${esc(SPORT_NAME[sp].toLowerCase())} ›</button></p>`;
}

function ddTest(type) {
  const T = testsOf(type), cur = curWeekNo(), sp = testSport(type);
  return ddH(`${esc(type)} tests`, TEST_SPORT[type] === 'run' ? `Sets the ${esc(SPORT_NAME.run.toLowerCase())} zones` : '', sp ? sc(sp) : null)
    + sts([st('Done', `${T.filter(tDone).length}`, null, `of ${T.length}`), st('Next', (() => { const nx = T.find(x => !tDone(x) && isNum(x.week) && x.week >= cur); return nx ? `Week ${nx.week}` : null; })())])
    + T.map(x => { const [a] = isNum(x.week) ? weekRange(x.week) : [null]; const extra = Object.entries(x).filter(([k, v]) => !['test', 'week', 'done', 'date', 'result', 'value', 'unit', 'sport'].includes(k) && v != null);
      return `<div class="card" style="margin-bottom:8px"${isNum(x.week) ? ddA('wk:' + x.week) : ''}><div class="k">${isNum(x.week) ? `Week ${esc(x.week)}${a ? ' · from ' + esc(fd(a, { day: 'numeric', month: 'short' })) : ''}` : esc(fd(tDate(x), { day: 'numeric', month: 'short', year: 'numeric' }))}</div>
        <div style="margin-top:4px">${tDone(x) ? `<span class="pill s-done">Done${pd(tDate(x)) ? ' ' + esc(fd(tDate(x), { day: 'numeric', month: 'short', year: 'numeric' })) : ''}</span>` : `<span class="pill ${isNum(x.week) && x.week < cur ? 's-skipped' : 's-planned'}">${isNum(x.week) && x.week < cur ? 'Not done' : 'Planned'}</span>`}</div>
        <div style="margin-top:6px">${tRes(x) ? esc(tRes(x)) : ND}</div>${extra.map(([k, v]) => `<div class="sub">${esc(zlbl(k))}: ${esc(typeof v === 'object' ? JSON.stringify(v) : v)}</div>`).join('')}</div>`; }).join('')
    + (sp ? `<p><button class="btn ghost"${ddA('z:' + sp)}>${esc(SPORT_NAME[sp])} zones ›</button></p>` : '');
}

function ddRace() {
  const r = D.plan?.race, t = today(), st0 = D.plan?.start_date, end = D.plan?.horizon_end;
  const days = r?.date ? Math.ceil((pd(r.date) - pd(t)) / 864e5) : null;
  const el = st0 && end ? Math.max(0, Math.min(100, Math.round((pd(t) - pd(st0)) / (pd(end) - pd(st0)) * 100))) : null;
  const tgt = D.weeks.reduce((a, w) => a + (isNum(w.target_hours) ? w.target_hours : 0), 0) * 60;
  const past = D.weeks.filter(w => w.start <= t), done = past.reduce((a, w) => a + wkMin(w), 0), tgtP = past.reduce((a, w) => a + (isNum(w.target_hours) ? w.target_hours : 0), 0) * 60;
  return ddH(esc(r?.name || D.plan?.name || 'The plan'), r?.date ? esc(fd(r.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })) : 'Race not set by the coach yet')
    + sts([st('Days to race', days != null ? `${days}` : null), st('Weeks to race', days != null ? `${Math.ceil(days / 7)}` : null), st('Plan week', `${curWeekNo()}`, 'wk:' + curWeekNo(), D.weeks.length ? `of ${D.weeks.length}` : ''), st('Plan elapsed', el != null ? `${el}%` : null),
      st('Hours planned · whole plan', tgt ? hm(tgt) : null), st('Done so far', past.length ? hm(done) : null, null, tgtP ? `${Math.round(done / tgtP * 100)}% of target to date` : '')])
    + (el != null ? `<div class="meter" style="margin:6px 0 4px"><i style="width:${el}%;background:var(--accent)"></i></div><div class="lg"><span>${esc(fd(st0, { day: 'numeric', month: 'short', year: 'numeric' }))}</span><span style="margin-inline-start:auto">${esc(fd(end, { day: 'numeric', month: 'short', year: 'numeric' }))}</span></div>` : '')
    + h3('Phases') + phaseList();
}

// ---------- render & routing ----------

// ---------- nutrition ----------
// daily[].nutrition, written by the coach each evening: food in vs Garmin calories out.
let nutSel = null;
const kc = v => isNum(v) ? Math.round(v).toLocaleString('en-US') : null;
const sgn = v => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(Math.round(v)).toLocaleString('en-US');
const nutDays = () => D.daily.filter(x => x.nutrition && typeof x.nutrition === 'object');
function nutBal(n) {
  if (!n) return null;
  if (isNum(n.balance_kcal)) return n.balance_kcal;
  return isNum(n.kcal_in) && isNum(n.kcal_out) ? n.kcal_in - n.kcal_out : null;
}
function nutState(n) {
  const b = nutBal(n), st = ['deficit', 'balanced', 'surplus'].includes(n?.status) ? n.status : b == null ? null : b <= -150 ? 'deficit' : b >= 150 ? 'surplus' : 'balanced';
  return st ? { st, label: { deficit: 'Deficit', balanced: 'Balanced', surplus: 'Surplus' }[st], col: { deficit: 'var(--moved)', balanced: 'var(--green)', surplus: 'var(--bike)' }[st] } : null;
}
const MAC = [['protein_g', 'Protein', '#ff6b81'], ['carbs_g', 'Carbs', '#ffd60a'], ['fat_g', 'Fat', '#bf5af2']];
function dayAgo(d) { const t = today(); return d === t ? 'today' : d === ymd(addD(pd(t), -1)) ? 'yesterday' : fd(d); }
function balChart(ds, sel, tgt) {
  const W = 340, H = 130, n = ds.length; if (!n) return '';
  const vals = ds.map(x => nutBal(x.nutrition)), fin = vals.filter(isNum).concat(isNum(tgt) ? [tgt] : []);
  const hi = Math.max(120, ...fin) * 1.08, lo = Math.min(-120, ...fin) * 1.08;
  const sy = v => 4 + (hi - v) / (hi - lo) * (H - 8), y0 = sy(0), sw = (W - 8) / n, bw = Math.min(26, sw - 6);
  const bars = ds.map((x, i) => {
    const v = vals[i], cx = 4 + (i + .5) * sw, S = nutState(x.nutrition), on = x.date === sel;
    const r = isNum(v) ? `<rect x="${cx - bw / 2}" y="${Math.min(sy(v), y0)}" width="${bw}" height="${Math.max(3, Math.abs(sy(v) - y0))}" rx="${Math.min(5, bw / 3)}" fill="${S?.col || 'var(--faint)'}" opacity="${on ? 1 : .5}"/>` : `<circle cx="${cx}" cy="${y0}" r="2" fill="var(--faint)"/>`;
    return `<g data-nday="${esc(x.date)}" style="cursor:pointer"><rect x="${cx - sw / 2}" y="0" width="${sw}" height="${H + 18}" fill="transparent"/>${r}<text x="${cx}" y="${H + 14}" text-anchor="middle" font-size="10" fill="${on ? 'var(--ink)' : 'var(--faint)'}" font-weight="${on ? 700 : 400}">${esc(pd(x.date).getDate())}</text></g>`;
  }).join('');
  const tl = isNum(tgt) ? `<line x1="0" x2="${W}" y1="${sy(tgt)}" y2="${sy(tgt)}" stroke="var(--mute)" stroke-dasharray="4 4" stroke-width="1" pointer-events="none"/>` : '';
  return `<svg class="nchart" viewBox="0 0 ${W} ${H + 18}" role="img" aria-label="Daily calorie balance"><line x1="0" x2="${W}" y1="${y0}" y2="${y0}" stroke="var(--line)"/>${bars}${tl}</svg>
  <div class="lg nlg">${lgd('var(--moved)', 'Deficit')}${lgd('var(--green)', 'Balanced')}${lgd('var(--bike)', 'Surplus')}${isNum(tgt) ? `<span><i style="width:14px;height:0;border-top:1.5px dashed var(--mute)"></i>Target ${sgn(tgt)}</span>` : ''}</div>`;
}
// Vitamins and minerals: daily[].nutrition.micros, compared with targets (coach's nutrition.micro_targets, else Daily Values).
const MIC = [
  ['iron_mg', 'Iron', 'mg', 18, 'Red meat, lentils, chickpeas, spinach. Add vitamin C to absorb it'],
  ['calcium_mg', 'Calcium', 'mg', 1300, 'Yogurt, cheese, tahini, sardines, almonds'],
  ['magnesium_mg', 'Magnesium', 'mg', 420, 'Nuts, seeds, oats, beans, dark chocolate'],
  ['potassium_mg', 'Potassium', 'mg', 4700, 'Potatoes, bananas, dates, beans, yogurt'],
  ['zinc_mg', 'Zinc', 'mg', 11, 'Beef, pumpkin seeds, eggs, chickpeas'],
  ['vit_c_mg', 'Vitamin C', 'mg', 90, 'Peppers, citrus, kiwi, strawberries'],
  ['vit_d_mcg', 'Vitamin D', 'mcg', 20, 'Sun, salmon, eggs. Often needs a supplement: ask the coach'],
  ['b12_mcg', 'Vitamin B12', 'mcg', 2.4, 'Meat, fish, eggs, dairy'],
  ['folate_mcg', 'Folate', 'mcg', 400, 'Leafy greens, lentils, avocado, broccoli'],
  ['omega3_g', 'Omega-3', 'g', 1.6, 'Salmon, sardines, walnuts, flax, chia'],
  ['fiber_g', 'Fiber', 'g', 30, 'Vegetables, legumes, whole grains, fruit'],
  ['sodium_mg', 'Sodium', 'mg', 2300, 'Salt lost in sweat: more on long or hot sessions', 'info'],
];
const micCol = p => !isNum(p) ? 'var(--fill)' : p < 50 ? 'var(--red)' : p < 80 ? 'var(--yellow)' : 'var(--green)';
function microWeek(ds, endDate) {
  const days = []; for (let k = 6; k >= 0; k--) { const d = ymd(addD(pd(endDate), -k)); days.push([d, ds.find(x => x.date === d)?.nutrition || null]); }
  const logged = days.filter(([, n]) => n?.micros && typeof n.micros === 'object');
  if (!logged.length) return `<h2>Vitamins &amp; minerals</h2><div class="card nsub2">No vitamin and mineral data for this week yet. The coach adds it with your evening food log.</div>`;
  const tg = Object.assign({}, ...days.map(([, n]) => n?.micro_targets || {}));
  const rows = MIC.map(([k, l, u, def, food, kind]) => {
    const t = isNum(tg[k]) ? tg[k] : def;
    const pcts = days.map(([, n]) => isNum(n?.micros?.[k]) ? n.micros[k] / t * 100 : null);
    const a = avg(logged.map(([, n]) => n.micros[k])), ap = isNum(a) ? a / t * 100 : null;
    return { k, l, u, t, food, info: kind === 'info', pcts, a, ap };
  }).filter(r => r.pcts.some(isNum));
  rows.sort((x, y) => (x.info - y.info) || ((x.ap ?? 999) - (y.ap ?? 999)));
  const fmtA = (v, u) => v >= 100 ? Math.round(v).toLocaleString('en-US') : v >= 10 ? Math.round(v) : Math.round(v * 10) / 10;
  const low = rows.filter(r => !r.info && isNum(r.ap) && r.ap < 80);
  return `<h2>Vitamins &amp; minerals <span class="h2s">7 days</span></h2>
  <section class="card mic">
    <div class="mich"><span></span><div class="micd">${days.map(([d]) => `<i>${esc(fd(d, { weekday: 'narrow' }))}</i>`).join('')}</div><span>avg</span></div>
    ${rows.map(r => `<div class="micr"><span class="micl">${esc(r.l)}</span><div class="micd">${r.pcts.map(p => `<i style="background:${r.info && isNum(p) ? 'var(--moved)' : micCol(p)};opacity:${isNum(p) ? 1 : 1}"></i>`).join('')}</div><span class="mica" style="color:${r.info ? 'var(--mute)' : micCol(r.ap)}">${isNum(r.ap) ? Math.round(r.ap) + '%' : '—'}</span></div>`).join('')}
    <div class="lg">${lgd('var(--green)', '80%+ of target')}${lgd('var(--yellow)', '50–80%')}${lgd('var(--red)', 'under 50%')}${lgd('var(--fill)', 'not logged')}${rows.some(r => r.info) ? lgd('var(--moved)', 'info only (sodium)') : ''}</div>
  </section>
  ${low.length ? `<h2>Add this week</h2><div class="lgrp">${low.map(r => `<div class="meal"><div><b>${esc(r.l)} <span>${fmtA(r.a)} of ${fmtA(r.t)} ${esc(r.u)} a day</span></b><p>${esc(r.food)}</p></div><em style="color:${micCol(r.ap)}">${Math.round(r.ap)}%</em></div>`).join('')}</div>` : `<div class="card nsub2" style="margin-top:10px">✓ Everything at 80% of target or more this week. Nicely balanced.</div>`}
  ${rows.some(r => r.info) ? `<p class="sub" style="margin:12px 2px 0">Sodium is shown for information only: on long or hot sessions you need more, not less.</p>` : ''}`;
}
function scrFood() {
  const ds = nutDays(), td = today();
  const N = Calc.weekNutrition(D.daily.filter(x => x.date > ymd(addD(pd(td), -7)) && x.date <= td)), T7 = nutTargets(null), rate = Calc.rateKgPerWeek(weights());
  const head = `<h1>Nutrition</h1><p class="h1s">Weight, food and targets</p>
  ${weightChart('cWeightF', ymd(addD(pd(td), -59)), td)}
  <section class="card"><div class="k">Last 7 days</div><div class="mx3 mx4">
    <div><small>Calories</small><b>${kc(N.kcal) ?? '—'}</b><span>${T7.kcal != null ? `of ${kc(T7.kcal)}` : 'kcal / day'}</span></div>
    <div><small>Protein</small><b>${N.protein != null ? Math.round(N.protein) : '—'}</b><span>${T7.protein != null ? `of ${Math.round(T7.protein)} g` : 'g / day'}</span></div>
    <div><small>Weight</small><b>${kgw(rate) ?? '—'}</b><span>kg / week</span></div>
    <div><small>Logged</small><b>${N.days}/7</b><span>days</span></div></div></section>`;
  if (!ds.length) return head + mealPhotoBtn() + `<div class="card nempty" style="margin-top:12px"><div class="ne">🍽️</div><b>No nutrition data yet</b><p>At the end of each day, tell the coach what you ate. The coach compares it with the calories Garmin says you burned, and the day shows up here.</p></div>`;
  if (!ds.some(x => x.date === nutSel)) nutSel = ds[ds.length - 1].date;
  const i = ds.findIndex(x => x.date === nutSel), x = ds[i], n = x.nutrition, t = n.targets || {}, T = nutTargets(n);
  const b = nutBal(n), S = nutState(n), mxK = Math.max(n.kcal_in || 0, n.kcal_out || 0, 1);
  const tgtB = isNum(t.balance_kcal) ? t.balance_kcal : null;
  const vsT = b != null && tgtB != null ? (Math.abs(b - tgtB) <= 200 ? ['On target', 'var(--green)'] : b < tgtB ? ['Bigger deficit than target', 'var(--yellow)'] : ['Above target', 'var(--yellow)']) : null;
  const bar = (l, v, c, sub) => `<div class="nb"><div class="nbl"><span>${l}</span><b>${kc(v) ?? '—'}<small> kcal</small></b></div><div class="track"><i style="width:${isNum(v) ? v / mxK * 100 : 0}%;background:${c}"></i></div>${sub ? `<div class="nbs">${sub}</div>` : ''}</div>`;
  const outSub = [isNum(n.kcal_active) ? `${kc(n.kcal_active)} active` : '', isNum(n.kcal_bmr) ? `${kc(n.kcal_bmr)} resting` : ''].filter(Boolean).join(' · ');
  const ring = ([k, l, c]) => { const v = n[k], tg = k === 'protein_g' ? T.protein : t[k], p = isNum(v) && isNum(tg) && tg > 0 ? Math.min(100, v / tg * 100) : isNum(v) ? 100 : 0;
    return `<div class="mr"><div class="ring" style="--p:${p};--c:${c}"><b>${isNum(v) ? Math.round(v) : '—'}<small>g</small></b></div><div class="ml2">${l}</div><div class="ms">${isNum(tg) ? `of ${Math.round(tg)} g` : '&nbsp;'}</div></div>`; };
  const hasMac = MAC.some(([k]) => isNum(n[k]));
  const meals = arr(n.meals).filter(m => m && typeof m === 'object');
  const last = ds.slice(-14), wk = ds.slice(-7);
  const avgB = avg(wk.map(d => nutBal(d.nutrition))), defD = wk.filter(d => nutState(d.nutrition)?.st === 'deficit').length, avgP = avg(wk.map(d => d.nutrition.protein_g));
  return head + mealPhotoBtn() + `
  <h2>Day by day</h2>
  <div class="wnav"><button data-nmove="-1" aria-label="Previous day"${i <= 0 ? ' disabled' : ''}>‹</button><div class="mid"><b>${esc(fd(x.date, { weekday: 'long' }))}</b><span class="sub">${esc(fd(x.date, { day: 'numeric', month: 'long' }))}</span></div><button data-nmove="1" aria-label="Next day"${i >= ds.length - 1 ? ' disabled' : ''}>›</button></div>
  <section class="card nh">
    <div class="nst"><span class="pill" style="--pc:${S?.col || 'var(--faint)'}">${S ? S.label : 'No balance'}</span>${vsT ? `<span class="nvt" style="color:${vsT[1]}">${vsT[0]}</span>` : ''}</div>
    <div class="nbig" style="color:${S?.col || 'var(--ink)'}">${b != null ? sgn(b) : '—'}<small> kcal</small></div>
    ${tgtB != null ? `<div class="nsub">Target ${sgn(tgtB)} kcal</div>` : ''}
    ${bar('Eaten', n.kcal_in, 'var(--tint)', T.kcal != null ? `target ${kc(T.kcal)} kcal` : '')}
    ${bar('Burned', n.kcal_out, 'var(--bike)', outSub)}
    ${n.note ? `<p class="note">${esc(n.note)}</p>` : ''}
    ${n.estimated ? '<div class="nsub">Food calories are estimates.</div>' : ''}
  </section>
  ${hasMac ? `<h2>Macros</h2><section class="card"><div class="mrs">${MAC.map(ring).join('')}</div></section>` : ''}
  ${meals.length ? `<h2>Meals</h2><div class="lgrp">${meals.map(m => `<div class="meal"><div><b>${esc(m.name || 'Meal')}${m.time ? ` <span>${esc(m.time)}</span>` : ''}${m.source === 'photo' ? ' <span class="pill ph">photo</span>' : ''}</b>${m.items ? `<p>${esc([].concat(m.items).join(', '))}</p>` : ''}</div>${isNum(m.kcal) || isNum(m.protein_g) ? `<em>${isNum(m.kcal) ? `${kc(m.kcal)}<small> kcal</small>` : ''}${isNum(m.protein_g) ? `<small class="mp">${Math.round(m.protein_g)} g protein</small>` : ''}</em>` : ''}</div>`).join('')}</div>` : ''}
  ${microWeek(ds, x.date)}
  <h2>Last ${last.length} days</h2>
  <section class="card">
    ${balChart(last, x.date, tgtB)}
    <div class="mx3">
      <div><small>Avg balance</small><b>${avgB != null ? sgn(avgB) : '—'}</b><span>kcal / day · 7d</span></div>
      <div><small>Deficit days</small><b>${defD}/${wk.length}</b><span>last 7 logged</span></div>
      <div><small>Avg protein</small><b>${avgP != null ? Math.round(avgP) : '—'}</b><span>g / day · 7d</span></div>
    </div>
  </section>`;
}

// ---------- meal from a photo ----------
// Nutrition tab: photograph a meal, the meal-photo function (Gemini) lists the foods, adjust the grams, save into today.
// The sheet #mp is separate from DDS, so render() and ddDraw() never wipe edits in progress. The file input #mpFile is in
// the page shell (index.html), outside #app, so a refresh while the camera is open cannot replace it and lose the photo.
// mpDraw redraws the whole sheet only on a state change (loading, error, items); edits update rows and totals in place.
const MP_MAX = 1500000; // bytes of JPEG, as MAX_IMAGE in the function
const MP_NET = "Can't reach the server. Check your connection and try again.";
const MP_SLOW = 'No answer after 60 seconds. Check your connection and try again.';
const MP_WAIT = 60000; // client timeout for analyze. Save has none, so a slow save is never sent twice.
const MP_EMPTY = '<p class="sub">No foods left. Add one below.</p>';
let MP = null; // {state: 'loading' | 'error' | 'items', thumb, b64, items: [{name, grams (null when the field is invalid), per}], name, time, err, unsure, adding, mark}
let mpPending = null; // the save in flight. Module level, so closing and reopening the sheet cannot save a meal twice.
let mpOpener = null, mpInert = []; // the button that opened the sheet; the background made inert while it is open
function mealPhotoBtn() {
  const on = SRC === 'api';
  return `<section class="card mpb"><button class="btn mpgo" id="mpGo" type="button"${on ? '' : ' disabled'}>📷 Add a meal from a photo</button>${on ? '' : '<p class="sub">Sign in to add meals.</p>'}</section>`;
}
async function mpOpen(file) {
  if (!file || MP) return;
  const d = new Date(), t = d.getHours() * 60 + d.getMinutes();
  const m = MP = { state: 'loading', thumb: URL.createObjectURL(file), b64: null, items: [], err: null, adding: false, mark: Date.now(),
    name: t < 660 ? 'Breakfast' : t < 960 ? 'Lunch' : t < 1110 ? 'Snack' : 'Dinner', time: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` };
  try { history.pushState({ mp: m.mark }, ''); } catch {} // a marker unique to this opening
  mpInert = ['#app', 'header.top', 'nav.tabs'].map(s => $(s)).filter(el => el && !el.inert);
  mpInert.forEach(el => { el.inert = true; });
  mpDraw();
  try { m.b64 = await mpResize(file); } catch { if (MP === m) { m.state = 'error'; m.err = "Couldn't read this photo."; mpDraw(); } return; }
  if (MP === m) mpAnalyze();
}
function mpClose(fromHistory) {
  if (!MP) return;
  const m = MP;
  URL.revokeObjectURL(m.thumb); MP = null; mpDraw();
  mpInert.forEach(el => { el.inert = false; }); mpInert = [];
  if (!fromHistory && history.state?.mp === m.mark) try { history.back(); } catch {}
  const b = mpOpener?.isConnected ? mpOpener : $('#mpGo');
  try { b?.focus(); } catch {}
}
// Longest side at most 1024 px, JPEG 0.8 (0.6 if still too big), as plain base64.
async function mpResize(file) {
  let src;
  try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch {
    const u = URL.createObjectURL(file);
    try { src = await new Promise((ok, no) => { const im = new Image(); im.onload = () => ok(im); im.onerror = no; im.src = u; }); } finally { URL.revokeObjectURL(u); }
  }
  const w = src.naturalWidth || src.width, h = src.naturalHeight || src.height, k = Math.min(1, 1024 / Math.max(w, h));
  const c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  src.close?.();
  const enc = q => new Promise(ok => c.toBlob(ok, 'image/jpeg', q));
  let blob = await enc(0.8);
  if (blob && blob.size > MP_MAX) blob = await enc(0.6);
  if (!blob || blob.size > MP_MAX) throw new Error('too large');
  return await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).replace(/^data:[^,]*,/, '')); r.onerror = no; r.readAsDataURL(blob); });
}
// ms: give up after that long (analyze only). An error has unsure: true when the request may have reached the server
// and done its work (network error, unreadable answer); a clean rejection ({ok: false, message}) or no request sent has not.
const mpErr = (msg, unsure) => Object.assign(new Error(msg), { unsure });
async function mpPost(body, ms) {
  const { data: { session } } = await (await getSb()).auth.getSession();
  if (!session) throw mpErr('Sign in again to add meals.', false);
  const ac = new AbortController(), to = ms ? setTimeout(() => ac.abort(), ms) : 0;
  try {
    let r;
    try { r = await fetch(`${SB_URL}/functions/v1/meal-photo`, { method: 'POST', headers: { apikey: SB_KEY, Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ac.signal }); }
    catch { throw mpErr(ac.signal.aborted ? MP_SLOW : MP_NET, true); }
    const j = await r.json().catch(() => null);
    if (ac.signal.aborted) throw mpErr(MP_SLOW, true);
    if (j?.ok === false && typeof j.message === 'string') throw mpErr(j.message, r.status >= 500); // a 5xx may come after the write committed
    if (!r.ok || !j?.ok) throw mpErr(MP_NET, true);
    return j;
  } finally { clearTimeout(to); }
}
async function mpAnalyze() {
  const m = MP; if (!m?.b64) return;
  m.state = 'loading'; m.err = null; mpDraw();
  try {
    const j = await mpPost({ action: 'analyze', image_base64: m.b64 }, MP_WAIT);
    if (MP !== m) return;
    m.items = arr(j.items).map(x => ({ name: x.name, grams: x.grams, per: Calc.perGram(x) }));
    m.state = 'items';
  } catch (e) { if (MP !== m) return; m.state = 'error'; m.err = e.message; }
  mpDraw();
}
// A fresh read that starts after the write: wait for any read already running, then run another. before() runs in
// between, synchronously, so an older read that settles cannot undo what it sets.
async function mpRefresh(before) {
  while (inflight) await inflight.catch(() => {});
  before?.();
  await apiLoad();
}
const MP_UNSURE = "Not sure the meal was saved. Check Today's meals in Nutrition before saving again.";
const mpGramsOk = g => isNum(g) && g >= Calc.MEAL_BOUNDS.grams[0] && g <= Calc.MEAL_BOUNDS.grams[1];
// force: the "Save again anyway" button, the only way to save after an unsure failure.
async function mpSave(force) {
  const m = MP; if (!m || mpPending || m.state !== 'items' || !m.items.length || (m.unsure && !force)) return;
  if (m.items.some(x => !mpGramsOk(x.grams))) return mpSync();
  const items = m.items.map(x => ({ name: x.name, ...Calc.scaleItem(x.per, x.grams) }));
  if (items.some(x => Calc.mealOutOfBounds(x).length)) return mpSync();
  m.err = null; m.unsure = false;
  const date = today();
  const req = mpPending = mpPost({ action: 'save', date, name: m.name.trim() || 'Meal', time: m.time || undefined, items });
  mpSync();
  try { await req; } catch (e) {
    mpPending = null;
    if (MP === m) { m.err = e.unsure ? MP_UNSURE : e.message; m.unsure = !!e.unsure; }
    mpSync();
    if (e.unsure) mpRefresh().catch(() => {}); // the meal may be there: show the latest data
    return;
  }
  mpPending = null;
  if (MP === m) mpClose(); else mpSync(); // a sheet opened meanwhile gets its Save back
  await mpRefresh(() => { nutSel = date; });
}
const mpNums = x => { const v = mpGramsOk(x.grams) ? Calc.scaleItem(x.per, x.grams) : {}; return `${kc(v.kcal) ?? '—'} kcal · P ${v.protein_g ?? '—'} · C ${v.carbs_g ?? '—'} · F ${v.fat_g ?? '—'}`; };
const mpRowHtml = (x, i) => `<div class="mpi" data-i="${i}"><div class="mpr"><b dir="auto">${esc(x.name)}</b><button class="ib" type="button" data-mp="del" aria-label="Remove ${esc(x.name)}">✕</button></div>
  <div class="mpr"><div class="mpst"><button type="button" data-mp="minus" aria-label="10 g less">−</button><input type="number" inputmode="decimal" min="1" max="2000" step="any" value="${mpGramsOk(x.grams) ? x.grams : ''}" data-mg aria-label="Grams of ${esc(x.name)}"><span>g</span><button type="button" data-mp="plus" aria-label="10 g more">+</button></div><span class="mpn">${mpNums(x)}</span></div><p class="mpe" hidden></p></div>`;
function mpAddHtml() {
  const B = Calc.MEAL_BOUNDS, fld = (k, l, type, attrs) => `<label><span>${l}</span><input data-mf="${k}" type="${type}" ${attrs}></label>`;
  const nm = (k, l) => fld(k, l, 'number', `inputmode="decimal" min="${B[k][0]}" max="${B[k][1]}" step="any"`);
  return MP.adding ? `<div class="mpf">${fld('name', 'Food', 'text', 'maxlength="60" dir="auto"')}${nm('grams', 'Grams')}${nm('kcal', 'kcal')}${nm('protein_g', 'Protein g')}${nm('carbs_g', 'Carbs g')}${nm('fat_g', 'Fat g')}
      <div class="msg err" id="mpFErr"></div><div class="mpbt"><button class="btn" type="button" data-mp="addok">Add</button><button class="btn ghost" type="button" data-mp="addno">Cancel</button></div></div>`
    : MP.items.length < 12 ? '<button class="btn ghost mpadd" type="button" data-mp="add">+ Add item</button>' : '';
}
const mpSet = (el, html) => { if (el && el.innerHTML !== html) el.innerHTML = html; };
// In place: row error states (scaled values against the server's bounds), the total, the Save button and the save error.
function mpSync() {
  const m = MP; if (!m || m.state !== 'items') return;
  // A row with blank or invalid grams has no values (null) and is an error until corrected.
  const B = Calc.MEAL_BOUNDS, sc = m.items.map(x => mpGramsOk(x.grams) ? Calc.scaleItem(x.per, x.grams) : null), busy = !!mpPending;
  let bad = 0;
  document.querySelectorAll('#mpList .mpi').forEach((row, i) => {
    const out = sc[i] ? Calc.mealOutOfBounds(sc[i]) : [], noG = !!m.items[i] && !sc[i], e = row.querySelector('.mpe');
    row.classList.toggle('bad', noG || !!out.length); if (noG || out.length) bad++;
    e.hidden = !noG && !out.length;
    e.textContent = noG ? `Enter grams, ${B.grams[0]}–${B.grams[1]}.`
      : out.length ? `Out of range: ${out.map(k => `${k.replace('_g', ' g')} ${B[k][0]}–${B[k][1]}`).join(', ')}. Change the grams.` : '';
  });
  const t = Calc.mealTotals(sc);
  mpSet($('#mpTot'), `<span>Total</span><b>${kc(t.kcal) ?? '—'}<small> kcal</small></b><span>P ${t.protein_g ?? '—'} g · C ${t.carbs_g ?? '—'} g · F ${t.fat_g ?? '—'} g</span>`);
  const sv = $('#mpSave');
  sv.disabled = busy || bad > 0 || !m.items.length || !!m.unsure; // after an unsure failure, only "Save again anyway"
  sv.textContent = busy ? 'Saving…' : 'Save meal';
  const again = m.unsure ? `<button class="btn ghost" type="button" data-mp="saveforce"${busy || bad ? ' disabled' : ''}>Save again anyway</button>`
    : `<button class="btn ghost" type="button" data-mp="save"${busy ? ' disabled' : ''}>Retry</button>`;
  mpSet($('#mpErr'), bad ? `${m.unsure ? `<div class="msg err" role="alert">${esc(m.err)}</div>` : ''}<p class="msg err">Fix the foods marked in red to save.</p>`
    : m.err ? `<div class="msg err" role="alert">${esc(m.err)}</div>${again}` : '');
}
// Full redraw, for state changes only.
function mpDraw() {
  const el = $('#mp');
  if (!MP) { el.hidden = true; el.innerHTML = ''; if (!DDS.length) document.body.style.overflow = ''; return; }
  const m = MP, th = `<img class="mpth" src="${esc(m.thumb)}" alt="Your photo">`;
  let html;
  if (m.state === 'loading') html = `<div class="mpl">${th}<p role="status"><span class="mpsp" aria-hidden="true"></span>Finding the food…</p><p>This can take up to 30 seconds.</p></div>`;
  else if (m.state === 'error') html = `<div class="mpl">${th}<div class="msg err" role="alert">${esc(m.err)}</div>${m.b64 ? '<button class="btn ghost" type="button" data-mp="retry">Retry</button>' : ''}</div>`;
  else html = `<div class="mph">${th}<label><span>Meal</span><input id="mpName" type="text" maxlength="40" value="${esc(m.name)}" dir="auto"></label><label><span>Time</span><input id="mpTime" type="time" value="${esc(m.time)}"></label></div>
    <div id="mpList">${m.items.map(mpRowHtml).join('') || MP_EMPTY}</div><div id="mpAdd">${mpAddHtml()}</div>
    <div class="mptot"><div id="mpErr"></div><div class="mptl" id="mpTot"></div><button class="btn" type="button" id="mpSave" data-mp="save">Save meal</button></div>`;
  el.innerHTML = `<div class="pn" role="dialog" aria-modal="true" aria-label="Meal from a photo" tabindex="-1"><div class="bar"><span class="ib0"></span><span class="grab"></span><button class="ib" type="button" data-mp="close" aria-label="Close">✕</button></div><h2 class="ddt">Meal from a photo</h2>${html}</div>`;
  el.hidden = false; document.body.style.overflow = 'hidden';
  mpSync();
  if (!el.contains(document.activeElement)) el.querySelector('.pn').focus({ preventScroll: true });
}
function mpDel(i) {
  if (!MP.items[i]) return;
  MP.items.splice(i, 1);
  const list = $('#mpList');
  list.querySelector(`.mpi[data-i="${i}"]`)?.remove();
  const rows = [...list.querySelectorAll('.mpi')];
  rows.forEach((r, k) => { r.dataset.i = k; });
  if (!rows.length) list.innerHTML = MP_EMPTY;
  if (!MP.adding) mpSet($('#mpAdd'), mpAddHtml());
  mpSync();
  ((rows[i] || rows[i - 1])?.querySelector('[data-mp="del"]') || $('#mp .pn')).focus({ preventScroll: true });
}
document.addEventListener('click', e => {
  const go = e.target.closest?.('#mpGo');
  if (go) { mpOpener = go; return $('#mpFile').click(); }
  if (e.target.id === 'mp') return mpClose();
  const b = e.target.closest('#mp [data-mp]'); if (!b || !MP) return;
  const a = b.dataset.mp, row = b.closest('[data-i]'), i = row ? +row.dataset.i : -1, x = MP.items[i];
  if (a === 'close') mpClose();
  else if (a === 'retry') mpAnalyze();
  else if (a === 'save') mpSave();
  else if (a === 'saveforce') mpSave(true);
  else if (a === 'del') mpDel(i);
  else if ((a === 'minus' || a === 'plus') && x) {
    const g0 = mpGramsOk(x.grams) ? x.grams : 0; // from a blank field: + gives 10 g, − gives 1 g
    x.grams = Math.max(1, Math.min(2000, Math.round((g0 + (a === 'plus' ? 10 : -10)) * 10) / 10));
    row.querySelector('[data-mg]').value = x.grams; row.querySelector('.mpn').textContent = mpNums(x); mpSync();
  }
  else if (a === 'add' || a === 'addno') {
    MP.adding = a === 'add'; mpSet($('#mpAdd'), mpAddHtml());
    $(MP.adding ? '#mp [data-mf="name"]' : '#mp [data-mp="add"]')?.focus();
  }
  else if (a === 'addok') {
    // Exact values as entered: per-gram comes from the typed grams and kcal, so 1.5 g / 14 kcal stays 1.5 g / 14 kcal.
    const B = Calc.MEAL_BOUNDS, v = k => $(`#mp [data-mf="${k}"]`).value.trim();
    // Every value is required: blank is an error, an explicit 0 is fine.
    const blank = ['kcal', 'protein_g', 'carbs_g', 'fat_g'].some(k => v(k) === '' || $(`#mp [data-mf="${k}"]`).validity?.badInput);
    if (blank) { $('#mpFErr').textContent = 'Fill every value. Zero is fine.'; return; }
    const num = k => { const s = v(k), n = s === '' ? NaN : +s; return isNum(n) && n >= B[k][0] && n <= B[k][1] ? n : null; };
    const it = { name: v('name'), grams: num('grams'), kcal: num('kcal'), protein_g: num('protein_g'), carbs_g: num('carbs_g'), fat_g: num('fat_g') };
    if (!it.name || it.name.length > 60 || it.name.includes('\0') || it.name.isWellFormed?.() === false || Object.values(it).some(n => n === null)) { $('#mpFErr').textContent = 'Enter a name, grams (1–2000) and kcal (0–3000). Macros 0–300 g.'; return; }
    const item = { name: it.name, grams: it.grams, per: Calc.perGram(it) }, list = $('#mpList');
    MP.items.push(item); MP.adding = false;
    if (!list.querySelector('.mpi')) list.innerHTML = '';
    list.insertAdjacentHTML('beforeend', mpRowHtml(item, MP.items.length - 1));
    mpSet($('#mpAdd'), mpAddHtml()); mpSync();
    ($('#mp [data-mp="add"]') || list.lastElementChild.querySelector('[data-mg]')).focus();
  }
});
document.addEventListener('input', e => {
  if (!MP || !e.target.closest?.('#mp')) return;
  if (e.target.id === 'mpName') MP.name = e.target.value;
  else if (e.target.id === 'mpTime') MP.time = e.target.value;
  else if (e.target.matches('[data-mg]')) {
    // Blank, invalid or out of range: the row is an error (null grams), never the previous portion.
    const row = e.target.closest('[data-i]'), x = MP.items[+row.dataset.i], s = e.target.value.trim(), g = s === '' || e.target.validity?.badInput ? NaN : +s;
    if (!x) return;
    x.grams = mpGramsOk(g) ? g : null;
    row.querySelector('.mpn').textContent = mpNums(x); mpSync();
  }
});
document.addEventListener('change', e => {
  if (e.target.id === 'mpFile') { const f = e.target.files?.[0]; e.target.value = ''; mpOpen(f); }
  else if (MP && e.target.matches?.('#mp [data-mg]')) { const x = MP.items[+e.target.closest('[data-i]').dataset.i]; if (x && mpGramsOk(x.grams)) e.target.value = x.grams; }
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && MP) mpClose(); });
// Leaving this opening's history entry (Back, Forward, or Back after a reopen) closes the sheet.
window.addEventListener('popstate', () => { if (MP && history.state?.mp !== MP.mark) mpClose(true); });

const ROUTES = { food: scrFood, today: scrToday, week: scrWeek, plan: scrPlan, trends: scrTrends, tests: scrTests, log: scrLog };
function route() { const h = location.hash.slice(1); return ROUTES[h] ? h : 'today'; }
function render() {
  if (!D || SRC === 'login' || SRC === 'recovery') return; // the sign-in and set-password screens stay up until they are done or "Back to sample data"
  ADH_META = null;
  ROs.forEach(r => r.disconnect()); ROs.length = 0; charts.length = 0;
  header();
  const r = route();
  const nr = r === 'tests' || r === 'log' ? 'plan' : r; // zones/tests and the log live under Plan
  document.querySelectorAll('nav.tabs a').forEach(a => a.getAttribute('href') === '#' + nr ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
  const keep = { open: [...document.querySelectorAll('details')].map(d => d.open) };
  let html;
  try { html = ROUTES[r](); } catch (e) { console.error(e); html = `<div class="empty">This screen could not be drawn from the current data.<br><span class="sub">${esc(e.message)}</span></div>`; }
  $('#app').innerHTML = (NOTE ? `<div class="banner">${esc(NOTE)}${SRC === 'sample' && CONFIGURED && !hasSess() ? ' <button class="btn ghost" id="signin" style="margin-top:8px">Sign in</button>' : ''}</div>` : '') + html;
  if (r === 'log' && keep.open.length) { document.querySelectorAll('details').forEach((d, i) => d.open = !!keep.open[i]); }
  mount(charts, ROs, $('#app'));
  ensureWx();
  if (DDS.length) ddDraw(true); // new data: refresh the open detail in place
}
let pendingWeek = null;
window.addEventListener('hashchange', () => { if (recovering) return; weekSel = pendingWeek; pendingWeek = null; render(); window.scrollTo(0, 0); });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && DDS.length) return ddClose();
  const dd = e.target.closest?.('[data-dd]');
  if (dd && (e.key === 'Enter' || e.key === ' ') && e.target === dd) { e.preventDefault(); ddOpen(dd.dataset.dd); }
});
document.addEventListener('click', async e => {
  if (e.target.id === 'dd') return ddClose();
  // A tap on the chart itself shows its popup; only the popup's Details button opens a sheet.
  if (e.target.closest('.fig') && !e.target.closest('.fig [data-dd]')) return;
  if (e.target.closest('[data-ddclose]')) return ddClose();
  if (e.target.closest('[data-ddback]')) return ddBack();
  const dd = e.target.closest('[data-dd]'), bt = e.target.closest('button');
  if (dd && !(bt && bt !== dd && dd.contains(bt))) return ddOpen(dd.dataset.dd);
  const nd = e.target.closest('[data-nday]'); if (nd) { nutSel = nd.dataset.nday; return render(); }
  const t = bt; if (!t) return;
  if (t.dataset.nmove) { const ds = nutDays(), k = ds.findIndex(x => x.date === nutSel) + +t.dataset.nmove; if (ds[k]) { nutSel = ds[k].date; render(); } }
  else if (t.dataset.wk) { weekSel = +t.dataset.wk; render(); }
  else if (t.dataset.pw) { const n = +t.dataset.pw; planOpen = planOpen === n ? null : n; render(); }
  else if (t.dataset.goweek) { pendingWeek = +t.dataset.goweek; location.hash = 'week'; }
  else if (t.dataset.range) { range = t.dataset.range; render(); }
  else if (t.id === 'cpy') {
    // Full export (all history), for backups and moving data. If the clipboard is blocked, show it to select by hand.
    const txt = JSON.stringify(D), n = `${D.sessions.length} sessions, ${D.daily.length} days`;
    try { await navigator.clipboard.writeText(txt); $('#cpyMsg').textContent = `Copied: ${n}.`; }
    catch { $('#cpyMsg').innerHTML = `Copy was blocked here. Select all the text below and copy it (${esc(n)}):<textarea id="cpyTxt" readonly spellcheck="false" style="min-height:120px;margin-top:8px"></textarea>`; const a = $('#cpyTxt'); a.value = txt; a.focus(); a.select(); }
  }
});

// ---------- standalone site: data from Supabase, read with the signed-in user (row level security) ----------
const SB_URL = window.SUPABASE_URL || '', SB_KEY = window.SUPABASE_ANON_KEY || '';
const CONFIGURED = !!(SB_URL && SB_KEY);
const SB_JS = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm'; // pinned; loaded only when configured
const CK = 'im_cache', CKT = 'im_cache_at';
const SAMPLE_NOTE = CONFIGURED ? 'Sample data. Sign in to see your own training.' : 'Sample data: set SUPABASE_URL and SUPABASE_ANON_KEY in config.js to see your own training.';
// Opened from a password recovery email? The link carries type=recovery (hash: implicit flow, query: PKCE) or an error.
// Read it now, before supabase-js clears the URL. While `recovering`, nothing may replace the set-password screen or reload the page.
const URLQ = new URLSearchParams(location.search), URLH = new URLSearchParams(location.hash.slice(1));
const urlParam = k => URLH.get(k) || URLQ.get(k);
let recovering = CONFIGURED && !urlParam('error') && (urlParam('type') === 'recovery' || !!urlParam('access_token') || !!urlParam('code')), recSeen = false;
let linkErr = CONFIGURED && !!(urlParam('error') || urlParam('error_code'));
const LINK_EXPIRED = 'That link expired. Use Forgot password? to get a new one.';
const RESET_URL = 'https://k4vwm25nw7-code.github.io/coach/';
const clearUrl = () => history.replaceState(null, '', location.pathname);
let sb = null, lastLoad = 0, loading = false, inflight = null, loadGen = 0, loadAc = null;
// supabase-js keeps the session in localStorage under sb-<project>-auth-token; "have a session" means that key exists.
const hasSess = () => Object.keys(localStorage).some(k => /^sb-.+-auth-token$/.test(k));
async function getSb() {
  if (!sb) { const { createClient } = await import(SB_JS); sb = createClient(SB_URL, SB_KEY); sb.auth.onAuthStateChange(ev => { if (ev === 'PASSWORD_RECOVERY') { recSeen = recovering = true; showRecovery(); } }); }
  return sb;
}
const sinceTxt = t => { const s = Math.round((Date.now() - t) / 1000); return s < 45 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); };
// Refresh button on the Today screen: pulls the latest data and says when it last did.
function refreshBtn() {
  const c = localStorage.getItem(CKT), at = lastLoad || (c ? Date.parse(c) : 0);
  return `<button class="rfb${loading ? ' on' : ''}" id="todayRefresh" aria-label="Refresh data"${loading ? ' disabled' : ''}><span class="ic">↻</span><span class="tx">${loading ? 'Refreshing…' : at ? 'Updated ' + esc(sinceTxt(at)) : 'Refresh'}</span></button>`;
}
// Garmin sync: ask the server for a sync (it records at most one request per 15 min and starts the sync job right away;
// the job's 10-min schedule is the fallback). While a request is pending, show "Syncing…" and poll the row until
// last_sync_at moves: every 10 s for the first 3 min, then every 30 s, about 12 min at most (Calc.gsDelay, Calc.GS_WAIT).
const GS = { kick: 0, at: null, polling: false }; // at: last_sync_at from the server
const gsLabel = () => GS.polling ? 'Syncing…' : GS.at ? 'Garmin synced ' + sinceTxt(Date.parse(GS.at)) : '';
const gsTxt = () => `<span class="sub" id="gsTxt">${esc(gsLabel())}</span>`;
const gsShow = () => { const e = $('#gsTxt'); if (e) e.textContent = gsLabel(); };
// The status row, given up (aborted) at `end` (ms) so a stalled read can never outlive the poll.
async function gsRow(c, end) {
  const ac = new AbortController(), ms = end - Date.now(), t = setTimeout(() => ac.abort(), Math.max(0, ms));
  try { return (await Calc.raceTimeout(c.from('garmin_sync').select('requested_at,last_sync_at,last_result').abortSignal(ac.signal).maybeSingle(), ms)).data; }
  finally { clearTimeout(t); }
}
async function garminKick() {
  if (SRC !== 'api' || !hasSess() || recovering || GS.polling || Date.now() - GS.kick < 60000) return;
  GS.kick = Date.now();
  try {
    const c = await getSb();
    const row = await gsRow(c, Date.now() + 20000);
    if (row) { GS.at = row.last_sync_at; gsShow(); }
    const left = Calc.gsLeft(row?.requested_at, row?.last_sync_at, Date.now());
    if (left > 0) return garminPoll(Math.max(left, 60000)); // a request is already pending (another tab, or a moment ago): join it
    const { data, error } = await c.functions.invoke('garmin-sync', { body: { action: 'sync' } });
    if (error || !data?.ok) return;
    GS.at = data.last_sync_at; gsShow();
    // Accepted: wait for it. Throttled but its request still pending (another tab made it just now): join it.
    const wait = Calc.gsAfterSync(data, Date.now());
    if (wait > 0) garminPoll(Math.max(wait, 60000));
  } catch {}
}
async function garminPoll(wait) {
  if (GS.polling) return;
  const was = GS.at ? Date.parse(GS.at) : 0, t0 = Date.now(), end = t0 + Math.min(wait, Calc.GS_WAIT);
  GS.polling = true; gsShow();
  try {
    const c = await getSb();
    while (hasSess()) {
      const pause = Math.min(Calc.gsDelay(Date.now() - t0), end - Date.now() - 5000); // leave each read 5 s before the end
      if (pause < 0) break;
      await new Promise(r => setTimeout(r, pause));
      if (!hasSess()) break;
      const row = await gsRow(c, end).catch(() => null);
      if (row?.last_sync_at && Date.parse(row.last_sync_at) !== was) { GS.at = row.last_sync_at; apiLoad(true); break; }
    }
  } catch {} finally { GS.polling = false; gsShow(); }
}
// One refresh for button and pull alike. If one is already running (for example the automatic one when the app opens),
// wait for that one instead of ignoring the request. Says how it went.
async function userRefresh(show) {
  const before = lastLoad;
  show('Refreshing…', true);
  await apiLoad();
  const ok = lastLoad !== before;
  show(ok ? 'Updated ✓' : 'No connection, try again', false, ok);
  return ok;
}
async function todayRefresh() {
  const set = (txt, spin, ok) => { const b = $('#todayRefresh'); if (!b) return; b.classList.toggle('on', spin); b.classList.toggle('ok', !!ok); b.disabled = spin; b.querySelector('.tx').textContent = txt; };
  const ok = await userRefresh(set);
  setTimeout(() => { const b = $('#todayRefresh'); if (b && !loading) { b.classList.remove('ok'); b.querySelector('.tx').textContent = ok ? 'Updated just now' : 'Refresh'; } }, 2500);
}
function showLogin(msg) {
  SRC = 'login'; NOTE = '';
  $('#tWeek').textContent = ''; $('#tCd').textContent = '';
  const field = 'width:100%;margin:8px 0 12px;min-height:46px;border-radius:12px;border:1px solid var(--line);background:var(--panel2);color:var(--ink);padding:0 12px;font-size:16px';
  $('#app').innerHTML = `<h1>Sign in</h1><form id="login" class="card" autocomplete="on">
    <label class="k" for="em">Email</label>
    <input id="em" name="email" type="email" autocomplete="username" required style="${field}">
    <label class="k" for="pw">Password</label>
    <input id="pw" name="password" type="password" autocomplete="current-password" required style="${field}">
    <button class="btn" type="submit" style="width:100%">Open dashboard</button>
    <div class="msg err" role="status">${esc(msg || '')}</div></form>
    <p><button class="btn ghost" id="forgot" type="button">Forgot password?</button></p>
    <p class="sub">Your training data is private to your account and is never stored in this site's code.</p>
    <p><button class="btn ghost" id="useSample">Back to sample data</button></p>`;
  $('#em').focus();
}
function showRecovery() {
  if ($('#new-password')) return; // keep a password already typed
  SRC = 'recovery'; NOTE = '';
  $('#tWeek').textContent = ''; $('#tCd').textContent = '';
  const field = 'width:100%;margin:8px 0 12px;min-height:46px;border-radius:12px;border:1px solid var(--line);background:var(--panel2);color:var(--ink);padding:0 12px;font-size:16px';
  $('#app').innerHTML = `<h1>Set a new password</h1><form id="recover" class="card">
    <label class="k" for="new-password">New password</label>
    <input id="new-password" name="password" type="password" autocomplete="new-password" required style="${field}">
    <button class="btn" type="submit" style="width:100%">Save</button>
    <div class="msg err" role="status"></div></form>`;
  $('#new-password').focus();
}
function apiLoad(quiet) {
  if (recovering) return Promise.resolve(); // the set-password screen must not be replaced
  if (inflight) { if (!quiet) inflight.loud = true; return inflight; }
  const p = apiLoad1(quiet).finally(() => { inflight = null; });
  inflight = p; return p;
}
// Reads every row of a query, 1000 at a time (the API returns at most 1000 per request).
async function readAll(make, signal) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await make().range(from, from + 999).abortSignal(signal);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}
async function apiLoad1(quiet) {
  loading = true;
  // Give up after 25 s so a stalled connection never blocks later refreshes.
  const gen = loadGen, ac = new AbortController(), to = setTimeout(() => ac.abort(), 25000); loadAc = ac;
  try {
    const c = await getSb();
    const { data: { session }, error: authErr } = await c.auth.getSession();
    if (authErr) throw authErr;
    if (!session) { loading = false; localStorage.removeItem(CK); localStorage.removeItem(CKT); return useSample(SAMPLE_NOTE); }
    const [meta, ses, day, upd] = await Promise.all([
      c.from('coach_meta').select('data').maybeSingle().abortSignal(ac.signal),
      readAll(() => c.from('sessions').select('item').order('date').order('start').order('sport'), ac.signal),
      readAll(() => c.from('daily').select('item').order('date'), ac.signal),
      c.from('updates').select('at, mode, summary').order('id', { ascending: false }).limit(10).abortSignal(ac.signal),
    ]);
    if (meta.error) throw meta.error;
    if (upd.error) throw upd.error;
    if (gen !== loadGen) return;
    lastLoad = Date.now();
    UPD = upd.data.map(u => ({ received_at: u.at, mode: u.mode, sessions: u.summary?.sessions, daily: u.summary?.daily, summary: u.summary }));
    if (!meta.data) return useSample('Signed in, but your coach has not written anything yet, so this is sample data.');
    const data = { ...meta.data.data, sessions: ses.map(r => r.item), daily: day.map(r => r.item) };
    const txt = JSON.stringify(data), same = SRC === 'api' && txt === localStorage.getItem(CK);
    D = data; norm(); SRC = 'api'; NOTE = '';
    try { localStorage.setItem(CK, txt); localStorage.setItem(CKT, new Date().toISOString()); } catch {}
    loading = false;
    if (!same || !quiet || inflight?.loud) render();
    if (!GS.kick) garminKick(); // the first load after opening asks for a Garmin sync
  } catch (e) {
    loading = false;
    if (gen !== loadGen) return;
    const c = localStorage.getItem(CK);
    if (c && SRC !== 'api') { D = JSON.parse(c); norm(); SRC = 'cache'; NOTE = `Can't reach the data right now. Showing the copy saved ${new Date(localStorage.getItem(CKT)).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })}.`; render(); }
    else if (!c) { SRC = 'error'; $('#app').innerHTML = `<div class="empty">Can't load the data.<br><span class="sub">${esc(e.message || e)}</span><br><br><button class="btn ghost" id="reload">Try again</button> <button class="btn ghost" id="logout">Sign out</button></div>`; }
  } finally { loading = false; clearTimeout(to); }
}
if (CONFIGURED) {
  document.addEventListener('submit', async e => {
    if (e.target.id !== 'login') return; e.preventDefault();
    const email = $('#em').value.trim(), password = $('#pw').value; if (!email || !password) return;
    $('#app').innerHTML = '<p class="sub">Signing in…</p>';
    try {
      const { error } = await (await getSb()).auth.signInWithPassword({ email, password });
      if (error) return showLogin(error.status === 400 ? 'Wrong email or password.' : error.message);
    } catch (err) { return showLogin(`Can't reach the server: ${err.message || err}`); }
    $('#app').innerHTML = '<p class="sub">Loading training data…</p>'; apiLoad();
  });
  document.addEventListener('submit', async e => {
    if (e.target.id !== 'recover') return; e.preventDefault();
    const password = $('#new-password').value, msg = $('#recover .msg'); if (!password) return;
    msg.className = 'msg'; msg.textContent = 'Saving…';
    try {
      const { error } = await (await getSb()).auth.updateUser({ password });
      if (error) { msg.className = 'msg err'; msg.textContent = error.message; return; }
    } catch (err) { msg.className = 'msg err'; msg.textContent = `Can't reach the server: ${err.message || err}`; return; }
    clearUrl(); recovering = false;
    $('#app').innerHTML = '<p class="sub">Loading training data…</p>'; apiLoad();
  });
  document.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'forgot') {
      const email = $('#em').value.trim(), msg = $('#login .msg');
      if (!email) { msg.className = 'msg err'; msg.textContent = 'Enter your email first.'; return; }
      let bad = '';
      try { const { error } = await (await getSb()).auth.resetPasswordForEmail(email, { redirectTo: RESET_URL }); if (error) bad = error.status === 429 ? 'Too many tries. Wait a few minutes, then try again.' : "Couldn't send the link. Try again in a minute."; } catch { bad = "Can't reach the server. Check your connection and try again."; }
      msg.className = bad ? 'msg err' : 'msg ok'; msg.textContent = bad || 'If that email has an account, we sent a link to set a new password.'; // same answer for known and unknown emails
    }
    else if (b.id === 'reload') apiLoad();
    else if (b.id === 'retryLink') location.reload();
    else if (b.id === 'todayRefresh') todayRefresh();
    else if (b.id === 'signin') showLogin();
    else if (b.id === 'useSample') useSample(SAMPLE_NOTE);
    else if (b.id === 'logout') {
      loadGen++; loadAc?.abort(); inflight = null;
      try { await (await getSb()).auth.signOut({ scope: 'local' }); } catch {}
      localStorage.removeItem(CK); localStorage.removeItem(CKT); UPD = []; lastLoad = 0; GS.at = null; GS.kick = 0; useSample(SAMPLE_NOTE);
    }
  });
  // Pull down from the top of any screen to refresh (not while a detail sheet is open).
  const PULL = 60; let py = null, pd0 = 0, busy = false;
  const ptr = document.createElement('div'); ptr.id = 'ptr'; ptr.innerHTML = '<span class="ic">↻</span><span class="tx"></span>'; document.body.appendChild(ptr);
  const ptrShow = (d, txt, spin, ok) => { ptr.style.transform = `translate(-50%,${Math.min(d, PULL + 20) - 50}px)`; ptr.style.opacity = Math.min(1, d / PULL); ptr.querySelector('.ic').style.transform = spin ? '' : `rotate(${d * 4}deg)`; ptr.classList.toggle('on', !!spin); ptr.classList.toggle('ok', !!ok); ptr.querySelector('.tx').textContent = txt; };
  const ptrHide = () => { ptr.style.transition = 'transform .25s, opacity .25s'; ptr.style.transform = 'translate(-50%,-60px)'; ptr.style.opacity = 0; ptr.classList.remove('on', 'ok'); setTimeout(() => ptr.style.transition = '', 260); };
  const atTop = () => (window.scrollY || document.documentElement.scrollTop || 0) <= 2;
  document.addEventListener('touchstart', e => { py = (!busy && atTop() && $('#dd').hidden && $('#mp').hidden && hasSess() && !recovering && e.touches.length === 1) ? e.touches[0].clientY : null; pd0 = 0; }, { passive: true });
  document.addEventListener('touchmove', e => { if (py == null) return; pd0 = (e.touches[0].clientY - py) * 0.5; if (pd0 <= 0 || !atTop()) { pd0 = 0; return ptrHide(); } ptrShow(pd0, pd0 >= PULL ? 'Release to refresh' : 'Pull to refresh'); }, { passive: true });
  document.addEventListener('touchcancel', () => { if (py != null) { py = null; ptrHide(); } });
  document.addEventListener('touchend', async () => {
    if (py == null) return; py = null;
    if (pd0 < PULL) return ptrHide();
    busy = true;
    const ok = await userRefresh((txt, spin, good) => ptrShow(PULL, txt, spin, good));
    setTimeout(() => { ptrHide(); busy = false; }, ok ? 900 : 1800);
  });
  // New coach data shows up when the app comes back to the front, and every 10 minutes while open.
  // New coach data shows up when the app comes back to the front (which also asks for a Garmin sync), and every 10 minutes while open.
  document.addEventListener('visibilitychange', () => { if (!document.hidden && hasSess()) { if (Date.now() - lastLoad > 60000) apiLoad(true); garminKick(); } });
  setInterval(() => { if (!document.hidden && hasSess()) apiLoad(true); }, 600000);
}

document.querySelectorAll('nav.tabs a').forEach(a => a.addEventListener('click', e => { if (recovering) e.preventDefault(); }));

// ---------- app updates ----------
// GitHub lets phones keep old files for 10 minutes. On open and when coming back to the front,
// check version.txt; if a newer version is out, refetch the page past the cache and reload once.
const APP_V = '202612131938';
async function checkUpdate() {
  if (!/^https?:/.test(location.protocol) || recovering || linkErr) return; // a reload would lose the recovery link
  try {
    const r = await fetch('version.txt?t=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) return;
    const v = (await r.text()).trim();
    if (!v || v === APP_V || sessionStorage.getItem('im_upd') === v) return;
    sessionStorage.setItem('im_upd', v);
    await Promise.all(['./', 'index.html'].map(u => fetch(u, { cache: 'reload' }).catch(() => {})));
    location.reload();
  } catch {}
}
checkUpdate();
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkUpdate(); });

// ---------- load ----------
(async () => {
  localStorage.removeItem('im_pw'); // the old Google Sheet read password
  if (CONFIGURED && linkErr) { clearUrl(); linkErr = false; return showLogin(LINK_EXPIRED); }
  if (recovering) {
    SRC = 'recovery'; const had = hasSess();
    $('#app').innerHTML = '<p class="sub">Checking link…</p>';
    let session = null, bad = false;
    try { // initialize() is what exchanges the link; its error says whether the failure can be retried
      const sbc = await getSb(), ini = await sbc.auth.initialize();
      bad = ini.error?.name === 'AuthRetryableFetchError';
      if (!bad) session = (await sbc.auth.getSession()).data.session;
      await new Promise(r => setTimeout(r, 0)); // supabase-js emits PASSWORD_RECOVERY from a timer after initialize; let it run before deciding
    } catch { bad = true; }
    if (bad) { $('#app').innerHTML = `<div class="empty">Can't reach the server.<br><br><button class="btn ghost" id="retryLink">Try again</button></div>`; return; } // keep the link in the URL
    if (recSeen || (!had && session)) { showRecovery(); return; }
    recovering = false; clearUrl();
    if (!session) return showLogin(LINK_EXPIRED);
  }
  if (CONFIGURED && hasSess()) { const c = localStorage.getItem(CK); if (c) { try { D = JSON.parse(c); norm(); SRC = 'cache'; render(); } catch {} } apiLoad(true); return; }
  localStorage.removeItem(CK); localStorage.removeItem(CKT);
  useSample(SAMPLE_NOTE);
})();
}
