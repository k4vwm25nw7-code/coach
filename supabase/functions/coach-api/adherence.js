// Plan adherence: missed / partial / extra on past planned sessions. No DOM. window.Adherence + node + Deno import.
(function (root, f) { typeof module === 'object' && module.exports ? module.exports = f() : root.Adherence = f(); })(globalThis, function () {
  const DONE_RATIO = 0.7;
  const arr = v => Array.isArray(v) ? v : [];
  const isNum = v => typeof v === 'number' && isFinite(v);
  const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
  const dayUtc = s => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return m ? Date.UTC(+m[1], m[2] - 1, +m[3]) : null; };
  const addDays = (s, n) => {
    const t = dayUtc(s); if (t == null) return null;
    const d = new Date(t + n * 864e5);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  };
  const cmp = (a, b) => (a.date || '').localeCompare(b.date || '') || (a.start || '').localeCompare(b.start || '') || (a.sport || '').localeCompare(b.sport || '');

  function jerusalemToday(now = new Date()) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  }

  function isMoved(s) { return s && s.status === 'moved'; }
  function hasWorkout(s) { return isObj(s && s.workout); }
  function isPlannedRow(s) {
    if (!s || isMoved(s)) return false;
    if (isNum(s.planned_min) && s.planned_min > 0) return true;
    if (hasWorkout(s)) return true;
    const st = s.status || 'planned';
    return st === 'planned' || st === 'skipped';
  }
  function isUnplannedDone(s) {
    if (!s || isMoved(s) || s.status !== 'done') return false;
    if (isPlannedRow(s)) return false;
    if (isNum(s.planned_min) && s.planned_min > 0) return false;
    if (hasWorkout(s)) return false;
    return true;
  }

  function judgeDonePlanned(s) {
    const pmin = isNum(s.planned_min) && s.planned_min > 0 ? s.planned_min : null;
    const amin = isNum(s.actual?.min) ? s.actual.min : null;
    if (pmin == null) return { status: 'done', planned_min: null, actual_min: amin, ratio: null };
    if (amin == null) return { status: 'done', planned_min: pmin, actual_min: null, ratio: null };
    const ratio = pmin > 0 ? amin / pmin : null;
    if (s.sport === 'climb') return { status: 'done', planned_min: pmin, actual_min: amin, ratio };
    if (ratio != null && ratio >= DONE_RATIO) return { status: 'done', planned_min: pmin, actual_min: amin, ratio };
    if (ratio != null && ratio > 0) return { status: 'partial', planned_min: pmin, actual_min: amin, ratio };
    return { status: 'partial', planned_min: pmin, actual_min: amin, ratio: ratio ?? 0 };
  }

  function judgeByActual(pmin, amin, sport) {
    if (sport === 'climb') {
      const ratio = pmin != null && pmin > 0 && amin != null ? amin / pmin : null;
      return { status: 'done', planned_min: pmin, actual_min: amin, ratio };
    }
    if (pmin == null || pmin <= 0) return { status: 'done', planned_min: null, actual_min: amin, ratio: null };
    if (amin == null) return { status: 'missed', planned_min: pmin, actual_min: null, ratio: null };
    const ratio = amin / pmin;
    if (ratio >= DONE_RATIO) return { status: 'done', planned_min: pmin, actual_min: amin, ratio };
    if (ratio > 0) return { status: 'partial', planned_min: pmin, actual_min: amin, ratio };
    return { status: 'missed', planned_min: pmin, actual_min: amin, ratio: 0 };
  }

  function rowOut(s, judged, extra) {
    const o = {
      date: s.date, start: s.start || '', sport: s.sport || '', title: s.title || '',
      status: judged.status, planned_min: judged.planned_min, actual_min: judged.actual_min, ratio: judged.ratio,
    };
    if (extra?.marked) o.marked = extra.marked;
    return o;
  }

  function mondayOf(dateStr) {
    const t = dayUtc(dateStr); if (t == null) return null;
    const dow = (new Date(t).getUTCDay() + 6) % 7;
    return addDays(dateStr, -dow);
  }

  function emptyWeek(mon) {
    return { week_start: mon, done: 0, partial: 0, missed: 0, extra: 0, planned_min: 0, done_min: 0 };
  }

  // sessions, today (Asia/Jerusalem YYYY-MM-DD), opts.since (optional inclusive start).
  function adherence(sessions, today, opts = {}) {
    const since = opts.since && dayUtc(opts.since) != null ? opts.since : null;
    const pool = arr(sessions).filter(s => s && !isMoved(s) && s.date && dayUtc(s.date) != null && s.date < today)
      .map(s => ({ ...s, start: s.start || '', sport: s.sport || '', status: s.status || 'planned' }))
      .sort(cmp);
    if (since) {
      const st = dayUtc(since);
      for (let i = pool.length - 1; i >= 0; i--) if (dayUtc(pool[i].date) < st) pool.splice(i, 1);
    }

    const paired = new Set();
    const key = s => `${s.date}\t${s.start}\t${s.sport}`;
    const items = [];

    const unplanned = pool.filter(isUnplannedDone);
    const unplannedByDS = new Map();
    for (const s of unplanned) {
      const k = `${s.date}\t${s.sport}`;
      if (!unplannedByDS.has(k)) unplannedByDS.set(k, []);
      unplannedByDS.get(k).push(s);
    }

    for (const s of pool.filter(isPlannedRow)) {
      if (s.status === 'skipped') {
        items.push(rowOut(s, { status: 'missed', planned_min: isNum(s.planned_min) ? s.planned_min : null, actual_min: null, ratio: null }, { marked: 'skipped' }));
        paired.add(key(s));
        continue;
      }
      if (s.status === 'done') {
        items.push(rowOut(s, judgeDonePlanned(s)));
        paired.add(key(s));
        continue;
      }
      const pmin = isNum(s.planned_min) && s.planned_min > 0 ? s.planned_min : null;
      const candidates = (unplannedByDS.get(`${s.date}\t${s.sport}`) || []).filter(u => !paired.has(key(u)));
      if (candidates.length) {
        const u = candidates[0];
        paired.add(key(u));
        items.push(rowOut(s, judgeByActual(pmin, isNum(u.actual?.min) ? u.actual.min : null, s.sport)));
        paired.add(key(s));
        continue;
      }
      items.push(rowOut(s, { status: 'missed', planned_min: pmin, actual_min: null, ratio: null }));
      paired.add(key(s));
    }

    for (const s of unplanned) {
      if (paired.has(key(s))) continue;
      items.push(rowOut(s, { status: 'extra', planned_min: null, actual_min: isNum(s.actual?.min) ? s.actual.min : null, ratio: null }));
      paired.add(key(s));
    }

    items.sort((a, b) => cmp(a, b));

    const byDate = new Map();
    for (const it of items) {
      if (!byDate.has(it.date)) byDate.set(it.date, []);
      byDate.get(it.date).push(it);
    }
    const days = [...byDate.keys()].sort().map(date => ({ date, items: byDate.get(date) }));

    const weeksMap = new Map();
    const touchWeek = it => {
      const mon = mondayOf(it.date); if (!mon) return;
      if (!weeksMap.has(mon)) weeksMap.set(mon, emptyWeek(mon));
      const w = weeksMap.get(mon);
      if (it.status === 'done' || it.status === 'partial' || it.status === 'missed' || it.status === 'extra') w[it.status]++;
      if (it.status !== 'extra' && isNum(it.planned_min)) w.planned_min += it.planned_min;
      const dm = it.status === 'done' || it.status === 'partial'
        ? (isNum(it.actual_min) ? it.actual_min : (isNum(it.planned_min) ? it.planned_min : 0))
        : 0;
      w.done_min += dm;
    };
    for (const it of items) touchWeek(it);
    const weeks = [...weeksMap.values()].sort((a, b) => a.week_start.localeCompare(b.week_start));

    const summary = { done: 0, partial: 0, missed: 0, extra: 0, planned_min: 0, done_min: 0 };
    for (const it of items) {
      if (it.status === 'done') summary.done++;
      else if (it.status === 'partial') summary.partial++;
      else if (it.status === 'missed') summary.missed++;
      else if (it.status === 'extra') summary.extra++;
      if (it.status !== 'extra' && isNum(it.planned_min)) summary.planned_min += it.planned_min;
      if (it.status === 'done' || it.status === 'partial') {
        summary.done_min += isNum(it.actual_min) ? it.actual_min : (isNum(it.planned_min) ? it.planned_min : 0);
      }
    }

    return { days, weeks, summary };
  }

  return { DONE_RATIO, jerusalemToday, adherence };
});