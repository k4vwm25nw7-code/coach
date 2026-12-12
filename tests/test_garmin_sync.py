"""Tests for the runner scripts/garmin_sync.py (no network: post() and garminconnect are replaced by fakes)."""
import json
import os
import re
import sys
import time
import types
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'scripts'))
import garmin_sync as gs  # noqa: E402

OLD = json.dumps({'oauth1': 'a', 'di_refresh_token': 'r1'})
NEW1 = json.dumps({'oauth1': 'a', 'di_refresh_token': 'r2'})
NEW2 = json.dumps({'oauth1': 'a', 'di_refresh_token': 'r3'})


class FakeClient:
    def __init__(self):
        self.tok = None

    def dumps(self):
        return self.tok


class Harness:
    """Records the order of events: tokens_get, login, tokens_put:<token>, pull, ..."""

    def __init__(self, login_tokens=NEW1, pull=None):
        self.events = []
        h = self

        class Garmin:
            def __init__(self):
                self.client = FakeClient()

            def login(self, tokenstore=None):
                h.events.append('login')
                self.client.tok = login_tokens

        self.module = types.ModuleType('garminconnect')
        self.module.Garmin = Garmin
        self.pull = pull or (lambda garmin: None)

    def post(self, fn, body):
        a = body.get('action')
        if a == 'tokens_get':
            self.events.append('tokens_get')
            return {'ok': True, 'tokens': OLD}
        if a == 'tokens_put':
            self.events.append('tokens_put:' + json.loads(body['tokens'])['di_refresh_token'])
            return {'ok': True}
        raise AssertionError('unexpected call ' + fn + ' ' + str(a))

    def sync(self, garmin):
        self.events.append('pull')
        self.pull(garmin)

    def run(self):
        with mock.patch.dict(sys.modules, {'garminconnect': self.module}), \
             mock.patch.object(gs, 'post', self.post), mock.patch.object(gs, 'sync', self.sync), \
             mock.patch.object(gs, 'output', lambda *a: None), mock.patch('builtins.print'):
            return gs.run_sync()


class TokensSavedEarly(unittest.TestCase):
    """Review 2, item 6: rotated tokens are saved right after login, before the long data pull."""

    def test_rotated_tokens_saved_before_the_pull(self):
        h = Harness()
        self.assertEqual(h.run(), 0)
        self.assertEqual(h.events, ['tokens_get', 'login', 'tokens_put:r2', 'pull'])

    def test_rotated_again_during_the_pull_is_saved_in_finally(self):
        def pull(garmin):
            garmin.client.tok = NEW2
            raise RuntimeError('boom')
        h = Harness(pull=pull)
        self.assertEqual(h.run(), 1)
        self.assertEqual(h.events, ['tokens_get', 'login', 'tokens_put:r2', 'pull', 'tokens_put:r3'])

    def test_not_rotated_means_no_save(self):
        h = Harness(login_tokens=OLD)
        self.assertEqual(h.run(), 0)
        self.assertEqual(h.events, ['tokens_get', 'login', 'pull'])

    def test_deadline_stops_the_pull_and_still_saves(self):
        def pull(garmin):
            garmin.client.tok = NEW2
            time.sleep(5)
        h = Harness(pull=pull)
        results = []
        with mock.patch.object(gs, 'DEADLINE_S', 1), mock.patch.object(gs, 'output', lambda n, v: results.append(v)):
            t = time.time()
            with mock.patch.dict(sys.modules, {'garminconnect': h.module}), \
                 mock.patch.object(gs, 'post', h.post), mock.patch.object(gs, 'sync', h.sync), mock.patch('builtins.print'):
                self.assertEqual(gs.run_sync(), 1)
            self.assertLess(time.time() - t, 4)
        self.assertEqual(results, ['timeout'])
        self.assertEqual(h.events[-1], 'tokens_put:r3')


class Workflow(unittest.TestCase):
    """Review 2, items 5 and 6: the workflow's shape (read as text: no YAML parser in the stdlib)."""

    def setUp(self):
        with open(os.path.join(ROOT, '.github', 'workflows', 'garmin-sync.yml')) as f:
            self.yml = f.read()

    def step(self, name):
        m = re.search(r'- name: ' + re.escape(name) + r'\n((?:        .*\n)+)', self.yml)
        self.assertIsNotNone(m, name)
        return m.group(1)

    def test_sync_step_has_a_shorter_timeout_than_the_job(self):
        job = int(re.search(r'\n    timeout-minutes: (\d+)', self.yml).group(1))
        sync = re.search(r'timeout-minutes: (\d+)', self.step('Sync'))
        self.assertIsNotNone(sync, 'the Sync step needs its own timeout-minutes')
        self.assertLessEqual(int(sync.group(1)) + 2, job, 'leave the report step time to run')
        self.assertLess(gs.DEADLINE_S, int(sync.group(1)) * 60, 'the runner stops itself before the step timeout')

    def test_report_only_after_a_confirmed_pickup(self):
        cond = re.search(r'if: (.*)', self.step('Report result')).group(1)
        self.assertIn('always()', cond)
        self.assertIn("steps.pending.outcome == 'success'", cond)
        self.assertIn("steps.pending.outputs.run == 'true'", cond)

    def test_cron_fallback_and_dispatch_stay(self):
        self.assertIn("cron: '*/10 * * * *'", self.yml)
        self.assertIn('workflow_dispatch:', self.yml)
        self.assertIn('cancel-in-progress: false', self.yml)


if __name__ == '__main__':
    unittest.main()
