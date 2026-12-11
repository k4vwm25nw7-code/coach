# Coach: data API for the AI coach

The dashboard reads its data from a Supabase database. You read and write it through one HTTPS endpoint (a Supabase Edge Function).

## Endpoint

```
POST https://xkppkbvjpaxaoskpqkyy.supabase.co/functions/v1/coach-api
Authorization: Bearer <WRITE_KEY>
Content-Type: application/json
```

- The athlete gives you the write key directly. Never put it in a URL and never show it back.
- The key goes in the `Authorization: Bearer` header. For older clients the JSON body field `key` also works; prefer the header.
- Only POST is accepted (OPTIONS is answered for CORS). The answer is JSON, with a real HTTP status.

## Write: full update (after each session or each morning)

```json
{ "action": "write", "mode": "full", "data": { ...the whole coach_data.json, same schema... } }
```

- **Meta:** everything except `sessions` and `daily` is replaced. The previous meta is kept in the `meta_history` table (last 30).
- **Sessions:** from the earliest `date` in `data.sessions` onward, your list replaces what is stored. A planned session you drop disappears, and history before that date is kept. An empty `sessions` array leaves sessions untouched.
- **Daily:** merged by `date`. Yours wins for any date you send, and other days are kept.
- A session listed twice in one request (same `date + start + sport`) is stored once: the last one wins.

## Write: merge (corrections and extra history)

```json
{ "action": "write", "mode": "merge", "data": { "sessions": [], "daily": [], "tests": [], "updated": "..." } }
```

- `sessions` are upserted by `date + start + sport`, `daily` by `date`, and `tests` by `test + week`. A test with no `week` counts as having an empty week, so it merges with `week: ""`.
- Nothing is removed. All fields are optional.

## Read and ping

- `{ "action": "read" }` (with the Bearer key) → `{ "ok": true, "data": {...all data...}, "updates": [last 10 writes] }`
- `{ "action": "ping" }` → `{ "ok": true, "service": "coach", "time": "..." }`

## Responses

The HTTP status says how it went, and the body always has `ok`.

- **Success (200):** `{ "ok": true, "mode": "full", "updated": "...", "sessions": <total stored>, "daily": <total stored>, "received": { "sessions": n, "daily": n } }`
- **Error:** `{ "ok": false, "error": "<code>", "details": ["reason", ...] }`

| status | error | meaning |
|---|---|---|
| 401 | `unauthorized` | wrong or missing key |
| 400 | `invalid` | schema problem; `details` lists up to 40. Nothing was written |
| 400 | `bad_json`, `bad_action`, `bad_mode` | malformed request |
| 405 | `bad_method` | not a POST |
| 413 | `too_large` | body over 5 MB |
| 500 | `server_error` | unexpected failure; retry once, then tell the athlete |

A failed write changes nothing. Writes for the same athlete wait for each other, so there is no "busy" error.

## Validation

- **`full` mode** requires `updated` (an ISO datetime) and a `plan` object. In `merge` mode `updated` is optional, but if given it must be a string.
- **Dates** are real calendar days as `YYYY-MM-DD`. A `daily` date may appear only once per request.
- **`sport`:** `run|climb|strength|mobility`.
- **`status`:** `planned|done|skipped|moved`.
- **`readiness_flag`:** `green|yellow|red` or null.
- **Numeric fields** must be numbers or null.
- **Never invent values:** unknown means `null`.

## The plan and the race: `plan`

```json
"plan": { "name": "Coach", "start_date": "2027-01-03", "horizon_end": "2027-06-26",
          "race": { "name": "Tel Aviv Marathon", "date": "2027-02-26", "distance_km": 42.195, "goal_min": 225 } }
```

- `race` is optional. With a `date`, the header counts down the days.
- `distance_km` sets the race the prediction is for. Without it, the app assumes a marathon (42.195). Use 21.1 for a half.
- `goal_min` is the goal time in minutes, e.g. 225 = 3:45. The Progress tab compares the prediction with it.
- The athlete may change the goal later. Update `race` and log it in `coach_log`.

## Planned workouts: the `workout` field (required for planned sessions)

For every **planned** session, add a `workout` object next to `description`, and keep `description` too. The app draws it as an intensity graph plus one block per step, with coloured chips for each target. Give every step the targets that apply to it.

```json
"workout": {
  "goal": "Power on limit boulders, then antagonist strength",
  "targets": { "rpe": "8" },
  "steps": [
    { "kind": "warmup",   "min": 15, "grade": "V0-V2", "text": "Easy problems, 4 grades below max" },
    { "kind": "project",  "min": 45, "grade": "V4-V5", "text": "Limit problems, full rest between tries", "rest": "3 min" },
    { "kind": "strength", "text": "Push-ups", "sets": 3, "reps_each": "10" },
    { "kind": "strength", "text": "Reverse wrist curls (band)", "sets": 2, "reps_each": "15" },
    { "kind": "cooldown", "min": 5, "text": "Easy traverse, forearm stretch" }
  ],
  "conditions": ["Skip the project block if fingers are sore"],
  "notes": ["Strength block right after climbing, 15-20 min"],
  "garmin": "W3 Bouldering"
}
```

### Step fields

- **kind:** one of
  - `warmup`, `work`, `recovery`, `steady`, `drills`, `cooldown`: general steps;
  - `climb`, `project`, `hangboard`: climbing;
  - `strength`, `set`: strength;
  - `mobility`.
- **Amount:** one of `min`, `sec` or `km`, plus `reps` when the step repeats.
- **zone:** `"Z1"` to `"Z5"`. When you give only the zone, the app fills in HR and pace from `zones.run`.
- **Targets**, each optional, only what applies:
  - `hr_bpm`: `[low, high]`, or a number meaning "at most".
  - `pace`: `"4:30-4:35 /km"`.
  - `rpe`: `"7"` or `"6-7"`.
  - `cadence_rpm`: `[low, high]`, run steps per minute.
  - `grade`: `"V4-V5"`, `"6b-6c"`.
  - `sets` (number) and `reps_each` (text, e.g. `"8-10"` or `"20 s"`).
  - `load_kg`: number or text.
  - `target`: free text, for anything else.
- **Rest:** `rest_sec` (seconds between reps, used for the graph) plus `rest` (text). Give both whenever there are reps.
- **text:** what to do. **note:** an extra cue. **label:** a custom heading.

### By sport

- **Run:**
  - Give `zone` + `hr_bpm` + `pace` on every step, plus `cadence_rpm` when relevant.
  - Make the warm-up and cool-down their own steps.
  - Long runs: put the distance in `targets.distance_km`.
- **Climb:**
  - Give `grade` and time per block (`climb` for volume, `project` for limit tries, `hangboard` with `sec`, `reps`, `rest_sec` and `load_kg`).
  - **Strength recommendations belong in the climbing session:** add `strength` steps after the climbing. Mostly antagonists and injury prevention: push, wrist extensors, rotator cuff, core, legs.
  - If a climbing session has no `strength` or `hangboard` step, the app shows a default list of strength ideas instead.
- **Strength:** one `strength` (or `set`) step per exercise or superset, with `text`, `sets`, `reps_each`, `load_kg` and `rest`.
- **Mobility:** `mobility` steps with `min` and `text`.

### Zones the app uses (in `zones`)

```json
"zones": {
  "run": { "lthr_bpm": 172, "hr_max_bpm": 192, "easy_cap_bpm": 150,
           "hr_zones_bpm": { "z1": [100,125], "z2": [126,150], "z3": [151,163], "z4": [164,176], "z5": [177,192] },
           "pace_zones": { "z2": "5:40-6:20 /km", "z4": "4:45-5:00 /km" } }
}
```

- These HR zones are used for every sport: run, climb and strength.
- Fill them from the LTHR test, or label them as an estimate until then.
- Never invent values: leave out any field you don't know.

## Done sessions: per-lap results in `actual.laps`

When a session is done, keep its `workout` object and add `actual.laps`: one entry per Garmin lap or rep, in order, including rest laps. The app shows them in the session's detail screen. Each lap gets an HR-zone bar graph, HR/pace chips with ✓ when on target, and a summary per repeated set ("5 of 6 on target").

```json
"actual": { "min": 45, "km": 7.55, "avg_hr": 169, "load": 292,
  "laps": [
    { "step": 1, "sec": 900, "km": 2.4, "avg_hr": 131, "max_hr": 140, "cadence": 164 },
    { "step": 2, "label": "Rep 1", "sec": 180, "km": 0.67, "avg_hr": 161, "max_hr": 166, "cadence": 176 },
    { "kind": "rest", "sec": 90, "km": 0.2, "avg_hr": 140 },
    { "step": 2, "label": "Rep 2", "sec": 180, "km": 0.67, "avg_hr": 165, "max_hr": 170 }
  ] }
```

- `step`: the 1-based index into `workout.steps` that this lap belongs to. The app compares the lap with that step's targets.
- `kind: "rest"` marks rest or recovery laps.
- Fields, all optional:
  - `sec`, plus `km`.
  - `avg_hr`, `max_hr`.
  - `cadence`: steps per minute.
  - `pace_s_per_km`: only if Garmin's value differs from time ÷ distance (e.g. treadmill).
  - `reps`: for strength sets.
  - `label`, `note`.
- Strength: one lap per set with `avg_hr`, `max_hr`, `sec`, and `reps` if known.
- Send laps exactly as Garmin recorded them. Never estimate missing laps.

## Done climbing sessions: `actual.climbs`

Garmin records each climb in an indoor climbing or bouldering activity: its grade, whether it was sent, its time and HR. Copy them into `actual.climbs`, in order:

```json
"actual": { "min": 75, "avg_hr": 128, "max_hr": 172, "load": 61,
  "climbs": [
    { "grade": "V3", "type": "boulder", "result": "flash", "sec": 45, "avg_hr": 138, "max_hr": 152, "attempts": 1 },
    { "grade": "V5", "type": "boulder", "result": "attempt", "sec": 70, "max_hr": 168, "attempts": 4, "falls": 4, "note": "Crux at the heel hook" },
    { "grade": "6b+", "type": "rope", "result": "send", "sec": 310, "max_hr": 164 }
  ] }
```

- **type:** `boulder` or `rope`.
- **result:** `send`, `flash`, `onsight` or `attempt`.
- **grade:** for boulders V (`V4`) or Font (`6B+`); for routes French (`6c+`) or YDS (`5.11a`). Write it exactly as Garmin shows it.
- **What the app shows:** a list of climbs, sends out of total, and the top boulder and route sent. On the Progress tab, the hardest grade sent each week.
- **If Garmin has no climb list:** leave `climbs` out and fill only `min`, `avg_hr` and `load`.

## Done sessions: the coach's review in `review`

Every done session (and every missed one) gets a short review from the coach. The app shows it at the top of the workout sheet and as a one-line summary on the card. Keep it short and friendly: the reader opens it on a phone right after training.

```
"review": {
  "verdict": "on_target",        // on_target | harder | easier | partial | missed
  "score": 8,                     // 0-10, how well the session matched its purpose
  "headline": "Steady and controlled", // max ~8 words
  "summary": "Pace held on every rep and HR stayed in Z4. Last rep faded slightly.", // 2-3 short sentences
  "went_well": ["Even pacing across reps"],     // max 2 items, a few words each
  "next_time": ["Start rep 1 a little easier"]  // max 2 items, a few words each
}
```

- Base it on the laps and targets: say what matched, what didn't, and one thing to do next time.
- No jargon walls, no repeating the numbers the app already shows.
- Write it when the session is synced; update it if new data arrives.

## Nutrition: `daily[].nutrition` (each evening)

the athlete sends you what he ate at the end of the day. Estimate it, compare it with what Garmin says he burned that day, and save it on that day's `daily` item. The app's Nutrition tab shows it.

```
"nutrition": {
  "kcal_in": 2480,          // food eaten (your estimate)
  "kcal_out": 2900,         // total burned that day per Garmin (active + resting)
  "kcal_active": 1150,      // optional
  "kcal_bmr": 1750,         // optional, resting
  "balance_kcal": -420,     // kcal_in - kcal_out; negative = deficit (the app computes it if missing)
  "status": "deficit",      // deficit | balanced | surplus (within ±150 kcal = balanced)
  "protein_g": 135, "carbs_g": 310, "fat_g": 78,
  "targets": { "balance_kcal": -300, "protein_g": 150, "carbs_g": 330, "fat_g": 80 },
  "meals": [ { "name": "Breakfast", "time": "08:30", "items": "Oats, banana, 2 eggs", "kcal": 620, "protein_g": 28 } ],
  "estimated": true,        // food numbers are estimates
  "note": "Deficit of ~420 on a climbing day. Protein a bit low: add a shake after training." // 1-2 short sentences
}
```

- **Important:** `daily` is merged by date and the whole item is replaced. Read first (`action: read`), then send that day's full daily item (sleep, HRV etc.) with `nutrition` added. Otherwise the day's Garmin data is lost.
- Use Garmin's total calories for `kcal_out`. If it isn't synced yet, write `null` and update later.
- Targets: set them to match the training phase. On hard or long days, aim for a smaller deficit or balance.
- Never invent values: what you don't know is `null`.

### Vitamins and minerals: `nutrition.micros` (same daily item)

Estimate these from the meals and add them to the same `nutrition` object. The app shows a 7-day grid (percent of target per day) and a list of what to add this week, with food ideas.

```
"micros": { "iron_mg": 14, "calcium_mg": 950, "magnesium_mg": 380, "potassium_mg": 3600, "zinc_mg": 10,
            "vit_c_mg": 120, "vit_d_mcg": 5, "b12_mcg": 4.2, "folate_mcg": 350, "omega3_g": 0.8,
            "fiber_g": 28, "sodium_mg": 3100 },
"micro_targets": { "iron_mg": 8, "vit_d_mcg": 20 }   // optional: your targets for the athlete; any key left out uses the app's default (US Daily Values)
```

- Leave out a nutrient you can't estimate reasonably (the cell shows as not logged). Never invent values.
- Include supplements the athlete tells you he took (e.g. vitamin D, omega-3).
- Sodium is shown as information only, not as a limit.

## Limits

- **Body:** up to 5 MB. A full coach_data.json is about 35 KB today.
- **Item:** one session or daily item can be at most 45,000 characters.
- **Speed:** a write takes about a second. Writes for the same athlete are serialised, so send one at a time.

## Example

```bash
curl -s https://xkppkbvjpaxaoskpqkyy.supabase.co/functions/v1/coach-api \
  -H "Authorization: Bearer $WRITE_KEY" -H 'Content-Type: application/json' \
  --data-binary '{"action":"write","mode":"full","data":'"$(cat payload.json)"'}'
```
