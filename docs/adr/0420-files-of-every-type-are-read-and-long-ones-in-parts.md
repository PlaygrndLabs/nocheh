# ADR-0420: Files of every type are read, and a long file's text is taken in parts

<status>
Extends [ADR-0192](0192-files-are-read-by-the-runtime-document-reader.md), [ADR-0285](0285-files-are-parsed-by-a-separate-reader.md)
and [ADR-0350](0350-the-speech-in-a-video-is-transcribed.md). Proposed on 2026-12-18, after the owner asked that HTML,
Markdown, plain text and every other file type be covered in chats and imports, recorded as they are and usable by the
agent like a file attached in its session, with speed, quality and reliability first.
</status>

## Context

- Hermes's document reader reads Office, OpenDocument, RTF, EPUB and PDF files. Any other file was read only when it was
  UTF-8 text of at most 200,000 bytes. A bigger text file, an HTML page, a CSV or a text file in another encoding, a ZIP,
  an iPhone photo (HEIC) sent as a file, and audio or video sent as a file kept only their original.
- The reader's answer line was read with a 64 KB limit. A document with more text, such as a 60-page PDF, failed as
  "reader unavailable" and was tried again forever, so its reply waited.
- Preview pictures (thumbnails) were read like photos, one vision call each.
- A file's whole text went into the reply turn, the session's history and learning. A long file could make a model
  request over the 512 KB the secret-check gateway allows, and made every request slow and costly.
- The secret check of a long text ran its batches of about 50,000 characters one after another: 21 rounds for a
  million characters, before the reply could start.

## Decision

1. Every file is archived as it is. Its text is read once when it arrives, live or imported, and goes through the
   secret check. No file is converted.
2. A file Hermes's reader does not know is read by `services/hermes/document_text.py`: UTF-8 text, or UTF-16/32 text
   with a byte-order mark, of any size, as it is, HTML tags included; a file whose name or MIME type says it is text, in
   the encoding detected for it; a ZIP file as the names and sizes of up to 500 files it holds, which are not read.
   Anything else keeps the "text extraction is unavailable" status. Text is cut at 1,000,000 characters with a note, as
   document text already was.
3. A plain file (a Telegram or WhatsApp document, an export's file) is read as what it is, by its MIME type, else by its
   name: audio and video are transcribed like recordings, and pictures, HEIC and HEIF too, are read like photos. A
   preview picture (Telegram's `thumbnail`, an export's `desktop:thumbnail:` file) is never read. The import estimate
   counts the same way.
4. The reader's answer line may be up to 8 MiB, so a million characters of text come back whole.
5. A reply turn, from Telegram or a chat page, takes at most 50,000 characters of its files' text: a short file whole,
   and what is left shared evenly by the long ones. A file cut short ends with `[Only the first N of this file's M
   characters are here. Read on with mcp__nocheh__archive_read id=nocheh:event:<id> from=N, or find a passage with
   find=<words>.]`. `archive_read` shows a file's or recording's text from character `from`, 10,000 characters at a
   time, with `characters` and `next`; without `from` it shows the first 2,000, as before, now with `characters` and
   `next` when there is more. With `find`, it shows instead up to 5 passages of about 600 characters that hold those
   words as written, case aside, each with the `from` it starts at.
6. Learning takes at most 50,000 characters of file text from the messages it reads, the learned message's own files
   first; a file cut short says how much of it is there.
7. A preparation's secret-check batches run three at once, the checker's default number of slots; the checker's own
   slots still bound how many checks run at once across Nocheh. A batch whose check came back is saved even when another
   of its round failed, so a retry checks only what is left.

## Consequences

- Measured on synthetic files in the reader: PDFs of 60, 300 and 1,000 pages read in 0.7, 0.8 and 2.4 s (182,000,
  922,000 and the 1,000,000-character cap); a 50 MB text file in 0.7 s; 5 MB of Persian text in 0.4 s; a 20 MB HTML
  page in 0.5 s; a ZIP of 10,000 files in 0.4 s; 50 MB of random bytes in 0.6 s (status: unavailable).
- A million-character file needs 21 secret-check calls in 7 rounds instead of 21 rounds. A reply's own model call carries
  at most 50,000 characters of file text, so a long file no longer makes a reply's request too large.
- The agent finds what it needs in a long file with `find`, then reads on from there; each page is 10,000 characters in
  the turn's history, which Hermes compacts at 100,000 tokens. A whole book does not fit in one turn.
- The chat tester's `b1_long_pdf` sends a 150-page PDF whose answer is on page 120, and every tester turn records its
  seconds, so a reply with a long file can be timed against `b1_pdf_one_line`.
- Learning learns a long file from its start: at most about five memory writes per file. Before, a text file of up to
  200 KB was learned whole.
- Files saved before this keep their earlier status; they are not read again by themselves.
- Measured with real models in the chat tester (Sonnet replies, Haiku secret check): a one-page PDF's reply took 18 to
  22 s; the 150-page PDF's took 31 s, with the right answer after one `find`. The long file added about 8.5 s and
  $0.26, its secret check included.
