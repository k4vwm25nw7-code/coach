// Pure calculations for the dashboard: no DOM, no global state. Loads as a <script> (window.Calc) and in node (require).
(function (root, f) { typeof module === 'object' && module.exports ? module.exports = f() : root.Calc = f(); })(this, function () {
  const isNum = v => typeof v === 'number' && isFinite(v);
  const arr = v => Array.isArray(v) ? v : [];
  const avg = a => { const v = a.filter(isNum); return v.length ? v.reduce((x, y) => x + y, 0) / v.length : null; };
  const utc = s => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return m ? Date.UTC(+m[1], m[2] - 1, +m[3]) : null; };
  const MONTH = 30.44; // days

  // Whole days from a to b (b later = positive). null if either date is not YYYY-MM-DD.
  function daysBetween(a, b) {
    const x = utc(a), y = utc(b);
    return x == null || y == null ? null : Math.round((y - x) / 864e5);
  }

  // pts: [{date, v}] sorted by date. For each point, the mean of the values in the `days` calendar days ending on it.
  function movingAvg(pts, days = 7) {
    return pts.map(p => avg(pts.filter(q => q.date <= p.date && daysBetween(q.date, p.date) < days).map(q => q.v)));
  }

  // Least-squares slope of the values in the last 14 days, in kg per week.
  // null with fewer than 4 values or less than 7 days between the first and the last of them.
  function rateKgPerWeek(pts) {
    const ok = pts.filter(p => isNum(p.v) && utc(p.date) != null);
    if (!ok.length) return null;
    const end = ok[ok.length - 1].date, win = ok.filter(p => daysBetween(p.date, end) < 14);
    if (win.length < 4 || daysBetween(win[0].date, end) < 7) return null;
    const xs = win.map(p => daysBetween(win[0].date, p.date)), mx = avg(xs), my = avg(win.map(p => p.v));
    let a = 0, b = 0;
    win.forEach((p, i) => { a += (xs[i] - mx) * (p.v - my); b += (xs[i] - mx) ** 2; });
    return b ? a / b * 7 : null;
  }

  // Target weight range on `date`: flat at the anchor before nutrition.bulk_from, then rising by bulk_rate_kg_per_month.
  // Anchor: start_weight_kg, else the 7-day average on the day before bulk_from (or on the latest day before it).
  // Returns {lo, hi, anchor} or null when bulk_from, the rate or the anchor is missing.
  function targetBand(nut, pts, date) {
    const from = nut && nut.bulk_from, rate = arr(nut && nut.bulk_rate_kg_per_month);
    if (utc(from) == null || utc(date) == null || !isNum(rate[0]) || !isNum(rate[1])) return null;
    let anchor = isNum(nut.start_weight_kg) ? nut.start_weight_kg : null;
    if (anchor == null) {
      const before = arr(pts).filter(p => isNum(p.v) && utc(p.date) != null && p.date < from);
      if (!before.length) return null;
      // The 7 days ending the day before bulk_from; only when that window is empty, the 7 days ending on the last weigh-in.
      const win = end => before.filter(p => p.date <= end && daysBetween(p.date, end) < 7).map(p => p.v);
      const dayBefore = new Date(utc(from) - 864e5).toISOString().slice(0, 10), w = win(dayBefore);
      anchor = avg(w.length ? w : win(before.reduce((m, p) => p.date > m ? p.date : m, '')));
    }
    const m = Math.max(0, daysBetween(from, date)) / MONTH;
    return { lo: anchor + rate[0] * m, hi: anchor + rate[1] * m, anchor };
  }

  // Averages over the days that have the value logged. days: daily items.
  // A day counts as logged only with recorded intake (kcal_in or protein_g) or meals; targets alone do not count.
  const logged = x => x && typeof x === 'object' && (isNum(x.kcal_in) || isNum(x.protein_g) || arr(x.meals).length > 0);
  function weekNutrition(days) {
    const n = arr(days).map(x => x && x.nutrition).filter(logged);
    return { kcal: avg(n.map(x => x.kcal_in)), protein: avg(n.map(x => x.protein_g)), days: n.length };
  }

  // One row per slot (session.slot) or, without one, per sport. Every session counts as planned; only done ones as done.
  // slotMinutes (the week's slot_minutes) adds the target minutes for rows whose key matches.
  function weekPlanVsDone(sessions, slotMinutes) {
    const rows = new Map(), sm = slotMinutes && typeof slotMinutes === 'object' ? slotMinutes : {};
    const target = k => Object.prototype.hasOwnProperty.call(sm, k) && isNum(sm[k]) ? sm[k] : null;
    for (const s of arr(sessions)) {
      if (!s) continue;
      const key = String(s.slot || s.sport || 'other');
      if (!rows.has(key)) rows.set(key, { key, sport: s.sport || null, planned: 0, done: 0, pmin: 0, dmin: 0, target: target(key) });
      const r = rows.get(key);
      r.planned++;
      r.pmin += isNum(s.planned_min) ? s.planned_min : 0;
      if (s.status === 'done') { r.done++; r.dmin += isNum(s.actual && s.actual.min) ? s.actual.min : isNum(s.planned_min) ? s.planned_min : 0; }
    }
    return [...rows.values()];
  }

  // Zone-2 minutes of one run: actual.z2_min; else the laps whose avg HR is in z2 (z2: [lo, hi], else up to cap);
  // else the whole run when its avg HR is at or under cap; else 0.
  function zone2Min(s, cap, z2) {
    const a = s && s.actual; if (!a) return 0;
    if (isNum(a.z2_min)) return a.z2_min;
    const lo = isNum(z2 && z2[0]) ? z2[0] : 0, hi = isNum(z2 && z2[1]) ? z2[1] : cap;
    const laps = arr(a.laps).filter(l => l && isNum(l.avg_hr) && (isNum(l.sec) || isNum(l.min)));
    if (laps.length && isNum(hi)) return laps.filter(l => l.avg_hr >= lo && l.avg_hr <= hi).reduce((x, l) => x + (isNum(l.sec) ? l.sec / 60 : l.min), 0);
    return isNum(cap) && isNum(a.avg_hr) && isNum(a.min) && a.avg_hr <= cap ? a.min : 0;
  }

  // Done runs: count (by status, synced or not), and from synced data only: minutes, zone-2 minutes, time-weighted average HR.
  function weekRun(sessions, cap, z2) {
    const runs = arr(sessions).filter(s => s && s.sport === 'run' && s.status === 'done');
    const synced = runs.filter(s => s.actual && typeof s.actual === 'object');
    let n = 0, d = 0;
    for (const s of synced) if (isNum(s.actual.avg_hr) && isNum(s.actual.min) && s.actual.min > 0) { n += s.actual.avg_hr * s.actual.min; d += s.actual.min; }
    return { runs: runs.length, min: synced.reduce((x, s) => x + (isNum(s.actual.min) ? s.actual.min : 0), 0), z2: synced.reduce((x, s) => x + zone2Min(s, cap, z2), 0), hr: d ? n / d : null };
  }

  // Climbing load: RPE × minutes summed over done climbing sessions that have both. null when none has.
  function climbLoad(sessions) {
    const ok = arr(sessions).filter(s => s && s.sport === 'climb' && s.status === 'done' && s.actual && isNum(s.actual.rpe) && isNum(s.actual.min));
    return ok.length ? ok.reduce((x, s) => x + s.actual.rpe * s.actual.min, 0) : null;
  }

  // Chart points for one test: every result with a numeric value. Each point has its date
  // (date, else done, when YYYY-MM-DD) and a label: the date, else the week ("W3"), else its position ("#2").
  // Order: undated results first (by week, then input order), then dated ones by date, so the newest dated value is last.
  function testPoints(rows) {
    const pts = arr(rows).filter(r => r && isNum(r.value)).map((r, i) => {
      const date = utc(r.date) != null ? r.date : utc(r.done) != null ? r.done : null;
      return { value: r.value, unit: typeof r.unit === 'string' ? r.unit.trim() : '', date, label: date || (isNum(r.week) ? 'W' + r.week : '#' + (i + 1)), wk: isNum(r.week) ? r.week : -Infinity, i };
    });
    pts.sort((a, b) => (a.date ? 1 : 0) - (b.date ? 1 : 0) || (a.date && b.date ? a.date.localeCompare(b.date) : 0) || (a.date || a.wk === b.wk ? 0 : a.wk - b.wk) || a.i - b.i);
    return pts.map(({ value, unit, date, label }) => ({ value, unit, date, label }));
  }

  // paused until paused_until, gradual until reentry_until, then active. An explicit status wins. null without data.
  function calisthenicsStatus(c, today) {
    if (!c || typeof c !== 'object') return null;
    if (['paused', 'gradual', 'active'].includes(c.status)) return { status: c.status, until: c.status === 'paused' ? c.paused_until || null : c.status === 'gradual' ? c.reentry_until || null : null };
    if (utc(c.paused_until) != null && today < c.paused_until) return { status: 'paused', until: c.paused_until };
    if (utc(c.reentry_until) != null && today < c.reentry_until) return { status: 'gradual', until: c.reentry_until };
    return utc(c.paused_until) != null || utc(c.reentry_until) != null ? { status: 'active', until: null } : null;
  }

  // Whether a chart series is sparse enough to draw a dot per value: counts the plotted (numeric) values, not the x slots.
  function showDots(vals, max = 400) {
    return arr(vals).filter(isNum).length <= max;
  }

  // Time of one workout step for the intensity graph, in seconds: n repeats of dur, with rest between repeats.
  // step: {kind, sport, text, reps: the step's own reps or null, sec: own time per repeat (0 is kept) or null, rest: rest seconds}.
  // Without numeric reps or own time, climbing-type steps read a count from text ("10-12 quality attempts" -> 11);
  // drills only in climbing sessions. Not counts: "60 seconds between attempts", grade ranges ("V5 – 6 problems").
  // Without own time, a climbing block with a rest uses the rest as the time per attempt (then no separate rest).
  const TIME_WORD = '(?:min|mins|minutes?|sec|secs|seconds?|s|m|h|hrs?|hours?)';
  const COUNT_RE = new RegExp('(?<![\\w.–-])(?<!\\d\\s*[–-]\\s*)(\\d+)(?:\\s*[-–]\\s*(\\d+))?\\s+(?:(?!' + TIME_WORD + '\\b)[a-z]+(?:-[a-z]+)*\\s+){0,2}(?:attempts?|tries|try|reps?|boulders?|problems?|hangs?|sets?|rounds?)\\b', 'i');
  function repeatTime(step) {
    const { kind, sport, text, reps, sec } = step || {}, own = isNum(sec) && sec >= 0 ? sec : null;
    let n = isNum(reps) && reps > 1 ? reps : 1, rest = isNum(step && step.rest) && step.rest > 0 ? step.rest : 0, dur = own ?? 60;
    const counts = ['project', 'climb', 'hangboard'].includes(kind) || (kind === 'drills' && sport === 'climb');
    if (!isNum(reps) && own == null && counts) {
      const m = COUNT_RE.exec(String(text || ''));
      if (m) n = Math.max(1, Math.round(m[2] ? (+m[1] + +m[2]) / 2 : +m[1]));
    }
    if (own == null && rest && (kind === 'project' || kind === 'climb')) { dur = rest; rest = 0; }
    return { n, dur, rest, total: n * dur + (n - 1) * rest };
  }


  // Meal from a photo: a food's kcal and macros per gram, so a new weight can be scaled from the first estimate.
  const MEAL_KEYS = ['kcal', 'protein_g', 'carbs_g', 'fat_g'];
  const r1 = v => Math.round(v * 10) / 10;
  const roundMeal = (k, v) => !isNum(v) ? null : k === 'kcal' ? Math.round(v) : r1(v);
  // Per-item bounds of a saved food, [min, max]. Must equal B in supabase/functions/meal-photo/meal.js (a test checks it).
  const MEAL_BOUNDS = { grams: [1, 2000], kcal: [0, 3000], protein_g: [0, 300], carbs_g: [0, 300], fat_g: [0, 300] };
  // The keys of a scaled food that are out of MEAL_BOUNDS (a missing value counts as out).
  function mealOutOfBounds(item) {
    return Object.keys(MEAL_BOUNDS).filter(k => { const v = item && item[k], [lo, hi] = MEAL_BOUNDS[k]; return !isNum(v) || v < lo || v > hi; });
  }
  // null for a value that is missing, or when grams is not above 0.
  function perGram(item) {
    const g = item && item.grams, ok = isNum(g) && g > 0;
    return Object.fromEntries(MEAL_KEYS.map(k => [k, ok && isNum(item[k]) ? item[k] / g : null]));
  }
  // The food at `grams`: kcal whole, macros to one decimal; a missing value stays null.
  function scaleItem(per, grams) {
    return { grams, ...Object.fromEntries(MEAL_KEYS.map(k => [k, isNum(per && per[k]) ? roundMeal(k, per[k] * grams) : null])) };
  }
  // Sums over the items that have each value; null when none has it.
  function mealTotals(items) {
    return Object.fromEntries(MEAL_KEYS.map(k => {
      const v = arr(items).map(x => x && x[k]).filter(isNum);
      return [k, v.length ? roundMeal(k, v.reduce((a, b) => a + b, 0)) : null];
    }));
  }

  // Garmin sync status. GS_WAIT: how long the app waits for a request (the 10-min schedule is the fallback).
  const GS_WAIT = 12 * 60000, GS_FAST = 3 * 60000;
  // How long a request made at `req` (ISO) may still be waited for at `now` (ms): pending while newer than the last
  // sync and under GS_WAIT old. 0 when there is nothing to wait for.
  function gsLeft(req, last, now) {
    const r = Date.parse(req);
    if (!req || isNaN(r)) return 0;
    const l = Date.parse(last);
    if (last && !isNaN(l) && l >= r) return 0;
    return Math.max(0, GS_WAIT - (now - r));
  }
  // After the sync call: how long to poll. An accepted request waits the full time; a throttled answer whose request is
  // still pending (another tab made it a moment ago) is joined for the rest of its time.
  function gsAfterSync(data, now) {
    if (!data || !data.ok) return 0;
    return data.requested ? GS_WAIT : gsLeft(data.requested_at, data.last_sync_at, now);
  }
  // Poll every 10 s for the first 3 min (the dispatched run usually lands within a minute or two), then every 30 s.
  const gsDelay = elapsed => elapsed < GS_FAST ? 10000 : 30000;
  // p, or a rejection with Error('timeout') after ms (the timer is cleared either way).
  function raceTimeout(p, ms) {
    let t;
    const late = new Promise((_, rej) => { t = setTimeout(() => rej(new Error('timeout')), Math.max(0, ms)); });
    return Promise.race([p, late]).finally(() => clearTimeout(t));
  }

  return { MEAL_BOUNDS, mealOutOfBounds, perGram, scaleItem, mealTotals, repeatTime, showDots, movingAvg, rateKgPerWeek, targetBand, weekNutrition, weekPlanVsDone, zone2Min, weekRun, climbLoad, testPoints, calisthenicsStatus, daysBetween, GS_WAIT, gsLeft, gsAfterSync, gsDelay, raceTimeout };
});
