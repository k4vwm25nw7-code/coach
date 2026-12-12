"""Tests for scripts/garmin_merge.py. Synthetic fixtures only (the shape of garminconnect responses, made-up values)."""
import copy
import json
import os
import shutil
import subprocess
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'scripts'))
import garmin_merge as gm  # noqa: E402

TODAY = '2027-01-10'
VALIDATE = os.path.join(ROOT, 'supabase', 'functions', 'coach-api', 'validate.js')


def raw_day(date, sleep_s=27000, score=75, rhr=52.0, hrv=60, status='BALANCED', kcal=(2400.0, 500.0, 1900.0)):
    sleep = {'dailySleepDTO': {'calendarDate': date, 'sleepTimeSeconds': sleep_s,
                               'sleepScores': {'overall': {'value': score, 'qualifierKey': 'FAIR'}}}}
    rhr_r = {'allMetrics': {'metricsMap': {'WELLNESS_RESTING_HEART_RATE': [{'value': rhr, 'calendarDate': date}]}}}
    hrv_r = {'hrvSummary': {'calendarDate': date, 'lastNightAvg': hrv, 'status': status}}
    summary = {'calendarDate': date, 'restingHeartRate': 99, 'bodyBatteryChargedValue': 11,
               'totalKilocalories': kcal[0], 'activeKilocalories': kcal[1], 'bmrKilocalories': kcal[2]}
    return sleep, rhr_r, hrv_r, summary


BB = [{'date': '2027-01-09', 'charged': 40, 'drained': 30}, {'date': '2027-01-10', 'charged': 61, 'drained': 5}]


def act(start, key='bouldering', dur=3600.0, avg=120.0, mx=170.0, dist=None, name='Bouldering', aid=None):
    a = {'activityName': name, 'startTimeLocal': start, 'duration': dur, 'distance': dist,
         'averageHR': avg, 'maxHR': mx, 'activityType': {'typeKey': key}}
    if aid is not None:
        a['activityId'] = aid
    return a


def store(data, out):
    """What the server keeps after a merge write: daily items replaced by date, sessions by date+start+sport."""
    data = copy.deepcopy(data)
    k = lambda s: (s['date'], s.get('start'), s.get('sport'))
    days = {d['date'] for d in out['daily']}
    data['daily'] = [d for d in data.get('daily', []) if d['date'] not in days] + out['daily']
    keys = {k(s) for s in out['sessions']}
    data['sessions'] = [s for s in data.get('sessions', []) if k(s) not in keys] + out['sessions']
    return data


def daily(date, today=TODAY, **kw):
    return gm.daily_from_raw(date, *raw_day(date, **kw), BB, today)


def validate_errors(payload):
    """Runs validate.js (merge mode) in node; returns its list of problems."""
    js = ("import(process.argv[1]).then(m => { let s = ''; process.stdin.on('data', c => s += c);"
          " process.stdin.on('end', () => console.log(JSON.stringify(m.validate(JSON.parse(s), 'merge')))); })")
    url = 'file://' + VALIDATE
    out = subprocess.run(['node', '-e', js, url], input=json.dumps(payload), capture_output=True, text=True, check=True)
    return json.loads(out.stdout)


class DailyFromRaw(unittest.TestCase):
    def test_fields_and_rounding(self):
        d = daily('2027-01-09')
        self.assertEqual(d['rhr_bpm'], 52)
        self.assertEqual(d['hrv_overnight_ms'], 60)
        self.assertEqual(d['hrv_status'], 'Balanced')
        self.assertEqual(d['sleep_hours'], 7.5)
        self.assertEqual(d['sleep_score'], 75)
        self.assertEqual(d['body_battery_charged'], 40)
        self.assertEqual(d['nutrition'], {'kcal_out': 2400, 'kcal_active': 500, 'kcal_bmr': 1900})
        self.assertEqual(daily('2027-01-09', sleep_s=30900)['sleep_hours'], 8.58)

    def test_no_calories_for_today(self):
        self.assertNotIn('nutrition', daily(TODAY))

    def test_missing_responses_give_none(self):
        d = gm.daily_from_raw('2027-01-08', None, None, None, None, [], TODAY)
        self.assertTrue(all(v is None for k, v in d.items() if k not in ('date', 'nutrition')))
        self.assertTrue(all(v is None for v in d['nutrition'].values()))


class MergeDaily(unittest.TestCase):
    def test_keeps_coach_fields(self):
        old = {'date': '2027-01-09', 'note': 'Coach note', 'readiness_flag': 'green', 'weight_kg': 74.2, 'rhr_bpm': 55,
               'nutrition': {'kcal_in': 2500, 'protein_g': 140, 'meals': [{'name': 'Lunch'}], 'kcal_out': 2000}}
        out = gm.merge({'daily': [old]}, [daily('2027-01-09')], [])
        self.assertEqual(len(out['daily']), 1)
        d = out['daily'][0]
        self.assertEqual(d['note'], 'Coach note')
        self.assertEqual(d['readiness_flag'], 'green')
        self.assertEqual(d['weight_kg'], 74.2)
        self.assertEqual(d['rhr_bpm'], 55, 'fill-missing only: a stored value is kept')
        self.assertEqual(d['hrv_overnight_ms'], 60, 'a missing value is filled')
        self.assertEqual(d['nutrition'], {'kcal_in': 2500, 'protein_g': 140, 'meals': [{'name': 'Lunch'}],
                                          'kcal_out': 2000, 'kcal_active': 500, 'kcal_bmr': 1900})
        self.assertEqual(old['rhr_bpm'], 55, 'the stored item is not modified')

    def test_never_replaces_a_stored_value(self):
        old = {'date': '2027-01-09', 'rhr_bpm': 50, 'hrv_overnight_ms': 70, 'hrv_status': 'Low', 'sleep_hours': 6.0,
               'sleep_score': 60, 'body_battery_charged': 20,
               'nutrition': {'kcal_out': 2100, 'kcal_active': 400, 'kcal_bmr': 1800}}
        self.assertEqual(gm.merge({'daily': [old]}, [daily('2027-01-09')], []), {'daily': [], 'sessions': []})

    def test_null_stored_value_is_filled(self):
        old = {'date': '2027-01-09', 'rhr_bpm': None, 'sleep_hours': 6.0, 'nutrition': {'kcal_out': None}}
        d = gm.merge({'daily': [old]}, [daily('2027-01-09')], [])['daily'][0]
        self.assertEqual((d['rhr_bpm'], d['sleep_hours'], d['nutrition']['kcal_out']), (52, 6.0, 2400))

    def test_null_never_overwrites(self):
        old = {'date': '2027-01-09', 'sleep_hours': 7.1, 'sleep_score': 70, 'hrv_overnight_ms': 58}
        new = gm.daily_from_raw('2027-01-09', None, None, None, None, [], TODAY)
        self.assertEqual(gm.merge({'daily': [old]}, [new], []), {'daily': [], 'sessions': []})

    def test_new_day_without_data_is_not_sent(self):
        new = gm.daily_from_raw('2027-01-08', None, None, None, None, [], TODAY)
        self.assertEqual(gm.merge({'daily': []}, [new], [])['daily'], [])


class MergeSessions(unittest.TestCase):
    def test_planned_becomes_done_and_keeps_start(self):
        planned = {'date': '2027-01-09', 'start': '18:30', 'sport': 'climb', 'title': 'Bouldering A', 'slot': 'climb_a',
                   'status': 'planned', 'planned_min': 90, 'actual': None, 'workout': {'steps': []}, 'description': 'x'}
        out = gm.merge({'sessions': [planned]}, [], [act('2027-01-09 18:41:07')])['sessions']
        self.assertEqual(len(out), 1)
        s = out[0]
        self.assertEqual((s['start'], s['status'], s['title'], s['slot']), ('18:30', 'done', 'Bouldering A', 'climb_a'))
        self.assertEqual(s['actual'], {'min': 60.0, 'avg_hr': 120, 'max_hr': 170})
        self.assertEqual(s['workout'], {'steps': []})
        self.assertNotIn('source', s)

    def test_done_session_only_gets_missing_actual(self):
        done = {'date': '2027-01-09', 'start': '18:30', 'sport': 'climb', 'status': 'done',
                'actual': {'min': 55, 'avg_hr': 118, 'rpe': 7}, 'review': {'score': 8}}
        out = gm.merge({'sessions': [done]}, [], [act('2027-01-09 18:41:07')])['sessions']
        self.assertEqual(out[0]['actual'], {'min': 55, 'avg_hr': 118, 'rpe': 7, 'max_hr': 170})
        self.assertEqual(out[0]['review'], {'score': 8})

    def test_exact_start_match_first(self):
        a = {'date': '2027-01-09', 'start': '10:00', 'sport': 'climb', 'status': 'done', 'actual': {'min': 30}}
        b = {'date': '2027-01-09', 'start': '18:41', 'sport': 'climb', 'status': 'done', 'actual': {'min': 60}}
        out = gm.merge({'sessions': [a, b]}, [], [act('2027-01-09 18:41:07')])['sessions']
        self.assertEqual([s['start'] for s in out], ['18:41'])

    def test_exact_match_is_reserved_before_fallback(self):
        # Garmin lists the newest activity first. The newer one (20:10) has no exact match and would fall back to the
        # first planned session, which is the exact match of the older one (18:41): two rows with one key.
        planned = {'date': '2027-01-09', 'start': '18:41', 'sport': 'climb', 'status': 'planned', 'title': 'Plan'}
        acts = [act('2027-01-09 20:10:00', dur=1800.0), act('2027-01-09 18:41:07', dur=3600.0)]
        out = gm.merge({'sessions': [planned]}, [], acts)['sessions']
        keys = [(s['date'], s['start'], s['sport']) for s in out]
        self.assertEqual(len(keys), len(set(keys)), 'no two outgoing rows share a key')
        by = {s['start']: s for s in out}
        self.assertEqual(sorted(by), ['18:41', '20:10'])
        self.assertEqual((by['18:41']['title'], by['18:41']['status'], by['18:41']['actual']['min']), ('Plan', 'done', 60.0))
        self.assertEqual((by['20:10']['source'], by['20:10']['actual']['min']), ('garmin-sync', 30.0))

    def test_session_actual_is_fill_missing_only(self):
        done = {'date': '2027-01-09', 'start': '18:41', 'sport': 'climb', 'status': 'done',
                'actual': {'min': 50, 'avg_hr': 110, 'max_hr': 160}}
        self.assertEqual(gm.merge({'sessions': [done]}, [], [act('2027-01-09 18:41:07')])['sessions'], [])

    def test_unknown_type_skipped(self):
        self.assertIsNone(gm.session_from_activity(act('2027-01-09 08:00:00', key='cycling')))
        self.assertEqual(gm.merge({}, [], [act('2027-01-09 08:00:00', key='cycling')])['sessions'], [])

    def test_new_activity_becomes_session(self):
        run = act('2027-01-10 07:05:59', key='treadmill_running', dur=1530.0, avg=141.4, mx=155.0, dist=4321.0, name='Treadmill')
        out = gm.merge({'sessions': []}, [], [run])['sessions']
        self.assertEqual(out, [{'date': '2027-01-10', 'start': '07:05', 'sport': 'run', 'title': 'Treadmill',
                                'status': 'done', 'actual': {'min': 25.5, 'avg_hr': 141, 'max_hr': 155, 'km': 4.32},
                                'source': 'garmin-sync'}])

    def test_two_activities_same_day_do_not_share_a_session(self):
        planned = {'date': '2027-01-09', 'start': '18:30', 'sport': 'climb', 'status': 'planned'}
        acts = [act('2027-01-09 18:41:07'), act('2027-01-09 20:10:00', dur=1800.0)]
        out = gm.merge({'sessions': [planned]}, [], acts)['sessions']
        self.assertEqual([(s['start'], s.get('source')) for s in out], [('18:30', None), ('20:10', 'garmin-sync')])


class CoachStatusesAndGarminId(unittest.TestCase):
    """Review 2, items 1 and 2."""

    def test_exact_match_never_changes_skipped_or_moved(self):
        for status in ('skipped', 'moved'):
            s = {'date': '2027-01-09', 'start': '18:41', 'sport': 'climb', 'status': status, 'note': 'coach'}
            out = gm.merge({'sessions': [s]}, [], [act('2027-01-09 18:41:07', aid=7)])
            self.assertEqual(out['sessions'], [], f'{status}: untouched, and no second row with that key')

    def test_skipped_session_is_not_a_fallback_either(self):
        s = {'date': '2027-01-09', 'start': '18:00', 'sport': 'climb', 'status': 'skipped'}
        out = gm.merge({'sessions': [s]}, [], [act('2027-01-09 18:41:07', aid=7)])['sessions']
        self.assertEqual([(x['start'], x['status'], x.get('garmin_id')) for x in out], [('18:41', 'done', 7)])

    def test_garmin_id_is_stored_on_new_and_matched_sessions(self):
        planned = {'date': '2027-01-09', 'start': '18:30', 'sport': 'climb', 'status': 'planned'}
        out = gm.merge({'sessions': [planned]}, [], [act('2027-01-09 18:41:07', aid=11), act('2027-01-10 07:00:00', aid=12)])
        self.assertEqual(sorted((x['start'], x['garmin_id']) for x in out['sessions']), [('07:00', 12), ('18:30', 11)])

    def test_garmin_id_is_added_to_an_already_complete_session(self):
        done = {'date': '2027-01-09', 'start': '18:41', 'sport': 'climb', 'status': 'done',
                'actual': {'min': 50, 'avg_hr': 110, 'max_hr': 160}}
        out = gm.merge({'sessions': [done]}, [], [act('2027-01-09 18:41:07', aid=5)])['sessions']
        self.assertEqual(out, [dict(done, garmin_id=5)])

    def test_later_activity_cannot_take_an_earlier_fallback_match(self):
        # Run 1: only the morning climb exists; it fills the planned 07:00 session by fallback.
        planned = {'date': '2027-01-09', 'start': '07:00', 'sport': 'climb', 'status': 'planned', 'title': 'Plan'}
        a = act('2027-01-09 09:00:00', dur=3600.0, avg=120.0, aid=101)
        b = act('2027-01-09 18:00:00', dur=1800.0, avg=140.0, mx=180.0, aid=102)
        data = store({'sessions': [planned]}, gm.merge({'sessions': [planned]}, [], [a]))
        self.assertEqual(data['sessions'][0]['garmin_id'], 101)
        # Run 2: Garmin lists the newer one first. B must not take A's session; A must not come back as a new row.
        out = gm.merge(data, [], [b, a])['sessions']
        self.assertEqual([(x['start'], x['garmin_id'], x['actual']) for x in out],
                         [('18:00', 102, {'min': 30.0, 'avg_hr': 140, 'max_hr': 180})])
        data = store(data, {'daily': [], 'sessions': out})
        self.assertEqual(len(data['sessions']), 2)
        morning = next(x for x in data['sessions'] if x['garmin_id'] == 101)
        self.assertEqual((morning['start'], morning['title'], morning['actual']['avg_hr']), ('07:00', 'Plan', 120))
        self.assertEqual(gm.merge(data, [], [b, a]), {'daily': [], 'sessions': []})

    def test_session_of_another_activity_is_never_matched(self):
        other = {'date': '2027-01-09', 'start': '18:41', 'sport': 'climb', 'status': 'done', 'garmin_id': 1, 'actual': {}}
        out = gm.merge({'sessions': [other]}, [], [act('2027-01-09 18:41:07', aid=2)])['sessions']
        self.assertEqual(out, [], 'not merged into the other activity, and no second row with that key')
        out = gm.merge({'sessions': [dict(other, start='10:00')]}, [], [act('2027-01-09 18:41:07', aid=2)])['sessions']
        self.assertEqual([(x['start'], x['garmin_id']) for x in out], [('18:41', 2)])

    def test_one_activity_fills_at_most_one_session(self):
        p1 = {'date': '2027-01-09', 'start': '07:00', 'sport': 'climb', 'status': 'planned'}
        p2 = {'date': '2027-01-09', 'start': '19:00', 'sport': 'climb', 'status': 'planned'}
        a = act('2027-01-09 09:00:00', aid=9)
        out = gm.merge({'sessions': [p1, p2]}, [], [a, copy.deepcopy(a)])['sessions']
        self.assertEqual([(x['start'], x['garmin_id']) for x in out], [('07:00', 9)])


class NoDataError(unittest.TestCase):
    class _Resp:
        def __init__(self, code):
            self.status_code = code

    def _http(self, code):
        e = Exception('HTTP error')
        e.response = self._Resp(code)
        return e

    def test_404_is_missing(self):
        self.assertTrue(gm.no_data_error(self._http(404)))

    def test_wrapped_404_is_missing(self):
        class GarminConnectConnectionError(Exception):
            pass
        try:
            try:
                raise self._http(404)
            except Exception as inner:
                raise GarminConnectConnectionError('Error') from inner
        except Exception as e:
            self.assertTrue(gm.no_data_error(e))

    def test_empty_body_is_missing(self):
        self.assertTrue(gm.no_data_error(json.JSONDecodeError('Expecting value', '', 0)))

    def test_whitespace_body_is_missing(self):
        self.assertTrue(gm.no_data_error(json.JSONDecodeError('Expecting value', '  \n', 3)))

    def test_html_or_truncated_json_is_a_failure(self):
        # Review 2, item 3: a non-empty body that is not JSON means the fetch failed, not "no data".
        self.assertFalse(gm.no_data_error(json.JSONDecodeError('Expecting value', '<html>502 Bad Gateway</html>', 0)))
        self.assertFalse(gm.no_data_error(json.JSONDecodeError('Expecting value', '{"dailySleepDTO": {"sleep', 26)))

        class JSONDecodeError(json.JSONDecodeError):  # requests' own subclass, same name
            pass
        try:
            try:
                raise JSONDecodeError('Expecting value', '<!doctype html>', 0)
            except Exception as inner:
                raise RuntimeError('wrapped') from inner
        except Exception as e:
            self.assertFalse(gm.no_data_error(e))

    def test_a_404_inside_a_message_alone_is_not_enough_for_other_errors(self):
        self.assertFalse(gm.no_data_error(ValueError('Expecting value: line 404')))

    def test_auth_rate_limit_and_transport_are_fatal(self):
        class GarminConnectAuthenticationError(Exception):
            pass

        class GarminConnectTooManyRequestsError(Exception):
            pass
        self.assertFalse(gm.no_data_error(GarminConnectAuthenticationError('404')))
        self.assertFalse(gm.no_data_error(GarminConnectTooManyRequestsError('x')))
        self.assertFalse(gm.no_data_error(self._http(500)))
        self.assertFalse(gm.no_data_error(self._http(401)))
        self.assertFalse(gm.no_data_error(ConnectionError('reset')))
        self.assertFalse(gm.no_data_error(TimeoutError()))


class SecondRun(unittest.TestCase):
    def test_second_run_sends_nothing(self):
        data = {'daily': [{'date': '2027-01-09', 'note': 'n'}],
                'sessions': [{'date': '2027-01-09', 'start': '18:30', 'sport': 'climb', 'status': 'planned'}]}
        new_daily = [daily('2027-01-08'), daily('2027-01-09'), daily(TODAY)]
        acts = [act('2027-01-09 18:41:07'), act('2027-01-10 07:00:00', key='running', dist=5000.0)]
        first = gm.merge(data, new_daily, acts)
        self.assertEqual((len(first['daily']), len(first['sessions'])), (3, 2))
        # What the server stores after a merge write: items replaced by date, and by date+start+sport.
        stored = copy.deepcopy(data)
        stored['daily'] = first['daily']
        keys = {(s['date'], s['start'], s['sport']) for s in first['sessions']}
        stored['sessions'] = [s for s in stored['sessions'] if (s['date'], s['start'], s['sport']) not in keys] + first['sessions']
        self.assertEqual(gm.merge(stored, new_daily, acts), {'daily': [], 'sessions': []})


@unittest.skipIf(shutil.which('node') is None, 'node is not installed')
class PassesValidation(unittest.TestCase):
    def test_payloads_pass_validate_js(self):
        data = {'daily': [{'date': '2027-01-09', 'note': 'n', 'readiness_flag': 'yellow', 'nutrition': {'kcal_in': 2000}}],
                'sessions': [{'date': '2027-01-09', 'start': '18:30', 'sport': 'climb', 'status': 'planned', 'planned_min': 90},
                             {'date': '2027-01-08', 'start': '12:00', 'sport': 'mobility', 'status': 'done', 'actual': {'rpe': 3}}]}
        new_daily = [daily('2027-01-08'), daily('2027-01-09'), daily(TODAY)]
        acts = [act('2027-01-09 18:41:07', aid=21234567890), act('2027-01-10 07:00:00', key='trail_running', dist=8000.0),
                act('2027-01-08 12:00:00', key='yoga'), act('2027-01-10 17:00:00', key='strength_training')]
        out = gm.merge(data, new_daily, acts)
        self.assertTrue(out['daily'] and out['sessions'])
        self.assertEqual(validate_errors({k: v for k, v in out.items() if v}), [])

    def test_validator_runs(self):
        self.assertTrue(validate_errors({'daily': [{'date': 'nope'}]}))


if __name__ == '__main__':
    unittest.main()
