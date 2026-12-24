import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {canonical,digest} from '../archive.js';
import {HttpError} from '../http.js';
import {requestWorkflow,enterFamily,leaveFamily,type ExecutionAuthority} from '../workflows/store.js';
import {ArchiveRepository,type FileReference} from './archive.js';
import {DerivedRepository,type DerivativeReference} from './derived.js';
import {GuardRepository} from './guards.js';
import type {StorePools} from './connections.js';
import {timed} from './stage-timings.js';
import type {RuntimeCall} from '../runtime.js';
import {NO_CREDIT} from '../security/out-of-credit.js';
import {characters,firstCharacters} from '../file-text.js';

export interface DerivationEngine {
  readonly name:string;readonly version:string;readonly outputKind:'transcript'|'extracted_text';
  run(bytes:Buffer,metadata:ReadManifest,configuration:Record<string,unknown>):Promise<string|{kind:'extraction_status';text:string}>;
}

/** A PDF is never decoded as plain text, even when its bytes happen to be valid UTF-8. */
function isPdf(bytes:Buffer):boolean {return bytes.subarray(0,1024).includes('%PDF-');}

const READINGS:Record<string,string>={
  scanned:'This document is scanned pages without a text layer; its original file is kept.',
  unreadable:'This document could not be read; its original file is kept.',
  unsupported:'Text extraction is unavailable for this original file.',
  too_large:'This document is too large to read; its original file is kept.'};
const SIGHTS:Record<string,string>={
  not_configured:'Images are not read until Settings › Models has a provider for them; the original file is kept.',
  unreadable:'This image could not be read; its original file is kept.',
  too_large:'This image is too large to read; its original file is kept.',
  failed:'This image could not be read; its original file is kept.'};
/** Videos whose speech is transcribed (ADR-0350): Telegram's and WhatsApp's own kind and a Telegram Desktop export's. */
export const VIDEOS:readonly string[]=['video','video_file'];
// Stickers, animations and the preview pictures chat apps make of a file keep their original only; a video is never
// read as a document, only its speech is transcribed.
const UNREAD=['sticker','animation','thumbnail',...VIDEOS];

/** What a file's manifest says of it: its kind, where it came from and its app's details. */
export interface ReadManifest {kind:string;source_ref?:string|null;metadata:Record<string,unknown>}
/** Plain files: a document sent in Telegram or WhatsApp, and a file of a Telegram Desktop export. */
const PLAIN=['document','file'];
const AUDIO=/\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|wma|amr|aiff?|caf|weba|mka)$/i,MOVIES=/\.(mp4|m4v|mov|mkv|webm|avi|wmv|3gp|mpe?g|flv|mts|m2ts)$/i,
  PICTURES=/\.(jpe?g|png|gif|webp|bmp|tiff?|heic|heif|avif)$/i;
const fileName=(file:ReadManifest)=>[file.metadata.file_name,file.metadata.relative_path].find(value=>typeof value==='string') as string|undefined??'';
const fileMime=(file:ReadManifest)=>typeof file.metadata.mime_type==='string'?file.metadata.mime_type.split(';')[0]!.trim().toLowerCase():'';
/** What a file is read as (ADR-0420). A preview picture a chat app made of a file is never read. Audio, video and
 *  pictures sent as plain files are read as the recording or image they are, by their MIME type, else their name;
 *  every other file keeps its own kind. */
export function readingKind(file:ReadManifest):string {
  if(['thumbnail','thumb'].includes(file.kind)||file.source_ref?.startsWith('desktop:thumbnail:'))return 'thumbnail';
  if(!PLAIN.includes(file.kind))return file.kind;
  const mime=fileMime(file),name=fileName(file);
  for(const [kind,pattern] of [['audio',AUDIO],['video',MOVIES],['image',PICTURES]] as const)
    if(mime.startsWith(kind+'/')||(!mime.startsWith('audio/')&&!mime.startsWith('video/')&&!mime.startsWith('image/')&&pattern.test(name)))return kind;
  return file.kind;
}
/** A file whose read text is longer than this gets a short summary on top of it when it is saved (ADR-0425). */
export const SUMMARIZED=2000;
/** How a file's summary opens its read text. A model wrote it from the file, so whoever reads it reads it as the file's. */
export const SUMMARY_OPENING='[Summary of this file, written when it was saved: ';
// The summary is written from at most 20,000 of a file's characters, and kept to a few sentences.
const SUMMARY_FROM=20000,SUMMARY_KEPT=600;
// A longer file's summary reads its start, middle and end, so a subject deep in it shows in the summary too.
const SUMMARY_PARTS=[10000,5000,5000] as const;
/** The parts of a file's text its summary is written from, each with the character it starts at: the whole text, or a
 *  long file's start, middle and end. */
export function summaryParts(text:string):{from:number,text:string}[] {
  const chars=Array.from(text),length=chars.length,[start,middle,end]=SUMMARY_PARTS;
  if(length<=SUMMARY_FROM)return [{from:0,text}];
  return [[0,start],[Math.max(start,Math.floor((length-middle)/2)),middle],[length-end,end]]
    .map(([from,count])=>({from:from!,text:chars.slice(from,from!+count!).join('')}));
}
// Talk recorded in a chat is no file: a voice note and a round video get no summary.
const TALK=['voice','voice_message','video_note','video_message'];
/** A file's read text with a short summary of it on top, written once on the secret check's model (ADR-0425). Short text
 *  needs none, and a summary never holds a file back: on any failure the text is kept without one. Only a provider account
 *  out of credit makes a `waits` file wait for its summary: the text's secret check, on that same account, waits then
 *  anyway (ADR-0485). A recording never waits, since asking again would pay for its transcription again. */
async function summarized(runtime:RuntimeCall,text:string,name:string,waits=false):Promise<string> {
  const length=characters(text);
  if(length<=SUMMARIZED)return text;
  try {
    const result=await runtime('file.summarize',{parts:summaryParts(text),name:firstCharacters(name,1000),characters:length},20000);
    const summary=typeof result.summary==='string'?firstCharacters(result.summary.replace(/\s+/g,' ').replaceAll('[','(').replaceAll(']',')').trim(),SUMMARY_KEPT):'';
    return summary?`${SUMMARY_OPENING}${summary}]\n\n${text}`:text;
  }catch(error) {
    if(waits&&error instanceof HttpError&&error.code===NO_CREDIT)throw error;
    return text;
  }
}
/** A file's read text without the summary on top of it: learning reads the file's own words only (ADR-0425). */
export function withoutSummary(text:string):string {
  const end=text.startsWith(SUMMARY_OPENING)?text.indexOf(']\n\n'):-1;
  return end<0?text:text.slice(end+3);
}
/** Files are read by the runtime's own readers (Hermes): documents (Word, Excel, PowerPoint, old
 * Office, OpenDocument, RTF, EPUB and PDF) by its document reader, and photos and images by its
 * vision tool with the Images model of Settings › Models. Small plain UTF-8 text is read here as it is;
 * longer text, text in another encoding and ZIP files go to the reader too (ADR-0420). */
export function documentExtraction(runtime:RuntimeCall):DerivationEngine {
  return {name:'runtime-documents',version:'2',outputKind:'extracted_text',async run(bytes,file,configuration){
    if(Object.keys(configuration).length)throw new HttpError(400,'unsupported_extraction_configuration');
    const name=fileName(file),kind=readingKind(file);
    const mime=typeof file.metadata.mime_type==='string'?file.metadata.mime_type:'';
    if(UNREAD.includes(kind))return {kind:'extraction_status',text:READINGS.unsupported!};
    if(['photo','image'].includes(kind)||/^image\//i.test(mime)) {
      const result=await runtime('image.read',{bytes_base64:bytes.toString('base64'),name,mime_type:mime},360000);
      if(result.state==='done'&&typeof result.text==='string'&&result.text)return result.text;
      if(result.state==='failed'&&RETRY.has(String(result.reason)))throw new HttpError(503,result.error_code===NO_CREDIT?NO_CREDIT:'image_reading_unavailable');
      return {kind:'extraction_status',text:SIGHTS[String(result.state)]??SIGHTS.failed!};
    }
    if(bytes.length<=200000&&!bytes.includes(0)&&!isPdf(bytes)) {
      let text:string|null=null;
      try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{/* a binary document goes to the reader */}
      if(text!==null)return summarized(runtime,text,name,true);
    }
    const result=await runtime('file.extract',{bytes_base64:bytes.toString('base64'),name,mime_type:mime},180000);
    if(result.state==='done'&&typeof result.text==='string'&&result.text)return summarized(runtime,result.text,name,true);
    return {kind:'extraction_status',text:READINGS[String(result.state)]??READINGS.unreadable!};
  }};
}

/** Recordings to transcribe: Telegram's own kinds and the media types of a Telegram Desktop export, videos included. */
export const RECORDINGS:readonly string[]=['voice','audio','video_note','voice_message','audio_file','video_message',...VIDEOS];
/** A file transcribed rather than read: a recording, or audio or video sent as a plain file (ADR-0420). */
export const isRecording=(file:ReadManifest)=>RECORDINGS.includes(readingKind(file));
/** Voice notes saved before transcription was set up keep their original bytes and this status. */
export const VOICE_ARCHIVED='Voice note archived; transcription is not available.';
/** A video saved before transcription was set up keeps its original file and this status. */
export const VIDEO_ARCHIVED='Video archived; its speech is not transcribed until a voice provider is set up.';
/** The statuses a recording keeps only until a voice provider has a key; it is transcribed then. */
export const ARCHIVED:readonly string[]=[VOICE_ARCHIVED,VIDEO_ARCHIVED];
export function archivedVoice():DerivationEngine {
  return {name:'nocheh-voice-archive',version:'1',outputKind:'transcript',async run(_bytes,_file,configuration){
    if(Object.keys(configuration).length)throw new HttpError(400,'unsupported_transcription_configuration');
    return {kind:'extraction_status',text:VOICE_ARCHIVED};
  }};
}

const HEARINGS:Record<string,string>={
  not_configured:VOICE_ARCHIVED,
  silent:'This recording has no speech to transcribe; its original audio is kept.',
  unsupported:'This recording cannot be transcribed in its format; its original audio is kept.',
  too_large:'This recording is too large to transcribe; its original audio is kept.',
  failed:'This recording could not be transcribed; its original audio is kept.'};
const SCREENINGS:Record<string,string>={
  not_configured:VIDEO_ARCHIVED,
  silent:'This video has no speech to transcribe; its original file is kept.',
  unsupported:'This video\'s sound cannot be transcribed; its original file is kept.',
  too_large:'This video is too large or too long to transcribe; its original file is kept.',
  failed:'This video\'s speech could not be transcribed; its original file is kept.'};
// A provider that is busy or unreachable is tried again by the preparation workflow.
const RETRY=new Set(['rate_limited','provider_error','timed_out']);
/** Voice notes, audio files, round videos and the speech in videos are transcribed by the runtime's own
 * transcriber (Hermes) with the provider chosen in Settings › Models. Without one, a note keeps the archived
 * status, so its reply never waits, and is transcribed once a provider is chosen. Every recording is
 * transcribed whole, whoever sent it (ADR-0264). */
export function voiceTranscription(runtime:RuntimeCall):DerivationEngine {
  return {name:'runtime-voice',version:'1',outputKind:'transcript',async run(bytes,file,configuration){
    if(Object.keys(configuration).length)throw new HttpError(400,'unsupported_transcription_configuration');
    const text=(name:string)=>typeof file.metadata[name]==='string'?file.metadata[name] as string:'';
    // Telegram's stated length is the sender's to set: a usage hint only.
    const duration=file.metadata.duration,kind=readingKind(file);
    const result=await runtime('voice.transcribe',{bytes_base64:bytes.toString('base64'),name:text('file_name')||text('relative_path'),
      mime_type:text('mime_type'),kind,...(typeof duration==='number'&&duration>=0?{duration}:{})},840000);
    if(result.state==='done'&&typeof result.text==='string'&&result.text)
      return TALK.includes(kind)?result.text:summarized(runtime,result.text,text('file_name')||text('relative_path'));
    if(result.state==='failed'&&RETRY.has(String(result.reason)))throw new HttpError(503,result.error_code===NO_CREDIT?NO_CREDIT:'transcription_unavailable');
    const statuses=VIDEOS.includes(kind)?SCREENINGS:HEARINGS;
    return {kind:'extraction_status',text:statuses[String(result.state)]??statuses.failed!};
  }};
}

export class ReprocessingRepository {
  constructor(readonly stores:StorePools,readonly archive:ArchiveRepository,readonly derived:DerivedRepository,
    readonly guards:GuardRepository,readonly dataDir:string,readonly engines:readonly DerivationEngine[]){}

  private engine(name:string,version:string):DerivationEngine {
    const engine=this.engines.find(engine=>engine.name===name&&engine.version===version);
    if(!engine)throw new HttpError(400,'unknown_derivation_engine');return engine;
  }

  async request(file:FileReference,producer:string,version:string,configuration:Record<string,unknown>,operationId:string):Promise<string> {
    this.engine(producer,version);
    if(!operationId||Buffer.byteLength(operationId)>200||Buffer.byteLength(canonical(configuration))>65536)
      throw new HttpError(400,'invalid_reprocess_request');
    await this.archive.verify(file.event);
    const manifest=(await this.stores.archive.query('SELECT event_id,file_hash,byte_size FROM artifacts WHERE id=$1',[file.id])).rows[0];
    if(file.store!=='archive'||file.kind!=='file'||!manifest||manifest.event_id!==file.event.id||manifest.file_hash!==file.input_hash||Number(manifest.byte_size)!==file.byte_size)
      throw new HttpError(409,'file_reference_conflict');
    const id=digest('reprocess:'+operationId),hash=digest(canonical({file,producer,version,configuration})),client=await this.stores.control.connect();
    try {
      await client.query('BEGIN');
      await client.query(`INSERT INTO reprocess_jobs(id,request_hash,file_reference,producer,producer_version,configuration)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,[id,hash,JSON.stringify(file),producer,version,JSON.stringify(configuration)]);
      if((await client.query('SELECT request_hash FROM reprocess_jobs WHERE id=$1',[id])).rows[0].request_hash!==hash)
        throw new HttpError(409,'reprocess_identity_conflict');
      await requestWorkflow(client,'preparation','reprocess:'+id);
      await client.query('COMMIT');return id;
    } catch(error) {await client.query('ROLLBACK');throw error;}
    finally {client.release();}
  }

  /** Existing Inngest preparation workers own retries; this is one fenced step. */
  async run(id:string,detectorVersion:string,detect:(text:string)=>Promise<unknown>,authority:ExecutionAuthority):Promise<DerivativeReference|null> {
    const client=await this.stores.control.connect();let locked=false,fenced=false;
    try {
      fenced=await enterFamily(client,'preparation',authority.owner,authority.epoch);
      if(!fenced)return null;
      locked=(await client.query('SELECT pg_try_advisory_lock(hashtextextended($1,803354)) AS locked',[id])).rows[0].locked;
      if(!locked)return null;
      const job=(await client.query('SELECT * FROM reprocess_jobs WHERE id=$1',[id])).rows[0];
      if(!job)throw new HttpError(404,'reprocess_job_missing');
      if(job.state==='failed'&&job.error_code==='invalid_transcription_response')return null;
      const file=job.file_reference as FileReference;
      await this.archive.verify(file.event);
      const previous=await this.derived.checkpoint('reprocess:'+id);
      let result:DerivativeReference;
      if(previous)result={store:'derived',kind:'artifact',id:previous.id,input_hash:previous.content_hash};
      else {
        await client.query("UPDATE reprocess_jobs SET state='running',attempts=attempts+1,error_code=NULL,updated_at=now() WHERE id=$1",[id]);
        if(!/^[a-f0-9]{64}$/.test(file.input_hash))throw new HttpError(409,'file_reference_conflict');
        const manifest=(await this.stores.archive.query('SELECT kind,source_ref,metadata,event_id,file_hash,byte_size FROM artifacts WHERE id=$1',[file.id])).rows[0];
        if(!manifest||manifest.event_id!==file.event.id||manifest.file_hash!==file.input_hash||Number(manifest.byte_size)!==file.byte_size)
          throw new HttpError(409,'file_reference_conflict');
        const bytes=await readFile(join(this.dataDir,'files',file.input_hash));
        if(digest(bytes)!==file.input_hash||bytes.length!==file.byte_size)throw new HttpError(409,'original_file_integrity_failed');
        const engine=this.engine(job.producer,job.producer_version),run=()=>engine.run(bytes,manifest,job.configuration);
        // A configured speech engine is on the reply path; its failures are timed too.
        const output=engine.outputKind==='transcript'?await timed(this.stores.control,file.event.id,'transcription','nocheh',run):await run();
        if(typeof output!=='string'&&(output.kind!=='extraction_status'||typeof output.text!=='string'))
          throw new HttpError(503,'invalid_derivation_result');
        result=await this.derived.record({operation_id:'reprocess:'+id,source:file.event,file,kind:typeof output==='string'?engine.outputKind:output.kind,content:Buffer.from(typeof output==='string'?output:output.text),
          producer:job.producer,producer_version:job.producer_version,configuration:job.configuration});
      }
      // Output is committed before guarding or completion; a retry reuses it.
      await this.guards.prepare(result,detectorVersion,detect);
      await client.query("UPDATE reprocess_jobs SET state='done',derived_id=$2,error_code=NULL,updated_at=now() WHERE id=$1",[id,result.id]);
      return result;
    } catch(error) {
      if(locked)await client.query("UPDATE reprocess_jobs SET state='failed',error_code=$2,updated_at=now() WHERE id=$1",[id,error instanceof HttpError?error.code:'reprocess_unavailable']).catch(()=>{});
      throw error;
    } finally {
      let failed=false;
      try {
        if(locked)await client.query('SELECT pg_advisory_unlock(hashtextextended($1,803354))',[id]);
        if(fenced)await leaveFamily(client,'preparation');
      }
      catch {failed=true;}
      client.release(failed);
    }
  }
}
