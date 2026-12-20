# ADR-0425: A file has a short summary, and archive search finds it by its name and text

<status>
Extends [ADR-0420](0420-files-of-every-type-are-read-and-long-ones-in-parts.md) and
[ADR-0195](0195-the-agent-reads-a-chat-in-order-and-searches-by-meaning.md). Proposed on 2026-12-19, after the owner
asked that each file be read the first time it arrives and get a short detail "for search later by agent", with speed,
quality and reliability first.
</status>

## Context

- `archive_search` matched every query word against a message's text and its sender's name only. A file's name, and the
  text read from a document or transcribed from a recording, were never searched, so the agent could not find "the
  budget file" or a voice note by what it said.
- PostgreSQL's parser keeps a word joined by a dot or slash as one word: `q3-budget.xlsx`, `IMG_2041.HEIC`,
  `docs/plan.md`. A search for `budget` did not find it.
- PostgreSQL refuses search words that take over 1 MB. Since ADR-0420 a file's text may be up to 1,000,000 characters;
  a long file of mostly different words, such as a log or a list of ids, could not be saved, and its message's reply
  waited on a preparation that failed each time.
- The agent sees at most 50,000 characters of a turn's file text. For a longer file it had no overview of what the
  file is.

## Decision

1. Search words are made from at most 150,000 characters of a text, for every row that has them: messages, read file
   text, their checked copies, imports. One word takes at most about 6 bytes per character, so these stay under 1 MB. A
   longer text gives its first 100,000 characters as written, then each later word once, in lower case and without the
   marks around it, while words still fit: a long report is found by a word deep in it, and a file of mostly different
   words, such as a log, by as many of its words as fit. The parts of every word a dot or slash joins are added once on
   their own, so a file is found by any word of its name.
2. `archive_search` also finds a message when every query word is in the message's text, its sender's name or its
   file's name, or when every word is in the text read from its file (a document's text, a recording's transcript),
   never a runtime context or learned result. Messages found by their own text come first; those found by their files'
   text follow, newest first, at most 100. A scoped reader's hit is checked again against the copies the reader is shown.
   A hit found through its file carries `file`: its name, its first 600 characters and its length in characters.
3. A file whose read text is longer than 2,000 characters gets a summary of two or three sentences when it is saved,
   live or imported: a document's text, and the transcript of an audio or video file or a video. A voice note and a
   round video are talk, not files, and get none; an image already has its description.
4. The summary is asked of the Secret check model (part `guard`), through the runtime's `file.summarize`, from the
   file's name, its length and at most 20,000 of its characters: the whole text, or for a longer file its first 10,000,
   5,000 from its middle and its last 5,000, each with the character it starts at, so a subject deep in a long file
   shows in its summary too. That model already reads every file's raw text to check it,
   so, like the secret check, the call goes only to that provider. The instruction is the editable "Summarizing files"
   text (`files.summarize`), which treats the file only as data. The answer is one line of at most 600 characters.
5. The summary is the first line of the file's stored text: `[Summary of this file, written when it was saved: …]`,
   then a blank line, then the text as read. So it is checked for secrets with the text, archive search finds its
   words, and the agent reads it first, as part of the file.
6. Long-term memory and learning read the file's own words only: the summary is taken off first.
7. A summary never holds a file back: short text needs none, and on any failure, or after 20 seconds, the text is kept
   without one. Its calls are counted on Usage as "File summaries". The import estimate counts every document, audio and
   video file and prices one summary each at typical tokens, as the most it can cost.

## Consequences

- One summary is about 5,000 input and 150 output tokens: about $0.0006 on the default Haiku model. It adds that call's
  time, about 1 to 3 seconds, before the secret check of a long file sent in a chat.
- A file with more different words than fit in 150,000 characters, such as a long log, is not found by its later words
  through `archive_search`; `archive_read` with `find` still searches the whole text.
- A query whose words are split between a message's text and its file's read text finds nothing; the agent tries fewer
  words.
- Files saved before this have no summary. Their read text is searched as it was saved, and their names by the whole
  name, not by its parts.
