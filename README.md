# Run & Climb

A personal training dashboard for running (marathon goal), climbing and strength. It is a static site: plain HTML and JavaScript, no build step, no dependencies.

## Run locally
```bash
cd docs && python3 -m http.server 8000
```
Open http://localhost:8000. With `APP_API` empty in `docs/config.js`, the app shows sample data.

## Publish
GitHub Pages serves the `docs/` folder of the `main` branch (Settings → Pages → Deploy from a branch → main, /docs).

1. Run `./bump.sh` (stamps a new version so phones load the update).
2. Commit and push to `main`. The site updates in about a minute.

## Setup: Google Sheet backend
Your data lives in a Google Sheet with an Apps Script backend (`Code.gs`). Paste `Code.gs` into the Sheet's Apps Script editor, deploy it as a web app, and put the public `/exec` URL in `docs/config.js` as `APP_API`. `COACH_START.md` has the start message for your AI coach, and `BOT_API.md` describes the data format.

Set `READ_PASSWORD` and `WRITE_KEY` in the Apps Script **Script properties**, never in the code or in `config.js`. **The read password must be long and random**, for example from `openssl rand -hex 16`, and not memorable. The `/exec` URL is public and there is no rate limit, so a guessable password can be brute-forced.

## For AI editors
See `AGENTS.md`.
