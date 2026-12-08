import type pg from 'pg';
import {chats} from '../chats.js';
import {HttpError} from '../http.js';
import type {RuntimeCall} from '../runtime.js';
import type {EntityRepository} from './entities.js';

export const importedNamesSchema=`
CREATE TABLE IF NOT EXISTS telegram_name_lookups (
 external_id text PRIMARY KEY,state text NOT NULL CHECK(state IN ('named','unnamed')),asked_at timestamptz NOT NULL DEFAULT now()
);
`;
/** How long Telegram's "no name" for an account stands before it is asked again (the bot may since have the right to see). */
const UNNAMED_DAYS=7;

/**
 * Someone Nocheh knows only from a Telegram Desktop export has no name it may use with anyone but the owner: the export
 * wrote the names the exporting account saw, a saved contact's under the name the owner gave it (ADR-0261). So Telegram
 * is asked once, in the group the export came from, for that account's own name, the one everyone there sees
 * (telegram.member_status), and People keeps it as a live message would (ADR-0351). Only the account's Telegram user id
 * and the group's id are sent.
 */
export class ImportedNames {
  constructor(private readonly stores:{control:Pick<pg.Pool,'query'>;archive:Pick<pg.Pool,'query'>},private readonly call:RuntimeCall,
    private readonly entities:Pick<EntityRepository,'nameIdentity'>){}
  /** The name Telegram gives the sender of imported message `eventId` in group `space`, or null: not an imported message
   *  of one Telegram account in a group, asked before, or Telegram gave none. Flood control on the bot fails the call, so
   *  the write waits and asks again; any other failure leaves the message unnamed and the next one asks again. */
  async name(eventId:string,space:string|null|undefined):Promise<string|null> {
    if(!chats().isGroup(space))return null;
    const target=chats().appIds(space,'telegram');if(!target)return null;
    const found=(await this.stores.archive.query(`SELECT o.id,o.platform,o.kind,o.external_id FROM source_relations r JOIN source_objects o ON o.id=r.target_id
      JOIN events e ON e.id=r.event_id WHERE r.event_id=$1 AND r.kind='authored_by' AND e.kind LIKE 'telegram\\_desktop\\_%'
      AND o.platform='telegram' AND o.namespace='bot-api' AND o.kind='actor' LIMIT 2`,[eventId])).rows;
    // The account's id is Telegram's own user id (namespace bot-api); the bot checks its shape before it asks.
    if(found.length!==1)return null;
    const identity=found[0],user=String(identity.external_id);
    if((await this.stores.control.query(`SELECT 1 FROM telegram_name_lookups WHERE external_id=$1
      AND (state='named' OR asked_at>now()-make_interval(days=>$2))`,[user,UNNAMED_DAYS])).rowCount)return null;
    let answer:Record<string,unknown>|null=null;
    try{answer=await this.call('telegram.member_status',{chat_id:target.chat,user_id:user},10000) as Record<string,unknown>;}
    catch(error){if(error instanceof HttpError&&error.code==='quota_paused')throw error;return null;}
    // Telegram not connected: nothing was asked.
    if(!answer||answer.state==='not_started')return null;
    const name=answer.state==='done'&&typeof answer.name==='string'?answer.name.trim().slice(0,200):'';
    await this.stores.control.query(`INSERT INTO telegram_name_lookups(external_id,state) VALUES($1,$2)
      ON CONFLICT (external_id) DO UPDATE SET state=excluded.state,asked_at=now()`,[user,name?'named':'unnamed']);
    if(name)await this.entities.nameIdentity(identity,name);
    return name||null;
  }
}
