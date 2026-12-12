"""Garmin sync runner (GitHub Actions): pull the last 3 days from Garmin and merge them into Coach.

  python3 scripts/garmin_sync.py pending        stdlib only: is a sync request pending? Writes run=true|false to $GITHUB_OUTPUT.
                                                FORCE=true (a manual run) runs even with no request.
  python3 scripts/garmin_sync.py                the sync (needs garminconnect). Writes result=... to $GITHUB_OUTPUT.
  python3 scripts/garmin_sync.py done RESULT    stdlib only: reports how the run ended. Exits 1 if that fails.

Env: COACH_WRITE_KEY (or SYNC_WRITE_KEY). Garmin tokens come from the garmin-sync function (tokens_get) and go back
(tokens_put) whenever Garmin rotated them: right after login, and again at the end (also when the sync fails or hits
DEADLINE_S). Prints counts only, never tokens or raw data.
"""
import datetime
import json
import logging
import os
import signal
import sys
import urllib.request

# garminconnect and its HTTP stack must never log: their messages can hold tokens or personal data.
logging.disable(logging.CRITICAL)
for _name in ('garminconnect', 'garth', 'requests', 'urllib3', 'requests_oauthlib', 'oauthlib'):
    _log = logging.getLogger(_name)
    _log.setLevel(logging.CRITICAL + 1)
    _log.handlers[:] = []
    _log.propagate = False

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import garmin_merge  # noqa: E402

API = 'https://xkppkbvjpaxaoskpqkyy.supabase.co/functions/v1/'
TZ = 'Asia/Jerusalem'
DEADLINE_S = 300  # the sync stops itself after 5 min; the workflow's Sync step allows 7, the job 12


def key():
    k = os.environ.get('COACH_WRITE_KEY') or os.environ.get('SYNC_WRITE_KEY')
    if not k:
        raise RuntimeError('COACH_WRITE_KEY is not set')
    return k


def post(fn, body):
    req = urllib.request.Request(API + fn, data=json.dumps(body).encode(), method='POST',
                                 headers={'Authorization': 'Bearer ' + key(), 'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=60) as r:
        out = json.load(r)
    if not isinstance(out, dict) or not out.get('ok'):
        raise RuntimeError(f"{fn} {body.get('action')} failed")
    return out


def output(name, value):
    path = os.environ.get('GITHUB_OUTPUT')
    if path:
        with open(path, 'a') as f:
            f.write(f'{name}={value}\n')


def tokens_changed(before, after):
    """Save only real, different token JSON: never replace good tokens with empty ones."""
    try:
        old, new = json.loads(before), json.loads(after)
    except (TypeError, ValueError):
        return False
    if not isinstance(new, dict) or not new or new == old:
        return False
    return not (isinstance(old, dict) and old.get('di_refresh_token') and not new.get('di_refresh_token'))


class Metrics:
    """Calls one Garmin metric at a time. "No data" (404, empty body) counts as missing; anything else is fatal."""

    def __init__(self, garmin):
        self.garmin, self.missing = garmin, 0

    def get(self, name, *args):
        try:
            return getattr(self.garmin, name)(*args)
        except Exception as e:
            if garmin_merge.no_data_error(e):
                self.missing += 1
                return None
            raise


def read():
    return post('coach-api', {'action': 'read'}).get('data') or {}


def sync(garmin):
    from zoneinfo import ZoneInfo
    today = datetime.datetime.now(ZoneInfo(TZ)).date()
    days = [(today - datetime.timedelta(days=n)).isoformat() for n in (2, 1, 0)]
    m = Metrics(garmin)
    acts = m.get('get_activities_by_date', days[0], days[-1]) or []
    bb = m.get('get_body_battery', days[0], days[-1]) or []
    daily = [garmin_merge.daily_from_raw(d, m.get('get_sleep_data', d), m.get('get_rhr_day', d), m.get('get_hrv_data', d),
                                         m.get('get_user_summary', d), bb, today.isoformat()) for d in days]
    out = garmin_merge.merge(read(), daily, acts)
    if out['daily'] or out['sessions']:
        # Re-read right before the write and merge again, so a coach write made meanwhile is kept.
        # (A coach write between this read and the write below can still be lost: the window is one round trip.)
        out = garmin_merge.merge(read(), daily, acts)
    print(f"activities {len(acts)}, missing metrics {m.missing}, "
          f"daily changed {len(out['daily'])}, sessions changed {len(out['sessions'])}")
    if out['daily'] or out['sessions']:
        post('coach-api', {'action': 'write', 'mode': 'merge', 'data': {k: v for k, v in out.items() if v}})


class Deadline(Exception):
    """The sync ran past DEADLINE_S."""


def _deadline(signum, frame):
    raise Deadline()


def save_tokens(garmin, saved):
    """Saves the client's tokens if Garmin rotated them since `saved`. Returns the tokens now stored."""
    new = garmin.client.dumps()
    if not tokens_changed(saved, new):
        return saved
    post('garmin-sync', {'action': 'tokens_put', 'tokens': new})
    print('Garmin tokens saved')
    return new


def run_sync():
    result = 'error'
    garmin = saved = None
    # Stop well before the step's timeout-minutes, so the finally below (token save) and the report step still run.
    old_handler = signal.signal(signal.SIGALRM, _deadline)
    signal.alarm(DEADLINE_S)
    try:
        saved = post('garmin-sync', {'action': 'tokens_get'}).get('tokens')
        if not saved:
            result = 'no_tokens'
            raise RuntimeError('no Garmin tokens stored')
        from garminconnect import Garmin
        garmin = Garmin()
        try:
            garmin.login(tokenstore=saved)
        except Exception:
            result = 'auth_error'
            raise
        # Login may have refreshed (and so rotated) the tokens: save them now, before the long data pull.
        try:
            saved = save_tokens(garmin, saved)
        except Exception:
            result = 'token_save_error'
            raise
        sync(garmin)
        result = 'ok'
    except Deadline:
        result = 'timeout'
        print('Sync failed: timeout')
    except Exception as e:
        print(f'Sync failed: {type(e).__name__}')  # the type only: messages may hold tokens or personal data
    finally:
        signal.alarm(0)
        signal.signal(signal.SIGALRM, old_handler)
        # Again at the end, also after a failure: a refresh during the pull may have rotated the tokens once more,
        # and Garmin will not accept the old ones again.
        if garmin is not None and saved:
            try:
                saved = save_tokens(garmin, saved)
            except Exception as e:
                print(f'Token save failed: {type(e).__name__}')
                result = 'token_save_error'
    output('result', result)
    print(f'result {result}')
    return 0 if result == 'ok' else 1


def run_pending():
    force = os.environ.get('FORCE') == 'true'
    pending = bool(post('garmin-sync', {'action': 'pending', 'force': force}).get('pending'))
    run = pending or force
    output('run', 'true' if run else 'false')
    print(f"pending {'yes' if pending else 'no'}, run {'yes' if run else 'no'}")
    return 0


def run_done(result):
    result = result if result and len(result) <= 40 and result.replace('_', '').isalnum() else 'error'
    post('garmin-sync', {'action': 'done', 'result': result})
    print(f'reported {result}')
    return 0


def main(argv):
    try:
        if argv[:1] == ['pending']:
            return run_pending()
        if argv[:1] == ['done']:
            return run_done(argv[1] if len(argv) > 1 else '')
    except Exception as e:
        print(f'{argv[0]} failed: {type(e).__name__}')
        return 1
    return run_sync()


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
