"""Read the GA4 session attached to an accepted inquiry. Never query by time alone."""
import re
from datetime import date, datetime, timedelta, timezone
from urllib.error import URLError

from organic_journey import PROPERTY, VANCOUVER, exact, read_google

KEY = 'customEvent:inquiry_match_key'
DIMS = [KEY, 'landingPage', 'sessionSource', 'sessionMedium', 'sessionDefaultChannelGroup', 'sessionCampaignName']
METRICS = ['sessions', 'eventCount']


def channel(source, medium, group, campaign):
    if any(v in ('', '(not set)', '(other)') for v in (source, medium, group)):
        return None
    if re.search(r'(?:^|[-_ ])(?:gbp|gmb|maps)(?:$|[-_ ])', campaign, re.I):
        return 'Google Maps'
    if (source, medium, group) == ('google', 'organic', 'Organic Search'):
        return 'Google organic'
    if group.startswith('Paid ') or group in ('Display', 'Cross-network'):
        return 'Paid'
    if (source, medium, group) == ('(direct)', '(none)', 'Direct'):
        return 'Direct'
    if group == 'Referral':
        return 'Other referral'
    if group == 'Organic Search' and source != 'google':
        return 'Other organic search'
    return None if group in ('Unassigned', 'Organic Search') else 'Other campaign'


def private_visits(data, read=read_google, now=None):
    keys = data.get('keys')
    if set(data) != {'report', 'day', 'keys'} or not isinstance(keys, list) or not 1 <= len(keys) <= 16 or not all(
            isinstance(k, str) and re.fullmatch(r'iq_[a-f0-9]{64}', k) for k in keys):
        return {'error': 'Invalid inquiry lookup.'}, 400
    try:
        day = date.fromisoformat(data['day'])
        if day.isoformat() != data['day'] or not date(2026, 11, 29) <= day <= (now or datetime.now(timezone.utc)).astimezone(VANCOUVER).date():
            raise ValueError()
    except (TypeError, ValueError):
        return {'error': 'Invalid inquiry date.'}, 400
    result = {'report': 'privateInquiryVisits', 'property': PROPERTY, 'day': day.isoformat(), 'matches': {}}
    # Allow for the email crossing midnight and differences in the GA property time zone.
    today = (now or datetime.now(timezone.utc)).astimezone(VANCOUVER).date()
    dates = {'startDate': (day - timedelta(days=1)).isoformat(), 'endDate': min(today, day + timedelta(days=1)).isoformat()}
    filters = [exact('eventName', 'private_inquiry_accepted'), exact('hostName', 'starsoccer.ca'),
               {'notExpression': exact('sessionCampaignName', 'search_hq_test')},
               {'filter': {'fieldName': KEY, 'inListFilter': {'values': keys, 'caseSensitive': True}}}]
    report = {'dateRanges': [dates], 'dimensionFilter': {'andGroup': {'expressions': filters}},
              'dimensions': [{'name': x} for x in DIMS], 'metrics': [{'name': x} for x in METRICS], 'limit': '1000'}
    try:
        raw, = read({'requests': [report]})
        meta = raw['metadata']
        rows = raw.get('rows', [])
        if (not isinstance(meta, dict) or any(meta.get(k) for k in ('subjectToThresholding', 'dataLossFromOtherRow',
                'samplingMetadatas', 'schemaRestrictionResponse')) or raw.get('rowCount', 0) != len(rows)
                or [h['name'] for h in raw['dimensionHeaders']] != DIMS or [h['name'] for h in raw['metricHeaders']] != METRICS):
            raise ValueError()
        matches = result['matches']
        for row in rows:
            key, path, source, medium, group, campaign = [v['value'] for v in row['dimensionValues']]
            if key not in keys:
                raise ValueError()
            if key in matches or [v['value'] for v in row['metricValues']] != ['1', '1']:
                matches[key] = {'status': 'ambiguous'}
                continue
            safe_path = path if re.fullmatch(r'/(?:[a-z0-9-]+\.html)?', path) else None
            matches[key] = {'status': 'matched', 'path': safe_path, 'source': channel(source, medium, group, campaign)}
        return result, 200
    except (URLError, TimeoutError, KeyError, IndexError, TypeError, ValueError, OSError):
        return {'error': 'Google Analytics evidence is unavailable.'}, 502
