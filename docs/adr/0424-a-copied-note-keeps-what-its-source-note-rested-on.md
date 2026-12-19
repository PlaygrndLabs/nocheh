# ADR-0424: A copied note keeps what its source note rested on, and Nocheh's own ids are never masked

<status>
Proposed on 2026-12-19, after a real-model check told a withdrawn fact from a Hermes note. Refines
[ADR-0292](0292-chat-notes-carry-into-new-guard-epochs.md) and [ADR-0129](0129-retired-sources-leave-native-notes.md).
Accepted once the owner merges it.
</status>

<context>
- In the check, a notes review wrote a new note about the owner's fact. Its batch did not hold the fact's message: it
  copied the note the owner's turn had written, citation included, and dropped one character of the 64-character id.
- When the message was withdrawn, the owner's note left by its citation. The copy stayed and carried into every later
  profile: its citation matched no id, its review had not read the message, and the note it came from was the owner's
  own, whose origins a copy does not take (ADR-0257).
- Notes also lose ids another way. The secret check sometimes takes a message's 64-hex id for a key, and the model then
  sees `nocheh:event:***` and writes that into a note. Such a note cites nothing.
- A review's notes rest on every message of its batch (ADR-0292), but that was checked only when notes carried into a
  new epoch's profile, not on each turn as a turn's notes are.
</context>

<decision>
- After every run that can write notes, a turn or a notes review, Nocheh's parent records in
  `nocheh-note-dependencies.json` what each note the run added rests on, besides the message a turn answered:
  - a review's notes rest on the review, which storage reads as hidden when any message of its batch is;
  - a note rests on what each earlier note it came from rested on, whoever wrote that one, the owner included: that
    note's own entry, the turns and reviews its source record names, and the ids it cites. An earlier note it came from
    is one a replace or patch the run asked for changed, every note it removed when what it asked for is not known, or
    one whose message id it repeats: a run of 32 hex characters they share, so a copy with one character dropped, added
    or changed still counts.
- Each turn already checks these entries when the hidden-message revision moved, so such a note leaves on the next turn
  after the withdrawal, in the same profile, and never carries.
- Text a new note shares with an earlier note does not make it rest on that note: notes share fixed phrases, and that
  would remove unrelated notes on every withdrawal. Source labels keep inheriting through shared text as before.
- The secret check never masks Nocheh's own reference to a message or a long-term memory record,
  `nocheh:event:<id>` or `nocheh:memory:<id>`. The same 64 hex characters anywhere else are still masked when the check
  finds them. The masking policy version moves to `exact-spans-v2`.
</decision>

<consequences>
- A withdrawal removes a copy of a note however the model copied the id, and a review's notes leave with any message of
  their batch on the next turn.
- A note copied from the owner's own note now also leaves when that note's message is withdrawn. A withdrawal can
  therefore remove a few more notes than before, never fewer.
- Notes written before this change keep only what was recorded then. Their review origins are still checked at the next
  carry, so a copy whose review read the message leaves; a copy like the one in the check does not, until it is removed.
- A secret written as `nocheh:event:` followed by 64 hex characters would reach the model. Nocheh's own references use
  that form; a person's secret written that way is not expected.
- Residual: a note that restates another note in new words, without repeating its id or changing it through a replace
  or patch, still keeps none of what that note rested on.
- Checks: `services/hermes/test_retired_history.py` (`RewrittenNoteTests`), `services/hermes/test_note_sources.py`,
  `test/guard.test.ts`; then the Facts-off real-model check again.
</consequences>
