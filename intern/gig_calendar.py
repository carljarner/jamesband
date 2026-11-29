"""The gigs as an iCalendar feed people can subscribe to from their own
calendar apps (Apple Calendar, Google Calendar, Outlook).

Calendar apps can't log in, so the feed lives at a secret link
(/public/calendar/<token>.ics). The token is made once and kept on the data
disk; deleting calendar/token.json makes a new link and cuts off everyone
subscribed to the old one.
"""

import secrets
from datetime import date, datetime, timedelta, timezone

import data_store

TOKEN_PATH = "calendar/token.json"

# The feed only covers gigs from the day it was added onward: the band didn't
# want their whole gig history imported into everyone's calendars. A fixed
# date (not "today") so gigs stay in the calendar after they've happened.
CALENDAR_START = "2026-11-29"

CALENDAR_NAME = "James Band gigs"


def feed_token() -> str:
    stored = data_store.load_json(TOKEN_PATH, default=None) or {}
    token = stored.get("token")
    if not token:
        token = secrets.token_urlsafe(24)
        data_store.save_json(TOKEN_PATH, {"token": token})
    return token


def _escape(text: str) -> str:
    return (
        str(text)
        .replace("\\", "\\\\")
        .replace(";", "\\;")
        .replace(",", "\\,")
        .replace("\r\n", "\\n")
        .replace("\n", "\\n")
        .replace("\r", "\\n")
    )


def _fold(line: str) -> str:
    """Split a content line into pieces of at most 75 octets, continued with
    a leading space (RFC 5545 3.1), never cutting a UTF-8 character in two."""
    pieces = []
    current = ""
    limit = 75
    for char in line:
        if len((current + char).encode("utf-8")) > limit:
            pieces.append(current)
            current = char
            limit = 74  # continuation lines start with a space
        else:
            current += char
    pieces.append(current)
    return "\r\n ".join(pieces)


def build_ics(gigs: list[dict], base_url: str) -> str:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//James Band//Intern gigs//DA",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        f"X-WR-CALNAME:{_escape(CALENDAR_NAME)}",
        "X-WR-TIMEZONE:Europe/Copenhagen",
        "REFRESH-INTERVAL;VALUE=DURATION:PT6H",
        "X-PUBLISHED-TTL:PT6H",
    ]
    for gig in sorted(gigs, key=lambda g: g.get("date", "")):
        if gig.get("date", "") < CALENDAR_START:
            continue
        try:
            day = date.fromisoformat(gig["date"])
        except (KeyError, ValueError):
            continue
        venue = (gig.get("venue") or "").strip()
        details = []
        if gig.get("lineup"):
            details.append(f"Lineup: {gig['lineup']}")
        if gig.get("notes"):
            details.append(gig["notes"])
        details.append(f"{base_url}/gigs/{gig['id']}")
        lines += [
            "BEGIN:VEVENT",
            f"UID:{gig['id']}@intern.jamesband.dk",
            f"DTSTAMP:{stamp}",
            f"DTSTART;VALUE=DATE:{day.strftime('%Y%m%d')}",
            f"DTEND;VALUE=DATE:{(day + timedelta(days=1)).strftime('%Y%m%d')}",
            f"SUMMARY:{_escape(f'James Band: {venue}' if venue else 'James Band gig')}",
            f"DESCRIPTION:{_escape(chr(10).join(details))}",
            "TRANSP:TRANSPARENT",
            "END:VEVENT",
        ]
    lines.append("END:VCALENDAR")
    return "".join(_fold(line) + "\r\n" for line in lines)
