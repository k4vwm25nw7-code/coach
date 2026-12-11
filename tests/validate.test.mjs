import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validate, sameKey, keyOk, bearerKey } from '../supabase/functions/coach-api/validate.js';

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
