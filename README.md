# Coach

A personal training dashboard built around the athlete's goals: mass gain and nutrition, bouldering, hangboard, calisthenics and easy running. The front end is a static site: plain HTML and JavaScript, no build step. The data lives in a Supabase project, and your AI coach writes to it through one API endpoint.

## Run locally
```bash
cd docs && python3 -m http.server 8000
```
Open http://localhost:8000. Signed out, the app shows sample data. Use **Sign in** with the email and password of your Supabase user to see your own training.

Forgot the password? Use **Forgot password?** on the sign-in form. The emailed link opens the site on a "Set a new password" screen. In Supabase, Auth → URL Configuration must list the site URL (`https://k4vwm25nw7-code.github.io/coach/`) as a redirect URL.

Tests: `node --test` (checks the validation rules, the delete request, the key comparison and the calculations in `docs/calc.js`).

The coach API can also remove stray rows (`action: "delete"`, see `BOT_API.md`). It needs the `coach_delete` migration applied (`supabase db push`) before the function is deployed.

## Setup
Do this once, as the project owner.

1. **Supabase project:** create one, then put its URL and the public anon key in `docs/config.js`. The anon key is public by design.
2. **Auth:** in Authentication → Providers → Email, **turn off "Allow new users to sign up"**. The app has no sign-up screen, but the Auth API is public. Then create your one user (Authentication → Users → Add user) with a long password.
3. **Database:** `supabase link --project-ref <ref>` then `supabase db push` applies `supabase/migrations/`.
4. **API function:**
   ```bash
   supabase functions deploy coach-api
   supabase secrets set COACH_WRITE_KEY="$(openssl rand -hex 16)" COACH_USER_ID=<your user's id>
   ```
   Use the user id from step 2. Give the write key to your coach with the endpoint URL (`BOT_API.md` describes the data and the calls; `COACH_START.md` is the start message for the coach). The first write seeds the database.

The service role key, the write keys and the database password never go in the repo or in `docs/`.

## Publish
GitHub Pages serves the `docs/` folder of the `main` branch (Settings → Pages → Deploy from a branch → main, /docs).

1. Run `./bump.sh` (stamps a new version so phones load the update).
2. Commit and push to `main`. The site updates in about a minute.

## Backups
`.github/workflows/backup.yml` runs weekly (and on demand from the Actions tab). It dumps the `public` schema (data and structure), encrypts the dump with `gpg`, and uploads only the encrypted file as an artifact kept for 90 days. Artifacts of a public repository can be seen by any signed-in GitHub user, so never remove the encryption.

Repository secrets:
- `SUPABASE_DB_URL`: the **session pooler** connection string (Project → Connect → Session pooler). The direct database host is IPv6-only on the Free plan, and GitHub runners cannot reach it.
- `BACKUP_PASSPHRASE`: a long random passphrase. Keep a copy somewhere safe; without it the backups cannot be opened.

Restore:
```bash
gpg --decrypt coach-backup-<date>.tar.gz.gpg | tar xz
psql "$DB_URL" -f schema.sql      # only into an empty database; skip it if the tables already exist
psql "$DB_URL" -f data.sql
```
`data.sql` includes `meta_history` and `updates`. It references `auth.users`, so create your user (with the same id) first, or restore into the same project.

## Why `Code.gs` is gone
The app used to read a Google Sheet through an Apps Script web app. That URL was public with no rate limit and protected only by a password, and Apps Script could not return real HTTP status codes or read headers. Supabase gives per-user sign-in with row level security, a write path that is only open to the coach's key, transactional writes, and real status codes. `supabase/` replaces `Code.gs` completely.

## For AI editors
See `AGENTS.md`.
