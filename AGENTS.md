# Coach: notes for AI editors (Cursor, Claude, Grok)

A personal training dashboard built around the athlete's goals: mass gain and nutrition, bouldering, hangboard, calisthenics and easy running. The front end is a static site with no build step. The data lives in Supabase (Postgres + one Edge Function).

## Files
- `docs/index.html`: all the CSS and the page shell. The sport colours are CSS variables: `--run`, `--climb`, `--strength` (shown as Calisthenics), `--mobility`.
- `docs/calc.js`: pure calculations (`movingAvg`, `rateKgPerWeek`, `targetBand`, `weekNutrition`, `weekPlanVsDone`, `zone2Min`, `weekRun`, `climbLoad`, `calisthenicsStatus`, `daysBetween`, and `perGram`, `scaleItem`, `mealTotals`, `MEAL_BOUNDS`, `mealOutOfBounds` for meal photos; `MEAL_BOUNDS` must equal `B` in `meal.js`, a test checks it). It loads as a `<script>` (`window.Calc`) and in node tests (`createRequire`). Put new maths here, with a test.
- `docs/app.js`: the whole app in plain JavaScript.
  - Rendering: one screen function per tab, `scrToday`, `scrWeek`, `scrTrends` (Progress), `scrFood` (Nutrition), `scrPlan`, `scrTests`, `scrLog`.
  - Today, in order: mass card, today's food, recovery (with the no-sleep warning and the finger-pain alert), today's training, the week glance.
  - Progress, in order: weight, weekly nutrition, bouldering, hangboard, calisthenics, running, consistency, volume, the recovery fold, then race cards.
  - Detail sheets: `dd*` functions (`ddGoals` opens from the header name).
  - Meal from a photo: its own `// ---------- meal from a photo ----------` section (`MP`, `mealPhotoBtn`, `mp*`, with its own listeners). Its sheet `#mp` is separate from the detail sheets, so `render()` never wipes edits in progress. Its file input `#mpFile` is in the page shell (`index.html`), outside `#app`, so a refresh cannot lose the photo.
  - The sports list: `SPORTS`, `SPORT_WORD`, `SPORT_ICON`, `SPORT_ALIAS` near the top.
  - Climbing: grade tables `FR`, `YDS`, `FONT`, plus `climbsBlock`, `projectsBlock`, `hangBlock` and `STRENGTH_IDEAS`.
  - Race prediction: `RACE_MODEL`, `predictAt`, `predCard`. All race UI is guarded by `hasRace()` (only when `plan.race` is set).
  - Data: supabase-js (loaded from a pinned CDN URL, only when configured) handles sign-in (the login form) and password recovery ("Forgot password?" emails a link back to the site; `recovering` and the `recovery` screen handle it, and `checkUpdate` and `apiLoad` stay out of its way); `apiLoad` reads the session and the data through row level security.
- `docs/sample.js`: made-up sample data, shown when signed out or not configured.
- `docs/config.js`: `SUPABASE_URL`, `SUPABASE_ANON_KEY` (both public) and `APP_LOCATION` (for weather).
- `supabase/config.toml`: project config. `coach-api`, `meal-photo` and `garmin-sync` have `verify_jwt = false` because they check the caller themselves.
- `supabase/migrations/`: the schema, RLS policies and the `coach_write` / `coach_read` / `coach_delete` / `coach_daily_swap` functions.
- `supabase/functions/coach-api/`: the Edge Function (Deno). Actions: `ping`, `read`, `write`, `delete`. `validate.js` is pure ESM (`validate`, `validateDelete`, key checks) so node can test it; `index.ts` is the HTTP part.
- `supabase/functions/meal-photo/`: the meal-photo Edge Function (Deno), called by the signed-in app. Actions: `analyze` (a JPEG to foods, via Gemini) and `save` (adds the meal to that day's `daily[].nutrition` through `coach_daily_swap`). `meal.js` is pure ESM so node can test it; `index.ts` is the HTTP part. The Gemini key goes in a request header only, never in a URL or the front end.
- `tests/`: `node --test` tests for `validate.js`, `meal.js`, `docs/calc.js` and `throttle.js`; Python `unittest` tests for `garmin_merge.py`.
- `supabase/functions/garmin-sync/`: the Edge Function behind "sync with Garmin on open". It never calls GitHub. Actions: `sync` (the signed-in Coach user's JWT; records a sync request, at most once per 15 min) and, with the Bearer write key (the workflow), `pending` (is there a request newer than the last finished run?), `done` (how a run ended), `tokens_get` / `tokens_put` (the Garmin token JSON). `throttle.js` is pure ESM (`isCoachUser`, `nextAllowed`, `decide`, `reply`); `index.ts` is the HTTP part. The `garmin_sync` table (the browser may read only `requested_at`, `last_sync_at`, `last_result`), the `garmin_tokens` table (RLS on, no policy: never readable by the browser) and the `garmin_sync_claim` / `_start` / `_done` and `garmin_tokens_get` / `_put` functions are in `20261212130000_garmin_sync.sql`.
- `scripts/garmin_merge.py`: pure, stdlib-only mapping of raw Garmin data to daily and session items, and the merge that keeps every coach field. Garmin values only fill missing fields, never replace stored ones. `scripts/garmin_sync.py`: the thin runner (`pending` and `done` are stdlib only; the sync loads the tokens with `tokens_get`, uses garminconnect, does coach-api `read`, a fresh `read` right before one `merge` write, and saves rotated tokens with `tokens_put` in a `finally`). Residual race: a coach write landing between that last `read` and the write is lost (one round trip; coach-api has no compare-and-set).
- `docs/app.js` Garmin status: `garminKick` (after the first load and on focus, at most once a minute; joins a pending request instead of making a new one), `garminPoll` (every 20 s, for up to 12 min, until `last_sync_at` moves) and `GS`; shown next to the refresh button on Today.
- `.github/workflows/backup.yml`: weekly encrypted database backup.
- `.github/workflows/garmin-sync.yml`: the Garmin sync run, every 10 min (`*/10`) and on `workflow_dispatch`. With no pending request it stops after one stdlib call, installing nothing; a manual run always syncs. It always reports the outcome (`done`) in an `if: always()` step.
- `BOT_API.md`: the data format and endpoint the coach uses. **This is the data contract.** When you add a field to the app, document it here.
- `DATA_EXAMPLE.json`: a small example of that data.
- `COACH_START.md`: the start message for the AI coach.

## Rules
- **Keep it simple:** plain JS, no frameworks, no npm, no build. The front end must still work by opening `docs/` on any static host (GitHub Pages). The only browser dependency is supabase-js, pinned to an exact version.
- **Language:** English UI text, short and plain.
- **Mobile first:** check every change at 375 px wide.
- **Never invent data in the app.** A missing value shows `—`, or the item is hidden.
- **Run `./bump.sh` before every push.** It stamps a new version, so phones load the update.
- **Secrets:**
  - The anon key in `config.js` is public by design. It is safe to commit; the data is protected by sign-in and RLS.
  - The service role key, the write keys (`COACH_WRITE_KEY`, `SYNC_WRITE_KEY`), `GEMINI_API_KEY`, `COACH_USER_ID`, the database password and the backup passphrase live only in Supabase function secrets and GitHub Actions secrets. Never commit them, print them, or put them in the front end.
  - Write keys must be long and random (e.g. `openssl rand -hex 16`).
- **RLS rule:** every table in `public` has row level security on, and the browser roles (`anon`, `authenticated`) may only SELECT their own rows. All writes go through `coach_write` (and deletes through `coach_delete`; meal-photo's `coach_daily_swap` calls `coach_write`), callable by `service_role` only. A new table needs RLS, a select policy and explicit grants in its migration.
- **The data shape** the app reads is `{...coach_meta.data, sessions: [item], daily: [item]}`. Keep `item` as the full object, and keep `BOT_API.md` in step with `validate.js` and `coach_write`.
- **Public sign-ups stay off** (Auth settings). The app has no sign-up screen; the one user is created by the operator.

## Test locally
```bash
node --test                          # validation, key-check and throttle tests
python3 -m unittest discover -s tests -p 'test_*.py'   # Garmin merge tests
cd docs && python3 -m http.server 8000
```
Open http://localhost:8000. Signed out (or with `SUPABASE_URL` empty), the app shows sample data.

## Deploying
The operator runs these (they need the Supabase CLI and a logged-in session); AI editors only write the files.
- **Migrations:** `supabase link --project-ref xkppkbvjpaxaoskpqkyy`, then `supabase db push`. Never edit an applied migration; add a new one.
- **Functions:** `supabase functions deploy coach-api`, `supabase functions deploy meal-photo` and `supabase functions deploy garmin-sync`.
- **Function secrets:** `supabase secrets set COACH_WRITE_KEY=... COACH_USER_ID=... GEMINI_API_KEY=...` (`SYNC_WRITE_KEY` is optional; `GEMINI_API_KEY` is for meal-photo). `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` are provided automatically.
- **Function secrets:** `supabase secrets set COACH_WRITE_KEY=... COACH_USER_ID=...` (`SYNC_WRITE_KEY` is optional). `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` are provided automatically. No GitHub token is used anywhere.
- **Actions secrets** (GitHub → Settings → Secrets → Actions): `COACH_WRITE_KEY` only.
- **Garmin tokens, once:** seed them in Postgres with `tokens_put` (the JSON from garminconnect's `client.dumps()`, sent as a string), without echoing them, e.g. `python3 -c 'import json,sys; print(json.dumps({"action":"tokens_put","tokens":sys.stdin.read()}))' < tokens.json | curl -fsS -H "Authorization: Bearer $COACH_WRITE_KEY" -H 'Content-Type: application/json' --data-binary @- https://xkppkbvjpaxaoskpqkyy.supabase.co/functions/v1/garmin-sync`, then delete `tokens.json`. Garmin rotates the refresh token on every refresh; the runner saves the new one each run.
- The schedule runs only once `garmin-sync.yml` is on `main` (GitHub may delay scheduled runs, and pauses them after 60 days without repo activity).

## Publishing
GitHub Pages serves the `docs/` folder of the `main` branch (Settings → Pages → Deploy from a branch → main, /docs). To publish a change: run `./bump.sh`, then commit and push to `main`. The site updates in about a minute.
