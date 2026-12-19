import {test} from 'node:test';
import assert from 'node:assert/strict';
import {defaultTaskSettings,readTaskSettings,storedTaskSettings,topicNameWith,topicNameWithout} from '../src/stores/task-settings.js';

test('the owner\'s columns are private to the owner until shared with project chats',()=>{
  const columns=readTaskSettings({properties:[{id:'effort',name:'Effort',type:'number',shared:true},{id:'secret',name:'Secret',type:'text'}]}).properties;
  assert.deepEqual(columns.map(item=>[item.id,item.shared]),[['effort',true],['secret',false]],'a column with no choice is not shared');
  assert.throws(()=>readTaskSettings({properties:[{id:'effort',name:'Effort',type:'number',shared:'yes'}]}),{code:'invalid_task_property'});
  assert.throws(()=>readTaskSettings({properties:[{id:'effort',name:'Effort',type:'number',shared:1}]}),{code:'invalid_task_property'});
  // Settings saved before a column could be shared read as not shared.
  assert.deepEqual(storedTaskSettings({properties:[{id:'area',name:'Area',type:'select',options:[{id:'home',name:'Home'}]}]}).properties,
    [{id:'area',name:'Area',type:'select',options:[{id:'home',name:'Home',color:'neutral'}],shared:false}]);
});

test('a topic name carries its stage at the end, within Telegram\'s 128 characters, and gives its own name back (ADR-0394)',()=>{
  assert.equal(topicNameWith('Login page','Review'),'Login page · Review');
  const long=topicNameWith('x'.repeat(200),'Review');
  assert.equal(long.length,128);assert.ok(long.endsWith(' · Review'),'a long name is cut, never the stage');
  const settings=readTaskSettings({...defaultTaskSettings,project_statuses:{['ab'.repeat(32)]:[{id:'design',name:'Design',category:'not_started',color:'neutral'},
    {id:'in-design',name:'Review · Design',category:'active',color:'info'},{id:'done',name:'Shipped',category:'done',color:'good'},{id:'dropped',name:'Dropped',category:'cancelled',color:'neutral'}]}});
  const first=defaultTaskSettings.statuses[0]!.name;
  assert.equal(topicNameWithout('Login page · '+first,settings),'Login page','the owner\'s statuses count');
  assert.equal(topicNameWithout('Login page · Design',settings),'Login page','so does a project\'s own stage');
  assert.equal(topicNameWithout('Login page · Review · Design',settings),'Login page','the longest stage that ends the name is taken off');
  assert.equal(topicNameWithout('Login page · Soon',settings),'Login page · Soon','any other ending is the topic\'s own');
  assert.equal(topicNameWithout(' · Design',settings),' · Design','a name that is only a stage stays');
  // The switch is on unless the owner turns it off, and takes only true or false.
  assert.equal(readTaskSettings({}).topic_names,true);assert.equal(storedTaskSettings({}).topic_names,true);
  assert.equal(readTaskSettings({topic_names:false}).topic_names,false);assert.equal(storedTaskSettings({topic_names:false}).topic_names,false);
  assert.throws(()=>readTaskSettings({topic_names:'no'}),{code:'invalid_task_settings'});
  // ADR-0410: a quiet task moves to the backlog after 30 days unless the owner sets other days; 0 turns the backlog off.
  assert.equal(readTaskSettings({}).current_days,30);assert.equal(storedTaskSettings({current_days:0}).current_days,0);
  assert.equal(readTaskSettings({current_days:365}).current_days,365);assert.equal(storedTaskSettings({current_days:'soon'}).current_days,30);
  for(const bad of [-1,366,1.5,'7',null])assert.throws(()=>readTaskSettings({current_days:bad}),{code:'invalid_task_settings'});
  // A title language by name, in any script, or none (ADR-0427).
  assert.equal(readTaskSettings({}).title_language,'');assert.equal(readTaskSettings({title_language:'  British  English '}).title_language,'British English');
  assert.equal(readTaskSettings({title_language:'فارسی'}).title_language,'فارسی');assert.equal(storedTaskSettings({title_language:7}).title_language,'');
  for(const bad of ['English!','x'.repeat(41),7,null])assert.throws(()=>readTaskSettings({title_language:bad}),{code:'invalid_task_settings'});
});
