"""Garmin sync: map raw garminconnect responses to Coach items and merge them into the stored data.

Pure and stdlib only: no network, so tests/test_garmin_merge.py can run it.
coach-api merge mode replaces a whole daily item (by date) and a whole session (by date+start+sport),
so every item starts from a deep copy of the stored one. Garmin values only fill fields that are missing (or null):
a stored value is never replaced and nothing is ever set to null.
"""
import copy

# Garmin activityType.typeKey -> Coach sport. Anything else is skipped.
SPORTS = {
    'running': 'run', 'treadmill_running': 'run', 'trail_running': 'run',
    'bouldering': 'climb', 'indoor_climbing': 'climb', 'climbing': 'climb',
    'strength_training': 'strength',
    'yoga': 'mobility', 'mobility': 'mobility',
}


def _num(v, nd=None):
    """A number rounded to nd decimals (an int when nd is None), or None."""
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    return int(round(v)) if nd is None else round(v, nd)


def _get(d, *path):
    for k in path:
        if isinstance(d, dict):
            d = d.get(k)
        elif isinstance(d, list) and isinstance(k, int) and -len(d) <= k < len(d):
            d = d[k]
        else:
            return None
    return d


def daily_from_raw(date, sleep, rhr, hrv, summary, bb, today):
    """One daily item from the raw responses for `date`. Calories only for days before `today` (today is not finished)."""
    secs = _get(sleep, 'dailySleepDTO', 'sleepTimeSeconds')
    status = _get(hrv, 'hrvSummary', 'status')
    rhr_v = _get(rhr, 'allMetrics', 'metricsMap', 'WELLNESS_RESTING_HEART_RATE', 0, 'value')
    charged = next((x.get('charged') for x in bb or [] if isinstance(x, dict) and x.get('date') == date), None)
    item = {
        'date': date,
        'rhr_bpm': _num(rhr_v if rhr_v is not None else _get(summary, 'restingHeartRate')),
        'hrv_overnight_ms': _num(_get(hrv, 'hrvSummary', 'lastNightAvg')),
        'hrv_status': status.replace('_', ' ').capitalize() if isinstance(status, str) and status else None,
        'sleep_hours': round(secs / 3600, 2) if _num(secs) else None,
        'sleep_score': _num(_get(sleep, 'dailySleepDTO', 'sleepScores', 'overall', 'value')),
        'body_battery_charged': _num(charged if charged is not None else _get(summary, 'bodyBatteryChargedValue')),
    }
    if date < today:
        item['nutrition'] = {
            'kcal_out': _num(_get(summary, 'totalKilocalories')),
            'kcal_active': _num(_get(summary, 'activeKilocalories')),
            'kcal_bmr': _num(_get(summary, 'bmrKilocalories')),
        }
    return item


def session_from_activity(act):
    """A done session from one Garmin activity, or None to skip it (unknown sport or no start time)."""
    sport = SPORTS.get(_get(act, 'activityType', 'typeKey'))
    start = act.get('startTimeLocal') if isinstance(act, dict) else None
    if not sport or not isinstance(start, str) or len(start) < 16:
        return None
    dur = _num(act.get('duration'), 1)
    actual = {
        'min': round(dur / 60, 1) if dur else None,
        'avg_hr': _num(act.get('averageHR')),
        'max_hr': _num(act.get('maxHR')),
    }
    if sport == 'run':
        dist = _num(act.get('distance'), 1)
        actual['km'] = round(dist / 1000, 2) if dist else None
    item = {
        'date': start[:10], 'start': start[11:16], 'sport': sport,
        'title': act.get('activityName') or sport.capitalize(), 'status': 'done',
        'actual': {k: v for k, v in actual.items() if v is not None}, 'source': 'garmin-sync',
    }
    gid = act.get('activityId')
    if isinstance(gid, int) and not isinstance(gid, bool) and gid > 0:
        item['garmin_id'] = gid  # Garmin's activity id: links the session to its activity for later runs
    return item


def _merge_daily(old, new):
    """Fill-missing only: a Garmin value is set only where the stored item has no value (or null)."""
    item = copy.deepcopy(old) if old else {'date': new['date']}
    for k, v in new.items():
        if k == 'nutrition':
            nut = item.get('nutrition') if isinstance(item.get('nutrition'), dict) else {}
            nut.update({nk: nv for nk, nv in v.items() if nv is not None and nut.get(nk) is None})
            if nut:
                item['nutrition'] = nut
        elif v is not None and item.get(k) is None:
            item[k] = v
    return item


def _fill_session(old, new):
    """Fills only the missing actual fields and garmin_id; a session that was not done becomes done (and keeps its start)."""
    item = copy.deepcopy(old)
    actual = item.get('actual') if isinstance(item.get('actual'), dict) else {}
    for k, v in new['actual'].items():
        if actual.get(k) is None:
            actual[k] = v
    if actual:
        item['actual'] = actual
    item['status'] = 'done'
    if item.get('garmin_id') is None and new.get('garmin_id') is not None:
        item['garmin_id'] = new['garmin_id']
    return item


# Statuses only the coach sets: a session marked skipped or moved is never changed by an import.
COACH_ONLY = ('skipped', 'moved')
_SKIP = -1  # match result: the activity belongs to a session that must not be touched, so it is not imported either


def merge(existing_data, daily_new, acts):
    """Returns {"daily": [...], "sessions": [...]} with only the items that changed.

    One Garmin activity fills at most one session and one session takes at most one activity. Matching order:
    1. the session that already holds the activity's garmin_id;
    2. a session with the same date, start and sport (exact);
    3. the first done, then the first planned session of that date and sport (fallback).
    Steps 2 and 3 only consider sessions not linked to any activity yet, so a later activity can never take over an
    earlier one's session. A skipped or moved session found in step 1 or 2 is left alone and the activity is skipped.
    """
    data = existing_data or {}
    stored = {d.get('date'): d for d in data.get('daily') or [] if isinstance(d, dict)}
    out_daily = []
    for new in daily_new:
        old = stored.get(new['date'])
        item = _merge_daily(old, new)
        if item != (old or {'date': new['date']}):
            out_daily.append(item)

    sessions = [s for s in data.get('sessions') or [] if isinstance(s, dict)]
    news, seen = [], set()
    acts_new = [n for n in (session_from_activity(a) for a in acts or []) if n]
    for new in sorted(acts_new, key=lambda n: (n['date'], n['start'])):
        gid = new.get('garmin_id')
        if gid is not None:
            if gid in seen:
                continue  # the same activity listed twice
            seen.add(gid)
        news.append(new)
    key = lambda s: (s.get('date'), s.get('start'), s.get('sport'))
    match = [None] * len(news)
    used = set()

    def take(n, i):
        used.add(i)
        match[n] = _SKIP if sessions[i].get('status') in COACH_ONLY else i

    # 1. The session that already holds this activity's id.
    for n, new in enumerate(news):
        gid = new.get('garmin_id')
        if gid is None:
            continue
        i = next((i for i, s in enumerate(sessions) if i not in used and s.get('garmin_id') == gid), None)
        if i is not None:
            take(n, i)
    free = lambda i: i not in used and sessions[i].get('garmin_id') is None
    # 2. Every exact match (date, sport, start), reserved before any fallback.
    for n, new in enumerate(news):
        if match[n] is not None:
            continue
        i = next((i for i, s in enumerate(sessions) if free(i) and key(s) == key(new)), None)
        if i is not None:
            take(n, i)
    # 3. Then the first done session of that date and sport, then the first planned one.
    for n, new in enumerate(news):
        if match[n] is not None:
            continue
        same = [i for i, s in enumerate(sessions)
                if free(i) and s.get('date') == new['date'] and s.get('sport') == new['sport']]
        i = next((i for i in same if sessions[i].get('status') == 'done'), None)
        if i is None:
            i = next((i for i in same if sessions[i].get('status') == 'planned'), None)
        if i is not None:
            take(n, i)
    changed = []
    for n, new in enumerate(news):
        i = match[n]
        if i == _SKIP:
            continue
        if i is None:
            if any(key(s) == key(new) for s in sessions):
                continue  # same start minute as a session already taken: never send two items with one key
            sessions.append(new)
            changed.append(len(sessions) - 1)
            continue
        item = _fill_session(sessions[i], new)
        if item != sessions[i]:
            sessions[i] = item
            changed.append(i)
    return {'daily': out_daily, 'sessions': [sessions[i] for i in changed]}


def no_data_error(e):
    """True when a garminconnect error only means "no data for this metric": HTTP 404/204, a confirmed empty body,
    or the library's explicit no-data error. Anything else (auth, rate limit, transport, an HTML page or truncated
    JSON) is a failed fetch: the runner treats it as fatal, so the run does not report "ok"."""
    seen = set()
    while e is not None and id(e) not in seen:
        seen.add(id(e))
        name = type(e).__name__
        if 'Authentication' in name or 'TooManyRequests' in name:
            return False
        if isinstance(e, ValueError) and name == 'JSONDecodeError':
            doc = getattr(e, 'doc', None)  # the text that failed to parse
            return isinstance(doc, str) and not doc.strip()  # only an empty body means "nothing recorded"
        status = getattr(getattr(e, 'response', None), 'status_code', None)
        if status in (404, 204):
            return True
        if status is None and name.startswith('GarminConnect') and ('404' in str(e) or 'no data' in str(e).lower()):
            return True
        inner = getattr(e, 'error', None)  # garth's GarthHTTPError keeps the requests error in .error
        e = e.__cause__ or e.__context__ or (inner if isinstance(inner, BaseException) else None)
    return False
