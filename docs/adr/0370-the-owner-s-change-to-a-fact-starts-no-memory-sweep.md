# ADR-0370: The owner's change to a Fact starts no memory sweep

<status>
Proposed on 2026-12-11, after a read-only check of a running install found that retiring 3 Facts and 1 People claim
forgot 12 earlier Honcho writes (50 Honcho conclusions) and learned 8 old messages again, which saved 9 repeated or
unwanted Facts and claims. Accepted once the owner merges it. Extends
[ADR-0361](0361-a-reworded-fact-starts-no-memory-sweep.md) (a reworded Fact starts no sweep) and
[ADR-0223](0223-answering-a-suggestion-card-does-not-pause-memory.md) (owner changes that make no write invalid do not
pause memory); keeps [ADR-0348](0348-each-message-is-learned-once-and-names-its-sender.md).
</status>

## Context

- The owner's correction or retirement of a learned Fact moved the guard epoch and asked for a Honcho correction sweep
  and an archive pass. So did the owner's correction or retirement of a People claim, which also paused memory until
  the sweep finished.
- Neither pass has anything to do for such a change: Facts and claims are never written to Honcho (ADR-0348), and no
  message's write or learning rests on them. A learning job or notes review bound to the earlier epoch renews itself.
- A full pass still acts on anything else that changed since the last one. On the running install, the first full pass
  after [ADR-0365](0365-an-edit-that-changes-nothing-leaves-memory-alone.md) went live came from the owner retiring
  items. It found 12 edits that only changed Telegram's edit time, which no longer count as revisions, so it forgot their
  writes, wrote 8 of their original messages again and learned those again. Learning them again repeated Facts and
  claims already saved. The owner saw a retirement cost money and add new items.

## Decision

```
owner corrects or retires a Fact  ──► epoch +1 ──► no Honcho sweep, no archive pass
owner corrects or retires a claim ──► epoch +1 ──► no Honcho sweep, no archive pass, no memory pause
any other owner change            ──► epoch +1 ──► Honcho sweep + archive pass, as before
```

1. `revokeBeforePublication` asks for no Honcho or memory review refresh for a learned memory publication (the owner's
   correction of a Fact). The epoch, the invalidation of the Fact and the kept Hermes notes are unchanged.
2. `OwnerCommands.run` takes `refresh: false`: the command moves the epoch but asks for no refresh, and its receipt holds
   no memory. The owner's claim correction passes it.

## Consequences

- Retiring or rewording a Fact or claim changes only that item: no old message is written or learned again, nothing is
  spent, and memory never pauses for it.
- Replies read the change at once, as before: the epoch still moves.
- The epoch is not quiet, so waiting approvals and job reports are treated as before, and a sweep already running for
  another owner change starts over from its first page, as it does after any owner change.
- A write of a Fact that a version before ADR-0348 left in Honcho now leaves at the next sweep another owner change
  asks for, not at once.
- The 12 same-text edits were a one-time effect of ADR-0365 on writes made before it; the pass that ran has handled them.
