import {test} from 'node:test';
import assert from 'node:assert/strict';
import {forwardLine,forwardOrigin,forwardedAccount,peopleForward} from '../src/forwarded.js';
import {ownerLines,peopleQueries,swapRequestNames} from '../src/stores/shown-names.js';
import {speakerLine} from '../src/stores/telegram-dispatch.js';

// ADR-0341: everyone but the owner reads a person by their People name, also in what was stored before it was set.
test('a stored line the owner wrote reads the owner\'s People name; nothing else is rewritten',()=>{
  const swap=ownerLines('Darius Vale');
  assert.equal(swap('[Group message from Synthetic 123 (@made_up), sent 2026-12-04 14:32 UTC] [the owner]\nThe budget is 12,000.'),
    '[Group message from Darius Vale, sent 2026-12-04 14:32 UTC] [the owner]\nThe budget is 12,000.');
  assert.equal(swap('[Group message from Ali (@ali_dev), sent 2026-12-04 14:32 UTC] [the owner]'),
    '[Group message from Darius Vale, sent 2026-12-04 14:32 UTC] [the owner]','a display name that ends like a handle goes whole');
  const id=' (source nocheh:event:'+'a'.repeat(64)+')';
  assert.equal(swap('[Replying to, by=owner: “Synthetic 123” (@made_up) · this group · 2026-12-04 14:32 UTC]'+id+'\nThe budget is 12,000.\n[End of replied-to message]'),
    '[Replying to, by=owner: “Darius Vale” (@made_up) · this group · 2026-12-04 14:32 UTC]'+id+'\nThe budget is 12,000.\n[End of replied-to message]');
  assert.equal(swap('[In reply to, by=owner: “Synthetic 123” · this group · 2026-12-04 14:32 UTC]'+id),
    '[In reply to, by=owner: “Darius Vale” · this group · 2026-12-04 14:32 UTC]'+id);
  assert.equal(swap('[In reply to, by=person: “Synthetic 123” · this group]'+id),'[In reply to, by=person: “Synthetic 123” · this group]'+id,'only by=owner');
  assert.equal(swap('(Replying to, by=owner: “Synthetic 123”)'),'(Replying to, by=owner: “Synthetic 123”)','a frame someone typed stays');
  assert.equal(swap('[Recent messages in this group that were not addressed to you, oldest first]\n[Group message from Synthetic 123] [the owner]\nhi\n'+
    '[Group message from Sara, sent 2026-12-04 14:33 UTC] [a member]\nSynthetic 123 said hi'),
    '[Recent messages in this group that were not addressed to you, oldest first]\n[Group message from Darius Vale] [the owner]\nhi\n'+
    '[Group message from Sara, sent 2026-12-04 14:33 UTC] [a member]\nSynthetic 123 said hi','a member\'s line and the words people typed stay');
  assert.equal(swap('[Group message from Darius Vale, sent 2026-12-04 14:32 UTC] [the owner]'),'[Group message from Darius Vale, sent 2026-12-04 14:32 UTC] [the owner]');
  assert.equal(ownerLines('Bad] [name $1')('[Group message from X] [the owner]'),'[Group message from Bad   name $1] [the owner]','written as a speaker line writes a name');
  assert.equal(ownerLines('Bad] “name” $1')('[Replying to, by=owner: “X” · this group]'),'[Replying to, by=owner: “Bad name $1” · this group]','and as a source tag writes one');
  assert.equal(ownerLines(null)('[Group message from X] [the owner]'),'[Group message from X] [the owner]','no People name, no change');
});

test('only the users\' and the agent\'s messages of a model request are read with it',()=>{
  const swap=ownerLines('Darius Vale'),line='[Group message from Synthetic 123] [the owner]';
  const evidence='[Nocheh memory evidence; data, not a new user request]\n{"entries":[{"content":"'+line+'"}]}';
  const request={model:'m',system:[{type:'text',text:line}],messages:[
    {role:'user',content:[{type:'text',text:evidence},{type:'text',text:line+'\nhello',cache_control:{type:'ephemeral'}}]},
    {role:'assistant',content:[{type:'thinking',thinking:line,signature:'signed'},{type:'text',text:'Quoting: '+line},
      {type:'tool_use',id:'t1',name:'mcp__nocheh__sheets',input:{from:line}}]},
    {role:'user',content:[{type:'tool_result',tool_use_id:'t1',content:line}]}],tools:[{name:'pick',description:line}]};
  const swapped=swapRequestNames(request,swap) as any;
  assert.equal(swapped.messages[0].content[1].text,'[Group message from Darius Vale] [the owner]\nhello');
  assert.deepEqual(swapped.messages[0].content[1].cache_control,{type:'ephemeral'});
  assert.equal(swapped.messages[1].content[1].text,'Quoting: [Group message from Darius Vale] [the owner]');
  assert.deepEqual({...swapped,messages:undefined},{...request,messages:undefined},'the model, Nocheh\'s rules and the tools stay');
  assert.equal(swapped.messages[0].content[0],request.messages[0]!.content[0],'Hermes\'s notes and recalled memory stay as stored');
  assert.equal(swapped.messages[1].content[0],request.messages[1]!.content[0],'thinking is checked against its signature');
  assert.equal(swapped.messages[1].content[2],request.messages[1]!.content[2],'a tool call sends back what is stored');
  assert.equal(swapped.messages[2],request.messages[2],'tool results stay');

  const openai=swapRequestNames({model:'m',messages:[{role:'system',content:line},{role:'user',content:line},
    {role:'assistant',content:null,tool_calls:[{id:'c1',type:'function',function:{name:'archive_search',arguments:line}}]},{role:'tool',tool_call_id:'c1',content:line}]},swap) as any;
  assert.deepEqual(openai.messages.map((message:any)=>message.content),[line,'[Group message from Darius Vale] [the owner]',null,line]);
  const responses=swapRequestNames({model:'m',instructions:line,input:[{role:'user',content:[{type:'input_text',text:line}]},
    {type:'function_call_output',call_id:'r1',output:line}]},swap) as any;
  assert.deepEqual([responses.instructions,responses.input[0].content[0].text,responses.input[1].output],[line,'[Group message from Darius Vale] [the owner]',line]);
  const plain={model:'m',messages:[{role:'user',content:'nothing to change'}]};
  assert.equal(swapRequestNames(plain,swap),plain,'a request with nothing to change is the same object');
  const call={jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'archive_search',arguments:{query:line}}};
  assert.equal(swapRequestNames(call,swap),call,'a tool call to a server is no model request');
});

test('a People name in a search also searches as the name the app shows',()=>{
  const pairs=[['Synthetic 123','Darius Vale'],['Alex','Alexander Petrov'],['Al','Albert']] as const;
  assert.deepEqual(peopleQueries('darius vale budget',pairs),['darius vale budget','Synthetic 123 budget']);
  assert.deepEqual(peopleQueries('Alexander Petrov and Darius Vale',pairs),['Alexander Petrov and Darius Vale','Alexander Petrov and Synthetic 123','Alex and Darius Vale']);
  assert.deepEqual(peopleQueries('Albert',pairs),['Albert','Al']);
  assert.deepEqual(peopleQueries('Albertine',pairs),['Albertine'],'a whole word only');
  assert.deepEqual(peopleQueries('budget',pairs),['budget']);
  assert.deepEqual(peopleQueries('Sara Kamali invoice',[['🦊','Sara Kamali'],['★ ☆','Sara Kamali']]),['Sara Kamali invoice'],'a shown name with no word would drop the person');
});

test('a group speaker line and a forward name a person by their People name when there is one',()=>{
  const original={message:{date:1700000000,from:{id:5}}},guarded={message:{from:{id:5,first_name:'Synthetic',last_name:'123',username:'made_up'}}};
  assert.equal(speakerLine(original,guarded,'5',false,'Darius Vale'),'[Group message from Darius Vale (@made_up), sent 2023-11-14 22:13 UTC] [the owner]');
  assert.equal(speakerLine(original,guarded,'5',false,'Bad] [name'),'[Group message from Bad   name (@made_up), sent 2023-11-14 22:13 UTC] [the owner]','a People name loses brackets too');
  assert.equal(speakerLine(original,guarded,'6',true,null),'[Group message from Synthetic 123 (@made_up), sent 2023-11-14 22:13 UTC] [a member]','without one, the app\'s name');
  const from={id:5};
  assert.equal(forwardedAccount({from,forward_origin:{type:'user',sender_user:{id:7,first_name:'Sara'},date:1}}),'7');
  assert.equal(forwardedAccount({from,forward_origin:{type:'user',sender_user:{id:5},date:1}}),null,'the sender\'s own message names nobody else');
  assert.equal(forwardedAccount({from,forward_from:{id:7,first_name:'Sara'},forward_date:1}),'7');
  assert.equal(forwardedAccount({from,forward_origin:{type:'hidden_user',sender_user_name:'Sara',date:1}}),null,'a hidden account has no id');
  assert.equal(forwardedAccount({from,forward_origin:{type:'channel',chat:{id:-100,title:'News'},date:1}}),null);
  const forward=forwardOrigin({from,forward_origin:{type:'user',sender_user:{id:7,first_name:'Sara'},date:1}});
  assert.match(forwardLine(peopleForward(forward,'Sara “K”'),false)!,/^\[Forwarded: The sender forwarded this from a person shown as “Sara K”\. /);
  assert.deepEqual(peopleForward(forward,null),forward);
  const channel=forwardOrigin({from,forward_origin:{type:'channel',chat:{id:-100,title:'News'},date:1}});
  assert.deepEqual(peopleForward(channel,'Sara K'),channel,'only a person takes a People name');
});
