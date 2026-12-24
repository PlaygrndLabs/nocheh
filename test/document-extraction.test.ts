import {test} from 'node:test';
import assert from 'node:assert/strict';
import {SUMMARY_OPENING,documentExtraction,isRecording,readingKind,summaryParts,voiceTranscription,withoutSummary} from '../src/stores/reprocessing.js';
import {characters} from '../src/file-text.js';
import {HttpError} from '../src/http.js';

test('documents go to the runtime reader with their name and type, and plain text stays local', async () => {
  const calls:Record<string,unknown>[]=[];let answer:Record<string,unknown>={state:'done',text:'Synthetic slide text'};
  const engine=documentExtraction(async(operation,input)=>{assert.equal(operation,'file.extract');calls.push(input);return answer;});
  assert.equal(await engine.run(Buffer.from('Plain synthetic note متن'),{kind:'document',metadata:{file_name:'note.txt'}},{}),'Plain synthetic note متن');
  assert.deepEqual(await engine.run(Buffer.from([1,2,3]),{kind:'sticker',metadata:{mime_type:'image/webp'}},{}),
    {kind:'extraction_status',text:'Text extraction is unavailable for this original file.'},'stickers and moving pictures keep their original only');
  assert.equal(calls.length,0);
  const slides=Buffer.concat([Buffer.from('PK'),Buffer.alloc(8)]);
  assert.equal(await engine.run(slides,{kind:'document',metadata:{relative_path:'files/plan.pptx',mime_type:'application/vnd.ms-powerpoint'}},{}),'Synthetic slide text');
  assert.deepEqual(calls[0],{bytes_base64:slides.toString('base64'),name:'files/plan.pptx',mime_type:'application/vnd.ms-powerpoint'});
  answer={state:'scanned'};
  assert.deepEqual(await engine.run(Buffer.from('%PDF-1.4 synthetic'),{kind:'document',metadata:{file_name:'scan.pdf'}},{}),
    {kind:'extraction_status',text:'This document is scanned pages without a text layer; its original file is kept.'},'a text-looking PDF still goes to the reader');
  answer={state:'something_new'};
  assert.equal(((await engine.run(slides,{kind:'document',metadata:{}},{})) as {text:string}).text,'This document could not be read; its original file is kept.');
  await assert.rejects(engine.run(slides,{kind:'document',metadata:{}},{pages:2}),{code:'unsupported_extraction_configuration'});
});

test('photos and image files go to the runtime image reader; a busy provider is retried', async () => {
  const calls:Record<string,unknown>[]=[];let answer:Record<string,unknown>={state:'done',text:'GARDEN CLUB\nA made-up sign.'};
  const engine=documentExtraction(async(operation,input)=>{assert.equal(operation,'image.read');calls.push(input);return answer;});
  const image=Buffer.from([0xff,0xd8,0xff,0]);
  assert.equal(await engine.run(image,{kind:'photo',metadata:{}},{}),'GARDEN CLUB\nA made-up sign.');
  assert.equal(await engine.run(image,{kind:'file',metadata:{relative_path:'files/scan.png',mime_type:'image/png'}},{}),'GARDEN CLUB\nA made-up sign.');
  assert.deepEqual(calls[1],{bytes_base64:image.toString('base64'),name:'files/scan.png',mime_type:'image/png'});
  for(const reason of ['provider_error','rate_limited','timed_out']) {
    answer={state:'failed',reason};
    await assert.rejects(engine.run(image,{kind:'photo',metadata:{}},{}),{code:'image_reading_unavailable'},reason);
  }
  const status=async(value:Record<string,unknown>)=>{answer=value;return ((await engine.run(image,{kind:'photo',metadata:{}},{})) as {text:string}).text;};
  assert.equal(await status({state:'failed',reason:'refused'}),'This image could not be read; its original file is kept.');
  assert.equal(await status({state:'unreadable'}),'This image could not be read; its original file is kept.');
  assert.match(await status({state:'not_configured'}),/Settings › Models/);
});

test('a file is read as what it is: plain audio, video and pictures by type or name, and preview pictures never (ADR-0420)', async () => {
  const kind=(kind:string,metadata:Record<string,unknown>,source_ref:string|null=null)=>readingKind({kind,metadata,source_ref});
  assert.equal(kind('document',{file_name:'talk.m4a',mime_type:'audio/mp4'}),'audio');
  assert.equal(kind('file',{relative_path:'files/clip.MOV'}),'video','an export file without a MIME type goes by its name');
  assert.equal(kind('document',{file_name:'IMG_0001.HEIC',mime_type:'application/octet-stream'}),'image');
  assert.equal(kind('document',{file_name:'song.mp3',mime_type:'video/mp4'}),'video','the MIME type wins over the name');
  assert.equal(kind('document',{file_name:'notes.txt',mime_type:'text/plain'}),'document');
  assert.equal(kind('document',{file_name:'index.ts'}),'document','a TypeScript file is no video');
  assert.equal(kind('thumbnail',{width:90}),'thumbnail');
  assert.equal(kind('video_file',{relative_path:'video_files/a.mp4_thumb.jpg',mime_type:'video/mp4'},'desktop:thumbnail:video_files/a.mp4_thumb.jpg'),'thumbnail',
    'an export\'s preview picture keeps the kind of its message, but is no video');
  assert.equal(kind('voice',{}),'voice');
  assert.equal(isRecording({kind:'document',metadata:{mime_type:'audio/ogg'}}),true);
  assert.equal(isRecording({kind:'video_file',metadata:{},source_ref:'desktop:thumbnail:x_thumb.jpg'}),false);
  const calls:[string,Record<string,unknown>][]=[];
  const engine=documentExtraction(async(operation,input)=>{calls.push([operation,input]);return {state:'done',text:'A made-up reading'};});
  assert.deepEqual(await engine.run(Buffer.from([0xff,0xd8,0xff,0]),{kind:'thumbnail',metadata:{}},{}),
    {kind:'extraction_status',text:'Text extraction is unavailable for this original file.'});
  assert.equal(await engine.run(Buffer.from('ftypheic'),{kind:'document',metadata:{file_name:'IMG_0001.HEIC'}},{}),'A made-up reading');
  const long=Buffer.from('Synthetic minutes line\n'.repeat(20000));
  assert.equal(await engine.run(long,{kind:'document',metadata:{file_name:'minutes.txt'}},{}),'A made-up reading','long text goes to the reader');
  assert.deepEqual(calls.map(([operation,input])=>[operation,input.name]),[['image.read','IMG_0001.HEIC'],['file.extract','minutes.txt']]);
});

test('a file over 2,000 characters gets a short summary on top of its text, and never waits on one (ADR-0425)', async () => {
  const calls:[string,Record<string,unknown>][]=[];let summary:()=>Promise<Record<string,unknown>>=async()=>({summary:'An invoice [17]\n\nfor lanterns.'});
  let read='';
  const engine=documentExtraction(async(operation,input)=>{calls.push([operation,input]);
    return operation==='file.summarize'?summary():{state:'done',text:read};});
  const short='Short synthetic note.'.padEnd(2000,'.');
  assert.equal(await engine.run(Buffer.from(short),{kind:'document',metadata:{file_name:'short.txt'}},{}),short,'a short file needs none');
  assert.equal(calls.length,0);
  const text='Lantern invoice line\n'.repeat(120);
  const summarized=await engine.run(Buffer.from(text),{kind:'document',metadata:{file_name:'invoice.txt'}},{});
  assert.equal(summarized,`${SUMMARY_OPENING}An invoice (17) for lanterns.]\n\n${text}`);
  assert.deepEqual(calls[0],['file.summarize',{parts:[{from:0,text}],name:'invoice.txt',characters:text.length}]);
  assert.equal(withoutSummary(summarized as string),text,'memory learns the file\'s own words');
  assert.equal(withoutSummary(text),text);
  assert.equal(withoutSummary(`${SUMMARY_OPENING}Pays [secret 1]]\n\n${text}`),text,'a masked word at the end of a summary');
  // A long file's summary is written from its start, middle and end; the reader's text keeps every character.
  read='Ledger line with an amount\n'.repeat(2000);calls.length=0;
  const ledger=await engine.run(Buffer.from('%PDF-1.4 synthetic'),{kind:'document',metadata:{file_name:'ledger.pdf'}},{}) as string;
  assert.ok(ledger.endsWith(read));
  assert.deepEqual(calls[1]![1],{parts:[{from:0,text:read.slice(0,10000)},{from:24500,text:read.slice(24500,29500)},
    {from:49000,text:read.slice(49000)}],name:'ledger.pdf',characters:read.length});
  for(const failure of [async()=>{throw new Error('provider down');},async()=>({summary:'  '}),async()=>({})]) {
    summary=failure;
    assert.equal(await engine.run(Buffer.from(text),{kind:'document',metadata:{file_name:'invoice.txt'}},{}),text,'the text is kept without a summary');
  }
});

test('a file waits for its summary only while the provider account is out of credit, and a paid transcript never does (ADR-0485)', async () => {
  const text='Lantern invoice line\n'.repeat(120);let code='provider_out_of_credit';
  const runtime=async(operation:string)=>{if(operation==='file.summarize')throw new HttpError(503,code);return {state:'done',text};};
  const read=(bytes:string,name:string)=>documentExtraction(runtime).run(Buffer.from(bytes),{kind:'document',metadata:{file_name:name}},{});
  await assert.rejects(read(text,'invoice.txt'),{status:503,code});
  await assert.rejects(read('%PDF-1.4 synthetic','ledger.pdf'),{status:503,code});
  assert.equal(await voiceTranscription(runtime).run(Buffer.from('ID3'),{kind:'audio',metadata:{}},{}),text,'asking again would pay for the transcription again');
  code='runtime_unavailable';
  assert.equal(await read(text,'invoice.txt'),text,'any other failure still leaves the text without one');
});

test('a picture and a recording wait by the account\'s own reason while it is out of credit (ADR-0485)', async () => {
  let error_code:string|undefined='provider_out_of_credit';
  const runtime=async()=>({state:'failed',reason:'rate_limited',...(error_code?{error_code}:{})});
  const picture=()=>documentExtraction(runtime).run(Buffer.from([137,80,78,71]),{kind:'photo',metadata:{}},{});
  const recording=()=>voiceTranscription(runtime).run(Buffer.from('OggS'),{kind:'voice',metadata:{}},{});
  for(const read of [picture,recording])await assert.rejects(read(),{status:503,code:error_code});
  error_code=undefined;
  await assert.rejects(picture(),{status:503,code:'image_reading_unavailable'});await assert.rejects(recording(),{status:503,code:'transcription_unavailable'});
});

test('a long file\'s summary parts are its start, middle and end, counted in characters and never overlapping (ADR-0425)', () => {
  assert.deepEqual(summaryParts('Whole note'),[{from:0,text:'Whole note'}]);
  const emoji='😀'.repeat(20000);
  assert.deepEqual(summaryParts(emoji),[{from:0,text:emoji}],'20,000 characters go whole, an emoji counted as one');
  const parts=summaryParts('😀'+'a'.repeat(20000));
  assert.deepEqual(parts.map(part=>[part.from,characters(part.text)]),[[0,10000],[10000,5000],[15001,5000]],'just past the limit');
  assert.equal(parts[0]!.text.slice(0,3),'😀a');
  const long='b'.repeat(560000);
  assert.deepEqual(summaryParts(long).map(part=>[part.from,part.text.length]),[[0,10000],[277500,5000],[555000,5000]]);
});

test('an audio or video file\'s long transcript gets a summary; a voice note\'s never does (ADR-0425)', async () => {
  const transcript='Synthetic meeting talk about the harbor lanterns. '.repeat(60),asked:string[]=[];
  const engine=voiceTranscription(async(operation)=>{asked.push(operation);
    return operation==='file.summarize'?{summary:'A meeting about lanterns.'}:{state:'done',text:transcript};});
  assert.equal(await engine.run(Buffer.from('OggS'),{kind:'voice',metadata:{}},{}),transcript);
  assert.equal(await engine.run(Buffer.from('OggS'),{kind:'video_message',metadata:{}},{}),transcript,'a round video is talk too');
  assert.equal(await engine.run(Buffer.from('ID3'),{kind:'document',metadata:{file_name:'meeting.mp3',mime_type:'audio/mpeg'}},{}),
    `${SUMMARY_OPENING}A meeting about lanterns.]\n\n${transcript}`);
  assert.deepEqual(asked,['voice.transcribe','voice.transcribe','voice.transcribe','file.summarize']);
});
