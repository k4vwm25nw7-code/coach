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

## Delete (stray rows)

```json
{ "action": "delete", "daily": ["2027-01-04"], "sessions": [{ "date": "2027-01-04", "start": "18:30", "sport": "climb" }] }
```

- Removes `daily` items by `date` and sessions by `date + start + sport`, exactly the keys they were stored with. A missing `start` or `sport` means `""`.
- Allowed top-level keys: `action`, `daily`, `sessions` (and the legacy `key`). Session items may only have `date`, `start` and `sport`.
- At most 100 items per array, and at least one item in total. Dates must be real calendar days.
- Deleting a row that does not exist is not an error; it counts as 0.
- Answer: `{ "ok": true, "mode": "delete", "deleted": { "daily": 1, "sessions": 1 }, "sessions": <total stored>, "daily": <total stored> }`.
- Meta (`plan`, `hangboard`, `tests`…) is not touched. To remove something there, send a `full` write without it.

## Read and ping

- `{ "action": "read" }` (with the Bearer key) → `{ "ok": true, "data": {...all data...}, "updates": [last 10 writes] }`
- `{ "action": "ping" }` → `{ "ok": true, "service": "coach", "time": "..." }`

## Adherence (read past plan vs done)

```json
{ "action": "adherence", "since": "2027-01-01" }
```

- Same Bearer key as `read`. `since` is optional: defaults to **today − 28** (Asia/Jerusalem), and may not be more than **120 days** before today.
- Only **past** calendar days are judged (`date` &lt; today). Today and future sessions are ignored until the day ends.
- Answer: `{ "ok": true, "today": "…", "since": "…", "days": [{ "date", "items": [{ "date", "start", "sport", "title", "status", "planned_min", "actual_min", "ratio" }] }], "weeks": [...], "summary": { "done", "partial", "missed", "extra", "planned_min", "done_min" } }`.
- **Statuses:** `done` (**climb:** any logged climbing activity for that plan, whatever the duration; **other sports:** logged time ≥ **70%** of `planned_min`), `partial` (non-climb: some time but under 70%), `missed` (still `planned` or `skipped`), `extra` (unplanned `done` activity). `skipped` missed rows include `"marked": "skipped"`.
- A still-`planned` row can match an unplanned `done` row the same day and sport (e.g. a Garmin sync row with no plan) and be judged from its `actual.min`. `moved` rows are ignored.

## Plan (replace upcoming planned sessions)

```json
{ "action": "plan", "from": "2027-01-12", "reason": "Short deload after illness", "sessions": [ { "date": "2027-01-12", "start": "18:30", "sport": "climb", "planned_min": 75, "title": "…", "workout": { ... } } ] }
```

- Same Bearer key. **`from`**: first date to change (must be **today or later**, Asia/Jerusalem). **`reason`**: 3–500 characters, logged in `updates` with `mode: "plan"`.
- In one transaction: deletes stored sessions with `date >= from` and `status` exactly `"planned"`, then inserts your list (same keys and columns as `write`). **Done / skipped / moved history, and rows with no `status`, are never removed or replaced.**
- Every item: `date >= from`, `status` `planned` (or omit it), numeric `planned_min`, passes normal session validation. At most **100** items; `sessions: []` clears planned work from `from` onward.
- If any item’s `date + start + sport` matches a **kept** row (anything not deleted), the request fails with `invalid` and nothing is written.
- Answer: `{ "ok": true, "mode": "plan", "from", "reason", "sessions": <items sent>, "removed": <planned rows deleted>, "stored_sessions", "stored_daily" }`.

## Responses

The HTTP status says how it went, and the body always has `ok`.

- **Success (200):** `{ "ok": true, "mode": "full", "updated": "...", "sessions": <total stored>, "daily": <total stored>, "received": { "sessions": n, "daily": n } }`. A delete answers as shown in "Delete".
- **Error:** `{ "ok": false, "error": "<code>", "details": ["reason", ...] }`

| status | error | meaning |
|---|---|---|
| 401 | `unauthorized` | wrong or missing key |
| 400 | `invalid` | schema problem (or a bad delete request); `details` lists up to 40. Nothing was written |
| 400 | `bad_json`, `bad_action`, `bad_mode` | malformed request; `action` must be `read`, `write`, `delete`, `adherence`, `plan` or `ping` |
| 405 | `bad_method` | not a POST |
| 413 | `too_large` | body over 5 MB |
| 500 | `server_error` | unexpected failure; retry once, then tell the athlete |

A failed write or delete changes nothing. Writes and deletes for the same athlete wait for each other, so there is no "busy" error.

## Validation

- **`full` mode** requires `updated` (an ISO datetime) and a `plan` object. In `merge` mode `updated` is optional, but if given it must be a string.
- **Dates** are real calendar days as `YYYY-MM-DD`. A `daily` date may appear only once per request.
- **`sport`:** `run|climb|strength|mobility`.
- **`status`:** `planned|done|skipped|moved`.
- **`readiness_flag`:** `green|yellow|red` or null.
- **Numeric fields** must be numbers or null. This includes `daily[].weight_kg`, `tests[].value`, every value in `weeks[].slot_minutes`, and the hangboard `added_kg`, `hang_sec`, `reps` and `sets`.
- **Ranges:** `actual.rpe` and hangboard `finger_pain` are 0–10; `actual.z2_min` is zero or more. Each may be null.
- **Shapes:** `plan.goals` and `climbing.projects` are arrays (projects are objects); `hangboard`, `climbing` and `calisthenics` are objects; every `tests[]` item has a non-empty `test` name.
- **Dates:** `plan.nutrition.bulk_from`, `hangboard.starts`, `hangboard.sessions[].date` (required), and `calisthenics.paused_until` / `reentry_until` are real `YYYY-MM-DD` days.
- **Never invent values:** unknown means `null`.

## The plan, goals and an optional race: `plan`

```json
"plan": { "name": "Coach", "start_date": "2027-01-03", "horizon_end": "2027-03-27", "race": null,
          "goals": [ { "goal": "Gain 4 kg of lean mass", "priority": 1, "height_cm": 180, "weight_kg": 76 } ],
          "nutrition": { "note": "Small surplus on training days.", "bulk_from": "2027-01-17", "kcal_target": 2900,
                         "protein_target_g": 150, "bulk_rate_kg_per_month": [1, 1.5], "start_weight_kg": 72.0 } }
```

- `goals`: `{goal, priority, height_cm?, weight_kg?}`. The Plan tab lists them by `priority` (1 first); tapping the name in the header shows them too.
- `nutrition`: the plan the Today and Nutrition tabs measure against.
  - `bulk_from`: the day the mass gain starts. The header counts down to it ("23 days to mass gain"), then shows "Mass gain · week N".
  - `kcal_target`, `protein_target_g`: daily targets, used when a day has no `nutrition.targets`.
  - `bulk_rate_kg_per_month`: `[low, high]`. The weight chart's target band is flat before `bulk_from` and rises at this rate after it.
  - `start_weight_kg` (optional) anchors the band. Without it, the band starts at the 7-day average weight on the last day before `bulk_from`.
- `race` is optional; send `null` when there is none. Only when it is set does the app show the race countdown, the predicted time and the longest-run cards.
  - `{ "name": "...", "date": "YYYY-MM-DD", "distance_km": 21.1, "goal_min": 105 }`. Without `distance_km` the prediction assumes 42.195 km.
- When the athlete changes a goal, update `plan` and log it in `coach_log`.

## Goals, body and climbing

All optional. A missing field hides its section, or shows `—`.

- **`daily[].weight_kg`:** the morning weight. Today and Nutrition show it with a 7-day average, the rate in kg/week, and the target band.
- **`sessions[].slot`:** the matching `weeks[].slot_minutes` key, e.g. `climb_a`. The week view groups sessions by slot ("Climb A: 1 / 1"). Sessions without a slot group by sport.
- **`weeks[]`:** `slot_minutes` may use any keys (`climb_a`, `easy_run`, `zone2_run`…), minutes as a number or null. `target_hours` may be null; then the Plan bars use the sum of `slot_minutes`. A week with `recovery_week: true`, or in a phase whose id contains `deload`, gets a "Deload" tag.
- **`sessions[].actual.rpe`** (0–10): session effort. For climbing, RPE × minutes is the weekly climbing load.
- **`sessions[].actual.z2_min`:** minutes in zone 2 on a run. Without it, the app counts laps whose average HR is in `zones.run.hr_zones_bpm.z2`, else the whole run when its average HR is at or under the easy ceiling.
- **`zones.run.easy_hr_range_bpm`:** `[145, 150]`. The upper value is the easy ceiling on the running card; without it, `easy_cap_bpm` is used. The running card shows zone-2 minutes, average HR and the number of runs, never distance or pace.
- **`hangboard`** (meta):
  ```json
  "hangboard": { "edge": "20 mm", "board": "Beastmaker 1000", "protocol": "7 s on, 3 s off, 6 reps, 3 sets",
                 "starts": "2027-01-05", "rule": "Any finger pain: stop and tell the coach.",
                 "sessions": [ { "date": "2027-01-05", "added_kg": 5, "hang_sec": 7, "reps": 6, "sets": 3, "finger_pain": 0, "note": "" } ] }
  ```
  `finger_pain` above 0 is a red flag: the row turns red, and Today shows a red alert while the latest session has pain.
- **`climbing`** (meta): `{ "goal_grade": "V7", "projects": [ { "name", "grade", "status": "project" | "sent", "sessions", "sent_date", "note" } ] }`. Progress shows the projects against the goal grade.
- **`calisthenics`** (meta): `{ "status"?: "paused" | "gradual" | "active", "paused_until", "reentry_until", "exercises": [ { "name", "unit", "log": [ { "date", "value" } ] } ] }`. Without `status`, the chip reads paused before `paused_until`, gradual before `reentry_until`, then active.
- **`tests[]`:** `{ "test": "Max hang 20 mm", "week"?, "date"?, "value"?, "unit"?, "result"?, "sport"?, "done"? }`. The app shows `value unit` (else `result`) and draws a chart once a test has two numeric values. Merge mode matches tests on `test + week`, so repeated tests need a `week`.
- **`plan`, `hangboard`, `climbing` and `calisthenics` are meta:** merge mode does not update them. Change them with a `full` write (read first, then send everything).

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
  "targets": { "kcal_in": 2900, "balance_kcal": 300, "protein_g": 150, "carbs_g": 330, "fat_g": 80 }, // kcal_in = calories to eat that day
  "meals": [ { "name": "Breakfast", "time": "08:30", "items": "Oats, banana, 2 eggs", "kcal": 620, "protein_g": 28, "source": "photo" } ], // source "photo" = estimated from a photo
  "estimated": true,        // food numbers are estimates
  "note": "Deficit of ~420 on a climbing day. Protein a bit low: add a shake after training." // 1-2 short sentences
}
```

- **Important:** `daily` is merged by date and the whole item is replaced. Read first (`action: read`), then send that day's full daily item (sleep, HRV etc.) with `nutrition` added. Otherwise the day's Garmin data is lost.
- Use Garmin's total calories for `kcal_out`. If it isn't synced yet, write `null` and update later.
- Targets: set them to match the training phase and `plan.nutrition`. A day without `targets` uses `plan.nutrition.kcal_target` and `protein_target_g`.
- Never invent values: what you don't know is `null`.

### Meal photos (app)

The athlete can also photograph a meal in the Nutrition tab. The app saves it on today's `daily` item through its own `meal-photo` function (not this endpoint):

```
{ "name": "Lunch", "time": "13:05", "items": "אורז 180 g, עוף 150 g", "kcal": 482, "protein_g": 51, "carbs_g": 51, "fat_g": 6, "source": "photo" }
```

- `carbs_g` and `fat_g` are optional meal fields (any meal may have them). `items` stays one text.
- **Totals:** the meal is added on top of the day. For each of `kcal_in`, `protein_g`, `carbs_g`, `fat_g` the base is the day total if it is a number, else the sum over the meals that have it, else 0. The sums are exact (your numbers are not rounded, so a total may have decimals). Then `estimated` is set to `true`.
- **Balance:** if `kcal_out` is a number, `balance_kcal` (exact, may have decimals) and `status` are recomputed from the exact balance (±150 rule). If not, both are removed and the app computes the balance itself.
- Every other field (`targets`, `note`, `micros`, sleep, HRV…) is kept, and the change shows in `updates` as a merge.
- So a day can change between your read and your write: read first, as above, and keep the photo meals and their totals when you rewrite the day. Your `note` may be out of date after a photo meal until you rewrite it.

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

## Garmin sync

When the athlete opens the app, it records a sync request (at most once per 15 min) and starts the sync job right away (a job that also runs every 10 minutes picks up any request the immediate start missed). The job pulls today and the 2 days before from Garmin and sends one `merge` write.

- **Daily fields it fills:** `rhr_bpm`, `hrv_overnight_ms`, `hrv_status`, `sleep_hours` (2 decimals), `sleep_score`, `body_battery_charged`, and, for finished days only, `nutrition.kcal_out`, `kcal_active` and `kcal_bmr`. Only when the stored value is missing or `null`: it never replaces a value you wrote.
- **Sessions:** for runs, climbing, strength and yoga/mobility it fills `actual.min`, `avg_hr`, `max_hr` (and `km` for runs). A matching done session only gets the `actual` fields it lacks; a matching planned session becomes `done` and keeps its `start`. Otherwise it adds a new done session with `source: "garmin-sync"`.
- **`garmin_id`** (sessions, optional): Garmin's activity id, a positive whole number. The sync sets it on every session it fills or adds, and uses it first to find that activity's session again. Keep it when you rewrite a session; don't copy it to another session. One activity fills at most one session.
- **Matching order:** the session with that `garmin_id`; then a session with the same date, start and sport; then the first done, then the first planned session of that date and sport that has no `garmin_id` yet.
- **`skipped` and `moved` are yours:** a session you marked `skipped` or `moved` is never changed by the sync, and an activity that matches it exactly is not imported.
- It starts from the stored item and only fills values. It never removes a field and never writes `null`; your `note`, `nutrition`, `review`, `workout` and other fields stay.
- So keep reading before writing: a daily or session item you send replaces the stored one, including what the sync added. The sync reads again right before its write, but a write of yours landing in that same second can still be lost.
- **The `garmin-sync` function** (not for the coach; the app and the sync job use it): `sync` (the app's signed-in user; the reply has `dispatched: true` when the job was started at once), and with the write key `pending`, `done`, `tokens_get`, `tokens_put`. The Garmin tokens are stored server-side and are never readable from the browser.

## Limits

- **Body:** up to 5 MB. A full coach_data.json is about 35 KB today.
- **Item:** one session or daily item can be at most 45,000 characters.
- **Delete:** at most 100 items in `daily` and 100 in `sessions` per request.
- **Speed:** a write takes about a second. Writes for the same athlete are serialised, so send one at a time.

## Example

```bash
curl -s https://xkppkbvjpaxaoskpqkyy.supabase.co/functions/v1/coach-api \
  -H "Authorization: Bearer $WRITE_KEY" -H 'Content-Type: application/json' \
  --data-binary '{"action":"write","mode":"full","data":'"$(cat payload.json)"'}'
```
