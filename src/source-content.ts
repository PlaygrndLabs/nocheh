import {isChatKind} from './chat-wire.js';
/** A display hint derived from original evidence; never a transcript or interpretation. */
export const contentLabels:Record<string,string>={
 voice:'Voice message',audio:'Audio',video_note:'Video message',video:'Video',photo:'Photo',
 document:'Document',sticker:'Sticker',animation:'Animation',file:'File',image:'Image',
 contact:'Contact',location:'Location',venue:'Venue',poll:'Poll',dice:'Dice',
 game:'Game',story:'Story',paid_media:'Paid media',invoice:'Invoice',
};

export function sourceContentTypes(kind:string,payload:unknown,artifactKinds:string[]=[]):string[] {
 const types=new Set<string>();
 const value=payload&&typeof payload==='object'&&!Array.isArray(payload)?payload as Record<string,unknown>:{};
 const message=['message','edited_message','channel_post','edited_channel_post'].map(key=>value[key])
  .find(item=>item&&typeof item==='object'&&!Array.isArray(item)) as Record<string,unknown>|undefined;
 const body=message??value;
 for(const key of Object.keys(contentLabels))if(body[key]!=null)types.add(key);
 for(const key of artifactKinds)types.add(key in contentLabels?key:'file');
 if(isChatKind(kind)&&!types.size&&body?.message_id==null&&value.message_reaction!=null)types.add('reaction');
 return [...types];
}

export function sourceContentLabel(type:string):string {
 return contentLabels[type]??(type==='reaction'?'Reaction':'Attachment');
}

/** What a message says that holds a contact, a place, a poll, dice or a game in place of words, on one line; null for any other. */
export function structuredSummary(message:any):string|null {
 const line=(parts:unknown[],between=' · ')=>parts.filter(part=>part!==undefined&&part!==null&&part!=='').join(between)||null;
 if(message?.contact)return line([message.contact.first_name,message.contact.last_name,message.contact.phone_number]);
 if(message?.venue)return line([message.venue.title,message.venue.address]);
 if(message?.location)return line([message.location.latitude,message.location.longitude],', ');
 if(message?.poll)return message.poll.question??null;
 if(message?.dice)return line([message.dice.emoji,message.dice.value]);
 return message?.game?.title??null;
}

/** How a page shows a file itself: as a picture, a video or a sound. */
export type FileMedia='image'|'video'|'audio';
/** Each kind of file a page can show, as a received message or an export of Telegram Desktop names it, and the type it has when none is told. */
const mediaKinds:Record<string,readonly [FileMedia,string]>={
 photo:['image','image/jpeg'],image:['image','image/jpeg'],sticker:['image','image/webp'],
 video:['video','video/mp4'],video_note:['video','video/mp4'],animation:['video','video/mp4'],video_file:['video','video/mp4'],video_message:['video','video/mp4'],
 voice:['audio','audio/ogg'],audio:['audio','audio/mpeg'],voice_message:['audio','audio/ogg'],audio_file:['audio','audio/mpeg'],
};
/** The only types a page is given a file as, so that nothing in one ever runs there. */
const safeTypes:Record<FileMedia,readonly string[]>={
 image:['image/jpeg','image/png','image/webp','image/gif'],
 video:['video/mp4','video/webm','video/ogg'],
 audio:['audio/ogg','audio/mpeg','audio/mp4','audio/wav','audio/webm'],
};
/** The type a page is given a file as: one of these, or a plain download. */
export const pageType=(type:unknown):string=>typeof type==='string'&&Object.values(safeTypes).some(types=>types.includes(type))?type:'application/octet-stream';
/** How a page may show a file of this `kind` and `type`, and as which type; null for one that it only offers to download. A document is
 *  shown when its type says that it is a picture, a video or a sound. */
export function fileMedia(kind:string,type?:unknown):{media:FileMedia;type:string}|null {
 const given=typeof type==='string'?type.toLowerCase():'',known=mediaKinds[kind];
 if(known)return {media:known[0],type:safeTypes[known[0]].includes(given)?given:known[1]};
 const media=(['image','video','audio'] as const).find(name=>safeTypes[name].includes(given));
 return media?{media,type:given}:null;
}
