import type {MemoryEngine} from './engine.js';

/**
 * Memory names a person by a participant id: `person_` and the People entry's id. Honcho's learning prompt tells the
 * model to write that id as the subject of every fact, after any instructions of Nocheh's, so its facts, summaries and
 * answers read "person_3f…" even when the message named its sender (ADR-0355). Every text a read gives back has each such
 * id replaced by the person's name, and the assistant's id by `assistant`, at read time: a rename shows at once and
 * nothing is rewritten in the engine. An answer in a set `format` is left as the engine gave it, since code reads it.
 * A failed name lookup leaves the text as it was.
 */
const person=/\bperson_([a-f0-9]{64})\b/g;

export function namedParticipants(engine:MemoryEngine,names:(ids:readonly string[])=>Promise<Map<string,string>>,
  assistant:{id:string;name:string}):MemoryEngine {
  const own=new RegExp(`\\b${assistant.id.replace(/[^A-Za-z0-9_]/g,'')}\\b`,'g');
  const named=async(texts:readonly string[]):Promise<(text:string)=>string>=>{
    const ids=new Set<string>();
    for(const text of texts)for(const match of text.matchAll(person))ids.add(match[1]!);
    let found=new Map<string,string>();
    if(ids.size)try{found=await names([...ids]);}catch(error) {
      console.warn(JSON.stringify({event:'memory_participant_names_failed',engine:engine.id,
        code:error instanceof Error&&/^[a-z_]{3,80}$/.test(error.message)?error.message:'memory_participant_names_error'}));
      return text=>text;
    }
    return text=>text.replace(person,(whole,id:string)=>found.get(id)??whole).replace(own,()=>assistant.name);
  };
  const facts=async<T extends {content:string}>(list:T[]):Promise<T[]>=>{
    const name=await named(list.map(fact=>fact.content));
    return list.map(fact=>({...fact,content:name(fact.content)}));
  };
  const wrapped:Partial<MemoryEngine>={
    async context(space,session,options) {
      const read=await engine.context(space,session,options),name=await named([read.summary,read.subject]);
      return {...read,summary:name(read.summary),subject:name(read.subject)};
    },
    async profile(space,participant) {
      const text=await engine.profile(space,participant);
      return (await named([text]))(text);
    },
    async ask(space,participant,question,options) {
      const answer=await engine.ask(space,participant,question,options);
      if(options.format||typeof answer.text!=='string')return answer;
      return {...answer,text:(await named([answer.text]))(answer.text)};
    },
    ...engine.hiddenFacts?{async hiddenFacts(space,options) {
      const page=await engine.hiddenFacts!(space,options);
      return {...page,facts:await facts(page.facts)};
    }}:{},
    ...engine.facts?{async facts(space,participant,options) {
      const page=await engine.facts!(space,participant,options);
      return {...page,facts:await facts(page.facts)};
    }}:{},
    ...engine.factsById?{async factsById(space,participant,ids,options) {
      const read=await engine.factsById!(space,participant,ids,options);
      return {...read,facts:await facts(read.facts)};
    }}:{},
    ...engine.mostDerived?{async mostDerived(space,participant,options) {
      const read=await engine.mostDerived!(space,participant,options);
      return {...read,facts:await facts(read.facts)};
    }}:{},
    ...engine.everyFact?{async everyFact(space,options) {
      const page=await engine.everyFact!(space,options);
      return {...page,facts:await facts(page.facts)};
    }}:{},
  };
  // Everything else is the engine's own, called on the engine itself.
  return new Proxy(engine,{get(target,key,receiver) {
    if(typeof key==='string'&&Object.hasOwn(wrapped,key))return wrapped[key as keyof MemoryEngine];
    const value=Reflect.get(target,key,target);
    return typeof value==='function'?value.bind(target):value;
  }});
}
