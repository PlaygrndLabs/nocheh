/**
 * How messages are laid out as a chat (ADR-0524): which one stands under which, where a day or another place begins,
 * and the few words that stand for a message. Pure functions only.
 */
import type {TaskMessage, TaskMessageFile, TaskMessages} from '../../src/task-messages-wire';
import {safeHref} from './utils';

/** One message with what its neighbours make of it. */
export type ChatRow = {
  /** The same in every answer, so what was opened or is playing stays as it is when more messages come in. */
  key: string;
  message: TaskMessage;
  /** What stands over it: the place it was sent in, where that is not the last one named, and the day. */
  place: string | null;
  day: string | null;
  /** When it was sent, with its day where no label over it says that. */
  time: string;
  /** It stands under the message that began its thread, tied to it by a line; `more` of that thread follow. */
  under: boolean;
  more: boolean;
  /** The same person goes on, so their name stands over the one before. */
  again: boolean;
  /** The message it answers, where neither its line nor its place right under it says which. */
  quote: TaskMessage | null;
};

/** One who writes again within this time goes on with what they said. */
const GOES_ON = 5 * 60000;

/** "Today", "Yesterday", a day of the last week by its name, and any other by its date. */
export function dayName(at: Date, now: Date, locale?: string): string {
  const start = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((start(now) - start(at)) / 864e5);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days > 1 && days < 7) return at.toLocaleDateString(locale, {weekday: 'long'});
  return at.toLocaleDateString(locale, {
    day: 'numeric',
    month: 'long',
    ...(at.getFullYear() === now.getFullYear() ? {} : {year: 'numeric'}),
  });
}

/** The group and the topic a message was sent in, from the outside in. */
export const placeText = ({place}: TaskMessage): string | null =>
  [place?.group, place?.topic].filter(Boolean).join(' › ') || null;

/**
 * Messages in the order they were sent. An answer stands under the message its thread began with for as long as nothing
 * else comes between; later it says itself what it answers, so the order stays the one the talk had. Some may be left
 * out before the one at `gap`; `all` holds those too, for the words of one that is answered.
 */
export function chatRows(
  messages: TaskMessage[],
  {
    all = messages,
    gap,
    now = new Date(),
    locale,
  }: {all?: TaskMessage[]; gap?: number; now?: Date; locale?: string} = {},
): ChatRow[] {
  const known = new Map(all.map(message => [message.id, message]));
  const keys = new Map<string, number>();
  const rows: ChatRow[] = [];
  let thread: {root: string; messages: Set<string>} | null = null;
  let place: string | null = null;
  let day: string | null = null;
  for (const [index, message] of messages.entries()) {
    if (index === gap) thread = null;
    const last = index === gap ? undefined : rows.at(-1);
    const at = new Date(message.at);
    const where = placeText(message);
    const today = dayName(at, now, locale);
    const moved = where !== null && where !== place;
    const answers = message.answers ? (known.get(message.answers) ?? null) : null;
    const goesOn: boolean =
      !!last &&
      !answers &&
      !moved &&
      last.message.from === message.from &&
      !last.message.near === !message.near &&
      at.getTime() - Date.parse(last.message.at) < GOES_ON;
    const under: boolean = !!thread && !moved && (answers ? thread.messages.has(answers.id) : goesOn && !!last?.under);
    if (under) {
      thread!.messages.add(message.id);
      last!.more = true;
    } else thread = {root: message.id, messages: new Set([message.id])};
    const label: string | null = !under && today !== day ? today : null;
    if (moved) place = where;
    if (label) day = label;
    const time = at.toLocaleTimeString(locale, {hour: 'numeric', minute: '2-digit'});
    const name = [message.at, message.from, message.files?.[0]?.id ?? message.text].join('|');
    keys.set(name, (keys.get(name) ?? 0) + 1);
    rows.push({
      key: name + '|' + keys.get(name),
      message,
      place: moved ? where : null,
      day: label,
      time: today === day ? time : today + ' ' + time,
      under,
      more: false,
      again: goesOn && !label,
      quote: under && (answers?.id === thread!.root || answers?.id === last!.message.id) ? null : answers,
    });
  }
  return rows;
}

/** Parts of one album come within this time. */
const ALBUM = 3000;
/**
 * The pictures and videos somebody sent in one go, which Telegram keeps as a message each, as the one message they are
 * on the screen: with the words, the reactions and the answers of all of them.
 */
export function withAlbums({messages, first, ...rest}: TaskMessages): TaskMessages {
  const whole: TaskMessage[] = [];
  const partOf = new Map<string, string>();
  const shows = ({files}: TaskMessage) => !!files?.every(({media}) => media === 'image' || media === 'video');
  for (const message of messages) {
    const last = whole.at(-1);
    const answers = message.answers && (partOf.get(message.answers) ?? message.answers);
    if (
      last &&
      shows(last) &&
      shows(message) &&
      last.from === message.from &&
      !last.near === !message.near &&
      placeText(last) === placeText(message) &&
      !(last.text && message.text) &&
      (!answers || answers === last.answers) &&
      Date.parse(message.at) - Date.parse(last.at) <= ALBUM
    ) {
      const {text, links} = last.text ? last : message;
      const reactions = [...(last.reactions ?? []), ...(message.reactions ?? [])];
      whole[whole.length - 1] = {
        ...last,
        text,
        ...(links ? {links} : {}),
        files: [...last.files!, ...message.files!],
        ...(reactions.length ? {reactions} : {}),
      };
      partOf.set(message.id, last.id);
    } else whole.push(answers ? {...message, answers} : message);
  }
  return {messages: whole, ...(first ? {first: partOf.get(first) ?? first} : {}), ...rest};
}

/** A longer chat than this shows only its beginning and its last few messages, until the rest is asked for. */
const LONG = 10,
  LAST = 6;
/**
 * What of a chat is shown. After the message a task began with, before the one at `gap`, some are left out: `folded`
 * can be shown at once, and are when it is `open`; `more` were too many to be sent along.
 */
export function shownOf(
  {messages, first, more}: TaskMessages,
  open: boolean,
): {messages: TaskMessage[]; gap?: number; folded: number} {
  const began = messages.findIndex(message => message.id === first) + 1;
  const folded = open || messages.length <= LONG ? 0 : Math.max(0, messages.length - began - LAST);
  if (!folded && !more) return {messages, folded};
  return {messages: [...messages.slice(0, began), ...messages.slice(began + folded)], gap: began, folded};
}

/** What a file is called where only a word fits. */
export const fileWord = (file: TaskMessageFile): string =>
  file.media === 'image'
    ? 'Photo'
    : file.media === 'video'
      ? 'Video'
      : file.media === 'audio'
        ? file.name || 'Voice message'
        : file.name || 'File';

/** A message in a few words, on one line. */
export function messageWords(message: TaskMessage): string {
  const words =
    message.text ||
    message.list?.title ||
    message.list?.items[0]?.text ||
    message.ticks?.title ||
    message.files?.map(file => file.words || fileWord(file)).join(', ') ||
    '';
  const line = words.replace(/\s+/g, ' ').trim();
  return line.length > 140 ? line.slice(0, 139) + '…' : line;
}

/** A longer text than this shows its beginning first, unless only a little more is left. */
const TEXT = 700,
  LINES = 12;
/** The beginning of a long text, up to the end of a word, or null for one that shows whole. */
export function beginning(text: string): string | null {
  const lines = text.split('\n');
  if (text.length <= TEXT + 100 && lines.length <= LINES + 3) return null;
  const part = lines.slice(0, LINES).join('\n');
  return part.length <= TEXT ? part : part.slice(0, TEXT).replace(/\s+\S*$/, '');
}

/** A text in pieces, each an address that opens or plain words. The point that ends a sentence is no part of one. */
export function textPieces(text: string): {text: string; href?: string}[] {
  const pieces: {text: string; href?: string}[] = [];
  let last = 0;
  for (const found of text.matchAll(/https?:\/\/[^\s<>"“”«»]+/g)) {
    let address = found[0].replace(/[.,;:!?'’…،؛؟]+$/, '');
    // A bracket that the address does not open closes one before it.
    while (/[)\]}]$/.test(address) && !balanced(address)) address = address.slice(0, -1).replace(/[.,;:!?]+$/, '');
    const href = safeHref(address);
    if (!href) continue;
    if (found.index > last) pieces.push({text: text.slice(last, found.index)});
    pieces.push({text: address, href});
    last = found.index + address.length;
  }
  if (last < text.length) pieces.push({text: text.slice(last)});
  return pieces;
}
const balanced = (address: string) =>
  ['()', '[]', '{}'].every(([open, close]) => address.split(open!).length >= address.split(close!).length);

/** "820 KB" or "2.4 MB". */
export const sizeText = (bytes: number): string =>
  bytes < 1e6 ? Math.max(1, Math.round(bytes / 1e3)) + ' KB' : (bytes / 1e6).toFixed(1) + ' MB';
/** "0:21" or "1:02:05". */
export function lengthText(seconds: number): string {
  const whole = Math.floor(seconds);
  const pad = (value: number) => String(value).padStart(2, '0');
  const [hours, minutes] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60];
  return (hours ? hours + ':' + pad(minutes) : minutes) + ':' + pad(whole % 60);
}
