"""Garmin sync: map raw garminconnect responses to Coach items and merge them into the stored data.

Pure and stdlib only: no network, so tests/test_garmin_merge.py can run it.
coach-api merge mode replaces a whole daily item (by date) and a whole session (by date+start+sport),
so every item starts from a deep copy of the stored one and only Garmin fields are set, never to null.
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
    return {
        'date': start[:10], 'start': start[11:16], 'sport': sport,
        'title': act.get('activityName') or sport.capitalize(), 'status': 'done',
        'actual': {k: v for k, v in actual.items() if v is not None}, 'source': 'garmin-sync',
    }


def _merge_daily(old, new):
    item = copy.deepcopy(old) if old else {'date': new['date']}
    for k, v in new.items():
        if k == 'nutrition':
            nut = item.get('nutrition') if isinstance(item.get('nutrition'), dict) else {}
            nut.update({nk: nv for nk, nv in v.items() if nv is not None})
            if nut:
                item['nutrition'] = nut
        elif v is not None:
            item[k] = v
    return item


def _fill_session(old, new):
    """Fills only the missing actual fields; a session that was not done becomes done (and keeps its start)."""
    item = copy.deepcopy(old)
    actual = item.get('actual') if isinstance(item.get('actual'), dict) else {}
    for k, v in new['actual'].items():
        if actual.get(k) is None:
            actual[k] = v
    if actual:
        item['actual'] = actual
    item['status'] = 'done'
    return item


def merge(existing_data, daily_new, acts):
    """Returns {"daily": [...], "sessions": [...]} with only the items that changed."""
    data = existing_data or {}
    stored = {d.get('date'): d for d in data.get('daily') or [] if isinstance(d, dict)}
    out_daily = []
    for new in daily_new:
        old = stored.get(new['date'])
        item = _merge_daily(old, new)
        if item != (old or {'date': new['date']}):
            out_daily.append(item)

    sessions = [s for s in data.get('sessions') or [] if isinstance(s, dict)]
    used, changed = set(), []
    for act in acts or []:
        new = session_from_activity(act)
        if not new:
            continue
        same = [i for i, s in enumerate(sessions)
                if i not in used and s.get('date') == new['date'] and s.get('sport') == new['sport']]
        i = next((i for i in same if sessions[i].get('start') == new['start']), None)
        if i is None:
            i = next((i for i in same if sessions[i].get('status') == 'done'), None)
        if i is None:
            i = next((i for i in same if sessions[i].get('status') == 'planned'), None)
        if i is None:
            sessions.append(new)
            i = len(sessions) - 1
            changed.append(i)
        else:
            item = _fill_session(sessions[i], new)
            if item != sessions[i]:
                sessions[i] = item
                changed.append(i)
        used.add(i)
    return {'daily': out_daily, 'sessions': [sessions[i] for i in changed]}
