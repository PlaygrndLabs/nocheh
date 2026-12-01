# ADR-0336: A reminder time from a chat carries its offset

<status>
Accepted on 2026-12-01. Fixes a gap found by the real-model live chat run. Amends how
[ADR-0167](0167-tasks-like-a-notion-table.md) reads reminder times from a chat; keeps the
local-time line of [ADR-0288](0288-one-agent-session-per-chat-per-day.md) and adds its offset.
</status>

## Context

The tasks tool took reminder times with or without a UTC offset. A time without one was read
in the owner's time zone.

In a group the agent sees two clocks: the group message line gives the time a message was
sent in UTC (ADR-0222), and the turn's local-time line gives it in the owner's zone. In the live
chat run a member asked in a group to be reminded in 3 minutes. The model took the UTC time,
sent it without an offset, and Nocheh read it in the owner's zone, 12 hours away in that test.
The reminder was saved 12 hours late, and the agent told the member it was set. Any owner zone
other than UTC shifts such a time the same way, and a time that lands in the past is refused,
so the member is asked again for no reason.

## Decision

1. In a chat turn (any chat, scheduled runs and approved cards included), every reminder time
   carries its offset: `Z` or `±HH:MM`. A time without one is refused as
   `invalid_task_reminder`, and the tool's note says to send the offset. Nothing is saved at a
   guessed time.
2. The local-time line shows the zone's offset too:
   `[Local time: Thursday, 26 November 2026, 05:57 (Asia/Tokyo, UTC+09:00)]`.
3. The tasks tool says to use the offset the local-time line's zone has on that day, or `Z` for
   a time read in UTC, such as a group message line's.
4. The dashboard still sends wall-clock times read in the owner's zone. The members' app already
   sends offsets (ADR-0265 D9).

## Consequences

- A reminder set in a chat comes at the moment the agent meant, whichever clock it read.
- A model that leaves the offset out gets one refusal and sends the time again with it.
- A time across a daylight-saving change needs the offset of that day; the local-time line
  shows today's.
