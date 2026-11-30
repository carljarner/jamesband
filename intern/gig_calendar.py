"""The gigs as an iCalendar feed people can subscribe to from their own
calendar apps (Apple Calendar, Google Calendar, Outlook).

The feed is public (/gigs.ics, no login, since calendar apps can't log in),
so it only carries each gig's date, start time and venue. Lineup and notes
stay behind the login.
"""

import re
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

# The feed only covers gigs from the day it was added onward: the band didn't
# want their whole gig history imported into everyone's calendars. A fixed
# date (not "today") so gigs stay in the calendar after they've happened.
CALENDAR_START = "2026-11-29"

CALENDAR_NAME = "James Band gigs"
LOCAL_TZ = ZoneInfo("Europe/Copenhagen")
END_OF_DAY = "23:59"
TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


def clean_time(value: str) -> str:
    """'' or 'HH:MM'; raises ValueError for anything else."""
    value = (value or "").strip()[:5]
    if value and not TIME_RE.match(value):
        raise ValueError("The start time must look like 20:00.")
    return value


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


def _utc(day: date, hhmm: str) -> datetime:
    local = datetime.combine(day, time.fromisoformat(hhmm), tzinfo=LOCAL_TZ)
    return local.astimezone(timezone.utc)


def _when(day: date, start: str) -> list[str]:
    """DTSTART/DTEND lines: an all-day event without a start time, otherwise
    from the start time to 23:59 that day (the band doesn't track end times)."""
    if not start:
        return [
            f"DTSTART;VALUE=DATE:{day.strftime('%Y%m%d')}",
            f"DTEND;VALUE=DATE:{(day + timedelta(days=1)).strftime('%Y%m%d')}",
        ]
    fmt = "%Y%m%dT%H%M%SZ"
    return [
        f"DTSTART:{_utc(day, start).strftime(fmt)}",
        f"DTEND:{_utc(day, max(start, END_OF_DAY)).strftime(fmt)}",
    ]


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
            start = clean_time(gig.get("start_time", ""))
        except (KeyError, ValueError):
            continue
        venue = (gig.get("venue") or "").strip()
        lines += [
            "BEGIN:VEVENT",
            f"UID:{gig['id']}@intern.jamesband.dk",
            f"DTSTAMP:{stamp}",
            *_when(day, start),
            f"SUMMARY:{_escape(f'James Band: {venue}' if venue else 'James Band gig')}",
            f"URL:{base_url}/gigs/{gig['id']}",
            "END:VEVENT",
        ]
    lines.append("END:VCALENDAR")
    return "".join(_fold(line) + "\r\n" for line in lines)
