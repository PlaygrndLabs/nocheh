# ADR-0528: An earlier message shows its id and whose words it holds

<status>
Proposed on 2026-12-26. Repairs and amends the first part of
[ADR-0369](0369-learning-reads-a-message-with-the-messages-before-it.md), which showed Honcho's learning the earlier
messages with "the sender's name and words only". Extends
[ADR-0456](0456-a-removal-reaches-every-copy-of-a-message.md). Accepted once the owner merges it.
</status>

<context>
- Honcho's learning never got the words of the earlier messages. Every record in Honcho starts with a line that names its
  source, `[nocheh:event:…]`. `earlier_words` parsed the text with that line as JSON, failed, and showed the first 300
  characters of the raw record: its id and fixed fields. The test and the real-model replay used records without the line.
- With the words shown, things that the raw text had hidden came up in review:
  - A removal for good finds a saved copy by the message's id or by a run of 24 characters of its words (ADR-0456). An
    earlier line has other words than the record: shortened, on one line, with `<` written as `&lt;`. So the saved copies of
    a learning prompt that showed a short message, such as a password, held it with nothing to find it by.
  - Honcho holds a hidden or removed message for some minutes more. A learning prompt built in that time showed it again,
    after the removal had looked for copies. Honcho itself also puts the one message before a batch into the prompt, as a
    whole record, when someone else wrote it.
  - A forward, a file's text, a transcript of an audio file or a shared list showed under the sender's name alone. The
    reading rules tell whose words a record holds by its `source`, which the line left out. What the owner sends with
    a file is two records, so the owner's caption showed twice, once as the file's.
</context>

<decision>
1. An earlier line has the record's id, its `source` in the terms the reading rules explain, the sender's name, the time and
   the words. A record without its id is not shown.
2. The words are the message's text or caption, or the archive's text for a list or a message with headings, with the
   transcript of a voice or round video note. The text of a file, or what an audio file or a video says, stands apart in
   `<file>`, also in a forward; the owner's caption shows only in the owner's own record. Nocheh's note that something was
   forwarded or pinned shows its one line.
3. A quote is not shown, and `source` does not name it. Its words are another message's, so that message's removal would not
   find the line by its id.
4. Nocheh takes out what a learning request shows of messages that are hidden or removed before it checks the request and
   passes it on (`prepareRequest`): their earlier lines, and the words of their records, of which only the id stays. So the
   model never reads them, and nothing is saved of them again. A pin or a quote of a removed message is a record of its own
   and is not looked at here: until Honcho has dropped it, the model may still be shown the words in it.
5. What the secret check saves of a learning request names the messages it shows (`PrepareOptions.sources`), as the check
   saves a text in parts and a part can hold the words without the id. A removal then finds each part. When an owner's
   change, such as a hide, comes during the check, nothing more is saved of the request, which is refused and asked again.
6. A removal also deletes the parts of an emptied record's check (`guard_fragments`), not only of the message's own.
</decision>

<consequences>
- A line has about 120 to 150 tokens beside its words. The raw text it replaces had about 140 in all, so six lines cost
  between about 100 tokens less and 370 more than before, for each learning call.
- A text that two such requests share, such as the reading rules, is still checked once, unless both run at the same time.
  Each request saves a pointer to its guarded copy instead of sharing one, as what is saved of a request names the messages
  it showed. A request that an owner's change stops has its texts checked again.
- A record over 12,000 characters, such as a long file's, is stored in pieces that are no whole record. They show nothing,
  not even the caption when it is in the same record, and still count among the six messages. So do a pin, a reaction and
  the record of a quote, as before: after six reactions in a row, learning sees no earlier words.
- Nothing is learned from a message that is hidden before Honcho gets to it, which is mostly within seconds. One that the
  owner shows again before memory has dropped it may stay unlearned.
- Honcho's records, Facts learning and what is learned from a message on its own do not change, and nothing is learned
  again. What Honcho learned before without the words stays.
- Whether the shown words help Honcho's learning in practice is not measured yet: the replay of ADR-0369 read plain messages.
</consequences>
