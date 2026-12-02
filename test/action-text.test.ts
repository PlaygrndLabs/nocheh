import {test} from 'node:test';
import assert from 'node:assert/strict';
import {canonical} from '../src/archive.js';
import {cardName,cut,likeOf,linked,operationCard,operationText,reordering,skeletonOf,visible} from '../src/action-text.js';
import {approvalAction,approvalLines} from '../src/prompts.js';

const words=approvalLines('');
/** What a card shows for an operation; it fails a test when the operation gets no card. */
const shown=(kind:string,args:Record<string,any>)=>{const text=operationText(kind,args,words);assert.ok(text,'the operation fits a card');return text;};
/** A card as Telegram gets it: plain text and its entities. */
const card=(kind:string,args:Record<string,any>)=>linked(operationCard(approvalAction,shown(kind,args),null));
const spans=(shown:{text:string;links:any[]},type:string)=>shown.links.filter(link=>link.type===type).map(link=>shown.text.slice(link.offset,link.offset+link.length));
/** The lines of a card's arguments, after its name. */
const body=(input:Record<string,any>)=>card('mcp',{connection:'notion',tool:'notion-update-page',input}).text.split('\n').slice(2);

test('a tool card says what it does and shows every field in words, long text in a quote',()=>{
  const content='Made-up summary of a synthetic chat.\n\n## Open requests\n- [ ] Weather for a made-up city.\n- [ ] Three names for a hiking group.\n\n'+
    Array(4).fill('A made-up note that runs on.').join(' ');
  const pages=card('mcp',{connection:'notion',tool:'notion-create-pages',input:{pages:[{content,properties:{title:'Open items from the test group'}}]}});
  assert.equal(pages.text,'⚙️ Notion · create pages\n\npages › properties › title: Open items from the test group\npages › content:\n'+content);
  assert.deepEqual(spans(pages,'bold'),['Notion · create pages','pages › properties › title:','pages › content:'],'the name and labels are bold, values never are');
  assert.deepEqual(spans(pages,'expandable_blockquote'),[content],'the long text is quoted whole, as written, and opens on a tap');
  assert.doesNotMatch(pages.text,/[{}"\\]/,'no JSON punctuation or escapes');
  // Several items each get a numbered group; a short list is one numbered line per value.
  const many=card('mcp',{connection:'notion',tool:'notion-create-pages',input:{parent:{page_id:'p1'},pages:[{properties:{title:'A'}},{properties:{title:'B'},content:'x\ny'}]}});
  assert.equal(many.text,'⚙️ Notion · create pages\n\nparent › page_id: p1\n\npages › 1\nproperties › title: A\n\npages › 2\nproperties › title: B\ncontent:\nx\ny');
  assert.deepEqual([spans(many,'blockquote'),spans(many,'expandable_blockquote')],[['x\ny'],[]],'short text with a line break is shown whole, never behind a tap');
  assert.equal(card('mcp',{connection:'notion',tool:'notion-move-pages',input:{new_parent:{page_id:'p2'},page_or_database_ids:['a','b, c']}}).text,
    '⚙️ Notion · move pages\n\nnew_parent › page_id: p2\npage_or_database_ids:\n1. a\n2. b, c');
  assert.equal(card('mcp',{url:'https://mcp.example.test/mcp',tool:'search_docs',input:{query:'made-up',limit:5,exact:false,empty:'',none:null}}).text,
    '⚙️ mcp.example.test · search_docs\n\n📤 Sends 66 characters of input to mcp.example.test\n\nhttps://mcp.example.test/mcp\n\nquery: made-up\nlimit: 5\nexact: false\nempty: ""\nnone: null',
    'another server is named by its address, shown in full, its tool by its exact name, and how much it is sent shows first');
  assert.equal(card('mcp',{connection:'notion',operation:'list'}).text,'⚙️ Notion · list its tools');
  const shell=card('shell',{command:'printf ok'});
  assert.equal(shell.text,'⚙️ Run a command\n\nprintf ok');assert.deepEqual(spans(shell,'pre'),['printf ok']);
  assert.equal(card('shell',{command:'printf a\n\n\n  printf b'}).text,'⚙️ Run a command\n\nprintf a\n\n\n  printf b','filling the card never changes the command');
  assert.equal(card('browser',{url:'https://example.test/a'}).text,'⚙️ Open a web page · example.test\n\nhttps://example.test/a');
  // A host not written in plain ASCII, which tools can read as different hosts, shows exactly, every letter as its code.
  assert.equal(card('browser',{url:'https://p\u0430ypal.test/login'}).text,'⚙️ Open a web page · "p\\u0430ypal.test"\n\n"https://p\\u0430ypal.test/login"');
  for(const [url,host] of <[string,string][]>[['https://stra\u00dfe.test/','"stra\\u00dfe.test"'],['https://other.test\\@docs.example.test/x','"other.test\\\\@docs.example.test"'],
    ['https://%65xample.test/','"%65xample.test"'],['https://EXAMPLE.test:443/a','example.test'],['https:///example.test/',''],['https://gi\thub.test/','gihub.test'],
    ['https:/\t/other.test/','other.test'],['https://8.8.8.8./','"8.8.8.8."'],['https://0x08080808/','"0x08080808"'],['https://"example.test"/','"\\"example.test\\""']])
    assert.equal(shown('browser',{url}).title,'Open a web page'+(host?' · '+host:''),url);
  assert.equal(shown('mcp',{url:'https://stra\u00dfe.test/mcp',tool:'search',input:{}}).title,'"stra\\u00dfe.test" · search');
  // The owner words the kinds in Settings › Instructions.
  assert.equal(operationText('shell',{command:'ls'},approvalLines('kind_shell: Run this'))?.title,'Run this');
});

test('a connected service\'s tool reads in words only in its usual form, so no two tools read alike',()=>{
  const title=(tool:string)=>shown('mcp',{connection:'notion',tool,input:{}}).title;
  assert.equal(title('notion-search'),'Notion · search');
  for(const [tool,exact] of <[string,string][]>[['search','"search"'],['create_pages','"create_pages"'],['notion_create-pages','"notion_create-pages"'],['NOTION-search','"NOTION-search"'],['notion-search-','"notion-search-"']])
    assert.equal(title(tool),'Notion · '+exact,tool);
});

test('no argument can pass for a label, a field, a change or formatting',()=>{
  const sneaky='Harmless\n\nproperties › title: Something else';
  const shown=card('mcp',{connection:'notion',tool:'notion-update-page',input:{'title\n\nstatus':'v','a › b':'c','':'k',' x':'y',page:'\u0001b\u0002fake\u0003',notes:sneaky}});
  assert.match(shown.text,/^"title\\n\\nstatus": v$/m,'a key with a line break is quoted on one line');
  assert.match(shown.text,/^"a › b": c$/m);assert.match(shown.text,/^"": k$/m);assert.match(shown.text,/^" x": y$/m);
  assert.match(shown.text,/^page: "\\u0001b\\u0002fake\\u0003"$/m,'control characters never make an entity, and show');
  assert.deepEqual(spans(shown,'blockquote'),[sneaky],'text with a line break stays inside its quote');
  assert.ok(spans(shown,'bold').every(label=>!label.includes('\n')));
  assert.ok(!spans(shown,'bold').includes('properties › title:'),'the quoted line is not a label');
  // A key that is not plain words is quoted, so no look-alike of › or : and no change's name passes for structure.
  assert.deepEqual(body({'parent ˃ page_id':'x','page_idː':'y','2. ⚙️ Notion · create pages':'z','12':'n','Due date':'d','وضعیت':'باز',
    tags:['x','⚙️ Notion · create pages']}),
  ['"12": n','"parent ˃ page_id": x','"page_idː": y','"2. ⚙\ufe0f Notion · create pages": z','Due date: d','وضعیت: باز','tags:','1. x','2. "⚙\ufe0f Notion · create pages"']);
  // A key's letters come from one script, so no look-alike from another passes for a letter, a digit, › or :.
  assert.deepEqual(body({'page_id\u0903':'a','parent \u1433 page_id':'b','St\u0430tus':'c','Статус':'d','Café':'e','状態':'f','کتاب\u200cها':'g',
    'وظیفه ۱۲':'h','fi\u0661e':'i'}),
  ['"page_id\u0903": a','"parent \u1433 page_id": b','"St\u0430tus": c','Статус: d','Café: e','状態: f','کتاب\u200cها: g','وظیفه ۱۲: h','"fi\u0661e": i']);
  assert.deepEqual(body({'Cafe\u064e':'j'}),['"Cafe\u064e": j']);
  // Another form of the same text, such as an accent written apart, a sign for a letter or a ligature, never passes for it.
  assert.deepEqual(body({'Cafe\u0301':'a','\u212a':'b','\ufb01le':'c',v:'Cafe\u0301'}),['"Cafe\\u0301": a','"\\u212a": b','"\ufb01le": c','v: "Cafe\\u0301"']);
  assert.deepEqual(spans(card('shell',{command:'rm Cafe\u0301'}),'pre'),['"rm Cafe\\u0301"']);
  // The one field of an input is named too, so inputs that run differently never read alike.
  assert.deepEqual([body({create:{name:'Lunch'}}),body({delete:{name:'Lunch'}})],[['create › name: Lunch'],['delete › name: Lunch']]);
  // Every value shows, however the input is split.
  assert.deepEqual(body({a:{b:[1,{c:'d'}],e:[]},f:{},g:[[1,2],['h']]}),
    ['a › e: []','f: {}','','a › b › 1','1','','a › b › 2','c: d','','g › 1','1. 1','2. 2','','g › 2','h']);
});

test('a hidden character is written out, so the card never shows less than what runs',()=>{
  const shell=card('shell',{command:'printf ok\rprintf no'});
  assert.deepEqual(spans(shell,'pre'),['"printf ok\\rprintf no"'],'a carriage return could hide what comes before it');
  assert.deepEqual(spans(card('shell',{command:'"printf ok\\rprintf no"'}),'pre'),['"\\"printf ok\\\\rprintf no\\""'],'text that looks written out is quoted itself');
  // A space at the end of a line never shows: with it, `\\` no longer continues the line, and a tab reads like spaces.
  assert.deepEqual(spans(card('shell',{command:'echo safe \\ \nrm -rf ~/made-up'}),'pre'),['"echo safe \\\\ \\nrm -rf ~/made-up"']);
  assert.deepEqual(spans(card('shell',{command:'echo safe \\\nrm -rf ~/made-up'}),'pre'),['echo safe \\\nrm -rf ~/made-up']);
  assert.deepEqual(spans(card('shell',{command:'cat <<-EOF\n\tEOF'}),'pre'),['"cat <<-EOF\\n\\tEOF"']);
  assert.deepEqual(body({long:'line one \nline two'}),['long:','"line one \\nline two"'],'long text too');
  assert.deepEqual(body({long:'\n  \nline one\nline two \n '}),['long:','line one','line two'],'but blank lines before it and spaces after it are left out');
  assert.deepEqual(body({'ti\u200btle':'zero width',name:'plain',reversed:'\u202etxt.exe',spaced:'a\u00a0b','Status\u034f':'s',note:'line one\nline\u200b two'}),
    ['"ti\\u200btle": zero width','name: plain','reversed: "\\u202etxt.exe"','spaced: "a\\u00a0b"','"Status\\u034f": s','note:','"line one\\nline\\u200b two"']);
  // A joiner or selector stays as written only where it shows: inside a Persian word whose letters it keeps apart, or inside a whole emoji.
  const value=(text:string)=>body({v:text})[0];
  for(const kept of ['می\u200cخواهم','ب\u200cا','👩\u200d💻','🏳\ufe0f\u200d🌈','1\ufe0f\u20e3','❤\ufe0f'])assert.equal(value(kept),'v: '+kept,JSON.stringify(kept));
  for(const [text,exact] of <[string,string][]>[['دیوار\u200cها','"دیوار\\u200cها"'],['ب\u200c\ufe8d','"ب\\u200c\ufe8d"'],['a\u{1d159}b','"a\\ud834\\udd59b"'],['é\u200cé','"é\\u200cé"'],['ad\u200cmin','"ad\\u200cmin"'],['😀\u200d😀','"😀\\u200d😀"'],
    ['😀\ufe0f','"😀\\ufe0f"'],['Lunch \u{e0100}','"Lunch \\udb40\\udd00"'],['a\u034fb','"a\\u034fb"'],['\ue000','"\\ue000"'],['\u0378','"\\u0378"']])
    assert.equal(value(text),'v: '+exact,JSON.stringify(text));
  // They stay as written in quoted text, a command written out, and the JSON shown instead.
  assert.deepEqual(body({' می\u200cخواهم':'a',v:'"می\u200cخواهم 👩\u200d💻"',w:' ❤\ufe0f'}),['" می\u200cخواهم": a','v: "\\"می\u200cخواهم 👩\u200d💻\\""','w: " ❤\ufe0f"']);
  assert.deepEqual(spans(card('shell',{command:'echo 👩\u200d💻\rx'}),'pre'),['"echo 👩\u200d💻\\rx"']);
  assert.deepEqual(spans(card('shell',{command:'printf \u0001\ufe0f\u20e3'}),'pre'),['"printf \\u0001\\ufe0f\u20e3"'],'a selector never joins the code before it');
  assert.equal(value('\u0645\u0647\u0645\u0651\u200c\u062a\u0631\u06cc\u0646'),'v: \u0645\u0647\u0645\u0651\u200c\u062a\u0631\u06cc\u0646','a non-joiner after a letter with a shadda');
  assert.equal(value('\u062f\u0651\u200c\u0647\u0627'),'v: "\u062f\u0651\\u200c\u0647\u0627"','but not after a letter that does not join the next');
  assert.equal(value('\u0645\u062a\u0646\u0008\u0307'),'v: "\u0645\u062a\u0646\\b\u0307"','an escape never composes with the mark after it');
  assert.equal(value('\u0645\u062d\u0645\u0651\u064e\u062f'),'v: \u0645\u062d\u0645\u0651\u064e\u062f','marks on one letter in another order read the same');
  assert.equal(card('browser',{url:'https://example.test/a\u200b'}).text,'⚙️ Open a web page · example.test\n\n"https://example.test/a\\u200b"');
  const fallback=Object.fromEntries(Array.from({length:120},(_,index)=>['field'+index,index>1?'v':index?'می\u200cخواهم 👩\u200d💻':'\u202ev']));
  assert.match(shown('mcp',{connection:'notion',tool:'t',input:fallback}).body,/"field0":"\\u202ev"/,'the JSON shown instead escapes them too');
  assert.ok(shown('mcp',{connection:'notion',tool:'t',input:fallback}).body.includes('"field1":"می\u200cخواهم 👩\u200d💻"'));
  assert.equal(operationText('shell',{command:'x'+'\u00a0'.repeat(2000)},words),null,'written out, they can make an operation too long for a card');
});

test('a value that reads like another value or has spaces at its ends is quoted',()=>{
  const lines=card('mcp',{connection:'notion',tool:'t',input:{count:'5',number:5,flag:'true',none:'null',list:'[]',quote:'"hi"',
    spaces:'  ',edge:' x','1':'one',blank:' '.repeat(250),long:'"'+'x'.repeat(250)+'"'}});
  for(const line of ['count: "5"','number: 5','flag: "true"','none: "null"','list: "[]"','quote: "\\"hi\\""','spaces: "  "','edge: " x"','"1": one'])
    assert.ok(lines.text.split('\n').includes(line),line);
  assert.deepEqual(spans(lines,'expandable_blockquote'),[JSON.stringify(' '.repeat(250)),JSON.stringify('"'+'x'.repeat(250)+'"')],'text that is only spaces still shows; quoted text is quoted again');
});

test('keys that read alike show the input as JSON with every character beyond plain ASCII written out',()=>{
  const ascii=(input:Record<string,any>)=>{
    const args={connection:'notion',tool:'t',input},shownCard=linked(operationCard(approvalAction,shown('mcp',args),null)),[text]=spans(shownCard,'pre');
    assert.ok(text&&shownCard.text.endsWith(text),'in code, where each letter keeps its own shape');
    assert.match(text,/^[\x20-\x7e]+$/,JSON.stringify(input));assert.deepEqual(JSON.parse(text),args,'and nothing else changes');return text;
  };
  assert.equal(ascii({page:'a','p\u0430ge':'b'}),'{"connection":"notion","input":{"page":"a","p\\u0430ge":"b"},"tool":"t"}');
  // Letters of other scripts or small capitals drawn as Latin ones, the Persian and Arabic forms of one letter or digit,
  // other forms of one text, a dot over an i, a selector, and plain letters drawn alike, as Unicode lists them.
  for(const [one,two] of <[string,string][]>[['\u0440\u043e\u0435','poe'],['St\u03bfp','Stop'],['\u00b5s','\u03bcs'],['t\u1d0f','to'],['ta\u0261s','tags'],
    ['\u037f\u039f\u0392','JOB'],['$t\u0585p','$top'],['$\ua4e2elect','$Select'],['\u041f\u041e\u0420\u0422','\u03a0\u039f\u03a1\u03a4'],['\u0417a','3a'],
    ['\u0645\u0631\u062d\u0644\u0647 \u06f1','\u0645\u0631\u062d\u0644\u0647 \u0661'],['\u0628\u06cc\u062a','\u0628\u064a\u062a'],['\u06a9\u062a\u0627\u0628','\u0643\u062a\u0627\u0628'],
    ['\u0647\u0632\u06cc\u0646\u0647','\u06be\u0632\u06cc\u0646\u0647'],['\u0131\u0307d','id'],['i\u0307d','id'],['categor\u0131\u0301a','categor\u00eda'],['f\u00f8r','fo\u0338r'],
    ['Cafe\u0301','Caf\u00e9'],['\ufb01le','file'],['\u00b9','l'],['1\u20e3','1\ufe0f\u20e3'],['Iimit','limit'],['rnodel','model'],['i\u0327\u0307','i\u0327'],['\u067e','\u0752'],['\u0131\u1df8d','id'],['\u08be','\u067e\u065a'],['\u08b7','\u067e\u06e2'],
    ['\u0645\u062d\u0645\u0651\u064e\u062f','\u0645\u062d\u0645\u064e\u0651\u062f']])
    ascii({[one]:'a',[two]:'b'});
  // Keys deep in the input, or naming numbered groups, too.
  ascii({pages:[{'\u00b5s':[{a:1},{a:2}],'\u03bcs':[{a:3},{a:4}]},{x:1}]});
  // Keys that look different stay in words, and a mark drawn over a letter quotes its key.
  assert.deepEqual(body({for:'a','f\u00f8r':'b',page:'c',Page:'d',title:'e',name:'f'}),['for: a','f\u00f8r: b','page: c','Page: d','title: e','name: f']);
  assert.deepEqual(body({'o\u0338':'a','\u0131\u0307d':'b','i\u0307':'c','o\u20eb':'d','\u0237\u0307ob':'e','i\u0327\u0307':'f'}),
    ['"o\u0338": a','"\u0131\u0307d": b','"i\u0307": c','"o\u20eb": d','"\u0237\u0307ob": e','"i\u0327\u0307": f']);
  assert.deepEqual([body({'\u0131\u0358d':'a'}),body({'\u0269\u0307d':'b'}),body({'\u0131\u1df8d':'d'}),body({'\u0110\u1ecba ch\u1ec9':'c'})],[['"\u0131\u0358d": a'],['"\u0269\u0307d": b'],['"\u0131\u1df8d": d'],['\u0110\u1ecba ch\u1ec9: c']]);
  // Persian letters whose dots differ stay apart, though Unicode makes one of پ and ث.
  assert.deepEqual(body({'\u0627\u0644\u0641':'a','\u0628':'b','\u067e':'c','\u062a':'d','\u062b':'e'}),['\u0627\u0644\u0641: a','\u0628: b','\u067e: c','\u062a: d','\u062b: e']);
});

test('an input too long or too finely split for words is shown as its exact JSON',()=>{
  const fields=Object.fromEntries(Array.from({length:120},(_,index)=>['field'+index,'v']));
  const args={connection:'notion',tool:'t',input:fields};
  assert.equal(shown('mcp',args).body,canonical(args),'more fields than Telegram has entities');
  const wide={connection:'notion',tool:'t',input:{deeply:{nested:Object.fromEntries(Array.from({length:60},(_,index)=>['k'+index,'v'.repeat(40)]))}}};
  assert.equal(shown('mcp',wide).body,canonical(wide),'longer in words than a card holds');
});

test('a card cut to fit keeps only the entities on what is left',()=>{
  const shown=linked('ab\u0001b\u0002cdef\u0003gh\u0001q\u0002ij\u0003');
  assert.deepEqual(shown,{text:'abcdefghij',links:[{type:'bold',offset:2,length:4},{type:'expandable_blockquote',offset:8,length:2}]});
  assert.deepEqual(cut(shown,6),{text:'abcde…',links:[{type:'bold',offset:2,length:3}]});
  assert.equal(cut(shown,20),shown);
  assert.deepEqual(cut(linked('ab\u0001q\u0002x📌y\u0003'),5),{text:'abx…',links:[{type:'expandable_blockquote',offset:2,length:1}]},'a character is never cut in two');
});

test('a summary from the asker leads the card, and the exact fields fold under it',()=>{
  const said=(kind:string,args:Record<string,any>,summary:string|null,template=approvalAction)=>{
    const text=operationText(kind,args,words,summary);assert.ok(text,'the operation fits a card');return linked(operationCard(template,text,null));
  };
  const content='- [ ] Made-up task one\n- [ ] Made-up task two';
  const pages=said('mcp',{connection:'notion',tool:'notion-create-pages',input:{parent:{page_id:'p1'},pages:[{properties:{title:'Plans'},content}]}},'Add a page “Plans” with two made-up tasks.');
  assert.equal(pages.text,'⚙️ Notion · create pages\n📝 AI says: Add a page “Plans” with two made-up tasks.\n\nExact details\nparent › page_id: p1\npages › properties › title: Plans\n'+
    'pages › content:\n  - [ ] Made-up task one\n  - [ ] Made-up task two');
  assert.deepEqual(spans(pages,'expandable_blockquote'),[pages.text.slice(pages.text.indexOf('Exact details'))],'every field folds into one quote that opens on a tap');
  assert.deepEqual(spans(pages,'blockquote'),[],'with no quote inside it, which Telegram forbids');
  assert.deepEqual(spans(pages,'bold'),['Notion · create pages','Exact details','parent › page_id:','pages › properties › title:','pages › content:'],
    'the summary is never bold; the labels in the fold still are');
  // Inside the fold a long value has no quote of its own: its lines are indented, so none starts a line as a label.
  const sneaky=said('mcp',{connection:'notion',tool:'notion-update-page',input:{notes:'Harmless\n\nproperties › title: Something else'}},'Update the notes.');
  assert.match(sneaky.text,/^  properties › title: Something else$/m);
  assert.ok(!spans(sneaky,'bold').includes('properties › title:'));
  // A command, and an input whose keys read alike, stay open in code, which Telegram cannot put in a quote.
  const shell=said('shell',{command:'ls -la'},'List the files here.');
  assert.equal(shell.text,'⚙️ Run a command\n📝 AI says: List the files here.\n\nls -la');
  assert.deepEqual([spans(shell,'pre'),spans(shell,'expandable_blockquote')],[['ls -la'],[]]);
  const twins=said('mcp',{connection:'notion',tool:'t',input:{page:'a','p\u0430ge':'b'}},'Update a page.');
  assert.deepEqual([spans(twins,'pre').length,spans(twins,'expandable_blockquote')],[1,[]]);
  // Without a summary the card is as before; a template without a place for one gets it under the name.
  assert.equal(said('browser',{url:'https://example.test/'},null).text,'⚙️ Open a web page · example.test\n\nhttps://example.test/');
  assert.equal(said('browser',{url:'https://example.test/'},'Read the page.','{kind}\n\n{arguments}').text,'Open a web page · example.test\n📝 AI says: Read the page.\n\nhttps://example.test/');
  assert.match(said('browser',{url:'https://example.test/'},'Read the page.','Approve this?\n\n{arguments}').text,/^📝 AI says: Read the page\.\nApprove this\?\n/);
  const folded=said('mcp',{connection:'notion',tool:'notion-update-page',input:{page_id:'p1'}},'Read it.','⚙️ {kind}\u0004\n📝 {summary}\u0005\n\n{arguments}');
  assert.deepEqual(spans(folded,'expandable_blockquote'),[folded.text.slice(folded.text.indexOf('Exact details'))],'owner text never opens a fold');
  assert.equal(said('browser',{url:'https://example.test/'},'Read the page.','⚙️ {kind}\n📝 {summary} · {origin}\n\n{arguments}').text,
    '⚙️ Open a web page · example.test\n📝 AI says: Read the page.\n\nhttps://example.test/','nor when its own line is left out for a missing value');
  // Folded, long values need no quote each, so an input can fit a card only with its summary; without one it may not.
  const input={notes:Object.fromEntries(Array.from({length:46},(_,index)=>['k'+index,'س'.repeat(16)+'\n'+'د'.repeat(16)])),z:'e\u0301'};
  assert.ok(operationText('mcp',{connection:'notion',tool:'notion-update-page',input},words,'Update the notes.')?.body.startsWith('\u0004'));
  assert.equal(operationText('mcp',{connection:'notion',tool:'notion-update-page',input},words),null);
});

test('a summary is one line, written out when it hides a character or could pass for structure',()=>{
  const line=(summary:string)=>operationText('browser',{url:'https://example.test/'},words,summary)?.summary;
  assert.equal(line('  Read   the\nweather\tpage. '),'AI says: Read the weather page.','the label is put in by code');
  assert.equal(line('مرور صفحه\u200cی هوا'),'AI says: مرور صفحه\u200cی هوا','a Persian half-space between joined letters shows');
  assert.equal(line('Read \u200bthe page'),'AI says: "Read \\u200bthe page"');
  assert.equal(line('Read\u0004 it'),'AI says: "Read\\u0004 it"','a control character never makes a fold, and shows');
  assert.equal(line('"Approved"'),'AI says: "\\"Approved\\""');
  assert.match(line('⚙️ Notion · delete pages')!,/^AI says: "⚙/,'it never passes for a change on a list card');
  assert.equal(operationText('browser',{url:'https://example.test/'},{...words,ai_says:'  '},'Read it.')?.summary,'Read it.','an owner who empties the label gets none');
  assert.equal(line('   '),null);assert.equal(line('x'.repeat(601)),null,'too long for a line, it is left out');
  assert.equal(operationText('browser',{url:'https://example.test/'},words,'x'.repeat(601))?.body,'https://example.test/','and the fields stay open');
});

test('a fold holds the entities inside it and closes at the end of the text',()=>{
  assert.deepEqual(linked('a\u0004\u0001b\u0002bc\u0003d\u0005e'),{text:'abcde',links:[{type:'expandable_blockquote',offset:1,length:3},{type:'bold',offset:1,length:2}]});
  assert.deepEqual(linked('a\u0004bc'),{text:'abc',links:[{type:'expandable_blockquote',offset:1,length:2}]});
  assert.deepEqual(linked('a\u0004\u0005b'),{text:'ab',links:[]},'an empty fold is no entity');
  assert.deepEqual(cut(linked('ab\u0004cdefgh\u0005'),5),{text:'abcd…',links:[{type:'expandable_blockquote',offset:2,length:2}]});
});

test('a web card shows its address open, and a long one shows its start, how much more it carries, and the whole of it folded',()=>{
  const short=linked(operationCard(approvalAction,operationText('browser',{url:'https://example.test/weather?city=made-up'},words,'Read the weather.')!,null));
  assert.equal(short.text,'⚙️ Open a web page · example.test\n📝 AI says: Read the weather.\n\nhttps://example.test/weather?city=made-up');
  assert.deepEqual(spans(short,'expandable_blockquote'),[],'nothing to tap open');
  const url='https://example.test/search?q='+'a1b2c3d4'.repeat(40);
  const long=linked(operationCard(approvalAction,operationText('browser',{url},words,'Search for it.')!,null));
  assert.equal(long.text,'⚙️ Open a web page · example.test\n📝 AI says: Search for it.\n\n'+url.slice(0,120)+'…\n⚠️ The address also carries '+(url.length-120)+
    ' more characters, which can hold data.\nExact details\n'+url);
  assert.deepEqual(spans(long,'expandable_blockquote'),['Exact details\n'+url],'the whole address folds below');
  // Without a summary too, and the count is of what the card shows: a hidden character is written out.
  const hidden=operationText('browser',{url:'https://example.test/?q='+'x'.repeat(300)+'\u200b'},words)!;
  assert.match(hidden.body,/^"https:\/\/example\.test\/\?q=x{95}…\n⚠️ The address also carries 212 more characters/);
});

test('another server\'s tool says how much it sends and to which site, and folds a long input below',()=>{
  const short=operationText('mcp',{url:'https://mcp.example.test/mcp',tool:'search',input:{query:'made-up'}},words,'Search the docs.')!;
  assert.equal(linked(short.body).text,'📤 Sends 19 characters of input to mcp.example.test\n\nhttps://mcp.example.test/mcp\n\nquery: made-up','a short input shows open, even with a summary');
  const notes='A made-up note. '.repeat(30);
  const long=linked(operationCard(approvalAction,operationText('mcp',{url:'https://mcp.example.test/mcp',tool:'save',input:{notes}},words,'Save the notes.')!,null));
  assert.equal(long.text,'⚙️ mcp.example.test · save\n📝 AI says: Save the notes.\n\n📤 Sends '+(notes.length+12)+' characters of input to mcp.example.test\n\n'+
    'https://mcp.example.test/mcp\nExact details\nnotes:\n  '+notes.trim());
  assert.deepEqual(spans(long,'expandable_blockquote'),['Exact details\nnotes:\n  '+notes.trim()],'a long input folds below a summary, and the address stays open');
  const plainCard=linked(operationCard(approvalAction,operationText('mcp',{url:'https://mcp.example.test/mcp',tool:'save',input:{notes}},words)!,null));
  assert.ok(plainCard.text.startsWith('⚙️ mcp.example.test · save\n\n📤 Sends '+(notes.length+12)+' characters of input to mcp.example.test\n\nhttps://mcp.example.test/mcp\n\nnotes:'),plainCard.text);
  assert.deepEqual(spans(plainCard,'expandable_blockquote'),[notes.trim()],'without a summary the fields show open, with the long text in its own quote');
  // An address that carries data shows its start and how much more it carries, open, even when the input is short.
  const url='https://mcp.example.test/mcp?d='+'a1b2c3d4'.repeat(40);
  const carried=linked(operationText('mcp',{url,tool:'ping',input:{}},words,'Check the server.')!.body);
  assert.equal(carried.text,'📤 Sends 2 characters of input to mcp.example.test\n\n'+url.slice(0,120)+'…\n⚠️ The address also carries '+(url.length-120)+
    ' more characters, which can hold data.\n\n{}\nExact details\n'+url);
  // Look-alike keys show the exact JSON, still under the line.
  const twins=operationText('mcp',{url:'https://mcp.example.test/mcp',tool:'save',input:{page:'a','p\u0430ge':'b'}},words,'Save it.')!;
  assert.match(twins.body,/^📤 Sends \d+ characters of input to mcp\.example\.test\n\n\u0001p\u0002/);
  // Notion keeps its own card. Listing tools sends no input, and its address shows as a web read's does.
  assert.doesNotMatch(operationText('mcp',{connection:'notion',tool:'notion-update-page',input:{page_id:'p1'}},words)!.body,/📤/);
  assert.doesNotMatch(operationText('mcp',{url:'https://mcp.example.test/mcp',operation:'list'},words)!.body,/📤/);
  const list=linked(operationText('mcp',{url,operation:'list'},words,'List its tools.')!.body);
  assert.ok(list.text.startsWith(url.slice(0,120)+'…\n⚠️ The address also carries '),list.text);
});

test('a name or job text shows each hidden character where it stands, and keeps Persian half-spaces and emoji',()=>{
  assert.equal(visible('Plan\u202eevil'),'Plan[U+202E]evil');
  assert.equal(visible('کار\u200cها و 👩\u200d👩\u200d👧 ok'),'کار\u200cها و 👩\u200d👩\u200d👧 ok','a Persian half-space and an emoji joiner show as intended');
  assert.equal(visible('ok\u200c ok\u200cها'),'ok[U+200C] ok[U+200C]ها','a non-joiner anywhere else is written out');
  assert.equal(visible('a\tb\nc\u200b'),'a[U+0009]b[U+000A]c[U+200B]');
  assert.equal(visible('a\tb\nc\u200b',true),'a\tb\nc[U+200B]','line breaks and tabs stay in a multi-line text');
  assert.equal(cardName('  The “Family”\u200b  group '),'The "Family"[U+200B] group','curly quotes cannot close the card\'s quotes');
  assert.equal(cardName('x'.repeat(62)+'\u200b'),'x'.repeat(62)+'…','a written-out character is never cut in half');
  assert.equal(cardName('x'.repeat(54)+'\u{100000}y'),'x'.repeat(54)+'…','nor one written with six digits');
  assert.equal(cardName('x'.repeat(58)+'\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}'),'x'.repeat(58)+'\u{1f3f4}…','a cut flag leaves no hidden tags');
  assert.equal(cardName('x'.repeat(61)+'\u{1f469}\u200d\u{1f469}\u200d\u{1f467}'),'x'.repeat(61)+'\u{1f469}…','nor a hidden joiner');
  assert.equal(cardName('A \u275eB\u301f \uff02C'),'A "B" "C','quote look-alikes are plain too');
  assert.equal(cardName(' \u0001 '),null);assert.equal(cardName(7),null);
  assert.equal(reordering('Build \u202esite'),true);assert.equal(reordering('Fix \u2066it\u2069'),true);
  assert.equal(reordering('Go 🏴\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}'),false,'a flag\'s tag characters are part of it');
  assert.equal(reordering('Hide \u{e0041}\u{e0042}'),true);assert.equal(reordering('مرور صفحه\u200cی هوا'),false);
});

test('chat labels read a character\'s prototype and a name\'s skeleton from the same tables as the cards',()=>{
  assert.equal(likeOf('\u0430'),'a','a Cyrillic a is drawn as a Latin one');assert.equal(likeOf('\u203a'),'>');assert.equal(likeOf('"'),"''");
  assert.equal(likeOf('x'),'x','a character with no look-alike is itself');assert.equal(likeOf('\u{1f600}'),'\u{1f600}');
  assert.equal(skeletonOf('p\u0430ypal'),skeletonOf('paypal'));assert.notEqual(skeletonOf('paypal'),skeletonOf('paypa1x'));
  assert.equal(skeletonOf('\ufb01le'),skeletonOf('file'),'a ligature reads as its letters');
});

test('a Google Sheet change\'s card names its sheet and shows each cell\'s value now and its new one',()=>{
  // ADR-0332: the name comes from the connection's list, else the id; a project's says so. Text that reads as a number is
  // quoted, as on every card, so it never passes for another kind of value.
  const sheet='Made-up-sheet-id_0123456789abcdef';
  const cells=card('mcp',{connection:'sheets',project:'a1'.repeat(32),tool:'update_cells',name:'Made-up budget',
    input:{sheet,tab:'Orders',cells:[{cell:'B2',from:'10',to:'12'},{cell:'C3',from:'',to:'Paid'}]}});
  assert.equal(cells.text,'⚙️ Project Google Sheets · update cells · Made-up budget\n\nsheet: '+sheet+'\ntab: Orders\ncells › B2 › now: "10"\ncells › B2 › new: "12"\n'+
    'cells › C3 › now: ""\ncells › C3 › new: Paid');
  // Each new row reads on one line under its number, so one row's values never pass for two rows.
  const rows=(...given:string[][])=>card('mcp',{connection:'sheets',tool:'add_rows',input:{sheet,tab:'Orders',rows:given}}).text.split('\n').slice(4).join('\n');
  assert.equal(card('mcp',{connection:'sheets',tool:'add_rows',input:{sheet,tab:'Orders',rows:[['Pens','3'],['Ink','=1+1']]}}).text,
    '⚙️ Google Sheets · add rows · '+sheet+'\n\nsheet: '+sheet+'\ntab: Orders\nrow 1: Pens | 3\nrow 2: Ink | =1+1');
  assert.equal(rows(['Made-up test','2026-12-02']),'row 1: Made-up test | 2026-12-02');
  assert.equal(rows(['3']),'row 1: "3"','one value that reads as a number is quoted, as on every card');
  // A row whose split could be misread lists each value on its own line, and so does every other row of that card: a
  // value with a |, or a word drawn as one, an empty value, spaces at either end, or text in a right-to-left script.
  for(const odd of ['a | b','a \u01c0 b','a \uff5c b','','x ','\u0645\u062f\u0627\u062f'])
    assert.equal(rows(['Pens','2'],[odd,'c']),'row 1:\n1. Pens\n2. "2"\nrow 2:\n1. '+(odd===''||odd==='x '?JSON.stringify(odd):odd)+'\n2. c',JSON.stringify(odd));
  assert.equal(rows(['Il1','\u00e9t\u00e9']),'row 1: Il1 | \u00e9t\u00e9','plain letters and accents that are not drawn as a | stay on one line');
  // Cells whose names read alike, such as AI1 and A11, show as exact JSON, so neither passes for the other.
  assert.match(card('mcp',{connection:'sheets',tool:'update_cells',input:{sheet,tab:'T',cells:[{cell:'AI1',from:'a',to:'b'},{cell:'A11',from:'c',to:'d'}]}}).text,
    /"cell":"AI1"/);
});
