// Pure helpers for the meal-photo function: image checks, the Gemini request and answer, save validation,
// the merge into a daily item, and a rate limiter. No Deno APIs here, so node can test this file (node --test tests/).

export const MAX_BODY = 2_100_000; // bytes of request body
export const MAX_IMAGE = 1_500_000; // bytes of decoded JPEG
export const MAX_ITEMS = 12;
// Per-item bounds. MEAL_BOUNDS in docs/calc.js must be equal (tests/meal.test.mjs checks it).
export const B = { grams: [1, 2000], kcal: [0, 3000], protein_g: [0, 300], carbs_g: [0, 300], fat_g: [0, 300] };
const NUM_KEYS = Object.keys(B);
const MACROS = ['protein_g', 'carbs_g', 'fat_g'];
const CONF = ['low', 'medium', 'high'];

// Code -> [HTTP status, fixed message]. Messages never contain Gemini output.
export const ERRORS = {
  bad_method: [405, 'Use POST.'],
  bad_json: [400, 'The request is not valid JSON.'],
  bad_action: [400, 'Unknown action.'],
  too_large: [413, 'The photo is too large.'],
  bad_image: [400, "Couldn't read this photo."],
  invalid: [400, 'Some meal values are out of range.'],
  unauthorized: [401, 'Sign in again to add meals.'],
  forbidden: [403, 'This account cannot add meals.'],
  rate_limited: [429, 'Too many photos. Wait a little, then try again.'],
  ai_busy: [503, 'The food reader is busy. Try again in a minute.'],
  ai_unavailable: [502, "Couldn't reach the food reader. Try again."],
  ai_timeout: [504, 'The food reader took too long. Try again.'],
  ai_blocked: [422, "The food reader couldn't use this photo. Try another one."],
  ai_bad_response: [502, 'The food reader gave an unclear answer. Try again.'],
  not_food: [422, 'No food found in this photo.'],
  conflict: [409, 'The day changed while saving. Try again.'],
  not_configured: [500, 'Meal photos are not set up yet.'],
  server_error: [500, 'Something went wrong. Try again.'],
};

const isNum = v => typeof v === 'number' && isFinite(v);
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const r1 = v => Math.round(v * 10) / 10;
const inB = (k, v) => isNum(v) && v >= B[k][0] && v <= B[k][1];
// Text PostgreSQL jsonb cannot store: a NUL character, or a lone UTF-16 surrogate.
export const badText = s => /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);
// A name: text, 1 to max characters after trimming, and storable.
const okName = (s, max) => typeof s === 'string' && !!s.trim() && s.trim().length <= max && !badText(s);

// Plain base64 (no data: prefix) of a JPEG of at most MAX_IMAGE bytes.
export function isJpegB64(s) {
  if (typeof s !== 'string' || s.length < 4 || s.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return false;
  const size = s.length / 4 * 3 - (s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0);
  if (size > MAX_IMAGE) return false;
  const head = atob(s.slice(0, 4));
  return head.charCodeAt(0) === 0xff && head.charCodeAt(1) === 0xd8 && head.charCodeAt(2) === 0xff;
}

export const SYSTEM_PROMPT = `You estimate the nutrition of a meal from one photo, for an athlete's food log.
List each separate food or drink you can see. For each one give:
- name: short, in Hebrew (at most 60 characters);
- grams: your best estimate of the portion in the photo;
- kcal, protein_g, carbs_g, fat_g: for that portion, from typical values for the food;
- confidence: low, medium or high.
Use visible cues (plate size, cutlery, packaging) to judge portions. Count oil and sauces you can see.
Keep kcal consistent with 4 kcal per gram of protein and carbs and 9 per gram of fat.
Set the overall confidence for the whole meal. If the photo shows no food, return an empty items list.`;

const NUM = { type: 'NUMBER' };
export const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    confidence: { type: 'STRING', enum: CONF },
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { name: { type: 'STRING' }, grams: NUM, kcal: NUM, protein_g: NUM, carbs_g: NUM, fat_g: NUM, confidence: { type: 'STRING', enum: CONF } },
        required: ['name', 'grams', 'kcal', 'protein_g', 'carbs_g', 'fat_g', 'confidence'],
      },
    },
  },
  required: ['confidence', 'items'],
};

export function geminiBody(b64) {
  return {
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/jpeg', data: b64 } }, { text: 'List the foods in this meal.' }] }],
    generationConfig: { temperature: 0.2, thinkingConfig: { thinkingLevel: 'low' }, responseMimeType: 'application/json', responseSchema: RESPONSE_SCHEMA },
  };
}

// One item from Gemini, checked: null when out of bounds, or when the name is empty, over 60 characters (dropped, not cut)
// or not storable (see badText). When the raw kcal is off from the raw 4p+4c+9f by more than max(60 kcal, 25%),
// kcal becomes 4p+4c+9f and the item is marked low. Rounding happens only after that check.
export function cleanItem(x) {
  if (!isObj(x) || !okName(x.name, 60) || !NUM_KEYS.every(k => inB(k, x[k]))) return null;
  let kcal = x.kcal, confidence = CONF.includes(x.confidence) ? x.confidence : 'low';
  const est = 4 * x.protein_g + 4 * x.carbs_g + 9 * x.fat_g;
  if (Math.abs(kcal - est) > Math.max(60, 0.25 * est)) { kcal = est; confidence = 'low'; }
  const it = { name: x.name.trim(), grams: Math.round(x.grams), kcal: Math.round(kcal) };
  MACROS.forEach(k => { it[k] = r1(x[k]); });
  it.confidence = confidence;
  return it.grams >= 1 && inB('kcal', it.kcal) ? it : null;
}

// A Gemini generateContent answer -> {items, confidence} or {error: code}.
export function parseGemini(json) {
  if (json?.promptFeedback?.blockReason) return { error: 'ai_blocked' };
  const cand = Array.isArray(json?.candidates) ? json.candidates[0] : null;
  if (cand?.finishReason === 'SAFETY') return { error: 'ai_blocked' };
  const parts = Array.isArray(cand?.content?.parts) ? cand.content.parts : [];
  const text = parts.map(p => typeof p?.text === 'string' ? p.text : '').join('');
  if (!text.trim()) return { error: 'ai_bad_response' };
  let d;
  try { d = JSON.parse(text); } catch { return { error: 'ai_bad_response' }; }
  if (!isObj(d) || !Array.isArray(d.items)) return { error: 'ai_bad_response' };
  const items = d.items.map(cleanItem).filter(Boolean).slice(0, MAX_ITEMS);
  if (!items.length) return { error: 'not_food' };
  return { confidence: CONF.includes(d.confidence) ? d.confidence : 'low', items };
}

const isDate = s => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number), t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};
const days = (a, b) => (Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5;

// A save request. todayUtc: YYYY-MM-DD. Returns a list of problems; empty means it is good.
export function validateSave(b, todayUtc) {
  if (!isObj(b)) return ['Body must be a JSON object.'];
  const E = [];
  if (!isDate(b.date) || days(todayUtc, b.date) < -2 || days(todayUtc, b.date) > 1) E.push('date: YYYY-MM-DD, from 2 days ago to tomorrow.');
  if (b.time != null && (typeof b.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(b.time))) E.push('time: HH:MM.');
  if (b.name != null && (typeof b.name !== 'string' || b.name.trim().length > 40 || badText(b.name))) E.push('name: text, up to 40 characters.');
  if (!Array.isArray(b.items) || !b.items.length || b.items.length > MAX_ITEMS) return E.concat(`items: 1 to ${MAX_ITEMS} foods.`);
  b.items.forEach((x, i) => {
    if (!isObj(x)) return E.push(`items[${i}]: not an object.`);
    if (!okName(x.name, 60)) E.push(`items[${i}].name: 1 to 60 characters.`);
    NUM_KEYS.forEach(k => { if (!inB(k, x[k])) E.push(`items[${i}].${k}: ${B[k][0]} to ${B[k][1]}.`); });
  });
  return E;
}

// The stored meal (BOT_API meal shape): items as one text with the grams exactly as submitted (1.5 g stays 1.5 g),
// totals rounded, source "photo". `save` passed validateSave.
export function buildMeal(save) {
  const items = save.items.map(x => ({ ...x, name: x.name.trim() }));
  const sum = k => items.reduce((a, x) => a + x[k], 0);
  const m = { name: (save.name || '').trim() || 'Meal' };
  if (save.time != null) m.time = save.time;
  m.items = items.map(x => `${x.name} ${x.grams} g`).join(', ');
  m.kcal = Math.round(sum('kcal'));
  MACROS.forEach(k => { m[k] = r1(sum(k)); });
  m.source = 'photo';
  return m;
}

const TOTALS = [['kcal_in', 'kcal'], ['protein_g', 'protein_g'], ['carbs_g', 'carbs_g'], ['fat_g', 'fat_g']];

// The daily item with the meal added. Each day total's base: the existing total, else the sum over existing meals, else 0.
// Sums stay exact: the coach's numbers are not rounded (the app rounds what it shows). balance_kcal and status come from
// the exact balance when kcal_out is a number, and are removed otherwise. Every other field is kept.
export function mergeMeal(oldItem, date, meal) {
  const item = isObj(oldItem) ? structuredClone(oldItem) : {};
  item.date = date;
  const n = isObj(item.nutrition) ? item.nutrition : {};
  const meals = Array.isArray(n.meals) ? n.meals : [];
  for (const [t, k] of TOTALS) {
    const base = isNum(n[t]) ? n[t] : meals.reduce((a, m) => a + (isNum(m?.[k]) ? m[k] : 0), 0);
    n[t] = base + (isNum(meal[k]) ? meal[k] : 0);
  }
  n.meals = [...meals, meal];
  n.estimated = true;
  if (isNum(n.kcal_out)) {
    const bal = n.kcal_in - n.kcal_out;
    n.balance_kcal = bal;
    n.status = bal <= -150 ? 'deficit' : bal >= 150 ? 'surplus' : 'balanced';
  } else { delete n.balance_kcal; delete n.status; }
  item.nutrition = n;
  return item;
}

// Sliding-window limiter. hit() -> {ok: true} or {ok: false, retry_after_s}. Refused requests are not counted.
export function makeLimiter({ perMin, perDay = Infinity, now = Date.now }) {
  const MIN = 60_000, DAY = 86_400_000, keep = isFinite(perDay) ? DAY : MIN;
  let ts = [];
  return {
    hit() {
      const t = now();
      ts = ts.filter(x => t - x < keep);
      const inMin = ts.filter(x => t - x < MIN);
      if (inMin.length >= perMin) return { ok: false, retry_after_s: Math.ceil((inMin[0] + MIN - t) / 1000) };
      if (ts.length >= perDay) return { ok: false, retry_after_s: Math.ceil((ts[0] + DAY - t) / 1000) };
      ts.push(t);
      return { ok: true };
    },
  };
}
