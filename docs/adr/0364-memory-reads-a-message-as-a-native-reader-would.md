# ADR-0364: Memory reads a message as a native reader would

<status>
Proposed on 2026-12-10, after a read-only check of a running install found a learned Fact that says the opposite of a
casual Persian group message. Accepted once the owner merges it. Extends
[ADR-0275](0275-honcho-3-6-2-and-reading-instructions.md) (reading instructions).
</status>

## Context

- A member wrote a casual Persian sentence that runs two sentences together with no comma, in the shape of
  «مثل اینکه سالم بوده سرور قطع نشون میداد» ("Apparently it was fine; the server was showing it as down").
- Honcho's learning (Sonnet) read it as one sentence, "apparently the server had been right to show it as down",
  and saved that as a conclusion about the sender.
- Nocheh's own learning asks Honcho's reasoning about the message about 25 s later. It saw that conclusion and saved
  the same reversed reading as a Fact and a People claim.
- Both steps read the workspace's `custom_instructions` (`readingInstructions`). Those said whose words a record
  holds, but nothing about reading the words themselves.

## Decision

`readingInstructions` gains two lines, so Honcho's learning, summaries, answers and dreams, and Nocheh's learning
through Honcho's reasoning, all read the same way:

1. Read each message in its own language as a fluent native reader would. Casual writing often runs two sentences
   together with no comma or full stop, or leaves out "that": split it where a native reader would, and keep exactly
   what each part says was right or wrong, working or broken, done or not done.
2. When a message can still fairly be read in two ways and nothing around it settles which, conclude nothing from it.

`openSpace` already sends changed instructions once by `PUT`, keeping the space's other settings, so a running
install picks them up at its next start. Nothing is learned again.

## Consequences

- One place covers both steps that misread the message; the owner-editable learning prompt is unchanged.
- An ambiguous message may now teach nothing. Clear messages are measured before and after with the real model to show
  they still teach the same.
- Conclusions and Facts already saved stay; the owner hides a wrong one.
