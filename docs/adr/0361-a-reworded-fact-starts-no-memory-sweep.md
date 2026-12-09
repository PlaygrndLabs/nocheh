# ADR-0361: A reworded Fact starts no memory sweep

<status>
Proposed on 2026-12-09, after a read-only check of a running install found "Replace long-term memory" never finishing:
the guard epoch moved ten times in 33 minutes, open background work grew from about 300 to about 1,100, and Honcho
reasoning kept spending. Accepted once the owner merges it. Extends [ADR-0200](0200-waiting-approvals-survive-reaction-epochs.md)
(quiet epochs) and [ADR-0339](0339-a-memory-pause-always-ends-and-stays-out-of-unrelated-answers.md) (sweeps that end a
memory pause); keeps [ADR-0348](0348-each-message-is-learned-once-and-names-its-sender.md) and
[ADR-0358](0358-a-repeated-message-adds-no-new-fact-or-claim.md).
</status>

## Context

- An automatic learning revision (the model words an existing Fact differently) moves the guard epoch, so no reply
  reads the old wording. It also asked for a Honcho correction sweep and an archive pass at the new epoch.
- The archive pass pages every saved message and asks each one's learning and notes review again; the Honcho sweep
  checks every Honcho write. Both start from the first page at each new epoch.
- Re-learning old messages (for example after "Replace long-term memory") rewords Facts often. Each rewording restarted
  both passes from the start, so the owner's own archive pass never reached its end, every restart queued another full
  set of message jobs, and those jobs asked learning again, which reworded more Facts.
- Neither pass has anything to do after a rewording: no Honcho write rests on a learned Fact (ADR-0348), and a message's
  learning or notes review waiting under the old epoch renews itself when its turn comes.
- Separately, a model result naming the same Fact twice (same scope, kind and subject) failed its whole batch with
  `invalid_learning_batch`. The saved result is reused on retry, so it failed the same way forever and none of that
  message's Facts were learned.

## Decision

```
reworded Fact ──► epoch +1 (quiet, 'learning') ──► no Honcho sweep, no archive pass asked
sweep at a new epoch ──► only quiet epochs since the last sweep? ── yes ──► start where it stands
                          (Honcho: learning or reaction; archive pass: learning only)   no ──► start from the first page
learning job an epoch stopped mid-run ──► asked again under the current epoch at once
one result names a Fact twice ──► the first is kept, the rest are left out ('duplicate_interpretation')
```

1. An automatic learning revision still moves the epoch and records it as quiet (`learning`), but asks for no Honcho
   sweep and no archive pass.
2. A sweep row made at a new epoch carries the progress of the newest earlier sweep of its family when every epoch
   between them is quiet for that family: `learning` or `reaction` for the Honcho sweep (Honcho keeps earlier reactions
   as evidence), `learning` only for the archive pass (a reaction asks the pass again on purpose). A finished sweep stays
   finished across them. Any other epoch starts the sweep from the first page, as before.
3. A learning job that stopped because an epoch landed mid-run is asked again under the current epoch when its workflow
   closes, since no archive pass will renew it.
4. Learning keeps one Fact per subject, kind and scope in a result; later ones are recorded as left out. A batch that is
   still refused with `invalid_learning_batch` ends failed instead of retrying.

## Consequences

- Re-learning old messages no longer feeds itself: a reworded Fact costs one epoch move and nothing else, and the owner's
  archive pass and Honcho sweep reach their end.
- A Honcho write made from a learned note before ADR-0348 is no longer rebuilt when that note is reworded; it leaves on
  the next sweep an owner change starts.
- When one result names a Fact twice, only the first wording is saved.
- Work already queued by earlier restarts still runs once; most of it ends at once with nothing to do.
