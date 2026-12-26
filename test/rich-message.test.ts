import assert from 'node:assert/strict';
import test from 'node:test';
import {canonical,type Envelope} from '../src/archive.js';
import {messageText,messageWords} from '../src/rich-message.js';
import {captureEvidence} from '../src/stores/generated-capture.js';

// The same message twice: as a bot receives it, and as an export of Telegram Desktop writes it.
const paragraph=(text:unknown)=>({type:'paragraph',text}),boxed=(text:string,checked:boolean,...more:unknown[])=>({label:'•',has_checkbox:true,...(checked?{is_checked:true}:{}),blocks:[paragraph(text),...more]});
const received={blocks:[
  {type:'heading',size:2,text:'Open day'},
  paragraph(['The gate opens at ',{type:'bold',text:['ten',{type:'italic',text:' sharp'}]},'. Ask ',{type:'text_mention',text:'Dana',user:{id:9301}},' ',{type:'custom_emoji',custom_emoji_id:'51',alternative_text:'🌷'}]),
  {type:'divider'},
  {type:'list',items:[boxed('Set up the tables',true),boxed('Print the map',false,{type:'list',items:[{label:'•',blocks:[paragraph('In two sizes')]}]})]},
  {type:'list',items:[{label:'1.',value:1,type:'1',blocks:[paragraph('Weigh')]},{label:'2.',value:2,type:'1',blocks:[paragraph('Label')]}]},
  {type:'table',is_bordered:true,caption:'Who does what',cells:[[{text:'Who',is_header:true},{text:'What',is_header:true}],[{text:{type:'bold',text:'Eve'}},{text:'Tea\nand cake'}],[{},{}]]},
  {type:'details',summary:'Last year',blocks:[paragraph('It rained.\n\nNobody minded.')]},
]};
const plain=(text:string)=>({type:'plain',text}),words=(text:unknown)=>({type:'paragraph',text});
const exported={part:false,rtl:false,blocks:[
  {type:'heading',level:2,text:plain('Open day')},
  words({type:'concat',text:['The gate opens at ',{type:'bold',text:{type:'concat',text:['ten',{type:'italic',text:' sharp'}]}},'. Ask ',{type:'mention',text:'Dana'},' ','🌷',{type:'empty'}]}),
  {type:'list',kind:'bullet',items:[{content:'text',task_state:'checked',text:plain('Set up the tables')},
    {content:'blocks',task_state:'unchecked',blocks:[words(plain('Print the map')),{type:'list',kind:'bullet',items:[{content:'text',task_state:'none',text:plain('In two sizes')}]}]}]},
  {type:'list',kind:'ordered',items:[{content:'text',task_state:'none',text:plain('Weigh')},{content:'blocks',task_state:'none',blocks:[words(plain('Label'))]}]},
  {type:'table',title:plain('Who does what'),bordered:true,compact:false,striped:false,rows:[{cells:[{header:true,text:plain('Who')},{header:true,text:plain('What')}]},
    {cells:[{header:false,text:{type:'bold',text:'Eve'}},{header:false,text:plain('Tea\nand cake')}]},{cells:[{header:false,text:{type:'empty'}},{header:false,text:{type:'empty'}}]}]},
  {type:'details',title:plain('Last year'),open:false,blocks:[words(plain('It rained.\n\nNobody minded.'))]},
]};
const said=['Open day','The gate opens at ten sharp. Ask Dana 🌷','☑ Set up the tables','☐ Print the map','  - In two sizes','1. Weigh','2. Label','Who does what','Who | What','Eve | Tea and cake','Last year','It rained.','Nobody minded.'].join('\n');

test('a rich message says the same whether a bot received it or an export brought it',()=>{
  assert.equal(messageText(null,{update_id:1,message:{message_id:7,rich_message:received}}),said);
  assert.equal(messageText(null,{update_id:2,edited_message:{message_id:7,rich_message:received}}),said);
  assert.equal(messageText('',{chat:{id:1},message:{id:7,type:'message',text:'',rich_message:exported}}),said);
  // Other blocks with words, also one Telegram adds later, and the parts without any.
  assert.equal(messageText(null,{message:{rich_message:{blocks:[{type:'blockquote',blocks:[paragraph('Slow is smooth')],credit:'Eve'},{type:'photo',photo:[{file_id:'a',width:1,height:1}],caption:{text:'The gate',credit:'Dana'}},
    {type:'collage',blocks:[{type:'photo',photo:[]}],caption:{text:'Three beds'}},{type:'mathematical_expression',expression:'a+b'},{type:'anchor',name:'top'},{type:'a_later_kind',text:'Bring gloves'}]}}}),
    'Slow is smooth\nEve\nThe gate\nDana\nThree beds\na+b\nBring gloves');
});

test('any other message keeps the words it came with',()=>{
  assert.equal(messageText('Hello',{message:{text:'Hello',rich_message:received}}),'Hello');
  assert.equal(messageText(null,{message:{photo:[{file_id:'a',width:1,height:1}]}}),null);
  for(const payload of [{},{message:null},{message:'x'},{message:{rich_message:null}},{message:{rich_message:{blocks:'x'}}},{message:{rich_message:{blocks:[null,7,'x',{type:'list',items:{}},{type:'list',items:[{}]},{type:'table',cells:[null,[null]],rows:[{}]}]}}},null])
    assert.deepEqual([messageText(null,payload),messageText('',payload),messageText(undefined,payload)],[null,'',null],JSON.stringify(payload));
});

test('a message\'s own words are its text, its caption or what its rich message says, never those of the message it answers',()=>{
  const rich={message_id:7,rich_message:received};
  assert.deepEqual([{text:'Hello'},{caption:'The gate'},rich,{message_id:9,reply_to_message:rich},{text:'',photo:[]},null,'x'].map(messageWords),['Hello','The gate',said,null,'',null,null]);
});

test('a received rich message is archived with its words, and what Nocheh sent itself without',()=>{
  const update=(payload:Record<string,unknown>,text:string|null=null):Envelope=>({version:1,key:'telegram:999:update:1',origin:'live',bot_id:'999',kind:'telegram_update',scope:'-100123',source_id:'7',revision:'1',occurred_at:'1700000000',text,payload});
  const payload={update_id:1,message:{message_id:7,date:1700000000,rich_message:received}},[original]=captureEvidence(update(payload)).originals;
  assert.deepEqual([original!.text,original!.payload],[said,payload]);
  const written=update({update_id:1,message:{message_id:7,date:1700000000,text:'Hello'}},'Hello');
  assert.deepEqual(captureEvidence(written).originals,[written]);
  const sent={message_id:8,date:1700000000,chat:{id:-100123},from:{id:999,is_bot:true},rich_message:received};
  const [own]=captureEvidence({...update({intent_key:'list:intent',method:'sendRichMessage',state:'delivered',status:200,wire_base64:Buffer.from(canonical({ok:true,result:sent})).toString('base64')}),origin:'generated',kind:'outbound_result'}).originals;
  assert.deepEqual([own!.text,own!.payload.message],[null,sent]);
});
