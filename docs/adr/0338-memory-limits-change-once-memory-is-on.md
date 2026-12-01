# ADR-0338: Memory limits change once memory is on

<status>
Accepted on 2026-12-01 (the owner approved the change). Found while checking live memory: the dashboard could not change either memory spending
limit, and memory search stayed on its $5 trial for good. Amends [ADR-0077](0077-exhausted-pilot-honcho-acceptance-budget.md)
and [ADR-0078](0078-owner-honcho-budget-control.md); [ADR-0279](0279-memory-thinking-has-a-dollar-limit.md) holds.
</status>

## Context

ADR-0078 lets the owner change the memory search limit only after Honcho is verified and attached, and ADR-0279's
thinking limit follows the same rule. "Verified" is set only by a live acceptance run on detached memory. Since the
owner turned memory on by default (2026-10-23), memory attaches at startup and no install runs that check, so
`verified` stays false:

- Both "Change" buttons on Memory › Limits stay hidden, and the server refuses with `honcho_budget_requires_accepted_memory`.
- Memory search keeps the $5 trial, counted over the install's whole life. `honcho monthly` needs `verified` too.
  When the trial runs out, memory search stops and nothing can lift it.

## Decision

1. **Attached is enough.** The owner can change the memory search limit and the memory thinking limit whenever
   long-term memory is on. `honcho monthly` also needs only attached memory. Detached memory keeps ADR-0077's
   exhausted-trial rule.
2. **The first search limit ends the trial.** On the $5 trial, setting a memory search limit switches the meter to
   monthly limits in the same step (`set_monthly_limit(..., end_trial=True)`). The month's window starts then. A
   refused change leaves the trial as it was.
3. The card says what applies: "Memory search has a one-time trial limit of $5 until you set a monthly limit."

## Consequences

- Nothing changes until the owner sets a limit. A new install still starts on the $5 trial.
- The live acceptance check and `verified` stay as they are; they no longer gate anything the owner uses.
- Checks: `services/hermes/test_honcho_budget.py`, `services/honcho/test_meter.py`, `services/honcho/test_setup.py`.
