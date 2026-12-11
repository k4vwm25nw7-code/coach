# Run & Climb: notes for AI editors (Cursor, Claude, Grok)

A personal training dashboard for running (marathon goal), climbing and strength. It is a static site with no build step and no dependencies.

## Files
- `docs/index.html`: all the CSS and the page shell. The sport colours are CSS variables: `--run`, `--climb`, `--strength`, `--mobility`.
- `docs/app.js`: the whole app in plain JavaScript.
  - Rendering: one screen function per tab, `scrToday`, `scrWeek`, `scrTrends` (Progress), `scrFood` (Nutrition), `scrPlan`, `scrTests`, `scrLog`.
  - Detail sheets: `dd*` functions.
  - The sports list: `SPORTS`, `SPORT_WORD`, `SPORT_ICON`, `SPORT_ALIAS` near the top.
  - Climbing: grade tables `FR`, `YDS`, `FONT`, plus `climbsBlock` and `STRENGTH_IDEAS`.
  - Race prediction: `RACE_MODEL`, `predictAt`, `predCard`.
- `docs/sample.js`: made-up sample data, shown when `APP_API` is empty.
- `docs/config.js`: `APP_API` (the Apps Script web-app URL) and `APP_LOCATION` (for weather).
- `Code.gs`: the Google Apps Script backend, bound to a Google Sheet. It handles read, write (`full` or `merge`) and ping.
- `BOT_API.md`: the data format the coach writes. **This is the data contract.** When you add a field to the app, document it here.
- `DATA_EXAMPLE.json`: a small example of that data.
- `COACH_START.md`: the start message for the AI coach.

## Rules
- **Keep it simple:** plain JS, no frameworks, no npm, no build. Everything must still work by opening `docs/` on any static host (GitHub Pages).
- **Language:** English UI text, short and plain.
- **Mobile first:** check every change at 375 px wide.
- **Never invent data in the app.** A missing value shows `—`, or the item is hidden.
- **Run `./bump.sh` before every push.** It stamps a new version, so phones load the update.
- **Never commit secrets:**
  - the Sheet password and the coach key live only in the Apps Script project's Script properties;
  - the read password must be long and random (e.g. `openssl rand -hex 16`), never memorable: the /exec URL is public and has no rate limit;
  - `config.js` holds only the public /exec URL.
- **Backend changes:** if you change `Code.gs`, it must be pasted into the Apps Script editor and redeployed as a **new version** of the same deployment (Deploy → Manage deployments → Edit → New version). Otherwise the URL changes.

## Test locally
```bash
cd docs && python3 -m http.server 8000
```
Open http://localhost:8000. With `APP_API` empty, the app shows sample data.

## Publishing
GitHub Pages serves the `docs/` folder of the `main` branch (Settings → Pages → Deploy from a branch → main, /docs). To publish a change: run `./bump.sh`, then commit and push to `main`. The site updates in about a minute.
