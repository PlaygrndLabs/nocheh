# ADR-0423: The owner hides or corrects a long-term fact

<status>
Extends [ADR-0298](0298-retire-old-facts.md) and step 4 of [ADR-0261](0261-recalled-facts-and-search-hits-name-their-source.md);
goes with [ADR-0422](0422-facts-learning-can-be-turned-off.md). Proposed on 2026-12-18, so that the owner can fix a wrong
fact in long-term memory before relying on it alone.
</status>

## Context

- Replies read long-term memory (Honcho). Its facts were listed on Memory › Long-term › Facts, but the owner could not hide
  or fix one: a wrong fact stayed until a clean-up replaced it.
- Nocheh's own Facts can be corrected, but with Facts learning off (ADR-0422) they no longer grow, so long-term memory
  needs the same control.
- A fact is kept twice: under its person and as a copy in each group memory wall that holds its chat (ADR-0286). The
  copies name the person's fact in `copied_from`. Honcho copies facts into walls only when it learns from messages.

## Decision

1. Each row of Memory › Long-term › Facts has Hide and Correct.
2. Hide hides the fact and its wall copies as one family, the way the clean-ups hide (ADR-0298), with the reason
   `owner`. Replies stop reading it at once. It is listed under Clean up › Hidden facts as "You hid it" and can be
   brought back.
3. Correct takes the owner's words (1 to 2000 characters). Words the secret check flags are refused. Nocheh's Honcho
   plugin (`POST /nocheh/correct`) makes a new fact with the owner's words for the person and for each wall copy, in the
   same sessions, through Honcho's own way of adding facts (it checks the peers and sessions and embeds the words). The
   new fact records which family it corrects (`nocheh_correction`), and its copies name it in `copied_from`. The old family
   is then hidden with the reason `corrected` ("You corrected it"). Asked again, the plugin answers the correction it
   already made.
4. Owner routes: `POST /v1/memory/facts/hide` (`ids`, up to 50) and `POST /v1/memory/facts/correct` (`id`, `text`).
5. A person on Memory › People shows the five newest long-term facts about them, with the same Hide and Correct, and
   links to all of them. With Facts learning off, the person's own Facts say they no longer grow.

## Consequences

- No model call: a correction costs one embedding per copy.
- A correction is a plain fact without message citations, so its "Where it came from" is empty.
- If Honcho saves the new facts but the link or the hide then fails, the old and new facts both stay visible; the owner
  can hide the old one.
- Bringing back a corrected fact shows it beside the correction; the owner hides one of them.
