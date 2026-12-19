import {HttpError,object,string} from '../http.js';

/**
 * How tasks are described: statuses, priority names and the owner's own columns,
 * which the owner changes in Settings › Tasks, and the owner's one time zone, which
 * every part of Nocheh follows and the owner changes in Settings › General (ADR-0312).
 * Only these defaults live in code.
 */
export type StatusCategory='not_started'|'active'|'done'|'cancelled';
export type TaskColor='neutral'|'info'|'warn'|'good'|'bad'|'accent';
export type TaskStatus={id:string;name:string;category:StatusCategory;color:TaskColor};
export type TaskPriority={level:number;name:string;color:TaskColor};
export type PropertyType='text'|'number'|'select'|'multi_select'|'date'|'checkbox'|'url'|'person';
export type PropertyOption={id:string;name:string;color:TaskColor};
/** One of the owner's own columns. `shared` lets the chats of a project see it on that project's tasks;
 * a column is private to the owner until the owner shares it. */
export type TaskProperty={id:string;name:string;type:PropertyType;options:PropertyOption[];shared:boolean};
/** `project_statuses` holds the stages of each project that has its own (ADR-0392), by project id: that project's
 * tasks take their status from its list, every other task from `statuses`. */
export type TaskSettings={statuses:TaskStatus[];priorities:TaskPriority[];properties:TaskProperty[];time_zone:string;project_statuses:Record<string,TaskStatus[]>;
  /** A tracked topic's stage shows at the end of its Telegram topic name (ADR-0394). */
  topic_names:boolean;
  /** Nocheh reads each message of a project's groups and keeps that project's tasks current from it (ADR-0395). */
  auto_update:boolean;
  /** After how many days without a change an open task of a project leaves the current part of its list for the
   *  backlog (ADR-0410); 0 keeps every open task current. */
  current_days:number;
  /** The language auto update writes the titles of the tasks it adds or renames in, such as "English" (ADR-0427); ''
   *  writes each in the language of its message. */
  title_language:string};

export const categories:StatusCategory[]=['not_started','active','done','cancelled'];
export const colors:TaskColor[]=['neutral','info','warn','good','bad','accent'];
export const propertyTypes:PropertyType[]=['text','number','select','multi_select','date','checkbox','url','person'];
/** The coarse state the lists, counts and chat use: open work, finished, or dropped. */
export const stateOf=(category:StatusCategory)=>category==='done'?'done':category==='cancelled'?'dropped':'open';

export const defaultTaskSettings:TaskSettings={
  statuses:[
    {id:'todo',name:'To do',category:'not_started',color:'neutral'},
    {id:'doing',name:'In progress',category:'active',color:'info'},
    {id:'waiting',name:'Waiting',category:'active',color:'warn'},
    {id:'done',name:'Done',category:'done',color:'good'},
    {id:'dropped',name:'Dropped',category:'cancelled',color:'bad'},
  ],
  priorities:[
    {level:0,name:'No priority',color:'neutral'},{level:1,name:'Low',color:'neutral'},{level:2,name:'Medium',color:'info'},
    {level:3,name:'High',color:'warn'},{level:4,name:'Urgent',color:'bad'},
  ],
  properties:[],
  time_zone:'UTC',
  project_statuses:{},
  topic_names:true,
  auto_update:true,
  current_days:30,
  title_language:'',
};
/** A topic's Telegram name with its stage at the end, "Login page · Review", within Telegram's 128 characters: a long
 * name is cut, never the stage. */
export const TOPIC_NAME_MAX=128;
export function topicNameWith(base:string,stage:string):string {
  const end=' · '+stage;
  return end.length>=TOPIC_NAME_MAX?base.slice(0,TOPIC_NAME_MAX):base.slice(0,TOPIC_NAME_MAX-end.length).trimEnd()+end;
}
/** A topic's own name: what it is called without a stage Nocheh, or a person copying it, put at its end. The longest
 * stage name of any list that ends it is taken off; a name that is only a stage stays. */
export function topicNameWithout(name:string,settings:TaskSettings):string {
  const stages=[settings.statuses,...Object.values(settings.project_statuses)].flat().map(item=>' · '+item.name).sort((a,b)=>b.length-a.length);
  const end=stages.find(item=>name.endsWith(item)&&name.length>item.length);
  return end?name.slice(0,-end.length).trimEnd()||name:name;
}
/** The statuses a task picks from: its project's own stages when the project has them, else the owner's statuses. */
export const statusesOf=(settings:TaskSettings,project:string|null|undefined):TaskStatus[]=>(project&&settings.project_statuses[project])||settings.statuses;
/** A status by its id wherever it is named: the task's own list first, then every other, for history that names a
 * status of a list the task has left. */
export const statusNamed=(settings:TaskSettings,id:string,project?:string|null):TaskStatus|undefined=>
  [statusesOf(settings,project),settings.statuses,...Object.values(settings.project_statuses)].flat().find(item=>item.id===id);

const name=(value:unknown,code:string)=>{const text=string(value,200).trim().replace(/\s+/g,' ');if(!text||text.length>40)throw new HttpError(400,code);return text;};
const key=(value:unknown,code:string)=>{const text=string(value,40);if(!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(text))throw new HttpError(400,code);return text;};
const color=(value:unknown):TaskColor=>value===undefined?'neutral':colors.includes(value as TaskColor)?value as TaskColor:(()=>{throw new HttpError(400,'invalid_task_color');})();
/** An IANA time zone such as Asia/Kolkata, as this server's clock knows it. */
export function timeZone(value:unknown):string {
  const text=string(value,64);
  try{if(!/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(text)&&text!=='UTC')throw 0;new Intl.DateTimeFormat('en',{timeZone:text});return text;}
  catch{throw new HttpError(400,'invalid_task_time_zone');}
}
const unique=<T>(items:T[],id:(item:T)=>string,code:string)=>{if(new Set(items.map(item=>id(item).toLocaleLowerCase())).size!==items.length)throw new HttpError(400,code);return items;};

/** One list of statuses, checked: the owner's, or a project's own stages. */
function readStatuses(value:unknown):TaskStatus[] {
  if(!Array.isArray(value)||!value.length||value.length>20)throw new HttpError(400,'invalid_task_statuses');
  const rows=value.map(item=>{const row=object(item);
    if(!categories.includes(row.category as StatusCategory))throw new HttpError(400,'invalid_task_status');
    return {id:key(row.id,'invalid_task_status'),name:name(row.name,'invalid_task_status'),category:row.category as StatusCategory,color:color(row.color)};});
  unique(rows,row=>row.id,'duplicate_task_status');unique(rows,row=>row.name,'duplicate_task_status');
  // Each kind of state keeps at least one status, so every task always has somewhere to be.
  if(categories.some(category=>!rows.some(row=>row.category===category)))throw new HttpError(400,'task_status_category_required');
  return rows;
}

/** The owner's settings, checked as a whole; any part left out keeps its default. */
/** The longest a quiet task may stay on the current part of its list. */
export const CURRENT_DAYS_MOST=365;
export function readTaskSettings(input:unknown):TaskSettings {
  const body=object(input);
  if(Object.keys(body).some(field=>!['statuses','priorities','properties','time_zone','project_statuses','topic_names','auto_update','current_days','title_language'].includes(field)))throw new HttpError(400,'unknown_task_setting');
  // A language by its name, in any script: letters, spaces, brackets and hyphens.
  if(body.title_language!==undefined&&!(typeof body.title_language==='string'&&/^[\p{L}\p{M} ()-]{0,40}$/u.test(body.title_language.trim())))throw new HttpError(400,'invalid_task_settings');
  for(const flag of ['topic_names','auto_update'])if(body[flag]!==undefined&&typeof body[flag]!=='boolean')throw new HttpError(400,'invalid_task_settings');
  if(body.current_days!==undefined&&!(Number.isSafeInteger(body.current_days)&&(body.current_days as number)>=0&&(body.current_days as number)<=CURRENT_DAYS_MOST))throw new HttpError(400,'invalid_task_settings');
  const statuses=body.statuses===undefined?defaultTaskSettings.statuses:readStatuses(body.statuses);
  // A project's own stages follow the same rules as the statuses; a project left out, or set to null, has none.
  const project_statuses=body.project_statuses===undefined?defaultTaskSettings.project_statuses:(()=>{
    const lists=object(body.project_statuses),entries=Object.entries(lists).filter(([,list])=>list!==null);
    if(entries.length>200||Object.keys(lists).some(id=>!/^[a-f0-9]{64}$/.test(id)))throw new HttpError(400,'invalid_task_statuses');
    return Object.fromEntries(entries.map(([id,list])=>[id,readStatuses(list)]));
  })();
  const priorities=body.priorities===undefined?defaultTaskSettings.priorities:(()=>{
    if(!Array.isArray(body.priorities)||body.priorities.length!==5)throw new HttpError(400,'invalid_task_priorities');
    const rows=body.priorities.map((item,level)=>{const row=object(item);if(row.level!==level)throw new HttpError(400,'invalid_task_priorities');
      return {level,name:name(row.name,'invalid_task_priority'),color:color(row.color)};});
    return unique(rows,row=>row.name,'duplicate_task_priority');
  })();
  const properties=body.properties===undefined?defaultTaskSettings.properties:(()=>{
    if(!Array.isArray(body.properties)||body.properties.length>30)throw new HttpError(400,'invalid_task_properties');
    const rows=body.properties.map(item=>{const row=object(item);
      if(!propertyTypes.includes(row.type as PropertyType))throw new HttpError(400,'invalid_task_property');
      const choices=row.type==='select'||row.type==='multi_select';
      if(!choices&&row.options!==undefined&&!(Array.isArray(row.options)&&!row.options.length))throw new HttpError(400,'invalid_task_property');
      const options=!choices?[]:(()=>{
        if(!Array.isArray(row.options)||row.options.length>50)throw new HttpError(400,'invalid_task_property');
        return unique(row.options.map(option=>{const value=object(option);return {id:key(value.id,'invalid_task_property'),name:name(value.name,'invalid_task_property'),color:color(value.color)};}),
          option=>option.name,'duplicate_task_option');
      })();
      unique(options,option=>option.id,'duplicate_task_option');
      if(row.shared!==undefined&&typeof row.shared!=='boolean')throw new HttpError(400,'invalid_task_property');
      return {id:key(row.id,'invalid_task_property'),name:name(row.name,'invalid_task_property'),type:row.type as PropertyType,options,shared:row.shared===true};});
    unique(rows,row=>row.id,'duplicate_task_property');return unique(rows,row=>row.name,'duplicate_task_property');
  })();
  return {statuses,priorities,properties,time_zone:body.time_zone===undefined?defaultTaskSettings.time_zone:timeZone(body.time_zone),project_statuses,
    topic_names:body.topic_names===undefined?defaultTaskSettings.topic_names:body.topic_names as boolean,
    auto_update:body.auto_update===undefined?defaultTaskSettings.auto_update:body.auto_update as boolean,
    current_days:body.current_days===undefined?defaultTaskSettings.current_days:body.current_days as number,
    title_language:body.title_language===undefined?defaultTaskSettings.title_language:(body.title_language as string).trim().replace(/\s+/g,' ')};
}

/** Stored settings over the defaults; a stored part that no longer reads keeps the default. */
export function storedTaskSettings(value:unknown):TaskSettings {
  const stored=value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
  const settings={...defaultTaskSettings};
  for(const part of ['statuses','priorities','properties','time_zone','project_statuses','topic_names','auto_update','current_days','title_language'] as const)
    if(stored[part]!==undefined)try{(settings as any)[part]=(readTaskSettings({[part]:stored[part]}) as any)[part];}catch{}
  return settings;
}

/** The owner's clock: the time zone set in Settings › General (UTC until the owner sets one), read once for a request
 *  that shows the owner times, such as the owner's source tags (ADR-0261). Never shown to anyone else. */
export async function ownerTimeZone(db:{query(text:string,values?:unknown[]):Promise<{rows:any[]}>}):Promise<string> {
  const row=(await db.query('SELECT settings FROM owner_task_settings WHERE singleton')).rows[0];
  return storedTaskSettings(row?.settings).time_zone;
}

/** Set the owner's time zone alone (Settings › General, or the owner telling Nocheh in their private chat); 400
 *  `invalid_task_time_zone` for a zone this server's clock does not know. The task settings keep theirs and their
 *  revision, so an edit open in Settings › Tasks still saves; schedules already set keep their own zone. */
export async function setOwnerTimeZone(db:{query(text:string,values?:unknown[]):Promise<{rows:any[]}>},value:unknown):Promise<string> {
  const zone=timeZone(value);
  await db.query(`UPDATE owner_task_settings SET settings=settings||jsonb_build_object('time_zone',$1::text),updated_at=now()
    WHERE singleton`,[zone]);
  return zone;
}

/**
 * Tasks that changed list take a status of the list they are in now (ADR-0392): the same status when that list names
 * it, else its first status of the same kind, so the task stays open, done or dropped as it was. `from` is the project
 * they left, or null for the owner's own list.
 */
export async function fitTaskStatuses(db:{query(text:string,values?:unknown[]):Promise<{rows:any[]}>},ids:readonly string[],from:string|null):Promise<void> {
  if(!ids.length)return;
  const settings=storedTaskSettings((await db.query('SELECT settings FROM owner_task_settings WHERE singleton')).rows[0]?.settings);
  if(!Object.keys(settings.project_statuses).length)return;
  for(const task of (await db.query('SELECT id,status_id,state,project_id FROM owner_tasks WHERE id=ANY($1::text[])',[ids])).rows){
    const home=fittingStatus(settings,task.status_id,task.state,from,task.project_id);
    if(home.id!==task.status_id)await db.query('UPDATE owner_tasks SET status_id=$2 WHERE id=$1',[task.id,home.id]);
  }
}
/** The status a task with `status` (of the list of `from`) has in the list of `to`. */
export function fittingStatus(settings:TaskSettings,status:string,state:string,from:string|null,to:string|null):TaskStatus {
  const list=statusesOf(settings,to),same=list.find(item=>item.id===status);
  if(same&&stateOf(same.category)===state)return same;
  const kind=statusNamed(settings,status,from)?.category;
  return list.find(item=>item.category===kind&&stateOf(item.category)===state)??list.find(item=>stateOf(item.category)===state)!;
}

export type Repeat={every:number;unit:'day'|'week'|'month'|'year';weekdays?:number[];from:'due'|'done'};
/** How a task repeats: every N days, weeks (optionally on chosen weekdays, 0 is Sunday), months or years. */
export function readRepeat(value:unknown):Repeat|null {
  if(value===null||value===undefined)return null;
  const body=object(value);
  if(Object.keys(body).some(field=>!['every','unit','weekdays','from'].includes(field)))throw new HttpError(400,'invalid_task_repeat');
  const every=body.every===undefined?1:body.every,unit=body.unit,from=body.from??'due';
  if(!Number.isSafeInteger(every)||Number(every)<1||Number(every)>365||!['day','week','month','year'].includes(String(unit))||!['due','done'].includes(String(from)))
    throw new HttpError(400,'invalid_task_repeat');
  const repeat:Repeat={every:Number(every),unit:unit as Repeat['unit'],from:from as Repeat['from']};
  if(body.weekdays!==undefined&&body.weekdays!==null){
    if(unit!=='week'||!Array.isArray(body.weekdays)||!body.weekdays.length||body.weekdays.some(day=>!Number.isSafeInteger(day)||day<0||day>6))throw new HttpError(400,'invalid_task_repeat');
    repeat.weekdays=[...new Set(body.weekdays as number[])].sort();
  }
  return repeat;
}

const DAY=86400000;
const parse=(day:string)=>Date.parse(day+'T00:00:00Z');
const format=(time:number)=>new Date(time).toISOString().slice(0,10);
export const addDays=(day:string,days:number)=>format(parse(day)+days*DAY);
export const daysBetween=(from:string,to:string)=>Math.round((parse(to)-parse(from))/DAY);
/** A month or year later, on the same day of the month or the last day of a shorter month. */
function addMonths(day:string,months:number):string {
  const [year,month,date]=day.split('-').map(Number) as [number,number,number],index=year*12+month-1+months;
  const last=new Date(Date.UTC(Math.floor(index/12),index%12+1,0)).getUTCDate();
  return format(Date.UTC(Math.floor(index/12),index%12,Math.min(date,last)));
}
/** The next day after `day` that a repeat lands on. */
export function nextRepeat(day:string,repeat:Repeat):string {
  if(repeat.unit==='day')return addDays(day,repeat.every);
  if(repeat.unit==='month')return addMonths(day,repeat.every);
  if(repeat.unit==='year')return addMonths(day,12*repeat.every);
  if(!repeat.weekdays)return addDays(day,7*repeat.every);
  // Later chosen days in the same week first, then the chosen days every N weeks on.
  const weekStart=(value:string)=>parse(value)-new Date(parse(value)).getUTCDay()*DAY;
  for(let offset=1;offset<=7*repeat.every+7;offset++){
    const candidate=addDays(day,offset),weeks=Math.round((weekStart(candidate)-weekStart(day))/(7*DAY));
    if(repeat.weekdays.includes(new Date(parse(candidate)).getUTCDay())&&weeks%repeat.every===0)return candidate;
  }
  return addDays(day,7*repeat.every);
}
