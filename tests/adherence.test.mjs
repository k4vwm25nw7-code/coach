import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { adherence, jerusalemToday, DONE_RATIO } = require('../docs/adherence.js');

const apiCopy = readFileSync(new URL('../supabase/functions/coach-api/adherence.js', import.meta.url));
const docsCopy = readFileSync(new URL('../docs/adherence.js', import.meta.url));

test('docs/adherence.js and coach-api/adherence.js are byte-identical', () => {
  assert.equal(Buffer.compare(apiCopy, docsCopy), 0);
});

test('jerusalemToday uses Asia/Jerusalem around UTC midnight', () => {
  const lateUtc = new Date('2026-12-13T22:30:00Z');
  const earlyUtc = new Date('2026-12-13T23:30:00Z');
  assert.equal(jerusalemToday(lateUtc), '2026-12-14');
  assert.equal(jerusalemToday(earlyUtc), '2026-12-14');
  const before = new Date('2026-12-13T21:59:00Z');
  assert.equal(jerusalemToday(before), '2026-12-13');
});

const find = (days, date, start, sport) => {
  const d = days.find(x => x.date === date);
  return d && d.items.find(i => i.start === start && i.sport === sport);
};

test('planned climb 120 min with 57.3 actual → done', () => {
  const today = '2027-01-10';
  const sessions = [{
    date: '2027-01-09', start: '18:30', sport: 'climb', status: 'done', planned_min: 120,
    actual: { min: 57.3 },
  }];
  const r = adherence(sessions, today);
  const it = find(r.days, '2027-01-09', '18:30', 'climb');
  assert.equal(it.status, 'done');
  assert.ok(it.ratio > 0 && it.ratio < DONE_RATIO);
});

test('planned climb paired with unplanned done climb → done', () => {
  const today = '2027-01-10';
  const sessions = [
    { date: '2027-01-09', start: '18:30', sport: 'climb', status: 'planned', planned_min: 120 },
    { date: '2027-01-09', start: '19:00', sport: 'climb', status: 'done', actual: { min: 30 } },
  ];
  const it = find(adherence(sessions, today).days, '2027-01-09', '18:30', 'climb');
  assert.equal(it.status, 'done');
  assert.equal(it.actual_min, 30);
});

test('planned climb done with no actual.min → done', () => {
  const today = '2027-01-10';
  const sessions = [{ date: '2027-01-09', start: '18:30', sport: 'climb', status: 'done', planned_min: 120 }];
  const it = find(adherence(sessions, today).days, '2027-01-09', '18:30', 'climb');
  assert.equal(it.status, 'done');
});

test('planned run 25 min with 10 actual → partial', () => {
  const today = '2027-01-10';
  const sessions = [{
    date: '2027-01-09', start: '07:00', sport: 'run', status: 'done', planned_min: 25, actual: { min: 10 },
  }];
  const it = find(adherence(sessions, today).days, '2027-01-09', '07:00', 'run');
  assert.equal(it.status, 'partial');
});

test('past planned calisthenics never done → missed', () => {
  const today = '2027-01-10';
  const sessions = [{ date: '2027-01-08', start: '07:00', sport: 'strength', status: 'planned', planned_min: 45, title: 'Rings' }];
  const it = find(adherence(sessions, today).days, '2027-01-08', '07:00', 'strength');
  assert.equal(it.status, 'missed');
});

test('bouldering extra + planned run same day → run missed, climb extra', () => {
  const today = '2027-01-10';
  const sessions = [
    { date: '2027-01-07', start: '07:00', sport: 'run', status: 'planned', planned_min: 40, title: 'Easy run' },
    { date: '2027-01-07', start: '18:00', sport: 'climb', status: 'done', actual: { min: 75 }, title: 'Boulder' },
  ];
  const r = adherence(sessions, today);
  assert.equal(find(r.days, '2027-01-07', '07:00', 'run').status, 'missed');
  assert.equal(find(r.days, '2027-01-07', '18:00', 'climb').status, 'extra');
});

test('planned run paired with garmin-sync style unplanned done row', () => {
  const today = '2027-01-10';
  const sessions = [
    { date: '2027-01-06', start: '07:00', sport: 'run', status: 'planned', planned_min: 60, title: 'Zone 2' },
    { date: '2027-01-06', start: '07:12', sport: 'run', status: 'done', actual: { min: 41 }, garmin_id: 999 },
  ];
  const it = find(adherence(sessions, today).days, '2027-01-06', '07:00', 'run');
  assert.equal(it.status, 'partial');
  assert.equal(it.actual_min, 41);
});

test('skipped → missed with marked skipped', () => {
  const today = '2027-01-10';
  const sessions = [{ date: '2027-01-05', start: '18:30', sport: 'climb', status: 'skipped', planned_min: 90 }];
  const it = find(adherence(sessions, today).days, '2027-01-05', '18:30', 'climb');
  assert.equal(it.status, 'missed');
  assert.equal(it.marked, 'skipped');
});

test("today's planned session is not judged", () => {
  const today = '2027-01-10';
  const sessions = [{ date: today, start: '18:30', sport: 'climb', status: 'planned', planned_min: 90 }];
  assert.equal(adherence(sessions, today).days.length, 0);
});

test('moved sessions are ignored', () => {
  const today = '2027-01-10';
  const sessions = [{ date: '2027-01-04', start: '18:30', sport: 'climb', status: 'moved', planned_min: 90 }];
  assert.equal(adherence(sessions, today).days.length, 0);
});

test('weekly summary counts and minutes', () => {
  const today = '2027-01-15';
  const sessions = [
    { date: '2027-01-12', start: '07:00', sport: 'run', status: 'done', planned_min: 60, actual: { min: 60 } },
    { date: '2027-01-13', start: '18:30', sport: 'climb', status: 'planned', planned_min: 90 },
  ];
  const r = adherence(sessions, today, { since: '2027-01-10' });
  assert.equal(r.summary.done, 1);
  assert.equal(r.summary.missed, 1);
  assert.ok(r.weeks.length >= 1);
  assert.equal(r.weeks[r.weeks.length - 1].planned_min, 150);
});