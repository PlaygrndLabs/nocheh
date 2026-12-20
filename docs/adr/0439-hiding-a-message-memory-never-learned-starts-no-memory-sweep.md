# ADR-0439: Hiding a message memory never learned starts no memory sweep

<status>
Proposed on 2026-12-20, after a running install showed that each "Should I make this change?" card the owner deleted
in Telegram made Nocheh queue work for every saved message: the card's next edit failed with `message_not_found`, the
hide of ADR-0319 asked for a Honcho correction sweep and an archive pass, and four such hides in a day queued about
1,000 preparation and as many memory review jobs for under 800 old messages, under high load. Accepted once the owner
merges it. Extends [ADR-0370](0370-the-owner-s-change-to-a-fact-starts-no-memory-sweep.md) (a change no sweep checks asks
for none) to [ADR-0319](0319-hide-a-message-telegram-says-is-gone.md) and the hides that share its command (ADR-0404,
ADR-0434); keeps [ADR-0256](0256-nochehs-own-messages-carry-a-send-class.md).
</status>

<context>
- Nocheh hides a message itself when Telegram says it is gone (ADR-0319), when an edit marks it off the record
  (ADR-0404), or when the owner removes old task update cards (ADR-0434). Each hide is one guarded command, as the
  owner's hide is: it moves the guard epoch and asks for a Honcho correction sweep and an archive pass.
- The archive pass pages every saved message and asks each one's preparation and memory review again; the Honcho sweep
  checks every Honcho write. Both exist to take out what memory learned from a message that may no longer be read.
- Nocheh's own cards, card updates, refusals, notices and reminders are kept but never learned (ADR-0256): no Honcho
  write, learning question or notes review is asked for them. Hiding one leaves both passes with nothing to do, unless
  something memory holds names it, such as the owner's reply written with the card as its evidence.
</context>

<decision>

```
Nocheh hides messages ──► epoch +1, Hermes notes carried (as before)
   every hidden message is Nocheh's own and never learned,
   and no Honcho write, learning job or notes review names it or a reaction to it?
        yes ──► no Honcho sweep, no archive pass, no memory pause
        no  ──► Honcho sweep + archive pass, as before
```

1. `SourceRetirementRepository.hideAll` (Telegram said gone, marked off the record, old cards removed, and later
   replies to them) checks every event of the messages it hides with `SourceAccessRepository.notLearned`. When each has
   a reason never to be learned, it also reads, inside the hide's command, whether a Honcho write that is not retired
   (as its message or as evidence), a learning job or a notes review names any of those events or a reaction to them.
2. When none does, the command moves the epoch but asks for no refresh, and its receipt holds no memory.
   `OwnerCommands.run` takes `refresh` as a check of the change's result for this, as `epoch` already can be.
3. Anything else is hidden as before. The owner's own hide in Messages is unchanged.
</decision>

<consequences>
- Deleting Nocheh's own card or notice in Telegram, or removing old cards, no longer walks the archive. In a store test
  with 300 saved messages, one card hide queued 301 preparation and 301 memory review jobs before, and none after; the
  hide itself took about 20 ms either way.
- Replies stop reading the hidden message at once, as before: the epoch still moves.
- The epoch is not quiet, so a sweep already running for another owner change starts over from its first page, as after
  any owner change.
- A person's message, and Nocheh's reply that memory learned, are hidden with both passes as before.
- Checks: a store test hides a card, a person's message and a card a Honcho write names as evidence, and asserts which
  ones ask for a refresh and hold memory.
</consequences>
