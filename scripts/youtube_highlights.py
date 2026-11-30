"""Find signed-out Canadian match highlights on DAZN Football's official YouTube channel."""
import json
import re
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from urllib.error import HTTPError

from uefa_highlights import match_key, normalized_team

CHANNEL = "UCSZ21xyG8w_33KriMM69IxQ"
PLAYLIST = "PLRnudrgaT-tc"
PLAYLIST_FEED = "https://www.youtube.com/feeds/videos.xml?playlist_id=" + PLAYLIST
CHANNEL_FEED = "https://www.youtube.com/feeds/videos.xml?channel_id=" + CHANNEL
PLAYLIST_PAGE = "https://www.youtube.com/playlist?list=" + PLAYLIST + "&hl=en&gl=CA"
# Leave the region unset so a denial in Canada can be distinguished from
# an overseas runner blocked by the broadcaster's territorial rights.
WATCH = "https://www.youtube.com/watch?v={}&hl=en"
VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{11}")
ALIASES = {"psg": "paris saint germain", "man city": "manchester city",
           "bvb": "borussia dortmund", "b dortmund": "borussia dortmund"}
MAX_VIDEOS = 48


def player_json(page, name):
    assignment = re.search(r"\b" + name + r"\s*=\s*", page)
    if not assignment:
        return {}
    result, _ = json.JSONDecoder().raw_decode(page, assignment.end())
    return result if isinstance(result, dict) else {}


def team(name):
    normalized = normalized_team(name)
    return ALIASES.get(normalized, normalized)


def title_matches(title, fixture):
    # DAZN's full-match highlights use a structured title. Requiring complete
    # team names and the actual competition section excludes previews, Shorts,
    # post-match interviews and women's/youth competitions with the same clubs.
    if not isinstance(title, str):
        return False
    sections = [part.strip().casefold() for part in title.split("|")]
    if len(sections) < 2 or sections[1] not in {"uefa champions league highlights",
                                               "uefa champions league extended highlights"}:
        return False
    teams = re.split(r"\s+v(?:s)?\.?\s+", sections[0])
    if len(teams) != 2 or [team(n) for n in teams] != [team(fixture["home"]), team(fixture["away"])]:
        return False
    day = date.fromisoformat(fixture["date"])
    season = day.year - (day.month < 7)
    for section in sections[2:]:
        if re.fullmatch(r"(?:matchday|league phase|round of|leg)\s*\d*|(?:first|second) leg|(?:quarter|semi)[ -]?finals?|final|knockout (?:phase )?play-offs?", section):
            continue
        years = re.fullmatch(r"(\d{4})\s*[-/–]\s*(\d{2}|\d{4})", section)
        if not years or int(years[1]) != season or years[2] not in {str(season+1), str(season+1)[2:]}:
            return False
    return True


def date_matches(publication, fixture):
    if not isinstance(publication, str):
        return False
    try:
        elapsed = date.fromisoformat(publication[:10]) - date.fromisoformat(fixture["date"])
        return 0 <= elapsed.days <= 2
    except ValueError:
        return False


def feed_entries(xml):
    tree = ET.fromstring(xml)
    if tree.findtext("{*}channelId") not in (None, CHANNEL):
        return []
    return [(entry.findtext("{*}videoId"), entry.findtext("{*}title"), entry.findtext("{*}published"))
            for entry in tree.findall("{*}entry")[:30] if entry.findtext("{*}channelId") == CHANNEL]


def playlist_entries(page):
    # The official playlist has more than 15 uploads on a busy matchday; its
    # first public page also contains games that have rolled out of Atom.
    data = player_json(page, "ytInitialData")
    stack = [data.get("contents")]
    entries = []
    while stack and len(entries) < 100:
        value = stack.pop()
        if isinstance(value, list):
            stack.extend(reversed(value))
        elif isinstance(value, dict):
            if "lockupViewModel" in value:
                video = value["lockupViewModel"]
                title = video.get("metadata", {}).get("lockupMetadataViewModel", {}).get("title", {})
                if video.get("contentType") == "LOCKUP_CONTENT_TYPE_VIDEO":
                    entries.append((video.get("contentId"), title.get("content"), None))
            else:
                stack.extend(value.values())
    return entries


def visible_reason(status):
    screen = status.get("errorScreen", {})
    error = screen.get("playerErrorMessageRenderer", {})
    interstitial = screen.get("playerInterstitialRenderer", {}).get("content", {}).get("interstitialViewModel", {})
    parts = [status.get("reason", ""), interstitial.get("title", {}).get("content", ""),
             interstitial.get("description", {}).get("content", "")]
    for key in ("reason", "subreason"):
        text = error.get(key, {})
        parts.append(text.get("simpleText", ""))
        parts.extend(run.get("text", "") for run in text.get("runs", []))
    return " ".join(parts).lower().replace("’", "'")


def video_status(page, video_id, fixture):
    """Return True for a verified upload, False for a rejection, or None if unverifiable."""
    data = player_json(page, "ytInitialPlayerResponse")
    details = data.get("videoDetails", {})
    meta = data.get("microformat", {}).get("playerMicroformatRenderer", {})
    status = data.get("playabilityStatus", {})
    allowed = meta.get("availableCountries")
    # Even a previously verified ID must be dropped on an explicit restriction.
    if (allowed is not None and (not isinstance(allowed, list) or "CA" not in allowed)
            or details.get("isPrivate") or details.get("isLiveContent") or details.get("isUpcoming")
            or meta.get("liveBroadcastDetails") or meta.get("isUnlisted") or meta.get("isFamilySafe") is False):
        return False
    if (details.get("videoId", video_id) != video_id or details.get("channelId", CHANNEL) != CHANNEL
            or meta.get("externalChannelId", CHANNEL) != CHANNEL
            or ("title" in details and not title_matches(details["title"], fixture))
            or ("publishDate" in meta and not date_matches(meta["publishDate"], fixture))):
        return False
    reason = visible_reason(status)
    if status.get("status") == "LOGIN_REQUIRED" and "confirm you're not a bot" in reason:
        return None
    verified = (details.get("videoId") == video_id and details.get("channelId") == CHANNEL
                and title_matches(details.get("title"), fixture) and date_matches(meta.get("publishDate"), fixture)
                and isinstance(allowed, list) and "CA" in allowed)
    if status.get("status") == "OK":
        return verified
    if status.get("status") == "UNPLAYABLE" and ("not made this video available in your country" in reason
                                                or "video is not available in your country" in reason):
        config = re.search(r'\bytcfg\.set\(\s*(?=\{)', page)
        region = json.JSONDecoder().raw_decode(page, config.end())[0].get("GL") if config else None
        if region == "CA":
            return False
        if verified:
            return True
        # A foreign denial sometimes omits the metadata. Only an independent
        # prior Canadian verification can cover that uncertainty.
        if isinstance(region, str) and re.fullmatch(r"[A-Z]{2}", region):
            return None
    return False


def discover_highlights(items, download, candidates=None):
    """Return exact match keys mapped to verified YouTube IDs.

    Candidates may only be IDs already verified for the exact fixture. Temporary
    network failures, explicit bot challenges and inconclusive foreign geo blocks
    may retain it. A caller must not independently restore rejected cached IDs.
    """
    if not items:
        return {}
    candidates = candidates or {}
    choices = {match_key(item): [] for item in items}
    for key in choices:
        prior = candidates.get(key)
        if isinstance(prior, str) and VIDEO_ID.fullmatch(prior):
            choices[key].append(prior)

    for url, read in ((PLAYLIST_FEED, feed_entries), (CHANNEL_FEED, feed_entries),
                      (PLAYLIST_PAGE, playlist_entries)):
        try:
            entries = read(download(url))
        except (OSError, ValueError, ET.ParseError, TypeError, AttributeError):
            continue
        for video_id, title, published in entries:
            if not isinstance(video_id, str) or not VIDEO_ID.fullmatch(video_id):
                continue
            for item in items:
                videos = choices[match_key(item)]
                if (len(videos) < 3 and video_id not in videos and title_matches(title, item)
                        and (published is None or date_matches(published, item))):
                    videos.append(video_id)

    # An ambiguous fixture must not inherit a clip just because its title
    # names the same two teams. Re-check even previously known uploads.
    requests = {}
    for rank in range(3):
        for item in items:
            videos = choices[match_key(item)]
            if rank < len(videos):
                requests.setdefault(videos[rank], []).append(item)

    def verify(pair):
        video_id, matches = pair
        if len(matches) != 1:
            return None
        fixture = matches[0]
        try:
            verdict = video_status(download(WATCH.format(video_id)), video_id, fixture)
        except HTTPError as error:
            verdict = None if error.code in {403, 408, 429} or error.code >= 500 else False
        except OSError:
            verdict = None
        except (ValueError, TypeError, AttributeError, KeyError):
            verdict = False
        key = match_key(fixture)
        if verdict or (verdict is None and candidates.get(key) == video_id):
            return key, video_id, verdict is True
        return None

    found = {}
    retained = {}
    with ThreadPoolExecutor(max_workers=4) as pool:
        for result in pool.map(verify, list(requests.items())[:MAX_VIDEOS]):
            if result:
                key, video_id, confirmed = result
                (found if confirmed else retained).setdefault(key, video_id)
    return retained | found
