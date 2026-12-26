// The messages an opened task shows (ADR-0524): what nocheh-app answers, and the dashboard, the owner's phone app and the members' app draw
// as a chat. Types alone, since the pages read this file too.
import type {FileMedia} from './source-content.js';

/** A file of a message. `media` says how a page can show it, null for one it only offers to download; `ready` is false for one whose
 *  bytes the archive does not hold; `words` are what is said in it. */
export interface TaskMessageFile {id:string;media:FileMedia|null;ready:boolean;name?:string;size?:number;width?:number;height?:number;seconds?:number;words?:string}
export interface TaskMessage {
  /** Its name in this one answer. */
  id:string;
  at:string;
  /** Who sent it; null for someone without a name. `me` when that is the person who looks. */
  from:string|null;me?:true;
  text:string;
  /** The addresses that stand behind words of the text. */
  links?:string[];
  edited?:true;
  /** It was written by somebody else, `from` when they are named, and only passed on. */
  forwarded?:{from:string|null};
  /** The message it answers, when that one is shown too. */
  answers?:string;
  /** The group and the topic it was sent in, by their titles. */
  place?:{group:string|null;topic:string|null};
  /** A to-do list as it stood in the message, and what a notice about one says that somebody ticked, unticked or added. */
  list?:{title:string;items:{text:string;done:boolean;by?:string}[]};
  ticks?:{title:string;done:string[];undone:string[];added:string[]};
  files?:TaskMessageFile[];
  reactions?:{emoji:string;by:(string|null)[]}[];
  /** It only stands near one of the task's own messages: a part of the chat around them. */
  near?:true;
  /** Its address in Telegram, where it has one. */
  link?:string;
  /** The owner alone gets this: the message in the archive, to open it on the Messages page. */
  event?:string;
}
/** A task's messages in the order they were sent; `first` is the one the task began with, and `more` of them are left out, since a task shows
 *  only so many. */
export interface TaskMessages {messages:TaskMessage[];first?:string;more:number}
