"""Garmin sync runner (GitHub Actions): pull the last 3 days from Garmin and merge them into Coach.

Env: GARMIN_TOKENS (garminconnect token JSON), COACH_WRITE_KEY. Prints counts only, never tokens or raw data.
If Garmin rotated the tokens, the new JSON goes to $RUNNER_TEMP/tok (mode 600) for the workflow to save.
"""
import datetime
import json
import os
import sys
import urllib.request
from zoneinfo import ZoneInfo

from garminconnect import Garmin

import garmin_merge

API = 'https://xkppkbvjpaxaoskpqkyy.supabase.co/functions/v1/'


def post(fn, body, key):
    req = urllib.request.Request(API + fn, data=json.dumps(body).encode(), method='POST',
                                 headers={'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def save_tokens(garmin, before):
    new = garmin.client.dumps()
    if not json.loads(new).get('di_refresh_token') or json.loads(new) == json.loads(before):
        return  # never replace good tokens with empty ones
    fd = os.open(os.path.join(os.environ['RUNNER_TEMP'], 'tok'), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as f:
        f.write(new)
    print('Garmin tokens changed')


def sync(garmin, key):
    today = datetime.datetime.now(ZoneInfo('Asia/Jerusalem')).date()
    days = [(today - datetime.timedelta(days=n)).isoformat() for n in (2, 1, 0)]
    acts = garmin.get_activities_by_date(days[0], days[-1]) or []
    bb = garmin.get_body_battery(days[0], days[-1]) or []
    daily = [garmin_merge.daily_from_raw(d, garmin.get_sleep_data(d), garmin.get_rhr_day(d), garmin.get_hrv_data(d),
                                         garmin.get_user_summary(d), bb, today.isoformat()) for d in days]
    cur = post('coach-api', {'action': 'read'}, key)
    if not cur.get('ok'):
        raise RuntimeError('coach-api read failed')
    out = garmin_merge.merge(cur.get('data') or {}, daily, acts)
    print(f"activities {len(acts)}, daily changed {len(out['daily'])}, sessions changed {len(out['sessions'])}")
    if out['daily'] or out['sessions']:
        w = post('coach-api', {'action': 'write', 'mode': 'merge', 'data': {k: v for k, v in out.items() if v}}, key)
        if not w.get('ok'):
            raise RuntimeError('coach-api write failed')


def main():
    key, tokens = os.environ['COACH_WRITE_KEY'], os.environ['GARMIN_TOKENS']
    garmin, result = Garmin(), 'error'
    try:
        try:
            garmin.login(tokenstore=tokens)
        except Exception:
            result = 'auth_error'
            raise
        sync(garmin, key)
        result = 'ok'
    except Exception as e:
        print(f'Sync failed: {type(e).__name__}')  # the type only: messages may hold personal data
    finally:
        try:  # also after an auth error: a refresh may have rotated the tokens before the failure
            save_tokens(garmin, tokens)
        except Exception as e:
            print(f'Token save failed: {type(e).__name__}')
        try:
            post('garmin-sync', {'action': 'done', 'result': result}, key)
        except Exception as e:
            print(f'Reporting the result failed: {type(e).__name__}')
    print(f'result {result}')
    return 0 if result == 'ok' else 1


if __name__ == '__main__':
    sys.exit(main())
