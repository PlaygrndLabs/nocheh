# ADR-0462: A reaction or a hide asks again only for its own messages

<status>
Proposed on 2026-12-22, after a running install with a large archive never finished its archive pass: each reaction
started it again from the first message, a pass makes two workflow runs for every message, and the workflow engine's
history filled the disk while it ran. Accepted once the owner merges it. Changes one point of
[ADR-0361](0361-a-reworded-fact-starts-no-memory-sweep.md) (a reaction asks the archive pass again) and extends
[ADR-0439](0439-hiding-a-message-memory-never-learned-starts-no-memory-sweep.md) from Nocheh's own cards to every hide;
keeps [ADR-0200](0200-waiting-approvals-survive-reaction-epochs.md) (quiet epochs) and
[ADR-0339](0339-a-memory-pause-always-ends-and-stays-out-of-unrelated-answers.md) (memory waits for the correction).
</status>

<context>
- The archive pass pages every saved message and asks each one's preparation and memory review again at the new guard
  epoch. For a message that memory finished with, both end with nothing to do. What it can still do is ask again for a
  message that was never written to long-term memory, and renew learning or a notes review that waits or was cut off.
- Every reaction asked for a pass, and a pass for a newer epoch starts from the first message. In a group where people
  react often, passes overlap and none ends.
- A reaction is itself a saved message with its own preparation and review, so what it says is learned without a pass.
  Waiting work renews itself when its turn comes, and learning an epoch cut off is asked again at once (ADR-0361).
- A hide, and its Undo, asked for a pass as well. What memory learned from the hidden message leaves by the Honcho
  correction sweep, not by the pass. Only the message, what answers it or reacts to it, and what memory holds that names
  it can have something to ask again.
- An imported message whose learning is off is refused by its review, so asking for one does nothing.
</context>

<decision>

```
reaction ──► epoch +1 (quiet) ──► no Honcho sweep, no archive pass
hide or Undo ──► epoch +1 ──► Honcho sweep in full, memory paused until it ends (as before)
                          └─► preparation and review of: the message, its replies and reactions,
                              and the sources whose Honcho write, learning or notes review names it
an archive pass that is running ──► keeps its place across both
any other owner change ──► Honcho sweep + archive pass from the first message (as before)
```

1. A reaction asks for no archive pass, and `reaction` epochs carry the pass's place as `learning` ones do.
2. `OwnerCommands.run` takes the events a change touches as its `refresh`. It asks for the Honcho sweep, and for the
   preparation and review of those events alone. The owner's hide and Undo in Messages and Nocheh's own hides (gone in
   Telegram, off the record) use it. A hide of Nocheh's own never-learned message still asks for nothing (ADR-0439).
3. A command that asks for no archive pass copies the place of the pass that stands at the epoch before it, in its own
   transaction (`keepArchivePass`). One an earlier change asked for that has not begun still starts from the first message.
4. A page of the pass that an epoch cuts off runs again under the new one, as a page of the Honcho sweep does.
5. The pass prepares an imported message whose learning is off, but asks no review for it. Turning learning on starts a
   new pass, as before.
6. The look for stranded work after a start also finds learning that a restart cut off mid-run, as passes are now rare.
</decision>

<consequences>
- The archive pass runs only after an owner change that can reach every message: access, consent, sharing, settings, the
  safety check. It ends, whatever is reacted to or hidden meanwhile.
- A hide costs a few workflow runs instead of two for every saved message. The Honcho sweep still checks every write, so
  what may not stay in memory is found as before, and reads wait for it as before.
- Learning that failed for good at an earlier epoch is no longer tried again by the next reaction. A restart, the next
  full pass or the owner's Retry asks for it.
- Checks: store tests assert that a reaction asks for nothing and both sweeps keep their place, that a hide and an Undo
  ask only for the messages named above and leave a running pass its place, that a pass not yet begun is not skipped, and
  that a pass over imported messages asks a review only for those that may be learned.
</consequences>
