# ADR-0495: A picture is shown by what it shows first

<status>
Proposed on 2026-12-24, from a look at the ticks that a rebuilt list has no task for. Changes how
[ADR-0438](0438-a-read-sees-the-chat-before-its-message.md) and
[ADR-0494](0494-a-picture-is-read-with-the-words-it-was-sent-with.md) show a picture, as
[ADR-0425](0425-a-file-has-a-short-summary-and-is-found-by-its-name-and-text.md) did for a document.
Accepted once the owner merges it.
</status>

<context>
- Nocheh reads a picture once, when it is saved ([ADR-0194](0194-images-are-read-by-the-runtime-vision-tool.md)): first all the
  text in it, then a few sentences on what it shows.
- A read of the task tracker and a history scan are shown how a long text starts: 500 characters in the chat, 200 for the message
  that a reaction is on or that a reply answers. The text in a picture of a page is longer than that, and it starts with menus and
  labels. So the sentences that say which page it is and what is on it were cut off.
- A tick on a picture without a caption was therefore read as one on a list of menu words, and mostly left as belonging to no work.
- To ask the model for the sentences first would help new pictures alone. Every picture saved before would have to be read again,
  and memory would learn from it again.
</context>

<decision>
- **For a read, a history scan and the workflow note, what Nocheh reads in a picture starts with what the picture shows**, and the
  text in it follows. That is the last paragraph of what is kept.
- What is kept does not change, so this holds for every picture saved before too. The instruction for reading images, and what
  memory, search and the agent get of a picture, stay as they are.
- The read of the picture's own message is shown up to 4,000 characters in the order they are kept, as before.
</decision>

<consequences>
- Less of the text in a picture fits into what a read is shown of an older message.
- An owner who writes an instruction for images that ends with something else gets that first.
- Checks: `test/store-task-reactions.test.ts`.
</consequences>
