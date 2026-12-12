import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_IMAGE, ERRORS, isJpegB64, geminiBody, parseGemini, cleanItem, validateSave, buildMeal, mergeMeal, makeLimiter,
} from '../supabase/functions/meal-photo/meal.js';
import { validate } from '../supabase/functions/coach-api/validate.js';
import { B } from '../supabase/functions/meal-photo/meal.js';
import { createRequire } from 'node:module';
const Calc = createRequire(import.meta.url)('../docs/calc.js');

test('the app editor checks the same per-item bounds as the server save', () => {
  assert.deepEqual(Calc.MEAL_BOUNDS, B);
  const ok = { grams: 180, kcal: 234, protein_g: 4.3, carbs_g: 51, fat_g: 0.5 };
  assert.deepEqual(Calc.mealOutOfBounds(ok), []);
  assert.deepEqual(validateSave(save({ items: [{ name: 'Rice', ...ok }] }), '2026-12-12'), []);
  for (const [k, [lo, hi]] of Object.entries(B)) for (const v of [lo - 0.1, hi + 0.1]) {
    assert.deepEqual(Calc.mealOutOfBounds({ ...ok, [k]: v }), [k]);
    has(validateSave(save({ items: [{ name: 'Rice', ...ok, [k]: v }] }), '2026-12-12'), `items[0].${k}`);
  }
});

const b64 = bytes => Buffer.from(bytes).toString('base64');
const JPEG = b64([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5]);
const gem = obj => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: typeof obj === 'string' ? obj : JSON.stringify(obj) }] } }] });
const rice = { name: 'אורז לבן', grams: 180, kcal: 234, protein_g: 4.3, carbs_g: 51, fat_g: 0.5, confidence: 'high' };
const has = (errs, text) => assert.ok(errs.some(e => e.includes(text)), `expected "${text}" in ${JSON.stringify(errs)}`);

test('isJpegB64 checks the alphabet, the size and the JPEG magic bytes', () => {
  assert.equal(isJpegB64(JPEG), true);
  assert.equal(isJpegB64(b64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), false); // PNG
  assert.equal(isJpegB64('data:image/jpeg;base64,' + JPEG), false);
  assert.equal(isJpegB64(JPEG.slice(0, -1)), false); // not a multiple of 4
  assert.equal(isJpegB64('/9j/4A==!!'), false);
  assert.equal(isJpegB64(''), false);
  assert.equal(isJpegB64(null), false);
  const big = Buffer.alloc(MAX_IMAGE + 3); big[0] = 0xff; big[1] = 0xd8; big[2] = 0xff;
  assert.equal(isJpegB64(big.toString('base64')), false);
  const ok = Buffer.alloc(MAX_IMAGE); ok[0] = 0xff; ok[1] = 0xd8; ok[2] = 0xff;
  assert.equal(isJpegB64(ok.toString('base64')), true);
});

test('geminiBody sends the image inline with a JSON schema at temperature 0.2', () => {
  const g = geminiBody(JPEG);
  assert.equal(g.generationConfig.temperature, 0.2);
  assert.equal(g.generationConfig.thinkingConfig.thinkingLevel, 'low'); // faster answers on the free tier
  assert.equal(g.generationConfig.responseMimeType, 'application/json');
  assert.ok(g.generationConfig.responseSchema);
  assert.deepEqual(g.contents[0].parts.find(p => p.inlineData).inlineData, { mimeType: 'image/jpeg', data: JPEG });
  assert.ok(g.systemInstruction.parts[0].text.length > 50);
});

test('parseGemini returns the items and the confidence', () => {
  const r = parseGemini(gem({ confidence: 'medium', items: [rice] }));
  assert.deepEqual(r, { confidence: 'medium', items: [rice] });
});

test('parseGemini drops items out of bounds and rounds the numbers', () => {
  const items = [
    { ...rice, grams: -5 }, { ...rice, grams: 0 }, { ...rice, grams: 2001 }, { ...rice, kcal: 3001 }, { ...rice, kcal: -1 },
    { ...rice, protein_g: 301 }, { ...rice, fat_g: -0.1 }, { ...rice, carbs_g: NaN }, { ...rice, carbs_g: '51' }, { ...rice, name: '  ' },
    { ...rice, name: 7 }, null, 'rice',
    { ...rice, grams: 180.4, kcal: 234.4, protein_g: 4.34, confidence: 'sure' },
    { ...rice, name: 'x'.repeat(61) }, { ...rice, name: ' ' + 'x'.repeat(60) + ' ' },
  ];
  const r = parseGemini(gem({ confidence: 'very', items }));
  assert.equal(r.confidence, 'low'); // unknown confidence is low
  assert.deepEqual(r.items[0], { ...rice, grams: 180, kcal: 234, protein_g: 4.3, confidence: 'low' });
  assert.equal(r.items[1].name, 'x'.repeat(60)); // 60 after trimming is kept; 61 is dropped, not cut
  assert.equal(r.items.length, 2);
});

test('cleanItem drops names PostgreSQL jsonb cannot store (NUL, lone surrogates), keeps real emoji', () => {
  assert.equal(cleanItem({ ...rice, name: 'Rice\u0000' }), null);
  assert.equal(cleanItem({ ...rice, name: 'Rice \uD83C' }), null); // high surrogate alone
  assert.equal(cleanItem({ ...rice, name: '\uDF5A Rice' }), null); // low surrogate alone
  assert.equal(cleanItem({ ...rice, name: 'Rice 🍚' }).name, 'Rice 🍚');
});

test('cleanItem checks kcal against the raw macros, before rounding', () => {
  // Raw: 4*10.04 + 4*10.04 + 9*10.04 = 170.68; |230.7 - 170.68| = 60.02 > max(60, 42.67) -> off.
  // Rounded first (10 g each = 170, kcal 231) it would be 61 off; with kcal 230.6 raw it is 59.92, within.
  const x = { name: 'Mix', grams: 100, protein_g: 10.04, carbs_g: 10.04, fat_g: 10.04, confidence: 'high' };
  assert.deepEqual(cleanItem({ ...x, kcal: 230.6 }), { ...x, kcal: 231, protein_g: 10, carbs_g: 10, fat_g: 10, confidence: 'high' });
  assert.deepEqual(cleanItem({ ...x, kcal: 230.7 }), { ...x, kcal: 171, protein_g: 10, carbs_g: 10, fat_g: 10, confidence: 'low' });
});

test('cleanItem sets kcal from the macros when it is far off, and marks the item low', () => {
  // 4*20 + 4*50 + 9*10 = 370
  const base = { name: 'Pasta', grams: 200, protein_g: 20, carbs_g: 50, fat_g: 10, confidence: 'high' };
  assert.equal(cleanItem({ ...base, kcal: 420 }).kcal, 420); // 50 off: within max(60, 92.5)
  assert.equal(cleanItem({ ...base, kcal: 420 }).confidence, 'high');
  assert.deepEqual(cleanItem({ ...base, kcal: 600 }), { ...base, kcal: 370, confidence: 'low' });
  assert.deepEqual(cleanItem({ ...base, kcal: 200 }), { ...base, kcal: 370, confidence: 'low' });
  // Small foods use the 60 kcal floor: 4*1 + 4*2 + 9*1 = 21
  const small = { name: 'Olive', grams: 10, protein_g: 1, carbs_g: 2, fat_g: 1, confidence: 'medium' };
  assert.equal(cleanItem({ ...small, kcal: 80 }).kcal, 80);
  assert.equal(cleanItem({ ...small, kcal: 82 }).kcal, 21);
  // When the macros give more than the kcal bound, the item is dropped.
  assert.equal(cleanItem({ name: 'Big', grams: 400, kcal: 1000, protein_g: 100, carbs_g: 100, fat_g: 300 }), null); // 3500 kcal
});

test('parseGemini keeps at most 12 items', () => {
  const items = Array.from({ length: 15 }, (_, i) => ({ ...rice, name: 'Item ' + i }));
  const r = parseGemini(gem({ confidence: 'high', items }));
  assert.equal(r.items.length, 12);
  assert.equal(r.items[11].name, 'Item 11');
});

test('parseGemini maps blocked, empty and bad responses to error codes', () => {
  assert.deepEqual(parseGemini({ promptFeedback: { blockReason: 'SAFETY' } }), { error: 'ai_blocked' });
  assert.deepEqual(parseGemini({ candidates: [{ finishReason: 'SAFETY' }] }), { error: 'ai_blocked' });
  assert.deepEqual(parseGemini({ candidates: [] }), { error: 'ai_bad_response' });
  assert.deepEqual(parseGemini({}), { error: 'ai_bad_response' });
  assert.deepEqual(parseGemini(null), { error: 'ai_bad_response' });
  assert.deepEqual(parseGemini(gem('')), { error: 'ai_bad_response' });
  assert.deepEqual(parseGemini(gem('{"items": [')), { error: 'ai_bad_response' });
  assert.deepEqual(parseGemini(gem('[1,2]')), { error: 'ai_bad_response' });
  assert.deepEqual(parseGemini(gem({ confidence: 'high' })), { error: 'ai_bad_response' });
  assert.deepEqual(parseGemini(gem({ confidence: 'high', items: [] })), { error: 'not_food' });
  assert.deepEqual(parseGemini(gem({ confidence: 'high', items: [{ ...rice, grams: -1 }] })), { error: 'not_food' });
});

const save = (o = {}) => ({ action: 'save', date: '2026-12-12', name: 'Lunch', time: '13:05', items: [{ name: 'Rice', grams: 180, kcal: 234, protein_g: 4.3, carbs_g: 51, fat_g: 0.5 }], ...o });

test('validateSave accepts a good request and checks the bounds', () => {
  assert.deepEqual(validateSave(save(), '2026-12-12'), []);
  assert.deepEqual(validateSave(save({ name: undefined, time: undefined }), '2026-12-12'), []);
  has(validateSave(save({ items: [] }), '2026-12-12'), 'items');
  has(validateSave(save({ items: Array(13).fill(save().items[0]) }), '2026-12-12'), 'items');
  has(validateSave(save({ items: [{ ...save().items[0], grams: 0 }] }), '2026-12-12'), 'items[0].grams');
  has(validateSave(save({ items: [{ ...save().items[0], kcal: 3001 }] }), '2026-12-12'), 'items[0].kcal');
  has(validateSave(save({ items: [{ ...save().items[0], fat_g: -1 }] }), '2026-12-12'), 'items[0].fat_g');
  has(validateSave(save({ items: [{ ...save().items[0], name: '' }] }), '2026-12-12'), 'items[0].name');
  has(validateSave(save({ items: [{ ...save().items[0], name: 'x'.repeat(61) }] }), '2026-12-12'), 'items[0].name');
  has(validateSave(save({ items: ['rice'] }), '2026-12-12'), 'items[0]');
  has(validateSave(save({ name: 'x'.repeat(41) }), '2026-12-12'), 'name');
  has(validateSave(save({ name: 5 }), '2026-12-12'), 'name');
  has(validateSave(null, '2026-12-12'), 'object');
});

test('validateSave rejects meal and item names with NUL or a lone surrogate', () => {
  has(validateSave(save({ name: 'Lunch\u0000' }), '2026-12-12'), 'name');
  has(validateSave(save({ name: 'Lunch \uD83C' }), '2026-12-12'), 'name');
  has(validateSave(save({ items: [{ ...save().items[0], name: 'Rice\u0000' }] }), '2026-12-12'), 'items[0].name');
  has(validateSave(save({ items: [{ ...save().items[0], name: '\uDF5A' }] }), '2026-12-12'), 'items[0].name');
  assert.deepEqual(validateSave(save({ name: 'Lunch 🍚', items: [{ ...save().items[0], name: 'Rice 🍚' }] }), '2026-12-12'), []);
});

test('validateSave allows dates from today-2 to today+1 (UTC) and HH:MM times only', () => {
  for (const d of ['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']) assert.deepEqual(validateSave(save({ date: d }), '2026-12-12'), [], d);
  has(validateSave(save({ date: '2026-12-09' }), '2026-12-12'), 'date');
  has(validateSave(save({ date: '2026-12-14' }), '2026-12-12'), 'date');
  has(validateSave(save({ date: '2026-02-31' }), '2026-02-28'), 'date');
  has(validateSave(save({ date: undefined }), '2026-12-12'), 'date');
  assert.deepEqual(validateSave(save({ date: '2027-01-01' }), '2026-12-31'), []); // across the year
  for (const t of ['24:00', '13:60', '1:05', '13:05:00', 1305]) has(validateSave(save({ time: t }), '2026-12-12'), 'time');
  assert.deepEqual(validateSave(save({ time: '00:00' }), '2026-12-12'), []);
  assert.deepEqual(validateSave(save({ time: '23:59' }), '2026-12-12'), []);
});

test('buildMeal makes the stored meal: items as text, rounded totals, source photo', () => {
  const m = buildMeal(save({ items: [save().items[0], { name: ' Chicken ', grams: 150.4, kcal: 247.6, protein_g: 46.6, carbs_g: 0, fat_g: 5.4 }] }));
  assert.deepEqual(m, { name: 'Lunch', time: '13:05', items: 'Rice 180 g, Chicken 150.4 g', kcal: 482, protein_g: 50.9, carbs_g: 51, fat_g: 5.9, source: 'photo' });
  assert.deepEqual(Object.keys(m), ['name', 'time', 'items', 'kcal', 'protein_g', 'carbs_g', 'fat_g', 'source']);
  const d = buildMeal(save({ name: '  ', time: undefined }));
  assert.equal(d.name, 'Meal');
  assert.equal('time' in d, false);
});

test('buildMeal keeps the submitted grams exactly in the items text', () => {
  const it = (name, grams) => ({ name, grams, kcal: 10, protein_g: 0, carbs_g: 0, fat_g: 0 });
  assert.equal(buildMeal(save({ items: [it('Salt', 1.5), it('Rice', 180), it('Oil', 2.4)] })).items, 'Salt 1.5 g, Rice 180 g, Oil 2.4 g');
});

const meal = { name: 'Lunch', time: '13:05', items: 'Rice 180 g', kcal: 300, protein_g: 20, carbs_g: 40, fat_g: 10, source: 'photo' };

test('mergeMeal creates the day and its nutrition when missing', () => {
  const it = mergeMeal(null, '2026-12-12', meal);
  assert.deepEqual(it, { date: '2026-12-12', nutrition: { kcal_in: 300, protein_g: 20, carbs_g: 40, fat_g: 10, meals: [meal], estimated: true } });
  const it2 = mergeMeal({ date: '2026-12-12', sleep_score: 80 }, '2026-12-12', meal);
  assert.equal(it2.sleep_score, 80);
  assert.equal(it2.nutrition.kcal_in, 300);
});

test('mergeMeal adds on top of the coach totals and keeps every other field', () => {
  const old = {
    date: '2026-12-12', sleep_score: 81, hrv_overnight_ms: 62, weight_kg: 70.4,
    nutrition: { kcal_in: 1000, protein_g: 60, carbs_g: 120, fat_g: 30, kcal_out: 2500, balance_kcal: -1500, status: 'deficit',
      targets: { kcal_in: 2900 }, note: 'Coach note', micros: { iron_mg: 9 }, meals: [{ name: 'Breakfast', kcal: 1000 }] },
  };
  const before = structuredClone(old);
  const it = mergeMeal(old, '2026-12-12', meal);
  assert.deepEqual(old, before); // the input is not changed
  assert.equal(it.sleep_score, 81); assert.equal(it.hrv_overnight_ms, 62); assert.equal(it.weight_kg, 70.4);
  const n = it.nutrition;
  assert.equal(n.kcal_in, 1300); assert.equal(n.protein_g, 80); assert.equal(n.carbs_g, 160); assert.equal(n.fat_g, 40);
  assert.equal(n.balance_kcal, -1200); assert.equal(n.status, 'deficit');
  assert.deepEqual(n.targets, { kcal_in: 2900 }); assert.equal(n.note, 'Coach note'); assert.deepEqual(n.micros, { iron_mg: 9 });
  assert.deepEqual(n.meals, [{ name: 'Breakfast', kcal: 1000 }, meal]);
  assert.equal(n.estimated, true);
});

test('mergeMeal sums the existing meals when a day total is missing, else starts at 0', () => {
  const old = { date: '2026-12-12', nutrition: { kcal_in: 900, meals: [{ name: 'A', kcal: 400, protein_g: 10.25 }, { name: 'B', kcal: 500, protein_g: 5 }, { name: 'C' }, 'odd'] } };
  const n = mergeMeal(old, '2026-12-12', meal).nutrition;
  assert.equal(n.kcal_in, 1200); // the coach total wins over the meal sum
  assert.equal(n.protein_g, 35.25); // 10.25 + 5 + 20, exact
  assert.equal(n.carbs_g, 40); assert.equal(n.fat_g, 10); // no meal had them
  assert.equal(n.meals.length, 5);
});

test('mergeMeal recomputes balance and status with kcal_out, and removes them without it', () => {
  const day = (n) => ({ date: '2026-12-12', nutrition: n });
  const a = mergeMeal(day({ kcal_in: 2300, kcal_out: 2500 }), '2026-12-12', meal).nutrition;
  assert.equal(a.balance_kcal, 100); assert.equal(a.status, 'balanced');
  const b = mergeMeal(day({ kcal_in: 2400, kcal_out: 2500 }), '2026-12-12', meal).nutrition;
  assert.equal(b.balance_kcal, 200); assert.equal(b.status, 'surplus');
  const c = mergeMeal(day({ kcal_in: 2050, kcal_out: 2500 }), '2026-12-12', meal).nutrition;
  assert.equal(c.balance_kcal, -150); assert.equal(c.status, 'deficit');
  const d = mergeMeal(day({ kcal_in: 2000, kcal_out: null, balance_kcal: -500, status: 'deficit' }), '2026-12-12', meal).nutrition;
  assert.equal('balance_kcal' in d, false); assert.equal('status' in d, false);
});

test('mergeMeal keeps the coach totals exact and takes the status from the exact balance', () => {
  const day = (n) => ({ date: '2026-12-12', nutrition: n });
  // 2349.6 + 300 - 2500 = +149.6: balanced (rounding first would give 150, a surplus).
  const a = mergeMeal(day({ kcal_in: 2349.6, protein_g: 100.04, kcal_out: 2500 }), '2026-12-12', meal).nutrition;
  assert.equal(a.kcal_in, 2649.6);
  assert.equal(a.protein_g, 120.04);
  assert.ok(Math.abs(a.balance_kcal - 149.6) < 1e-9);
  assert.equal(a.status, 'balanced');
  const b = mergeMeal(day({ kcal_in: 2350, kcal_out: 2500 }), '2026-12-12', meal).nutrition;
  assert.equal(b.balance_kcal, 150); assert.equal(b.status, 'surplus');
  const c = mergeMeal(day({ kcal_in: 1850.4, kcal_out: 2300 }), '2026-12-12', meal).nutrition; // -149.6
  assert.equal(c.status, 'balanced');
});

test('mergeMeal output passes validate in merge mode', () => {
  const old = { date: '2026-12-12', sleep_score: 81, readiness_flag: 'green', nutrition: { kcal_in: 1000, kcal_out: 2400 } };
  assert.deepEqual(validate({ daily: [mergeMeal(old, '2026-12-12', meal)] }, 'merge'), []);
  assert.deepEqual(validate({ daily: [mergeMeal(null, '2026-12-12', meal)] }, 'merge'), []);
  assert.deepEqual(validate({ daily: [mergeMeal({ date: '2026-12-12', nutrition: 'bad' }, '2026-12-12', meal)] }, 'merge'), []);
});

test('the limiter refuses request 11 in a minute and request 101 in a day', () => {
  let t = 0;
  const lim = makeLimiter({ perMin: 10, perDay: 100, now: () => t });
  for (let i = 0; i < 10; i++) assert.deepEqual(lim.hit(), { ok: true });
  t = 30_000;
  assert.deepEqual(lim.hit(), { ok: false, retry_after_s: 30 });
  t = 60_000;
  assert.deepEqual(lim.hit(), { ok: true }); // the first ten are a minute old
  for (let i = 1; i < 90; i++) { t = 60_000 + i * 60_000; assert.equal(lim.hit().ok, true, `request at ${t}`); }
  // 10 + 1 + 89 = 100 requests so far, all within a day
  t += 60_000;
  const r = lim.hit();
  assert.equal(r.ok, false);
  assert.equal(r.retry_after_s, 86_400 - t / 1000); // until the first ones are a day old
  t = 86_400_000;
  assert.equal(lim.hit().ok, true);
});

test('a limiter without a daily cap only counts the minute', () => {
  let t = 0;
  const lim = makeLimiter({ perMin: 30, now: () => t });
  for (let i = 0; i < 30; i++) assert.equal(lim.hit().ok, true);
  assert.deepEqual(lim.hit(), { ok: false, retry_after_s: 60 });
  t = 60_000;
  assert.equal(lim.hit().ok, true);
});

test('ERRORS has the documented status for every code', () => {
  const want = {
    bad_method: 405, bad_json: 400, bad_action: 400, too_large: 413, bad_image: 400, invalid: 400, unauthorized: 401, forbidden: 403,
    rate_limited: 429, ai_busy: 503, ai_unavailable: 502, ai_timeout: 504, ai_blocked: 422, ai_bad_response: 502, not_food: 422,
    conflict: 409, not_configured: 500, server_error: 500,
  };
  assert.deepEqual(Object.fromEntries(Object.entries(ERRORS).map(([k, [s]]) => [k, s])), want);
  for (const [, [, msg]] of Object.entries(ERRORS)) assert.ok(typeof msg === 'string' && msg.length > 5);
});
