import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validate, validateDelete, validateAdherence, validatePlan, planCollisions, sameKey, keyOk, bearerKey, MAX_DELETE, MAX_PLAN } from '../supabase/functions/coach-api/validate.js';

const example = () => JSON.parse(readFileSync(new URL('../DATA_EXAMPLE.json', import.meta.url), 'utf8'));
const has = (errs, text) => assert.ok(errs.some(e => e.includes(text)), `expected "${text}" in ${JSON.stringify(errs)}`);

test('the example payload passes in full and merge mode', () => {
  assert.deepEqual(validate(example(), 'full'), []);
  assert.deepEqual(validate(example(), 'merge'), []);
});

test('full mode needs updated and plan', () => {
  const d = example(); delete d.updated; delete d.plan;
  const e = validate(d, 'full');
  has(e, 'updated'); has(e, 'plan');
});

test('merge mode does not need plan or updated', () => {
  assert.deepEqual(validate({ sessions: [], daily: [] }, 'merge'), []);
  assert.deepEqual(validate({}, 'merge'), []);
});

test('data must be an object', () => {
  for (const bad of [null, [], 'x', 5]) assert.equal(validate(bad, 'merge').length, 1);
});

test('bad sport, status and flag fail', () => {
  const d = example();
  d.sessions[0].sport = 'swim'; d.sessions[1].status = 'maybe'; d.daily[0].readiness_flag = 'blue';
  const e = validate(d, 'full');
  has(e, 'sessions[0].sport'); has(e, 'sessions[1].status'); has(e, 'daily[0].readiness_flag');
});

test('dates must be real YYYY-MM-DD days', () => {
  const d = example();
  d.sessions[0].date = '03-01-2027'; d.daily[0].date = '2027-02-31'; d.plan.start_date = 'soon';
  const e = validate(d, 'full');
  has(e, 'sessions[0].date'); has(e, 'daily[0].date'); has(e, 'plan.start_date');
});

test('a daily date may appear once', () => {
  const d = example(); d.daily.push({ ...d.daily[0] });
  has(validate(d, 'merge'), 'appears twice');
});

test('numbers must be numbers or null', () => {
  const d = example();
  d.daily[0].sleep_score = '81'; d.sessions[0].planned_min = 'long'; d.weeks[0].week = 'one';
  const e = validate(d, 'merge');
  has(e, 'daily[0].sleep_score'); has(e, 'sessions[0].planned_min'); has(e, 'weeks[0].week');
  d.daily[0].sleep_score = null; d.sessions[0].planned_min = null;
  assert.equal(validate(d, 'merge').some(x => x.includes('sleep_score') || x.includes('planned_min')), false);
});

test('arrays must be arrays, and items must be small', () => {
  has(validate({ sessions: {} }, 'merge'), 'sessions: must be an array');
  has(validate({ daily: [{ date: '2027-01-01', note: 'x'.repeat(46000) }] }, 'merge'), 'larger than');
});

test('the example has the goal fields, and they pass', () => {
  const d = example();
  assert.ok(Array.isArray(d.plan.goals) && d.plan.nutrition && d.hangboard && d.climbing && d.calisthenics);
  assert.ok(d.daily.some(x => typeof x.weight_kg === 'number'));
  assert.equal(d.plan.race, null);
});

test('goal fields fail when they have the wrong type', () => {
  const d = example();
  d.daily[0].weight_kg = '80';
  d.hangboard.sessions[0].finger_pain = 'yes';
  d.hangboard.sessions[1].finger_pain = 11;
  d.hangboard.sessions[0].added_kg = '5';
  d.hangboard.starts = '2027-02-30';
  d.sessions[0].actual.rpe = 12;
  d.sessions[0].actual.z2_min = -5;
  d.weeks[0].slot_minutes.climb_a = 'long';
  d.plan.goals = { goal: 'x' };
  d.plan.nutrition.bulk_from = '2027-02-30';
  d.calisthenics.paused_until = 'soon';
  d.climbing.projects = ['V7 roof'];
  d.tests.push({ week: 3, value: 5 });
  d.tests[0].value = '12';
  const e = validate(d, 'full');
  for (const k of ['daily[0].weight_kg', 'hangboard.sessions[0].finger_pain', 'hangboard.sessions[1].finger_pain', 'hangboard.sessions[0].added_kg',
    'hangboard.starts', 'sessions[0].actual.rpe', 'sessions[0].actual.z2_min', 'weeks[0].slot_minutes', 'plan.goals', 'plan.nutrition.bulk_from',
    'calisthenics.paused_until', 'climbing.projects[0]', `tests[${d.tests.length - 1}].test`, 'tests[0].value']) has(e, k);
});

test('goal fields may be null or missing', () => {
  const d = example();
  d.daily[0].weight_kg = null; d.hangboard.sessions[0].finger_pain = null; d.tests[0].value = null;
  d.weeks[0].slot_minutes.climb_a = null; d.plan.nutrition.bulk_from = null;
  assert.deepEqual(validate(d, 'full'), []);
  delete d.hangboard; delete d.climbing; delete d.calisthenics; delete d.plan.goals; delete d.plan.nutrition;
  assert.deepEqual(validate(d, 'full'), []);
  has(validate({ ...example(), hangboard: [] }, 'full'), 'hangboard: object');
});

test('validateDelete accepts good requests', () => {
  assert.deepEqual(validateDelete({ action: 'delete', daily: ['2027-01-04'] }), []);
  assert.deepEqual(validateDelete({ action: 'delete', sessions: [{ date: '2027-01-04', start: '18:30', sport: 'climb' }] }), []);
  assert.deepEqual(validateDelete({ action: 'delete', key: 'k', daily: [], sessions: [{ date: '2027-01-04' }, { date: '2027-01-05', start: '', sport: '' }] }), []);
  assert.deepEqual(validateDelete({ action: 'delete', daily: Array(MAX_DELETE).fill('2027-01-04') }), []);
});

test('validateDelete rejects bad requests', () => {
  has(validateDelete({ action: 'delete' }), 'Nothing to delete');
  has(validateDelete({ action: 'delete', daily: [], sessions: [] }), 'Nothing to delete');
  has(validateDelete({ action: 'delete', daily: ['2027-01-04'], mode: 'full' }), 'mode: not allowed');
  has(validateDelete({ action: 'delete', daily: ['2027-01-04'], data: {} }), 'data: not allowed');
  has(validateDelete({ action: 'delete', sessions: [{ date: '2027-01-04', title: 'x' }] }), 'sessions[0].title: not allowed');
  has(validateDelete({ action: 'delete', daily: ['2027-02-30'] }), 'daily[0]');
  has(validateDelete({ action: 'delete', daily: ['04-01-2027'] }), 'daily[0]');
  has(validateDelete({ action: 'delete', sessions: [{ date: '2027-02-29' }] }), 'sessions[0].date');
  has(validateDelete({ action: 'delete', daily: Array(MAX_DELETE + 1).fill('2027-01-04') }), `at most ${MAX_DELETE}`);
  has(validateDelete({ action: 'delete', sessions: Array(MAX_DELETE + 1).fill({ date: '2027-01-04' }) }), `at most ${MAX_DELETE}`);
  has(validateDelete({ action: 'delete', sessions: [{ date: '2027-01-04', sport: 'swim' }] }), 'sessions[0].sport');
  has(validateDelete({ action: 'delete', sessions: [{ date: '2027-01-04', start: 1830 }] }), 'sessions[0].start');
  has(validateDelete({ action: 'delete', sessions: ['2027-01-04'] }), 'sessions[0]: not an object');
  has(validateDelete({ action: 'delete', daily: '2027-01-04' }), 'daily: must be an array');
  // explicit null is not the same as leaving a field out
  has(validateDelete({ action: 'delete', daily: null, sessions: [{ date: '2027-01-04' }] }), 'daily: must be an array');
  has(validateDelete({ action: 'delete', daily: ['2027-01-04'], sessions: null }), 'sessions: must be an array');
  has(validateDelete({ action: 'delete', sessions: [{ date: '2027-01-04', start: null }] }), 'sessions[0].start');
  has(validateDelete({ action: 'delete', sessions: [{ date: '2027-01-04', sport: null }] }), 'sessions[0].sport');
  assert.equal(validateDelete(null).length, 1);
  assert.equal(validateDelete([]).length, 1);
});

test('a non-text sport is a 400 error, not a crash while formatting it', () => {
  const bad = { toString: 1 };
  has(validateDelete({ action: 'delete', sessions: [{ date: '2027-01-04', sport: bad }] }), 'sessions[0].sport');
  has(validateDelete({ action: 'delete', sessions: [{ date: '2027-01-04', sport: Object.create(null) }] }), 'sessions[0].sport');
  const d = example(); d.sessions[0].sport = bad;
  has(validate(d), 'sessions[0].sport');
});

test('sameKey is exact and never accepts empty', () => {
  assert.equal(sameKey('abc123', 'abc123'), true);
  assert.equal(sameKey('abc123', 'abc124'), false);
  assert.equal(sameKey('abc', 'abc123'), false);
  assert.equal(sameKey('', ''), false);
  assert.equal(sameKey(undefined, undefined), false);
  assert.equal(sameKey('x', undefined), false);
});

test('keyOk accepts either configured key and ignores unset ones', () => {
  assert.equal(keyOk('one', ['one', 'two']), true);
  assert.equal(keyOk('two', ['one', undefined, 'two']), true);
  assert.equal(keyOk('three', ['one', 'two']), false);
  assert.equal(keyOk('', [undefined, '']), false);
  assert.equal(keyOk('x', []), false);
});

test('bearerKey reads the Authorization header', () => {
  assert.equal(bearerKey('Bearer abc'), 'abc');
  assert.equal(bearerKey('bearer abc'), 'abc');
  assert.equal(bearerKey('Basic abc'), '');
  assert.equal(bearerKey('Bearer'), '');
  assert.equal(bearerKey(null), '');
});

test('validateAdherence checks since', () => {
  const t = '2027-01-10';
  assert.deepEqual(validateAdherence({ action: 'adherence' }, t).errors, []);
  assert.equal(validateAdherence({ action: 'adherence' }, t).since, '2026-12-13');
  has(validateAdherence({ action: 'adherence', since: '2027-02-30' }, t).errors, 'since');
  has(validateAdherence({ action: 'adherence', since: '2024-01-01' }, t).errors, 'at most');
  has(validateAdherence({ action: 'adherence', extra: 1 }, t).errors, 'extra');
  const bad = validateAdherence(null, t);
  assert.ok(Array.isArray(bad.errors) && bad.errors.length);
  assert.equal(bad.since, '2026-12-13');
});

test('validatePlan accepts a good plan request', () => {
  const t = '2027-01-10';
  const body = {
    action: 'plan', from: '2027-01-12', reason: 'Deload week tweak',
    sessions: [{ date: '2027-01-12', start: '18:30', sport: 'climb', planned_min: 90, title: 'Climb' }],
  };
  const v = validatePlan(body, t);
  assert.deepEqual(v.errors, []);
  assert.equal(v.from, '2027-01-12');
});

test('validatePlan rejects bad from, reason and sessions', () => {
  const t = '2027-01-10';
  has(validatePlan({ action: 'plan', from: '2027-01-09', reason: 'ok', sessions: [] }, t).errors, 'from');
  has(validatePlan({ action: 'plan', from: '2027-01-12', reason: 'no', sessions: [] }, t).errors, 'reason');
  has(validatePlan({ action: 'plan', from: '2027-01-12', reason: 'x'.repeat(501), sessions: [] }, t).errors, 'reason');
  has(validatePlan({ action: 'plan', from: '2027-01-12', reason: 'valid reason', sessions: [{ date: '2027-01-11', sport: 'run', planned_min: 40 }] }, t).errors, 'sessions[0].date');
  has(validatePlan({ action: 'plan', from: '2027-01-12', reason: 'valid reason', sessions: [{ date: '2027-01-12', sport: 'run', status: 'done', planned_min: 40 }] }, t).errors, 'status');
  has(validatePlan({ action: 'plan', from: '2027-01-12', reason: 'valid reason', sessions: [{ date: '2027-01-12', sport: 'run', planned_min: '40' }] }, t).errors, 'planned_min');
  has(validatePlan({ action: 'plan', from: '2027-01-12', reason: 'valid reason', sessions: Array(MAX_PLAN + 1).fill({ date: '2027-01-12', sport: 'run', planned_min: 40 }) }, t).errors, 'at most');
  has(validatePlan({ action: 'plan', from: '2027-01-12', reason: 'valid reason' }, t).errors, 'sessions');
  has(validatePlan({ action: 'plan', from: '2027-01-12', reason: 'valid reason', sessions: null }, t).errors, 'sessions');
  has(validatePlan({ action: 'plan', from: '2027-01-12', reason: 'valid reason', sessions: {} }, t).errors, 'sessions');
  assert.deepEqual(validatePlan({ action: 'plan', from: '2027-01-12', reason: 'clear plan', sessions: [] }, t).errors, []);
});

test('planCollisions detects kept sessions', () => {
  const stored = [
    { date: '2027-01-08', start: '07:00', sport: 'run', status: 'done', planned_min: 40 },
    { date: '2027-01-12', start: '18:30', sport: 'climb', status: 'planned', planned_min: 90 },
  ];
  const items = [{ date: '2027-01-08', start: '07:00', sport: 'run', planned_min: 40 }];
  has(planCollisions(stored, '2027-01-12', items), 'collides');
  assert.deepEqual(planCollisions(stored, '2027-01-12', [{ date: '2027-01-12', start: '19:00', sport: 'climb', planned_min: 60 }]), []);
});

test('planCollisions keeps a stored session with no status', () => {
  const stored = [{ date: '2027-01-12', start: '18:30', sport: 'climb', actual: { min: 30 } }];
  const items = [{ date: '2027-01-12', start: '18:30', sport: 'climb', planned_min: 60 }];
  const e = planCollisions(stored, '2027-01-12', items);
  assert.equal(e.length, 1);
  has(e, 'collides');
});

test('sessions[].garmin_id: a positive whole number, or left out / null', () => {
  const s = extra => ({ sessions: [{ date: '2027-01-09', start: '18:41', sport: 'climb', status: 'done', ...extra }] });
  assert.deepEqual(validate(s({ garmin_id: 21234567890 }), 'merge'), []);
  assert.deepEqual(validate(s({ garmin_id: null }), 'merge'), []);
  assert.deepEqual(validate(s({}), 'merge'), []);
  for (const bad of ['123', 0, -5, 1.5, true, {}]) has(validate(s({ garmin_id: bad }), 'merge'), 'sessions[0].garmin_id');
});
