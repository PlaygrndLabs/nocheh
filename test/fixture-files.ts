import {digest} from '../src/archive.js';
import type {SourceReference} from '../src/stores/archive.js';
import type {fixtureServices} from './fixture-agent.js';

/** What a file was read as: its text, what a recording says, or a note that there is nothing to read in it. */
export type FileReading='extracted_text'|'transcript'|'extraction_status';
/**
 * Stands in for the download and the preparation of the one file a message carries: the file is kept and read, and what it was read
 * as is checked and selected.
 */
export async function readFileForTest(s:ReturnType<typeof fixtureServices>,source:SourceReference,kind:FileReading,text:string):Promise<void> {
  const {archive}=s.access.stores,bytes=Buffer.from('file '+source.id),id=(await archive.query('SELECT id FROM artifacts WHERE event_id=$1',[source.id])).rows[0].id as string;
  await archive.query('UPDATE artifacts SET file_hash=$2,byte_size=$3 WHERE id=$1',[id,digest(bytes),bytes.length]);
  const file={store:'archive' as const,kind:'file' as const,id,event:source,input_hash:digest(bytes),byte_size:bytes.length};
  const output=await s.derived.record({operation_id:'read:'+kind+':'+source.id,source,file,kind,content:Buffer.from(text),producer:'fixture',producer_version:'1',configuration:{}});
  for(const part of [file,output])await s.guards.prepare(part,'fixture',s.detect);
  await s.selections.activate(output,null,'read:select:'+source.id);
}
