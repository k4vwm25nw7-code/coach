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
  assert.equal(C.targetBand(nut, pts, day(15)).anchor, 71); // days 8..14 before the bulk; day 0 and day 25 are out
  assert.equal(C.targetBand(nut, [{ date: day(25), v: 80 }], day(30)), null); // nothing before the bulk
  assert.equal(C.targetBand({ bulk_rate_kg_per_month: [1, 1.5], start_weight_kg: 72 }, pts, day(15)), null); // no bulk_from
  assert.equal(C.targetBand({ bulk_from: day(20), start_weight_kg: 72 }, pts, day(15)), null); // no rate
  assert.equal(C.targetBand(null, pts, day(15)), null);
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
