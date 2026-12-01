import type {GroupMetadata,GroupParticipant,ParticipantAction,WAMessage,WAMessageKey,proto} from '@whiskeysockets/baileys';
import type {ChatId,PersonId} from './ids.js';

/*
 * The seams of the WhatsApp front door (ADR-0333). `Transport` is the linked device: the only part that talks to
 * WhatsApp, through Baileys (src/whatsapp/link.ts). Everything else (the update mapper, the gateway's routes, the spool)
 * is written against these types, so tests drive it with a fake transport and never reach WhatsApp.
 */

/** Where the linked device is:
 * - disabled: WHATSAPP_ENABLED is off; nothing connects.
 * - unlinked: no linked-device keys yet; the owner links it from Settings › WhatsApp (a pairing code).
 * - pairing: a pairing code is shown and waits to be typed on the phone.
 * - starting / connected / recovering: connecting, online, or reconnecting after a drop (sends still try).
 * - paused: too many failed reconnects in a row; it waits before trying again (the wait survives a restart).
 * - logged_out: WhatsApp ended the link (the phone removed it, or the number was banned); the keys were wiped and the
 *   owner must link again. Never retried by itself.
 * - failed: WhatsApp refused this client (an outdated version or a restricted number); never retried by itself. */
export type LinkState='disabled'|'unlinked'|'pairing'|'starting'|'connected'|'recovering'|'paused'|'logged_out'|'failed';

export interface LinkStatus {
  state:LinkState;
  /** A fixed code for why it is not connected, or null: such as whatsapp_logged_out, whatsapp_version_refused,
   * whatsapp_restricted, whatsapp_reconnect_paused, whatsapp_connect_failed. Never WhatsApp's own wording. */
  error_code:string|null;
  /** The linked number's ids and profile name, once known. */
  account:{pn:PersonId|null;lid:PersonId|null;name:string|null};
  last_connected_at:string|null;
  last_message_at:string|null;
  /** While pairing: the code to type on the phone and when it stops working (ISO). */
  pairing:{code:string;expires_at:string}|null;
  /** While paused: when it tries again (ISO). */
  retry_at:string|null;
}

/** What the linked device reports. Baileys' own shapes, so the mapper sees exactly what WhatsApp sent. */
export type TransportEvent=
  | {type:'messages';messages:WAMessage[];upsert:'notify'|'append'}
  | {type:'reactions';reactions:{key:WAMessageKey;reaction:proto.IReaction}[]}
  | {type:'group-participants';id:string;author:string;authorPn?:string;participants:GroupParticipant[];action:ParticipantAction}
  | {type:'groups-upsert';groups:GroupMetadata[]}
  | {type:'groups-update';groups:Partial<GroupMetadata>[]}
  | {type:'lid-mapping';mappings:{lid:string;pn:string}[]}
  | {type:'status';status:LinkStatus};

export interface Transport {
  status():LinkStatus;
  /** Connects when enabled and linked; resolves once the first attempt is under way. Never throws for WhatsApp's
   * answers: those show in status(). */
  start():Promise<void>;
  stop():Promise<void>;
  onEvent(listener:(event:TransportEvent)=>void|Promise<void>):void;
  /** Sends a text, quoting `quoted` when given. Resolves with the message WhatsApp accepted; throws when it was not
   * sent (TransportError, `sent` false) or may have been (any other error). */
  sendText(jid:string,text:string,quoted?:WAMessage):Promise<WAMessage>;
  /** Sets this account's reaction on a message; '' clears it. */
  react(key:WAMessageKey,emoji:string):Promise<void>;
  /** "typing…" ('composing') in a chat, or stops it ('paused'). */
  presence(jid:string,state:'composing'|'paused'):Promise<void>;
  /** Marks messages read (blue ticks), as a person reading them would. */
  read(keys:WAMessageKey[]):Promise<void>;
  groupMetadata(jid:string):Promise<GroupMetadata>;
  leaveGroup(jid:string):Promise<void>;
  /** The decrypted bytes of a media message, asking the phone to upload it again when WhatsApp no longer holds it. */
  download(message:WAMessage):Promise<Buffer>;
  /** WhatsApp's mapping between a private id and a phone number, when it knows it: from its local store only. */
  pnForLid(lidJid:string):Promise<string|null>;
  lidForPn(pnJid:string):Promise<string|null>;
  /** Starts linking by phone number: a code to type on the phone under Linked devices. Only while unlinked or after a
   * logout; throws `whatsapp_already_linked` otherwise. */
  pair(phoneDigits:string):Promise<{code:string;expires_at:string}>;
  /** Ends the link and wipes its keys (the owner's Unlink). */
  unlink():Promise<void>;
}

/** The largest file the door downloads or hands over (bytes). */
export const FILE_LIMIT=50*1024*1024;

/** A transport answer that proves nothing left: the message was never handed to WhatsApp. */
export class TransportError extends Error {
  constructor(readonly code:string,readonly sent:false=false) {super(code);}
}

/** One message the door has seen or sent, kept so it can be quoted, reacted to, edited, downloaded and given back to
 * WhatsApp when a recipient's phone asks for it again (getMessage). Pruned after MESSAGE_RETENTION_DAYS. */
export interface StoredMessage {
  /** The Nocheh chat id it is in (its WhatsApp id: pn:, lid: or g:). */
  chat:ChatId;
  /** WhatsApp's message id (the stanza id). */
  id:string;
  /** WhatsApp's key, as Baileys gave it. */
  key:WAMessageKey;
  /** Who wrote it: a person, or the door's own account. */
  from:PersonId;
  from_me:boolean;
  /** Unix seconds. */
  date:number;
  /** The message content (Baileys' proto, as JSON with BufferJSON), for quoting, media and resends. */
  message:unknown;
  /** The Update shape's `message` the door wrote for it (inbound), or the delivered one (outbound): what an edit or a
   * reply_to_message repeats. */
  update:Record<string,unknown>|null;
  /** Each person's current reaction on it: what a reaction change's old_reaction holds. */
  reactions:Record<string,string>;
}

/** A spool envelope, as src/archive.ts reads it from spool/pending. */
export interface Envelope {
  version:1;
  channel:'whatsapp';
  key:string;
  origin:'live'|'generated';
  bot_id:string;
  kind:string;
  scope:string;
  source_id:string;
  revision:string;
  occurred_at:string|null;
  text:string|null;
  payload:Record<string,unknown>;
}
