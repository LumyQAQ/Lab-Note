import json
import unittest
from copy import deepcopy

import sys as _sys
from pathlib import Path as _Path
for _dir in (_Path(__file__).resolve().parent, _Path(__file__).resolve().parents[1] / 'app'):
    if str(_dir) not in _sys.path:
        _sys.path.insert(0, str(_dir))

from usage_reports import aggregate_day, summarize, markdown


def event(kind, action='count', area='today', **kwargs):
    return dict({'kind': kind, 'action': action, 'area': area, 'actor': 'manual',
                 'ms': 0, 'n': 1, 'previous': ''}, **kwargs)


def report(*batches):
    days = {f'2026-12-{i:02}': aggregate_day(batch) for i, batch in enumerate(batches, 1)}
    return summarize(days, '2026-12-01', '2026-12-07')


class UsageReportsTest(unittest.TestCase):
    def test_empty_report_and_invalid_range(self):
        blank = report()
        self.assertTrue(blank['empty'])
        self.assertTrue(blank['insufficient'])
        self.assertEqual(blank['recommendations'], [])
        self.assertEqual(len(blank['days']), 7)
        self.assertIn('暂无', markdown(blank))
        with self.assertRaises(ValueError):
            summarize({}, '2026-12-08', '2026-12-07')

    def test_page_and_flow_times_are_separate(self):
        rows = [event('view', previous='home', ms=12000), event('active', ms=8000),
                event('flow'), event('finish', ms=15000), event('cancel', ms=2400),
                event('abandon', ms=1200), event('click', n=4), event('edit', n=2)]
        combined = report(rows)
        self.assertEqual(combined['active_ms'], 20000)
        self.assertEqual(combined['areas'][0]['active_ms'], 20000)
        self.assertEqual(combined['actions'][0]['active_ms'], 15000)
        self.assertEqual(combined['clicks'], 4)
        self.assertEqual(combined['views'], 1)
        self.assertEqual(combined['paths'][0]['from'], 'home')
        self.assertEqual(combined['paths'][0]['to'], 'today')
        self.assertEqual(combined['edits'], 2)
        self.assertIsNone(combined['actions'][0]['median_ms'])
        self.assertEqual(combined['abandoned'], 1)
        self.assertEqual(combined['cancelled'], 1)
        self.assertFalse(combined['empty'])
        self.assertTrue(combined['insufficient'])

    def test_sources_separate_saves_errors_and_undo(self):
        rows = [event('finish'), event('save'), event('save', actor='agent'),
                event('save', actor='codex'), event('save', actor='antigravity'),
                event('save', actor='system'), event('save', actor='import'),
                event('save', actor='unknown'), event('error', actor='codex'),
                event('undo', action='undo'), event('validation', n=3)]
        result = report(rows)
        self.assertEqual(result['saves'], 7)
        self.assertEqual(result['finished'], 1)
        self.assertEqual(result['errors'], 1)
        self.assertEqual(result['validation'], 3)
        self.assertEqual(result['undos'], 1)
        self.assertEqual(len(result['sources']), 7)
        self.assertEqual(result['agent_saves'], 3)
        self.assertEqual(result['manual_saves'], 1)
        self.assertEqual(result['sources'][0]['actor'], 'manual')
        self.assertIn('录入来源', markdown(result))

    def test_aggregate_is_json_safe_and_reusable(self):
        batch = [event('view', previous='home', ms=300), event('finish', ms=4000),
                 event('click', n=3), event('back'), event('preview')]
        day = json.loads(json.dumps(aggregate_day(batch)))
        days = {'2026-12-01': day, '2026-12-02': day, '2026-12-03': day,
                '2026-11-30': day, '2026-12-08': day}
        original = deepcopy(days)
        result = summarize(days, '2026-12-01', '2026-12-07')
        self.assertEqual(original, days)
        self.assertEqual(result['active_days'], 3)
        self.assertEqual(result['actions'][0]['median_ms'], 4000)
        self.assertEqual(result['paths'][0]['count'], 3)
        self.assertEqual(result['backs'], 3)
        self.assertEqual(result['previews'], 3)
        self.assertEqual(result['clicks'], 9)
        self.assertEqual(result['days'][3]['clicks'], 0)

    def test_recommendations_require_repeat_evidence(self):
        batch = [event('flow'), event('finish', ms=12000), event('back'),
                 event('edit', n=2), event('validation')]
        self.assertEqual(report(batch * 10)['recommendations'], [])
        self.assertEqual(report(batch * 3, batch * 3)['recommendations'], [])
        result = report(batch * 2, batch * 2, batch * 2)
        self.assertFalse(result['insufficient'])
        self.assertTrue(any(x['shortcut'] == 'count' for x in result['recommendations']))
        self.assertTrue(any('返回' in x['reason'] for x in result['recommendations']))
        self.assertTrue(all(x['reason'] and x['suggestion'] for x in result['recommendations']))
        self.assertIn('跨板计数', markdown(result))

    def test_no_recommendation_from_agent_writes_alone(self):
        batch = [event('save', actor='agent', n=10)]
        result = report(batch, batch, batch)
        self.assertEqual(result['recommendations'], [])
        self.assertEqual(result['active_days'], 3)
        self.assertTrue(result['insufficient'])

    def test_invalid_fields_cannot_leak_to_weekly_report(self):
        private = 'PRIVATE-ID-123'
        rows = [event('view', area=private, previous=private), event('click', action=private),
                event('error', actor=private), event('private', action=private),
                event('click', n=-1), event('active', ms=-5)]
        day = aggregate_day(rows)
        result = report(rows)
        self.assertNotIn(private, json.dumps(day))
        self.assertNotIn(private, json.dumps(result))
        self.assertNotIn(private, markdown(result))
        self.assertEqual(result['active_ms'], 0)
        self.assertEqual(result['paths'], [])
        self.assertEqual(result['clicks'], 1)

    def test_route_preserves_repeated_pages_without_inflating_page_counts(self):
        rows = [event('view', previous='home', area='today', n=7),
                event('route', previous='home/today/home', area='work', n=2),
                event('route', previous='home/today/home', area='work', n=3)]
        result = report(rows, rows)
        self.assertEqual(result['views'], 14)
        self.assertEqual(result['clicks'], 0)
        self.assertEqual(result['active_ms'], 0)
        self.assertEqual(result['paths'][0]['count'], 14)
        route = result['paths'][1]
        self.assertEqual(route['count'], 10)
        self.assertEqual(route['steps'], ['home', 'today', 'home', 'work'])
        self.assertEqual(route['label'], '首页 → 当前培养 → 首页 → 今日工作')
        self.assertIn(route['label'], markdown(result))

    def test_routes_are_bounded_and_have_independent_slots(self):
        from itertools import permutations
        areas = ['home', 'today', 'work', 'labs', 'animals', 'freezes', 'events']
        paths = [event('route', previous='/'.join(p[:3]), area=p[3])
                 for p in permutations(areas, 4)]
        adjacent = [event('view', previous=p[0], area=p[1], n=20)
                    for p in permutations(areas, 2)]
        day = aggregate_day(paths + adjacent)
        self.assertLessEqual(len(day['routes']), 64)
        result = report(paths + adjacent)
        self.assertGreaterEqual(sum(len(p['steps']) > 2 for p in result['paths']), 4)
        self.assertGreaterEqual(sum(len(p['steps']) == 2 for p in result['paths']), 4)
        self.assertLessEqual(len(result['paths']), 14)
        self.assertEqual(result['views'], 20 * len(adjacent))

    def test_invalid_paths_are_excluded_before_aggregation(self):
        rows = [event('route', previous=p) for p in
                ('home', 'home/private', 'home//work', 'home/work/labs/history/faq',
                 'home/today', 'home/home', '')]
        rows += [event('route', previous='home/work', area='PRIVATE'),
                 event('route', previous='home/work', ms=1)]
        result = report(rows)
        self.assertEqual(result['paths'], [])
        self.assertTrue(result['empty'])

    def test_error_categories_and_recommendations_are_grounded(self):
        rows = [event('error', previous=kind) for kind in
                ('validation', 'conflict', 'temporary', 'other', '', 'PRIVATE')]
        result = report(rows, rows, rows)
        self.assertEqual(result['errors'], 18)
        self.assertEqual({e['kind']: e['count'] for e in result['error_types']},
                         {'validation': 3, 'conflict': 3, 'temporary': 3, 'other': 9})
        self.assertEqual(result['recommendations'], [])
        self.assertNotIn('PRIVATE', markdown(result))
        self.assertIn('版本冲突', markdown(result))
        self.assertNotIn('0%', markdown(result))
        result = report(*[[event('flow')] * 2 + rows + [event('error', previous='conflict')]
                          for _ in range(3)])
        self.assertTrue(any('版本' in e['suggestion'] for e in result['recommendations']))
        self.assertTrue(any('跨板计数' in e['label'] for e in result['recommendations']))

    def test_duration_histogram_handles_odd_and_even_medians(self):
        rows = [event('finish', ms=seconds * 1000) for seconds in (8, 10, 6, 50)]
        self.assertEqual(report(rows)['actions'][0]['median_ms'], 9000)
        self.assertEqual(report(rows[:3])['actions'][0]['median_ms'], 8000)
        self.assertIsNone(report([event('finish', ms=0)] * 5)['actions'][0]['median_ms'])


if __name__ == '__main__':
    unittest.main()
