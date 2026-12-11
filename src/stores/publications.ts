import type pg from 'pg';
import {HttpError} from '../http.js';
import {requestWorkflow} from '../workflows/store.js';
import {canonical} from '../archive.js';
import type {GuardBinding} from './guards.js';
import {keepNotes} from './notes-epochs.js';

// Preparing the first guarded copy or first derivative selection cannot revoke
// an unrelated authorized context. Their own reads still require a ready
// derived pointer. Replacements and learned publications retain the global
// authorization barrier.
export const blockingPublications="state='pending' AND (operation_kind NOT IN ('guard','selection') OR expected_revision IS NOT NULL)";

export interface RepresentationChange {
  kind:'guard'|'selection'|'memory';source_id:string;revision:number;expected_revision:number|null;operation_id:string;
  input_binding?:GuardBinding;
}

/** Call only after the owning derived repository validates its durable draft. */
export async function revokeBeforePublication(control:pg.Pool,change:RepresentationChange):Promise<void> {
  const client=await control.connect();
  try {
    await client.query('BEGIN');
    const state=(await client.query('SELECT g.epoch,g.mode,i.generation FROM guard_state g CROSS JOIN installation i WHERE g.singleton AND i.singleton FOR UPDATE OF g')).rows[0];
    const previous=(await client.query('SELECT * FROM guard_publications WHERE id=$1',[change.operation_id])).rows[0];
    if(previous) {
      if(previous.operation_kind!==change.kind||previous.source_id!==change.source_id||previous.revision!==change.revision||previous.expected_revision!==change.expected_revision)
        throw new HttpError(409,'representation_operation_conflict');
    } else {
      if(change.input_binding&&canonical(change.input_binding)!==canonical({generation:state.generation,epoch:Number(state.epoch),mode:state.mode}))
        throw new HttpError(409,'guard_context_changed');
      // A first representation or first derivative selection has no previously
      // authorized content to revoke. Replacing existing content revokes before
      // visibility. Revoking on a first transcript would interrupt every
      // in-flight turn in the installation for content none of them used.
      const changed=change.expected_revision!==null;
      const epoch=changed?Number((await client.query('UPDATE guard_state SET epoch=epoch+1 WHERE singleton RETURNING epoch')).rows[0].epoch):Number(state.epoch);
      await client.query(`INSERT INTO guard_publications(id,operation_kind,source_id,revision,expected_revision,epoch) VALUES($1,$2,$3,$4,$5,$6)`,
        [change.operation_id,change.kind,change.source_id,change.revision,change.expected_revision,epoch]);
      if(changed) {
        // A learned memory correction keeps every chat's Hermes notes; a new guarded copy or selection may mask what a
        // note copied, so it starts them fresh (ADR-0292).
        if(change.kind==='memory')await keepNotes(client,epoch,'all');
        await client.query('INSERT INTO guard_invalidations(source_id,epoch) VALUES($1,$2)',[change.source_id,epoch]);
        // The owner's change to a Fact changes no message's write and no message's learning: Facts are never written to
        // Honcho (ADR-0348). So it asks for no sweep or archive pass, which would learn old messages again (ADR-0370).
        if(change.kind!=='memory'){await requestWorkflow(client,'honcho','refresh',epoch);await requestWorkflow(client,'memory_review','refresh',epoch);}
      }
    }
    await client.query('COMMIT');
  } catch(error) {await client.query('ROLLBACK');throw error;}
  finally {client.release();}
}
