import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'services' / 'search-hq'))
from private_visits import DIMS, METRICS, private_visits


class PrivateVisitTest(unittest.TestCase):
    key = 'iq_' + 'a' * 64
    payload = {'report': 'privateInquiryVisits', 'keys': [key], 'day': '2026-12-01'}
    now = datetime(2026, 12, 4, tzinfo=timezone.utc)

    def lookup(self, dims=None, metrics=('1', '1'), copies=1, metadata=None):
        values = [self.key, '/program-private-small-group.html', 'google', 'organic', 'Organic Search', '(organic)']
        for index, override in (dims or {}).items():
            values[index] = override
        row = {'dimensionValues': [{'value': v} for v in values], 'metricValues': [{'value': v} for v in metrics]}
        def read(body):
            q, = body['requests']
            self.assertEqual(q['dateRanges'], [{'startDate': '2026-11-30', 'endDate': '2026-12-02'}])
            f = q['dimensionFilter']['andGroup']['expressions']
            self.assertEqual(f[0]['filter']['stringFilter']['value'], 'private_inquiry_accepted')
            self.assertEqual(f[1]['filter']['stringFilter']['value'], 'starsoccer.ca')
            self.assertEqual(f[-1]['filter']['inListFilter']['values'], [self.key])
            return [{'dimensionHeaders': [{'name': n} for n in DIMS], 'metricHeaders': [{'name': n} for n in METRICS],
                     'metadata': metadata or {}, 'rows': [row] * copies, 'rowCount': copies}]
        return private_visits(self.payload, read=read, now=self.now)

    def test_verified_and_exclusions(self):
        self.assertEqual(self.lookup()[0]['matches'][self.key], {'status': 'matched', 'path': '/program-private-small-group.html', 'source': 'Google organic'})
        for overrides, expected in [({5: 'gbp-local'}, 'Google Maps'), ({3: 'cpc', 4: 'Paid Search'}, 'Paid'),
                                    ({2: '(not set)'}, None), ({2: 'bing'}, 'Other organic search')]:
            self.assertEqual(self.lookup(overrides)[0]['matches'][self.key]['source'], expected)
        self.assertIsNone(self.lookup({1: '/page?secret'})[0]['matches'][self.key]['path'])

    def test_missing_ambiguous_and_incomplete(self):
        self.assertEqual(self.lookup(copies=0)[0]['matches'], {})
        for opts in ({'copies': 2}, {'metrics': ('2', '2')}, {'metrics': ('1', '2')}):
            self.assertEqual(self.lookup(**opts)[0]['matches'][self.key]['status'], 'ambiguous')
        self.assertEqual(self.lookup(metadata={'subjectToThresholding': True})[1], 502)
        self.assertEqual(self.lookup({0: 'unrequested'})[1], 502)
        self.assertEqual(private_visits({**self.payload, 'keys': ['family@example.invalid']}, now=self.now)[1], 400)

if __name__ == '__main__':
    unittest.main()
