import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GAP_MIN, isCoachUser, nextAllowed, decide, reply } from '../supabase/functions/garmin-sync/throttle.js';

const COACH = '11111111-2222-3333-4444-555555555555';
const at = s => new Date(s);

test('only the Coach user may sync', () => {
  assert.equal(isCoachUser(COACH, COACH), true);
  assert.equal(isCoachUser(COACH.toUpperCase(), COACH), true);
  assert.equal(isCoachUser('99999999-2222-3333-4444-555555555555', COACH), false);
  assert.equal(isCoachUser('', COACH), false);
  assert.equal(isCoachUser(undefined, COACH), false);
  assert.equal(isCoachUser(COACH, undefined), false);
  assert.equal(isCoachUser('', ''), false);
});

test('the gap is 15 minutes', () => {
  assert.equal(GAP_MIN, 15);
  assert.equal(nextAllowed('2026-12-12T10:00:00.000Z', 15), '2026-12-12T10:15:00.000Z');
  assert.equal(nextAllowed(null, 15), null);
});

test('the very first call is allowed', () => {
  const now = at('2026-12-12T10:00:00Z');
  assert.deepEqual(decide(now, null, 15), { allowed: true, next_allowed_at: '2026-12-12T10:15:00.000Z', reason: null });
  assert.equal(decide(now, { requested_at: null }, 15).allowed, true);
});

test('a call less than 15 min after the last one is refused', () => {
  const row = { requested_at: '2026-12-12T10:00:00+00:00' };
  const d = decide(at('2026-12-12T10:14:59Z'), row, 15);
  assert.deepEqual(d, { allowed: false, next_allowed_at: '2026-12-12T10:15:00.000Z', reason: 'throttled' });
});

test('a call 15 min or more after the last one is allowed', () => {
  const row = { requested_at: '2026-12-12T10:00:00+00:00' };
  assert.equal(decide(at('2026-12-12T10:15:00Z'), row, 15).allowed, true);
  assert.equal(decide(at('2026-12-12T11:00:00Z'), row, 15).allowed, true);
});

test('a refused claim answers requested:false, throttled, with the next allowed time from the stored request', () => {
  const claim = { claimed: false, requested_at: '2026-12-12T10:00:00.123+00:00', last_sync_at: '2026-12-12T10:02:00+00:00' };
  assert.deepEqual(reply(claim), {
    ok: true, requested: false, requested_at: '2026-12-12T10:00:00.123+00:00', last_sync_at: '2026-12-12T10:02:00+00:00',
    next_allowed_at: '2026-12-12T10:15:00.123Z', reason: 'throttled', dispatched: false,
  });
});

test('a granted claim answers requested:true', () => {
  const claim = { claimed: true, requested_at: '2026-12-12T10:20:00+00:00', last_sync_at: null };
  assert.deepEqual(reply(claim), {
    ok: true, requested: true, requested_at: '2026-12-12T10:20:00+00:00', last_sync_at: null,
    next_allowed_at: '2026-12-12T10:35:00.000Z', reason: null, dispatched: false,
  });
});

test('boundary: next_allowed_at is the stored request + 15 min, whatever the clock says', () => {
  const row = { requested_at: '2026-12-12T10:00:00.000Z' };
  assert.equal(decide(at('2026-12-12T10:14:59.999Z'), row, 15).allowed, false);
  assert.equal(decide(at('2026-12-12T10:14:59.999Z'), row, 15).next_allowed_at, '2026-12-12T10:15:00.000Z');
  assert.equal(decide(at('2026-12-12T10:15:00.000Z'), row, 15).allowed, true);
  // The database refused (its clock is a little behind this server's): the answer still comes from the stored time.
  assert.equal(reply({ claimed: false, ...row }).next_allowed_at, '2026-12-12T10:15:00.000Z');
  // A granted claim: from the stored time, not from now.
  assert.equal(reply({ claimed: true, requested_at: '2026-12-12T10:15:00.500Z' }).next_allowed_at, '2026-12-12T10:30:00.500Z');
});
