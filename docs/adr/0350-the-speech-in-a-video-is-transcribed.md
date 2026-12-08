# ADR-0350: The speech in a video is transcribed

<status>
Accepted on 2026-12-08. The owner said yes to transcribing the speech in normal videos, like voice notes and round
videos, before importing group histories that share talking videos. Amends
[ADR-0194](0194-images-are-read-by-the-runtime-vision-tool.md) ("video keeps its original only") and extends
[ADR-0193](0193-voice-notes-are-transcribed-by-the-runtime-transcriber.md) and
[ADR-0285](0285-files-are-parsed-by-a-separate-reader.md).
</status>

## Context

- Voice notes, audio files and round videos are transcribed; a normal video kept only its original file, so what
  people said in it could not be searched, answered or learned.
- The reader already makes a recording again as mono Ogg Opus with ffmpeg, dropping any picture or video
  (`-vn`), so a video's sound track goes the same way with no new tool.
- Videos can be long, and many have no speech at all (screen recordings, clips with music) or no sound track.

## Decision

```
video ──► preparation (RECORDINGS) ──► Hermes voice.transcribe ──► nocheh-reader: sound only, Ogg Opus
                                                         │                  └─ no sound track ──► "no speech" status
                                                         ├─ over 60 minutes ──► "too long" status, no model call
                                                         └─► transcriber ──► transcript ──► secret check ──► search, replies, memory
```

1. **Which videos.** Telegram's and WhatsApp's `video` and a Telegram Desktop export's `video_file` join the
   recordings (`VIDEOS` in `src/stores/reprocessing.ts`). Live or imported, each goes through the same preparation,
   transcriber, secret check, retries and usage as a voice note. A video sent as a plain file, a GIF (`animation`)
   and a sticker keep their original only; the document reader never takes a video.
2. **Only the sound.** The reader makes the sound track again as mono 16 kHz Ogg Opus, as for any recording. One
   `ffprobe` call now reads the length and the stream kinds; a file it read whole that has streams but none of sound
   is `silent`, so nothing reaches the transcriber.
3. **Limits.** The voice-note limits stay: 50 MB a file (Telegram lets a bot download at most 20 MB, so a larger
   live video stays a reference). A video longer than 60 minutes, by the length the reader measured (or, without
   one, the length the sender stated), is `too_large` with no model call (`VIDEO_SECONDS` in
   `services/hermes/voice_text.py`), so one long recording never runs past the transcriber's ten minutes, is tried
   again and paid again. Voice notes and audio files keep no length limit.
4. **Statuses.** A video's status speaks of the video and its original file: no speech, sound that cannot be
   transcribed, too large or too long, or could not be transcribed. Without a voice provider key it reads
   `VIDEO_ARCHIVED`, and the worker loop that transcribes archived voice notes once a key is added takes these too.
5. **Learning.** A message waits for its recordings' transcripts before long-term memory and interpretations read
   it only while a transcript may still come: a recording not read yet, or one archived until a key is added. A
   recording whose status says why it has none (no speech, no sound, too large, could not be transcribed) is learned
   without it. Before, such a voice note held its message, and every message that read it as context, back for good;
   with videos that would be common. A video's transcript is someone else's words, like an audio file's: it is never
   the sender's own voice.
6. **Cost.** An import's preview counts the videos it holds files for and their minutes from the export, beside the
   voice notes, and prices both per minute with the Voice notes model. Each transcription counts on the Usage page
   under Voice notes, as before.

## Consequences

- What people say in videos becomes searchable, answerable and learnable after the secret check, from everyone in a
  group (ADR-0264).
- Videos saved before this change keep their "Text extraction is unavailable" status; importing the same export
  again does not transcribe them, as a message already saved is not prepared again. An import made after this
  change transcribes its videos.
- A reply to a video waits for its transcript, as for a voice note: a few seconds to a minute for a short video.
- The pictures in a video are not read.
