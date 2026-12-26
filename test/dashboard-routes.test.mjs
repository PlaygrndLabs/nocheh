import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const compiled=await build({entryPoints:['dashboard/lib/routes.ts'],bundle:true,write:false,format:'esm',platform:'node'});
const {resolveRoute,pageIds,placeOf,formsOf,href}=await import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].text).toString('base64'));

test('current page names open as they are',()=>{
 for(const page of pageIds)assert.deepEqual(resolveRoute('#'+page+'?view=x'),{page,hash:null});
});

test('Members is its own page, among the chats, and opens a member or the add flow by its details',()=>{
 assert.equal(pageIds.indexOf('members'),pageIds.indexOf('messages')+1);
 assert.deepEqual(resolveRoute('#members?member='+'a'.repeat(64)),{page:'members',hash:null});
 assert.equal(href('members',{add:'b'.repeat(64)}),'#members?add='+'b'.repeat(64));
});

test('Keys is its own page, right after Connections',()=>{
 assert.equal(pageIds.indexOf('keys'),pageIds.indexOf('connections')+1);
 assert.deepEqual(resolveRoute('#keys'),{page:'keys',hash:null});
 assert.equal(href('keys'),'#keys');
});

test('Projects is its own page, right after Tasks, and the old Memory tab opens it (ADR-0466)',()=>{
 assert.equal(pageIds.indexOf('projects'),pageIds.indexOf('tasks')+1);
 assert.deepEqual(resolveRoute('#projects?project=p1'),{page:'projects',hash:null});
 assert.deepEqual(resolveRoute('#memory?view=projects'),{page:'projects',hash:'#projects'});
 assert.deepEqual(resolveRoute('#memory?view=projects&project=p1'),{page:'projects',hash:'#projects?project=p1'});
});

test('links Nocheh already sent keep working, with their details',()=>{
 assert.deepEqual(resolveRoute('#inbox?kind=memory_access&decision=abc'),{page:'inbox',hash:null});
 assert.deepEqual(resolveRoute('#inbox?action=abc'),{page:'inbox',hash:null});
 assert.deepEqual(resolveRoute('#activity?kind=entity&decision=abc'),{page:'inbox',hash:'#inbox?kind=entity&decision=abc'});
 assert.deepEqual(resolveRoute('#memoryMap?request=r1'),{page:'inbox',hash:'#inbox?kind=memory_access&decision=r1'},'a sent request link opens that request');
 assert.deepEqual(resolveRoute('#memory?view=learned&project=p1&entry=e1'),{page:'memory',hash:'#memory?view=facts&project=p1&entry=e1'});
 assert.deepEqual(resolveRoute('#memory?view=relations'),{page:'memory',hash:'#memory?view=people'});
 // What long-term memory learned was a sub-tab of it, and so was what a clean-up hid.
 assert.deepEqual(resolveRoute('#memory?view=longterm&tab=facts'),{page:'memory',hash:'#memory?view=facts'});
 assert.deepEqual(resolveRoute('#memory?view=longterm&about=p1'),{page:'memory',hash:'#memory?view=facts&about=p1'});
 assert.deepEqual(resolveRoute('#honcho?chat=42'),{page:'memory',hash:'#memory?chat=42&view=facts'});
 assert.deepEqual(resolveRoute('#memory?view=longterm&tab=cleanup'),{page:'memory',hash:'#memory?view=facts&list=hidden'});
 assert.deepEqual(resolveRoute('#memory?view=longterm&tab=actions'),{page:'memory',hash:null},'Health’s link opens the page it names');
});

test('old page names lead to the page and tab that now own them',()=>{
 assert.deepEqual(resolveRoute('#access?view=chats&chat=-10042'),{page:'chats',hash:'#chats?chat=-10042'});
 assert.deepEqual(resolveRoute('#access?view=rules'),{page:'chats',hash:'#chats?view=rules'});
 assert.deepEqual(resolveRoute('#sharing'),{page:'chats',hash:'#chats?view=rules'});
 assert.deepEqual(resolveRoute('#archive?source=abc'),{page:'messages',hash:'#messages?source=abc'});
 assert.deepEqual(resolveRoute('#imports'),{page:'messages',hash:'#messages?view=import'});
 assert.deepEqual(resolveRoute('#honcho'),{page:'memory',hash:'#memory?view=longterm'});
 assert.deepEqual(resolveRoute('#graph'),{page:'memory',hash:'#memory?view=people'});
 assert.deepEqual(resolveRoute('#monitoring'),{page:'system',hash:'#system'});
 assert.deepEqual(resolveRoute('#system?view=health'),{page:'system',hash:'#system'});
 assert.deepEqual(resolveRoute('#operations'),{page:'system',hash:'#system?view=backups'});
 assert.deepEqual(resolveRoute('#overview'),{page:'home',hash:'#home'});
 assert.deepEqual(resolveRoute('#system?view=usage'),{page:'usage',hash:'#usage'},'the old usage tab opens the Usage page');
 assert.deepEqual(resolveRoute('#settings?view=connections'),{page:'connections',hash:'#connections'},'the old Connections tab opens its page');
 assert.deepEqual(resolveRoute('#settings?view=connections&tab=github'),{page:'connections',hash:'#connections?view=github'});
 assert.deepEqual(resolveRoute('#settings?view=features'),{page:'settings',hash:'#settings'},'the old Features tab is part of General');
 assert.deepEqual(resolveRoute('#settings?view=speed'),{page:'settings',hash:'#settings?view=advanced'},'the old Speed tab is a card of Advanced');
 for(const view of ['yours','projects'])assert.deepEqual(resolveRoute('#connections?view='+view),{page:'connections',hash:'#connections'},'one tree holds yours and the projects’');
 assert.deepEqual(resolveRoute('#usage?tab=days&days=30'),{page:'usage',hash:'#usage?days=30'});
 assert.deepEqual(resolveRoute('#usage?tab=replies'),{page:'usage',hash:'#usage?tab=speed'});
 assert.deepEqual(resolveRoute('#honcho?view=learned'),{page:'memory',hash:'#memory?view=facts'},'an explicit tab wins');
});

test('the runs that were an Inbox tab open Schedules, which has them',()=>{
 for(const old of ['#inbox?view=runs','#inbox?view=history&tab=runs','#inbox?view=history&run=r1','#activity?view=runs'])assert.deepEqual(resolveRoute(old),{page:'schedules',hash:'#schedules'},old);
 assert.deepEqual(resolveRoute('#inbox?view=history&tab=organizing'),{page:'inbox',hash:null});
});

test('another page, tab or opened thing is another place, a side panel or a filter is not',()=>{
 assert.notEqual(placeOf('#projects'),placeOf('#projects?project=p1'));
 assert.notEqual(placeOf('#projects?project=p1'),placeOf('#projects?project=p2'));
 assert.notEqual(placeOf('#chats?chat=c1'),placeOf('#chats?chat=c1&view=rules'));
 assert.notEqual(placeOf('#inbox?view=history'),placeOf('#inbox?view=history&tab=organizing'));
 assert.equal(placeOf('#tasks?view=today'),placeOf('#tasks?view=today&task=t1'));
 assert.equal(placeOf('#schedules'),placeOf('#schedules?state=paused&q=brief'));
});

test('a step drops what a form holds when the form leaves the screen: not to a sub-tab, nor between Settings tabs',()=>{
 assert.equal(formsOf('#chats?chat=c1&tab=role'),formsOf('#chats?chat=c1'));
 assert.equal(formsOf('#settings'),formsOf('#settings?view=assistant&tab=tools'));
 assert.equal(formsOf('#members'),formsOf('#members?member=m1'),'the list and its limits stay behind an open member');
 for(const other of ['#members','#chats','#chats?chat=c2&tab=role','#settings'])assert.notEqual(formsOf('#chats?chat=c1&tab=role'),formsOf(other),other);
});

test('an empty or unknown address opens Home',()=>{
 assert.deepEqual(resolveRoute(''),{page:'home',hash:null});
 assert.deepEqual(resolveRoute('#nothing-here'),{page:'home',hash:'#home'});
});

test('links skip empty details',()=>{
 assert.equal(href('settings',{view:'models',x:null}),'#settings?view=models');
 assert.equal(href('home'),'#home');
});
