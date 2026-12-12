# ADR-0377: Memory learns what matters later, and an album once

<status>
Amends the reading instructions of [ADR-0275](0275-honcho-3-6-2-and-reading-instructions.md) and
[ADR-0369](0369-learning-reads-a-message-with-the-messages-before-it.md). Proposed on 2026-12-12, after a running install's check of two days of
learning found that about a quarter of what memory kept was noise, repeats or misreadings. Accepted once the owner
merges it.
</status>

## Context

- Honcho's note-taker (its deriver) is told to "extract ALL observations" from each message. Nocheh's reading
  instructions said whose words a record holds, but nothing about what is worth keeping. So greetings, jokes,
  captionless photos and one-word replies all became notes: of 125 bad notes, 88 were noise, and half of the bad items
  came from messages of 20 characters or less. "Conclude at most that the sender shared it" also produced notes that
  only said someone shared a photo.
- An unfamiliar word was guessed at: a setting's name became a person, a pun became a plan.
- Facts and People claims are learned by asking Honcho, which hands its most related notes over as main context. In 36
  of 43 bad Facts and claims, a note on the same message already said the same wrong thing.
- Telegram sends a photo album as one message per photo, with the caption on one of them. Each part asked for its own
  learning, and each read the shared caption beside it (as an earlier message, ADR-0369), so one album of seven photos
  gave seven copies of the same People claim and seven learning calls.

## Decision

1. The reading instructions (Honcho's workspace custom instructions, read by the note-taker, summaries, answers and
   dreams) say what is worth a conclusion: what will still matter later (work, tasks, plans, decisions, promises,
   problems, preferences, who does what, dates). Small talk, greetings, jokes, teasing, a reaction or a short reply that
   adds nothing gets none, nor does the bare fact that someone sent something; a picture only for what it shows about
   work or plans. An unfamiliar word is never guessed: it is not a person or a plan, and is kept as written or left out.
   Each fact is stated once. This is the model's judgement: every message is still written and read, and no word list
   decides what is skipped.
2. A photo album is learned once. Its lead, the first part that may be learned, asks for learning once every part has
   arrived and was prepared; the other parts ask for none. The lead's learning reads every other part as its own
   evidence (`album` in the question), before and apart from the earlier messages, and the instruction says to read them
   as one message and learn each thing once. Honcho still writes and reads each part as before; notes reviews keep
   ADR-0373.

## Consequences

- Fewer, better notes, and fewer wrong Facts and claims copied from them. Old notes stay until the owner hides them;
  nothing is learned again.
- The instructions add about 200 tokens to each note-taking call; fewer notes mean fewer embeddings.
- An album costs one learning call instead of one per photo. If the lead is hidden later, the album is not learned again
  from its other parts; a caption edit is learned again from the lead as before.
