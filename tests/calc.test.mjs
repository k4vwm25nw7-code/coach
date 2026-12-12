import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const C = createRequire(import.meta.url)('../docs/calc.js');
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);
const day = n => new Date(Date.UTC(2027, 0, 1 + n)).toISOString().slice(0, 10); // day(0) = 2027-01-01

test('daysBetween counts calendar days', () => {
  assert.equal(C.daysBetween('2027-01-01', '2027-01-08'), 7);
  assert.equal(C.daysBetween('2027-03-01', '2027-02-27'), -2);
  assert.equal(C.daysBetween('2027-03-27', '2027-03-29'), 2); // across a DST change
  assert.equal(C.daysBetween('soon', '2027-01-01'), null);
});

test('movingAvg uses a 7-calendar-day window', () => {
  const pts = [0, 1, 2, 3, 4, 5, 6, 7].map(i => ({ date: day(i), v: i }));
  const m = C.movingAvg(pts);
  assert.equal(m[0], 0);
  near(m[6], 3); // days 0..6
  near(m[7], 4); // days 1..7
});

test('movingAvg handles gaps, one point and nulls', () => {
  assert.deepEqual(C.movingAvg([{ date: day(0), v: 70 }]), [70]);
  const m = C.movingAvg([{ date: day(0), v: 70 }, { date: day(10), v: 72 }, { date: day(11), v: null }, { date: day(30), v: null }]);
  assert.deepEqual(m, [70, 72, 72, null]); // day 0 is outside day 10's window; day 30 has nothing in its window
  assert.deepEqual(C.movingAvg([]), []);
});

test('rateKgPerWeek is the slope over the last 14 days', () => {
  const pts = Array.from({ length: 20 }, (_, i) => ({ date: day(i), v: 70 + i * 0.1 }));
  near(C.rateKgPerWeek(pts), 0.7);
  // older points far off the trend are outside the window
  near(C.rateKgPerWeek([{ date: day(-30), v: 90 }, ...pts]), 0.7);
});

test('rateKgPerWeek needs 4 points over 7 days', () => {
  assert.equal(C.rateKgPerWeek([0, 1, 2].map(i => ({ date: day(i * 4), v: 70 + i }))), null);
  assert.equal(C.rateKgPerWeek([0, 1, 2, 3, 4, 5].map(i => ({ date: day(i), v: 70 + i }))), null); // 5-day span
  assert.equal(C.rateKgPerWeek([{ date: day(0), v: null }]), null);
  assert.equal(C.rateKgPerWeek([]), null);
  near(C.rateKgPerWeek([0, 3, 5, 7].map(i => ({ date: day(i), v: 70 + i / 7 }))), 1);
});

test('targetBand is flat before bulk_from, then rises by the monthly rate', () => {
  const nut = { bulk_from: day(10), bulk_rate_kg_per_month: [1, 1.5], start_weight_kg: 72 };
  assert.deepEqual(C.targetBand(nut, [], day(0)), { lo: 72, hi: 72, anchor: 72 });
  assert.deepEqual(C.targetBand(nut, [], day(10)), { lo: 72, hi: 72, anchor: 72 });
  const b = C.targetBand(nut, [], day(10 + 61)); // 61 days ≈ 2 months of 30.44 days
  near(b.lo, 72 + 61 / 30.44); near(b.hi, 72 + 1.5 * 61 / 30.44);
});

test('targetBand anchors on the 7-day average before the bulk without start_weight_kg', () => {
  const nut = { bulk_from: day(20), bulk_rate_kg_per_month: [1, 1.5] };
  const pts = [{ date: day(0), v: 60 }, { date: day(12), v: 70 }, { date: day(14), v: 72 }, { date: day(25), v: 80 }];
  assert.equal(C.targetBand(nut, pts, day(15)).anchor, 72); // days 13..19, the week before the bulk; days 0, 12 and 25 are out
  assert.equal(C.targetBand(nut, [{ date: day(25), v: 80 }], day(30)), null); // nothing before the bulk
  assert.equal(C.targetBand({ bulk_rate_kg_per_month: [1, 1.5], start_weight_kg: 72 }, pts, day(15)), null); // no bulk_from
  assert.equal(C.targetBand({ bulk_from: day(20), start_weight_kg: 72 }, pts, day(15)), null); // no rate
  assert.equal(C.targetBand(null, pts, day(15)), null);
});

test('targetBand uses the window before bulk_from first, even with a later weigh-in before it', () => {
  const nut = { bulk_from: day(20), bulk_rate_kg_per_month: [1, 1.5] };
  // day 19 is the day before; days 13..19 are the window. Day 10 is outside it.
  const pts = [{ date: day(10), v: 60 }, { date: day(14), v: 70 }, { date: day(19), v: 72 }];
  assert.equal(C.targetBand(nut, pts, day(25)).anchor, 71);
  // last weigh-in day 12 is outside the day-before window (13..19): fall back to the 7 days ending on day 12
  assert.equal(C.targetBand(nut, [{ date: day(2), v: 50 }, { date: day(6), v: 68 }, { date: day(12), v: 70 }], day(25)).anchor, 69);
});

test('weekNutrition skips empty and targets-only nutrition objects', () => {
  const w = C.weekNutrition([
    { date: day(0), nutrition: {} },
    { date: day(1), nutrition: { kcal_target: 3000, protein_target_g: 160 } },
    { date: day(2), nutrition: { kcal_in: null, protein_g: null, meals: [] } },
    { date: day(3), nutrition: { meals: [{ name: 'Lunch' }] } },
    { date: day(4), nutrition: { protein_g: 120 } }
  ]);
  assert.deepEqual(w, { kcal: null, protein: 120, days: 2 });
  assert.deepEqual(C.weekNutrition([{ nutrition: {} }, { nutrition: { kcal_target: 3000 } }]), { kcal: null, protein: null, days: 0 });
});

test('weekNutrition averages logged days only', () => {
  const w = C.weekNutrition([
    { date: day(0), nutrition: { kcal_in: 2800, protein_g: 150 } },
    { date: day(1), nutrition: { kcal_in: 3000, protein_g: null } },
    { date: day(2) },
    { date: day(3), nutrition: null }
  ]);
  assert.deepEqual(w, { kcal: 2900, protein: 150, days: 2 });
  assert.deepEqual(C.weekNutrition([]), { kcal: null, protein: null, days: 0 });
});

test('weekPlanVsDone groups by slot, else sport; skipped counts as planned only', () => {
  const rows = C.weekPlanVsDone([
    { sport: 'climb', slot: 'climb_a', status: 'done', planned_min: 90, actual: { min: 80 } },
    { sport: 'climb', slot: 'climb_b', status: 'skipped', planned_min: 90 },
    { sport: 'run', status: 'done', planned_min: 40 },
    { sport: 'run', status: 'planned', planned_min: 60 },
    null
  ], { climb_a: 90, run: 100 });
  const by = Object.fromEntries(rows.map(r => [r.key, r]));
  assert.deepEqual(by.climb_a, { key: 'climb_a', sport: 'climb', planned: 1, done: 1, pmin: 90, dmin: 80, target: 90 });
  assert.deepEqual(by.climb_b, { key: 'climb_b', sport: 'climb', planned: 1, done: 0, pmin: 90, dmin: 0, target: null });
  assert.deepEqual(by.run, { key: 'run', sport: 'run', planned: 2, done: 1, pmin: 100, dmin: 40, target: 100 });
  assert.deepEqual(C.weekPlanVsDone([]), []);
});

test('weekPlanVsDone handles slot names like inherited object properties', () => {
  const rows = C.weekPlanVsDone([
    { sport: 'climb', slot: 'constructor', status: 'done', planned_min: 60 },
    { sport: 'run', slot: '__proto__', status: 'planned', planned_min: 30 },
    { sport: 'run', slot: 'toString', status: 'planned', planned_min: 20 }
  ], { __proto__: null, toString: 25 });
  const by = Object.fromEntries(rows.map(r => [r.key, r]));
  assert.equal(rows.length, 3);
  assert.deepEqual({ ...by.constructor }, { key: 'constructor', sport: 'climb', planned: 1, done: 1, pmin: 60, dmin: 60, target: null });
  assert.equal(rows.find(r => r.key === '__proto__').planned, 1);
  assert.equal(by.toString.target, 25);
  assert.equal(C.weekPlanVsDone([{ sport: 'run', slot: 'valueOf' }], {})[0].target, null); // not Object.prototype.valueOf
});

test('zone2Min: z2_min, then laps, then the whole run under the cap', () => {
  assert.equal(C.zone2Min({ actual: { z2_min: 33, min: 50, avg_hr: 160 } }, 150), 33);
  const laps = [{ sec: 600, avg_hr: 140 }, { sec: 600, avg_hr: 155 }, { min: 5, avg_hr: 130 }, { sec: 300, avg_hr: 110 }];
  assert.equal(C.zone2Min({ actual: { min: 35, avg_hr: 140, laps } }, 150, [121, 150]), 15);
  assert.equal(C.zone2Min({ actual: { min: 35, avg_hr: 140, laps } }, 150), 20); // no z2 range: everything up to the cap
  assert.equal(C.zone2Min({ actual: { min: 45, avg_hr: 150 } }, 150), 45);
  assert.equal(C.zone2Min({ actual: { min: 45, avg_hr: 151 } }, 150), 0);
  assert.equal(C.zone2Min({ actual: { min: 45 } }, 150), 0);
  assert.equal(C.zone2Min({ actual: null }, 150), 0);
});

test('weekRun: runs, minutes, zone 2 and time-weighted HR', () => {
  const w = C.weekRun([
    { sport: 'run', status: 'done', actual: { min: 60, avg_hr: 140 } },
    { sport: 'run', status: 'done', actual: { min: 30, avg_hr: 155 } },
    { sport: 'run', status: 'done', actual: { min: 20 } },
    { sport: 'run', status: 'planned', planned_min: 40 },
    { sport: 'climb', status: 'done', actual: { min: 90, avg_hr: 120 } }
  ], 150);
  assert.equal(w.runs, 3); assert.equal(w.min, 110); assert.equal(w.z2, 60);
  near(w.hr, 145);
  assert.deepEqual(C.weekRun([], 150), { runs: 0, min: 0, z2: 0, hr: null });
});

test('weekRun counts done runs without synced data, but not for minutes or HR', () => {
  const w = C.weekRun([
    { sport: 'run', status: 'done', actual: null, planned_min: 40 },
    { sport: 'run', status: 'done' },
    { sport: 'run', status: 'done', actual: { min: 30, avg_hr: 140 } },
    { sport: 'run', status: 'skipped', actual: null }
  ], 150);
  assert.deepEqual(w, { runs: 3, min: 30, z2: 30, hr: 140 });
  assert.deepEqual(C.weekRun([{ sport: 'run', status: 'done', actual: null }], 150), { runs: 1, min: 0, z2: 0, hr: null });
});

test('testPoints charts undated results by week, else by order', () => {
  assert.deepEqual(C.testPoints([{ value: 20 }, { value: 24, result: 'x' }, { result: 'felt good' }]), [
    { value: 20, unit: '', date: null, label: '#1' }, { value: 24, unit: '', date: null, label: '#2' }]);
  assert.deepEqual(C.testPoints([{ week: 2, value: 20 }, { week: 6, value: 24, done: true }]).map(p => p.label), ['W2', 'W6']);
  assert.deepEqual(C.testPoints([{ week: 2, value: 20, date: day(3) }, { value: 24, done: day(9) }]).map(p => [p.date, p.label]), [[day(3), day(3)], [day(9), day(9)]]);
  assert.deepEqual(C.testPoints(null), []);
});

test('testPoints puts the newest dated result last when dated and undated mix', () => {
  const p = C.testPoints([{ week: 1, value: 10, date: day(40) }, { week: 6, value: 30 }, { value: 5 }, { week: 3, value: 20 }, { week: 9, value: 40, date: day(20) }]);
  assert.deepEqual(p.map(x => x.value), [5, 20, 30, 40, 10]);
  assert.deepEqual(C.testPoints([{ value: 1, date: day(9) }, { value: 2, done: day(2) }]).map(x => x.value), [2, 1]);
});

test('testPoints keeps each result\'s own unit', () => {
  const p = C.testPoints([{ week: 1, value: 10, unit: 'kg' }, { week: 2, value: 20, unit: 'lb' }, { week: 3, value: 12 }, { week: 4, value: 5, unit: { x: 1 } }]);
  assert.deepEqual(p.map(x => [x.value, x.unit]), [[10, 'kg'], [20, 'lb'], [12, ''], [5, '']]);
});

test('climbLoad is RPE × minutes and ignores sessions without RPE', () => {
  assert.equal(C.climbLoad([
    { sport: 'climb', status: 'done', actual: { min: 90, rpe: 8 } },
    { sport: 'climb', status: 'done', actual: { min: 60 } },
    { sport: 'climb', status: 'planned', actual: { min: 60, rpe: 5 } },
    { sport: 'run', status: 'done', actual: { min: 60, rpe: 5 } }
  ]), 720);
  assert.equal(C.climbLoad([{ sport: 'climb', status: 'done', actual: { min: 60 } }]), null);
});

test('calisthenicsStatus: paused, then gradual, then active; an explicit status wins', () => {
  const c = { paused_until: day(10), reentry_until: day(20) };
  assert.deepEqual(C.calisthenicsStatus(c, day(5)), { status: 'paused', until: day(10) });
  assert.deepEqual(C.calisthenicsStatus(c, day(10)), { status: 'gradual', until: day(20) });
  assert.deepEqual(C.calisthenicsStatus(c, day(20)), { status: 'active', until: null });
  assert.deepEqual(C.calisthenicsStatus({ ...c, status: 'active' }, day(5)), { status: 'active', until: null });
  assert.deepEqual(C.calisthenicsStatus({ ...c, status: 'gradual' }, day(25)), { status: 'gradual', until: day(20) });
  assert.equal(C.calisthenicsStatus({}, day(5)), null);
  assert.equal(C.calisthenicsStatus(null, day(5)), null);
});

test('showDots counts plotted values, not x slots', () => {
  const sparse = Array(800).fill(null); sparse[3] = 70; sparse[500] = 71; sparse[799] = 72;
  assert.equal(C.showDots(sparse), true); // a 2-year range with three weigh-ins keeps its dots
  assert.equal(C.showDots(Array(401).fill(70)), false);
  assert.equal(C.showDots(Array(400).fill(70)), true);
  assert.equal(C.showDots([null, 'x', NaN]), true);
  assert.equal(C.showDots(undefined), true);
});

test('repeatTime: the real 2026-12-12 projecting step gets its full time', () => {
  // {kind:"project", text:"10-12 quality attempts", rest:"3-4 min", rest_sec:210}: no own time, no numeric reps
  const t = C.repeatTime({ kind: 'project', text: '10-12 quality attempts', sec: null, rest: 210 });
  assert.deepEqual(t, { n: 11, dur: 210, rest: 0, total: 11 * 210 }); // the rest is the time per attempt, not counted twice
});

test('repeatTime: counts in text, rests between repeats, defaults', () => {
  assert.equal(C.repeatTime({ kind: 'climb', text: '15-20 boulders', sec: null, rest: 0 }).total, 18 * 60); // 17.5 rounds to 18
  assert.deepEqual(C.repeatTime({ kind: 'drills', sport: 'climb', text: '10-12 full tries', sec: null, rest: 30 }), { n: 11, dur: 60, rest: 30, total: 11 * 60 + 10 * 30 });
  assert.deepEqual(C.repeatTime({ kind: 'hangboard', text: '6 hangs', sec: null, rest: 120 }), { n: 6, dur: 60, rest: 120, total: 6 * 60 + 5 * 120 });
  assert.deepEqual(C.repeatTime({ kind: 'project', text: 'limit boulders', sec: null, rest: 180 }), { n: 1, dur: 180, rest: 0, total: 180 });
});

test('repeatTime: own time and numeric reps keep working; grades, rest text and strength sets are not counts', () => {
  assert.deepEqual(C.repeatTime({ kind: 'hangboard', text: '6 hangs', reps: 2, sec: 7, rest: 180 }), { n: 2, dur: 7, rest: 180, total: 194 });
  assert.equal(C.repeatTime({ kind: 'project', text: '10-12 attempts', sec: 1800, rest: 210 }).total, 1800);
  assert.equal(C.repeatTime({ kind: 'warmup', text: '10 min easy', sec: 600, rest: 0 }).total, 600);
  assert.equal(C.repeatTime({ kind: 'project', text: 'V5-6 problems', sec: null, rest: 0 }).n, 1);
  assert.equal(C.repeatTime({ kind: 'climb', text: '3-4 min rest between attempts', sec: null, rest: 0 }).n, 1);
  assert.equal(C.repeatTime({ kind: 'strength', text: '4 sets of rows', sec: null, rest: 90 }).total, 60);
  assert.equal(C.repeatTime({ kind: 'work', text: '5 rounds', sec: null, rest: 0 }).n, 1);
});

test('repeatTime: full time units, spaced grade ranges and hyphenated modifiers', () => {
  assert.equal(C.repeatTime({ kind: 'climb', text: '60 seconds between attempts', sec: null, rest: 0 }).n, 1);
  assert.equal(C.repeatTime({ kind: 'climb', text: '2 minutes rest between attempts', sec: null, rest: 0 }).n, 1);
  assert.equal(C.repeatTime({ kind: 'project', text: 'V5 – 6 problems', sec: null, rest: 0 }).n, 1);
  assert.equal(C.repeatTime({ kind: 'project', text: 'V5 - 6 problems', sec: null, rest: 0 }).n, 1);
  assert.equal(C.repeatTime({ kind: 'project', text: 'Projects – 6 problems', sec: null, rest: 0 }).n, 6); // a dash after a word is not a range
  assert.equal(C.repeatTime({ kind: 'project', text: '10-12 high-quality attempts', sec: null, rest: 0 }).n, 11);
});

test('repeatTime: explicit numeric reps win over the text, even reps 1', () => {
  // stepOf/wkOf pass the original reps; a step with reps: 1 labeled "6 hangs" is one repeat
  assert.equal(C.repeatTime({ kind: 'hangboard', text: '6 hangs', reps: 1, sec: null, rest: 120 }).n, 1);
  assert.equal(C.repeatTime({ kind: 'hangboard', text: '6 hangs', reps: null, sec: null, rest: 120 }).n, 6);
});

test('repeatTime: an explicit zero time stays zero; missing time is 60 s', () => {
  assert.deepEqual(C.repeatTime({ kind: 'drills', sport: 'climb', text: 'drills', sec: 0, rest: 0 }), { n: 1, dur: 0, rest: 0, total: 0 });
  assert.equal(C.repeatTime({ kind: 'drills', sport: 'climb', text: 'drills', sec: null, rest: 0 }).total, 60);
  assert.equal(C.repeatTime({ kind: 'work', text: 'x', sec: -5, rest: 0 }).total, 60); // negative is not a time
});

test('repeatTime: drills read counts from text only in climbing sessions', () => {
  assert.equal(C.repeatTime({ kind: 'drills', sport: 'run', text: 'reps of A-skips', reps: null, sec: null, rest: 0 }).n, 1);
  assert.equal(C.repeatTime({ kind: 'drills', sport: 'run', text: '6 reps of A-skips', sec: null, rest: 0 }).n, 1);
  assert.equal(C.repeatTime({ kind: 'drills', sport: 'climb', text: '6 reps of footwork', sec: null, rest: 0 }).n, 6);
  assert.equal(C.repeatTime({ kind: 'hangboard', sport: 'strength', text: '6 hangs', sec: null, rest: 0 }).n, 6); // climbing kinds keep inferring
});

test('perGram and scaleItem round-trip a food, and scale to other weights', () => {
  const rice = { name: 'Rice', grams: 180, kcal: 234, protein_g: 4.3, carbs_g: 51, fat_g: 0.5 };
  const per = C.perGram(rice);
  near(per.kcal, 1.3); near(per.protein_g, 4.3 / 180);
  assert.deepEqual(C.scaleItem(per, 180), { grams: 180, kcal: 234, protein_g: 4.3, carbs_g: 51, fat_g: 0.5 });
  assert.deepEqual(C.scaleItem(per, 60), { grams: 60, kcal: 78, protein_g: 1.4, carbs_g: 17, fat_g: 0.2 });
  assert.deepEqual(C.scaleItem(per, 0), { grams: 0, kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0 });
});

test('a manual food keeps its exact grams and kcal (1.5 g / 14 kcal stays 1.5 g / 14 kcal)', () => {
  const it = { grams: 1.5, kcal: 14, protein_g: 0.3, carbs_g: 0, fat_g: 1.5 };
  assert.deepEqual(C.scaleItem(C.perGram(it), 1.5), it);
  assert.deepEqual(C.mealOutOfBounds(it), []);
  assert.deepEqual(C.mealOutOfBounds(C.scaleItem(C.perGram({ grams: 100, kcal: 900, protein_g: 0, carbs_g: 0, fat_g: 100 }), 400)), ['kcal', 'fat_g']);
});

test('perGram keeps a missing macro missing, and needs grams above 0', () => {
  const per = C.perGram({ grams: 100, kcal: 200, protein_g: 10 });
  assert.equal(per.carbs_g, null);
  assert.deepEqual(C.scaleItem(per, 50), { grams: 50, kcal: 100, protein_g: 5, carbs_g: null, fat_g: null });
  assert.deepEqual(C.perGram({ grams: 0, kcal: 200 }), { kcal: null, protein_g: null, carbs_g: null, fat_g: null });
  assert.deepEqual(C.perGram(null), { kcal: null, protein_g: null, carbs_g: null, fat_g: null });
});

test('mealTotals sums what is there: kcal whole, macros to one decimal', () => {
  assert.deepEqual(C.mealTotals([
    { kcal: 234, protein_g: 4.3, carbs_g: 51, fat_g: 0.5 },
    { kcal: 247.6, protein_g: 46.6, fat_g: 5.4 },
    { kcal: null },
  ]), { kcal: 482, protein_g: 50.9, carbs_g: 51, fat_g: 5.9 });
  assert.deepEqual(C.mealTotals([{ kcal: 100 }]), { kcal: 100, protein_g: null, carbs_g: null, fat_g: null });
  assert.deepEqual(C.mealTotals([]), { kcal: null, protein_g: null, carbs_g: null, fat_g: null });
  assert.deepEqual(C.mealTotals(undefined), { kcal: null, protein_g: null, carbs_g: null, fat_g: null });
});

// Garmin status polling (review 2, items 7 and 8; immediate sync).
const T0 = Date.parse('2026-12-12T10:00:00Z'), MIN = 60000;
test('gsLeft: how long a pending request may still be waited for', () => {
  assert.equal(C.gsLeft(null, null, T0), 0);
  assert.equal(C.gsLeft('2026-12-12T09:58:00Z', '2026-12-12T09:59:00Z', T0), 0); // synced after the request
  assert.equal(C.gsLeft('2026-12-12T09:58:00Z', null, T0), 10 * MIN);
  assert.equal(C.gsLeft('2026-12-12T09:58:00Z', '2026-12-12T09:00:00Z', T0), 10 * MIN);
  assert.equal(C.gsLeft('2026-12-12T09:40:00Z', null, T0), 0); // older than 12 min: given up
  assert.equal(C.gsLeft('nonsense', null, T0), 0);
});

test('gsAfterSync: an accepted request waits the full time; a throttled one still pending is joined', () => {
  assert.equal(C.gsAfterSync({ ok: true, requested: true, requested_at: '2026-12-12T10:00:00Z', last_sync_at: null }, T0), 12 * MIN);
  // Another tab made the request a moment ago: this tab was throttled, but the request is still pending.
  const other = { ok: true, requested: false, reason: 'throttled', requested_at: '2026-12-12T09:59:30Z', last_sync_at: '2026-12-12T09:00:00Z' };
  assert.equal(C.gsAfterSync(other, T0), 11.5 * MIN);
  assert.equal(C.gsAfterSync({ ...other, last_sync_at: null }, T0), 11.5 * MIN);
  // Throttled, and the request was already served: nothing to wait for.
  assert.equal(C.gsAfterSync({ ...other, last_sync_at: '2026-12-12T09:59:50Z' }, T0), 0);
  assert.equal(C.gsAfterSync({ ok: false }, T0), 0);
  assert.equal(C.gsAfterSync(null, T0), 0);
});

test('gsDelay: every 10 s for the first 3 min, then every 30 s', () => {
  assert.equal(C.gsDelay(0), 10000);
  assert.equal(C.gsDelay(3 * MIN - 1), 10000);
  assert.equal(C.gsDelay(3 * MIN), 30000);
  assert.equal(C.gsDelay(11 * MIN), 30000);
});

test('raceTimeout: the value when in time, a rejection at the deadline', async () => {
  assert.equal(await C.raceTimeout(Promise.resolve(7), 1000), 7);
  const t = Date.now();
  await assert.rejects(C.raceTimeout(new Promise(() => {}), 30), /timeout/);
  assert.ok(Date.now() - t < 1000);
  await assert.rejects(C.raceTimeout(Promise.reject(new Error('x')), 1000), /x/);
  await assert.rejects(C.raceTimeout(new Promise(() => {}), 0), /timeout/); // the deadline has passed already
});
