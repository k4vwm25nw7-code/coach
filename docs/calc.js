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
      const before = arr(pts).filter(p => isNum(p.v) && p.date < from);
      if (!before.length) return null;
      const end = before[before.length - 1].date;
      anchor = avg(before.filter(p => daysBetween(p.date, end) < 7).map(p => p.v));
    }
    const m = Math.max(0, daysBetween(from, date)) / MONTH;
    return { lo: anchor + rate[0] * m, hi: anchor + rate[1] * m, anchor };
  }

  // Averages over the days that have the value logged. days: daily items.
  function weekNutrition(days) {
    const n = arr(days).map(x => x && x.nutrition).filter(x => x && typeof x === 'object');
    return { kcal: avg(n.map(x => x.kcal_in)), protein: avg(n.map(x => x.protein_g)), days: n.length };
  }

  // One row per slot (session.slot) or, without one, per sport. Every session counts as planned; only done ones as done.
  // slotMinutes (the week's slot_minutes) adds the target minutes for rows whose key matches.
  function weekPlanVsDone(sessions, slotMinutes) {
    const rows = {}, sm = slotMinutes && typeof slotMinutes === 'object' ? slotMinutes : {};
    for (const s of arr(sessions)) {
      if (!s) continue;
      const key = s.slot || s.sport || 'other';
      const r = rows[key] = rows[key] || { key, sport: s.sport || null, planned: 0, done: 0, pmin: 0, dmin: 0, target: isNum(sm[key]) ? sm[key] : null };
      r.planned++;
      r.pmin += isNum(s.planned_min) ? s.planned_min : 0;
      if (s.status === 'done') { r.done++; r.dmin += isNum(s.actual && s.actual.min) ? s.actual.min : isNum(s.planned_min) ? s.planned_min : 0; }
    }
    return Object.values(rows);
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

  // Done runs: count, minutes, zone-2 minutes and the time-weighted average HR.
  function weekRun(sessions, cap, z2) {
    const runs = arr(sessions).filter(s => s && s.sport === 'run' && s.status === 'done' && s.actual);
    let n = 0, d = 0;
    for (const s of runs) if (isNum(s.actual.avg_hr) && isNum(s.actual.min) && s.actual.min > 0) { n += s.actual.avg_hr * s.actual.min; d += s.actual.min; }
    return { runs: runs.length, min: runs.reduce((x, s) => x + (isNum(s.actual.min) ? s.actual.min : 0), 0), z2: runs.reduce((x, s) => x + zone2Min(s, cap, z2), 0), hr: d ? n / d : null };
  }

  // Climbing load: RPE × minutes summed over done climbing sessions that have both. null when none has.
  function climbLoad(sessions) {
    const ok = arr(sessions).filter(s => s && s.sport === 'climb' && s.status === 'done' && s.actual && isNum(s.actual.rpe) && isNum(s.actual.min));
    return ok.length ? ok.reduce((x, s) => x + s.actual.rpe * s.actual.min, 0) : null;
  }

  // paused until paused_until, gradual until reentry_until, then active. An explicit status wins. null without data.
  function calisthenicsStatus(c, today) {
    if (!c || typeof c !== 'object') return null;
    if (['paused', 'gradual', 'active'].includes(c.status)) return { status: c.status, until: c.status === 'paused' ? c.paused_until || null : c.status === 'gradual' ? c.reentry_until || null : null };
    if (utc(c.paused_until) != null && today < c.paused_until) return { status: 'paused', until: c.paused_until };
    if (utc(c.reentry_until) != null && today < c.reentry_until) return { status: 'gradual', until: c.reentry_until };
    return utc(c.paused_until) != null || utc(c.reentry_until) != null ? { status: 'active', until: null } : null;
  }

  return { movingAvg, rateKgPerWeek, targetBand, weekNutrition, weekPlanVsDone, zone2Min, weekRun, climbLoad, calisthenicsStatus, daysBetween };
});
