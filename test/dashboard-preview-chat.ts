/**
 * Made-up talks and files for an opened task (ADR-0524), shown by the dashboard's preview and by the members' one: `poster` has one of
 * everything a chat can hold, `long` is one that is folded at first.
 */
import {createHash} from 'node:crypto';
import {crc32,deflateSync} from 'node:zlib';
import type {TaskMessage,TaskMessageFile,TaskMessages} from '../src/task-messages-wire.js';

const id=(name:string)=>createHash('sha256').update('preview-chat:'+name).digest('hex');
/** A made-up poster as a PNG: a sheet in one colour with a sun and a few lines on it. */
function poster(width:number,height:number,[red,green,blue]:[number,number,number]):Buffer {
 const rows=Buffer.alloc(height*(1+width*3));
 for(let y=0;y<height;y++)for(let x=0;x<width;x++) {
  const sun=Math.hypot(x-width*.7,y-height*.3)<width*.16,line=[.62,.72,.82].some(at=>y>height*at&&y<height*(at+.045))&&x>width*.1&&x<width*(y>height*.8?.55:.9);
  rows.set(sun?[255,214,102]:line?[255,255,255]:[red,green,blue],y*(1+width*3)+1+x*3);
 }
 const part=(type:string,data:Buffer)=>{
  const body=Buffer.concat([Buffer.from(type),data]),size=Buffer.alloc(4),sum=Buffer.alloc(4);
  size.writeUInt32BE(data.length);sum.writeUInt32BE(crc32(body));return Buffer.concat([size,body,sum]);
 };
 const head=Buffer.alloc(13);head.writeUInt32BE(width,0);head.writeUInt32BE(height,4);head.set([8,2,0,0,0],8);
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),part('IHDR',head),part('IDAT',deflateSync(rows)),part('IEND',Buffer.alloc(0))]);
}
/** A quiet tone as a WAV file. */
function tone(seconds:number):Buffer {
 const sound=Buffer.alloc(44+8000*seconds);
 sound.write('RIFF',0);sound.writeUInt32LE(sound.length-8,4);sound.write('WAVEfmt ',8);sound.writeUInt32LE(16,16);sound.writeUInt16LE(1,20);sound.writeUInt16LE(1,22);sound.writeUInt32LE(8000,24);
 sound.writeUInt32LE(8000,28);sound.writeUInt16LE(1,32);sound.writeUInt16LE(8,34);sound.write('data',36);sound.writeUInt32LE(8000*seconds,40);
 for(let at=0;at<8000*seconds;at++)sound[44+at]=128+Math.round(12*Math.sin(at/6));
 return sound;
}
/** The files by id: their bytes, and the type a page is given them as. */
export const previewChatFiles=new Map<string,{type:string;bytes:Buffer}>();
function file(name:string,fields:Omit<TaskMessageFile,'id'|'ready'|'size'>&{size?:number},kept?:{type:string;bytes:Buffer}):TaskMessageFile {
 if(kept)previewChatFiles.set(id(name),kept);
 return {id:id(name),ready:!!kept,...fields,...(kept?{size:fields.size??kept.bytes.length}:{})};
}
const picture=(name:string,width:number,height:number,colour:[number,number,number])=>file(name,{media:'image',width,height},{type:'image/png',bytes:poster(width,height,colour)});
const files={
 old:picture('old',640,420,[52,96,148]),small:picture('small',360,480,[182,74,64]),square:picture('square',420,420,[44,122,98]),wide:picture('wide',640,300,[116,84,156]),
 voice:file('voice',{media:'audio',seconds:3,words:'The date is right now. Only the small version is left.'},{type:'audio/wav',bytes:tone(3)}),
 guide:file('guide',{media:null,name:'print-guide.pdf',size:2_400_000},{type:'application/octet-stream',bytes:Buffer.from('%PDF made up')}),
 clip:file('clip',{media:'video',seconds:12,width:640,height:360,size:4_100_000}),
};
/** A moment `days` ago at a time of that day, or a little before now when that has not come yet. */
function moment(days:number,time:string):string {
 const at=new Date();at.setDate(at.getDate()-days);at.setHours(Number(time.slice(0,2)),Number(time.slice(3)),0,0);
 return new Date(Math.min(at.getTime(),Date.now()-60_000)).toISOString();
}

/** A talk as the one who looks sees it: `me` is their name, `event` the message the owner's pages open. */
export function previewTalk(kind:'poster'|'long',{me,group,around=false,event}:{me:string;group:string;around?:boolean;event?:string}):TaskMessages {
 const say=(name:string,from:string|null,at:string,text:string,more:Partial<TaskMessage>={}):TaskMessage=>
  ({id:name,at,from,...(from===me?{me:true as const}:{}),text,place:{group,topic:'Launch posters'},link:'https://t.me/c/1000042/5/'+(at.length+name.length),...(event?{event}:{}),...more});
 const near=(message:TaskMessage):TaskMessage[]=>around?[{...message,near:true}]:[];
 if(kind==='long')return {first:'m0',more:4,messages:Array.from({length:24},(_,index)=>
  say('m'+index,index%3?'Ravi':'Sana',new Date(Date.now()-(30-index)*36e5).toISOString(),index?`Tray ${index} has its label.`:'The seed trays have no labels, who can write them?'))};
 return {first:'m1',more:0,messages:[
  ...near(say('n1','Sana',moment(3,'10:05'),'Good morning all')),
  say('m1','Lena',moment(3,'10:12'),'The poster still has the old date on it. Can somebody fix it before Thursday? The text is at https://example.com/launch/poster.',{files:[files.old]}),
  say('m2','Ravi',moment(3,'11:03'),'دیدمش، فردا درستش می‌کنم',{answers:'m1'}),
  say('m3','Ravi',moment(2,'16:20'),'',{answers:'m2',files:[files.voice],reactions:[{emoji:'👍',by:['Lena']}]}),
  say('m4','Sana',moment(2,'17:02'),'We need the final file as a PDF, A2, by Friday noon.',{forwarded:{from:'Print shop'},files:[files.guide],links:['https://example.com/print/how-to-send'],reactions:[{emoji:'👀',by:['Lena','Ravi','Mira']}]}),
  ...near(say('n2','Mira',moment(2,'17:10'),'Is anybody still at the office?')),
  say('m5','Lena',moment(1,'09:40'),'Posters first please, the stickers can wait.',{edited:true}),
  say('m6','Ravi',moment(1,'09:55'),'Here are the three sizes',{answers:'m1',files:[files.small]}),
  say('m7','Ravi',moment(1,'09:55'),'',{files:[files.square]}),
  say('m8','Ravi',moment(1,'09:55'),'',{files:[files.wide]}),
  say('m9','Lena',moment(1,'10:20'),'',{list:{title:'Before we print',items:[{text:'Check the date',done:true,by:'Ravi'},{text:'Send the file',done:false},{text:'Pay the deposit',done:false}]}}),
  say('m10','Ravi',moment(0,'08:15'),'',{answers:'m9',ticks:{title:'Before we print',done:['Send the file'],undone:[],added:[]}}),
  say('m11','Sana',moment(0,'08:20'),'This is how it looks on the wall',{files:[files.clip]}),
 ]};
}
