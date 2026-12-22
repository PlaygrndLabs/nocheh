import type pg from 'pg';
import {admin,type Reader} from '../access.js';
import {canonical,digest} from '../archive.js';
import {HttpError,string} from '../http.js';
import {requestWorkflow} from '../workflows/store.js';
import {foregroundReplyActive} from './automatic-publication.js';
import {keepNotes,type NotesKept} from './notes-epochs.js';
import {keepArchivePass} from './memory-sweeps.js';

/** Atomic control-only changes publish policy and revoke contexts in one commit.
 * A command pauses Honcho reads until its epoch's correction sweep finishes (ADR-0149), unless
 * its caller passes `holdsMemory: false` because it changes nothing a written receipt's validity reads (ADR-0223).
 * A command that changes no policy, memory or guard state passes `epoch: false` (a member command, step 3): it keeps
 * the admin check, the receipt, idempotency by operation id and request hash, and the conflict error, but moves no guard
 * epoch and requests no Honcho or memory review refresh; its receipt keeps the current epoch and never holds memory.
 * `epoch` may instead be a check of the change's result, for a command that can find nothing to change (ADR-0367).
 * A command that changes what chats may read but nothing a sweep checks, such as the owner's change to a People claim,
 * passes `refresh: false`: it moves the epoch, asks for no Honcho or memory review refresh, and never holds memory (ADR-0370).
 * `refresh` may instead be a check of the change's result, for a command that asks for a refresh only when memory may
 * hold something it changes, such as Nocheh's hide of its own message that memory never learned (ADR-0439). That check may
 * also name the archived events the change touches, as a hide does (ADR-0462): Honcho is swept as after any change, but
 * only those events are prepared and reviewed again, not the whole archive. An archive pass still running for an earlier
 * change keeps its place across a command that asks for none.
 * A command whose epoch takes nothing away from a chat passes `notes` to let chats keep their Hermes notes across it:
 * every chat (`all`), or only the owner's private chat (`owner`) when it can take something away from a group. Without it
 * every chat's notes start fresh (ADR-0292). */
export class OwnerCommands {
  constructor(readonly control:pg.Pool){}
  async run<T>(principal:Reader,operationId:string,request:unknown,change:(client:pg.PoolClient)=>Promise<T>,
    options:{holdsMemory?:boolean;epoch?:boolean|((result:T)=>boolean);notes?:NotesKept;refresh?:boolean|((result:T)=>boolean|readonly string[])}={}):Promise<T> {
    admin(principal);string(operationId,200);if(!operationId.trim())throw new HttpError(400,'operation_id_required');
    const hash=digest(canonical(request)),client=await this.control.connect();
    try {
      await client.query('BEGIN');
      const guard=(await client.query('SELECT g.epoch,g.mode,i.generation FROM guard_state g CROSS JOIN installation i WHERE g.singleton AND i.singleton FOR UPDATE OF g')).rows[0];
      const prior=(await client.query('SELECT request_hash,result FROM owner_commands WHERE id=$1',[operationId])).rows[0];
      if(prior) {
        if(prior.request_hash!==hash)throw new HttpError(409,'owner_command_conflict');
        await client.query('COMMIT');return prior.result;
      }
      // Only trusted deferred commands carry a binding. HTTP owner requests do not.
      if(principal.guard_epoch!==undefined){
        if(principal.guard_epoch!==Number(guard.epoch)||principal.generation!==guard.generation)throw new HttpError(409,'guard_context_changed');
        if(await foregroundReplyActive(client,{generation:guard.generation,epoch:Number(guard.epoch),mode:guard.mode}))throw new HttpError(409,'foreground_reply_active');
      }
      const result=await change(client),moves=typeof options.epoch==='function'?options.epoch(result):options.epoch!==false;
      const epoch=moves?Number((await client.query('UPDATE guard_state SET epoch=epoch+1 WHERE singleton RETURNING epoch')).rows[0].epoch):Number(guard.epoch);
      const refresh=moves&&(typeof options.refresh==='function'?options.refresh(result):options.refresh!==false);
      if(refresh)await requestWorkflow(client,'honcho','refresh',epoch);
      if(refresh===true)await requestWorkflow(client,'memory_review','refresh',epoch);
      else if(moves)await keepArchivePass(client,{generation:guard.generation,epoch,mode:guard.mode});
      if(refresh&&refresh!==true)for(const id of new Set(refresh)) {
        await requestWorkflow(client,'preparation',id,epoch);await requestWorkflow(client,'memory_review','source:'+id,epoch);
      }
      if(moves&&options.notes)await keepNotes(client,epoch,options.notes);
      await client.query('INSERT INTO owner_commands(id,request_hash,result,epoch,holds_memory) VALUES($1,$2,$3,$4,$5)',[operationId,hash,JSON.stringify(result),epoch,refresh!==false&&options.holdsMemory!==false]);
      await client.query('COMMIT');return result;
    } catch(error) {await client.query('ROLLBACK');throw error;}
    finally {client.release();}
  }
}
