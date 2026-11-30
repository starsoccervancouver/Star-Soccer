"""Offline regressions for the official YouTube matchday source."""
import json
import sys
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path
from urllib.error import HTTPError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import youtube_highlights as yt

CITY = {"home": "Manchester City", "away": "SSC Napoli ", "date": "2026-11-24", "goals": [2, 2]}
ID = "videoId0001"
TITLE = "Man City vs Napoli | UEFA Champions League Highlights | Matchday 5 | 2026-2027"
KEY = yt.match_key(CITY)
PUBLISHED = "2026-11-24T23:00:00Z"


def feed(entries, channel=yt.CHANNEL):
    root = ET.Element("feed", {"xmlns": "http://www.w3.org/2005/Atom",
                               "xmlns:yt": "http://www.youtube.com/xml/schemas/2015"})
    ET.SubElement(root, "yt:channelId").text = channel
    for video_id, title, published in entries:
        entry = ET.SubElement(root, "entry")
        for tag, value in (("yt:channelId", channel), ("yt:videoId", video_id),
                           ("title", title), ("published", published)):
            ET.SubElement(entry, tag).text = value
    return ET.tostring(root, encoding="unicode")


def playlist(entries):
    rows = [{"lockupViewModel": {"contentType": "LOCKUP_CONTENT_TYPE_VIDEO", "contentId": video_id,
                                 "metadata": {"lockupMetadataViewModel": {"title": {"content": title}}}}}
            for video_id, title in entries]
    return "var ytInitialData = " + json.dumps({"contents": rows}) + ";</script>"


def watch(video_id=ID, title=TITLE, status=None, details=None, meta=None):
    data = {"videoDetails": {"videoId": video_id, "channelId": yt.CHANNEL, "title": title, **(details or {})},
            "microformat": {"playerMicroformatRenderer": {"publishDate": PUBLISHED,
                            "externalChannelId": yt.CHANNEL, "availableCountries": ["CA", "NZ"], **(meta or {})}},
            "playabilityStatus": {"status": "OK"} if status is None else status}
    return "<script>var ytInitialPlayerResponse = " + json.dumps(data) + ";</script>"


def lookup(pages=None, previous=None, items=None):
    pages = {yt.PLAYLIST_FEED: feed([(ID, TITLE, PUBLISHED)]), yt.CHANNEL_FEED: feed([]),
             yt.PLAYLIST_PAGE: playlist([]), yt.WATCH.format(ID): watch(), **(pages or {})}
    calls = []

    def download(url):
        calls.append(url)
        value = pages[url]
        if isinstance(value, Exception):
            raise value
        return value

    return yt.discover_highlights([CITY] if items is None else items, download, candidates=previous), calls


class YoutubeMatchdayTests(unittest.TestCase):
    def test_discovers_dated_upload_from_either_feed_or_playlist(self):
        self.assertEqual(lookup()[0], {KEY: ID})
        for listings in ({yt.CHANNEL_FEED: feed([(ID, TITLE, PUBLISHED)])},
                         {yt.PLAYLIST_PAGE: playlist([(ID, TITLE)])}):
            with self.subTest(listings=list(listings)):
                self.assertEqual(lookup({yt.PLAYLIST_FEED: feed([]), **listings})[0], {KEY: ID})
        found, calls = lookup({yt.PLAYLIST_FEED: feed([(ID, TITLE, PUBLISHED)], "wrong")})
        self.assertEqual(found, {})
        self.assertNotIn(yt.WATCH.format(ID), calls)
        first_channel = "<yt:channelId>" + yt.CHANNEL + "</yt:channelId>"
        entry_author_only = feed([(ID, TITLE, PUBLISHED)]).replace(first_channel, "", 1)
        self.assertEqual(lookup({yt.PLAYLIST_FEED: entry_author_only})[0], {KEY: ID})

    def test_complete_teams_competition_and_season(self):
        psg = dict(CITY, home="Paris St. Germain", away="AS Rom")
        arsenal = dict(CITY, home="FC Arsenal", away="Borussia Dortmund")
        self.assertTrue(yt.title_matches(TITLE.replace("Man City vs Napoli", "PSG vs Roma"), psg))
        self.assertTrue(yt.title_matches(TITLE.replace("Man City vs Napoli", "Arsenal vs BVB"), arsenal))
        for wrong in ("Man City vs Napoli Women", "Man City U19 vs Napoli", "Napoli vs Man City",
                      "Manchester United vs Napoli", "Man City vs Napoli II"):
            self.assertFalse(yt.title_matches(TITLE.replace("Man City vs Napoli", wrong), CITY))
        for wrong in ("UEFA Women's Champions League Highlights", "UEFA Youth League Highlights",
                      "UEFA Champions League Preview", "UEFA Champions League Highlights Reaction"):
            self.assertFalse(yt.title_matches(TITLE.replace("UEFA Champions League Highlights", wrong), CITY))
        self.assertFalse(yt.title_matches(TITLE.replace("2026-2027", "2025-2026"), CITY))

    def test_cached_video_is_dropped_on_mismatch_or_restriction(self):
        invalid = [watch(video_id="videoId0009"), watch(title=TITLE.replace("Napoli", "Liverpool")),
                   watch(details={"channelId": "someone-else"}), watch(details={"isLiveContent": True}),
                   watch(details={"isPrivate": True}), watch(meta={"isUnlisted": True}),
                   watch(meta={"isFamilySafe": False}), watch(meta={"availableCountries": ["US"]}),
                   watch(meta={"publishDate": "2026-11-23"}), watch(meta={"publishDate": "2026-11-27"}),
                   watch(status={"status": "LOGIN_REQUIRED", "reason": "Sign in to confirm your age"}),
                   watch(status={"status": "LOGIN_REQUIRED", "reason": "Join this channel for members-only content"}),
                   watch(status={"status": "UNPLAYABLE", "reason": "The uploader removed this video"}),
                   watch(status={"status": "LIVE_STREAM_OFFLINE"}), "This video is unavailable",
                   HTTPError(yt.WATCH.format(ID), 404, "Removed", None, None)]
        for index, page in enumerate(invalid):
            with self.subTest(case=index):
                self.assertEqual(lookup({yt.WATCH.format(ID): page}, previous={KEY: ID})[0], {})

    def test_country_specific_block_requires_explicit_canadian_availability(self):
        geographic = {"status": "UNPLAYABLE", "reason": "Video unavailable",
                      "errorScreen": {"playerInterstitialRenderer": {"content": {"interstitialViewModel": {
                          "description": {"content": "The uploader has not made this video available in your country"}}}}}}
        self.assertEqual(lookup({yt.WATCH.format(ID): watch(status=geographic)})[0], {KEY: ID})
        for countries in (["US"], None):
            self.assertEqual(lookup({yt.WATCH.format(ID): watch(status=geographic, meta={"availableCountries": countries})})[0], {})
        self.assertEqual(lookup({yt.WATCH.format(ID): watch(status={"status": "UNPLAYABLE", "reason": "Video unavailable"})})[0], {})
        incomplete = "var ytInitialPlayerResponse = " + json.dumps({"playabilityStatus": geographic})
        for region, expected in (("US", {KEY: ID}), ("CA", {}), (None, {})):
            with self.subTest(region=region):
                config = "ytcfg.set(" + json.dumps({"GL": region}) + ");"
                self.assertEqual(lookup({yt.WATCH.format(ID): config + incomplete}, previous={KEY: ID})[0], expected)
                self.assertEqual(lookup({yt.WATCH.format(ID): config + incomplete})[0], {})
        self.assertEqual(lookup({yt.WATCH.format(ID): 'ytcfg.set({"GL":"CA"});' + watch(status=geographic)},
                                previous={KEY: ID})[0], {})

    def test_transient_failure_only_keeps_the_exact_previously_verified_id(self):
        bot = watch(status={"status": "LOGIN_REQUIRED", "reason": "Sign in to confirm you’re not a bot"})
        for response in (OSError("timeout"), HTTPError("", 429, "throttled", None, None), bot):
            with self.subTest(response=str(response)[:40]):
                pages = {yt.WATCH.format(ID): response}
                self.assertEqual(lookup(pages)[0], {})
                self.assertEqual(lookup(pages, previous={KEY: ID})[0], {KEY: ID})
        self.assertEqual(lookup({yt.PLAYLIST_FEED: OSError("down"), yt.PLAYLIST_PAGE: "<html>"},
                                previous={KEY: ID})[0], {KEY: ID})

    def test_deduplicates_requests_and_replaces_an_ineligible_cached_clip(self):
        previous_id = "videoId0002"
        found, calls = lookup({yt.CHANNEL_FEED: feed([(ID, TITLE, PUBLISHED)]),
                               yt.PLAYLIST_PAGE: playlist([(ID, TITLE)]),
                               yt.WATCH.format(previous_id): watch(video_id=previous_id, meta={"availableCountries": ["US"]})},
                              previous={KEY: previous_id})
        self.assertEqual(found, {KEY: ID})
        self.assertEqual(calls.count(yt.WATCH.format(ID)), 1)
        self.assertEqual(lookup({yt.WATCH.format(previous_id): OSError("timeout")},
                                previous={KEY: previous_id})[0], {KEY: ID})
        self.assertEqual(lookup(items=[CITY, dict(CITY, home="Man City")])[0], {})


if __name__ == "__main__":
    unittest.main()
