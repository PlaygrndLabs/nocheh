import {readFileSync,readdirSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {BufferJSON,initAuthCreds,proto,type AuthenticationCreds,type AuthenticationState,type SignalDataSet,type SignalDataTypeMap} from '@whiskeysockets/baileys';
import {digest,replaceFile} from './durable.js';

/*
 * The linked device's keys (ADR-0333): WhatsApp's credentials and every Signal key Baileys keeps (sessions, pre-keys,
 * sender keys, app-state keys, the LID mapping, device lists, trust tokens, identity keys), one file each in `directory`,
 * each replaced whole so a crash never leaves half a key. Baileys' own multi-file store writes in place, which a crash can
 * tear; a torn session file means undecryptable messages and a relink.
 */

const CREDS='creds.json';
// Baileys names key types in lowercase words; anything else is not a key type and never becomes a file name.
const TYPE=/^[a-z][a-z-]{0,39}$/;

/** A key's file. Ids carry ':' '/' and '@' (sender keys name a group and a device), so they are escaped; a very long
 * one is named by its digest so no file name passes the file system's limit. */
function keyFile(type:string,id:string):string {
  if(!TYPE.test(type))throw new Error('invalid_key_type');
  const escaped=encodeURIComponent(id).replace(/\*/g,'%2A');
  return `${type}-${escaped.length<=160?escaped:'~'+digest(id)}.json`;
}

function readStored(path:string):unknown {
  let text:string;
  try {text=readFileSync(path,'utf8');}
  catch(error) {if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw error;}
  // A key file that does not parse throws: a guessed key is worse than none.
  return JSON.parse(text,BufferJSON.reviver);
}

const encode=(value:unknown):Buffer=>Buffer.from(JSON.stringify(value,BufferJSON.replacer),'utf8');

/**
 * The linked device's auth state, kept in `directory`. `wipe` removes every key file and ends this state: Baileys may
 * still write through a socket that is closing (a late creds or key update after a logout), and such a write must not
 * bring the old link back, so after a wipe this state writes nothing. Start a new link with a new fileAuthState.
 * `registered` is whether WhatsApp accepted this device (the phone confirmed the pairing code).
 */
export async function fileAuthState(directory:string):Promise<{state:AuthenticationState;saveCreds:()=>Promise<void>;wipe:()=>Promise<void>;registered:()=>boolean}> {
  let ended=false;
  const stored=readStored(join(directory,CREDS));
  const creds=(stored&&typeof stored==='object'?stored:initAuthCreds()) as AuthenticationCreds;
  const write=(name:string,value:unknown)=>{if(!ended)replaceFile(directory,name,encode(value));};
  const remove=(name:string)=>{
    if(ended)return;
    try {unlinkSync(join(directory,name));}
    catch(error) {if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  };
  const keys={
    async get<T extends keyof SignalDataTypeMap>(type:T,ids:string[]):Promise<{[id:string]:SignalDataTypeMap[T]}> {
      const found:{[id:string]:SignalDataTypeMap[T]}={};
      for(const id of ids) {
        let value=readStored(join(directory,keyFile(type,id)));
        if(value===undefined||value===null)continue;
        // As Baileys' own store does: app-state keys are protos, and their readers call its methods.
        if(type==='app-state-sync-key')value=proto.Message.AppStateSyncKeyData.fromObject(value as Record<string,unknown>);
        found[id]=value as SignalDataTypeMap[T];
      }
      return found;
    },
    async set(data:SignalDataSet):Promise<void> {
      for(const [type,values] of Object.entries(data)) {
        for(const [id,value] of Object.entries(values??{})) {
          const name=keyFile(type,id);
          if(value===null||value===undefined)remove(name);else write(name,value);
        }
      }
    },
  };
  const state:AuthenticationState={creds,keys};
  return {
    state,
    saveCreds:async()=>write(CREDS,state.creds),
    wipe:async()=>{
      ended=true;
      wipeAuth(directory);
    },
    registered:()=>!ended&&state.creds.registered===true&&typeof state.creds.me?.id==='string',
  };
}

/** Removes every key file in `directory`, without reading them: keys that cannot be read are wiped as well. */
export function wipeAuth(directory:string):void {
  let names:string[]=[];
  try {names=readdirSync(directory);}
  catch(error) {if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  for(const name of names) {
    try {unlinkSync(join(directory,name));}
    catch(error) {if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  }
}
