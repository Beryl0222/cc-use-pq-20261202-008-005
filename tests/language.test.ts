import test from 'node:test';
import assert from 'node:assert/strict';
import { analyse } from '../src/analysis.js';
import { document,registry } from '../src/input.js';
import { clauses,quotes } from '../src/quotes.js';
import { Lexicon,makeShadow,original,terms } from '../src/shadow.js';
import { dates,timeAt } from '../src/time.js';
import { catalog,era,failure,material,present,segment,source,validated } from './support.js';

test('normalized search maps to the full original UTF-16 grapheme',()=>{
  const text='📝 ＡＢＣｘ ﬃ ㍻ 学者é与乙';
  const normalized=makeShadow(text,11);
  assert.equal(normalized.value,'📝 abcx ffi 平成 学者é与乙');
  const lex=new Lexicon<string>();
  for(const [token,id] of [['abc','partialAscii'],['abcx','wholeAscii'],['ff','partialGrapheme'],
    ['ffi','wholeGrapheme'],['平','halfEra'],['平成','wholeEra'],['é','accent']]) lex.add(token,id);
  const entries=lex.matches(normalized);
  assert.deepEqual(entries.map(e=>e.entries[0]),['wholeAscii','wholeGrapheme','wholeEra','accent']);
  const excerpts=entries.map(e=>text.slice(e.span.start-11,e.span.end-11));
  assert.deepEqual(excerpts,['ＡＢＣｘ','ﬃ','㍻','é']);
  const start=normalized.value.indexOf('平成');
  assert.deepEqual(original(normalized,start,start+2),{start:11+text.indexOf('㍻'),end:12+text.indexOf('㍻')});
  assert.deepEqual(terms('文献 ＡＢＣ𠮷 人'),['文','献','文献','abc','𠮷','人']);
});

test('nested modern voices cannot be promoted by a historical cue',()=>{
  const {a,raw}=material();
  const result=analyse(document(a,catalog()),catalog());
  assert.deepEqual(result.scopes.map(scope=>[scope.depth,scope.voice,scope.speaker?.person??null]),[
    [0,'narration',null],[1,'documented','AncientXu'],[1,'visitor','Lin'],[2,'visitor','Fei'],
  ]);
  const visitor=result.statements.filter(s=>s.voice==='visitor');
  assert.equal(visitor.length,2);
  assert.equal(visitor[0].subject?.person,'Lin');
  assert.equal(visitor[1].subject?.person,'Fei');
  assert.ok(visitor.every(s=>raw.slice(s.start,s.end)===s.evidence));
  assert.deepEqual(result.issues,[]);
  const factual=result.statements.filter(s=>s.voice==='documented');
  assert.deepEqual(factual.map(s=>[s.verb,s.position,s.years?.first]),[
    ['register','negated',1474],['collect','affirmed',1475],
  ]);
  assert.deepEqual(factual.map(s=>s.subject?.person),['AncientXu','AncientXu']);
  const root=result.statements[0];
  assert.equal(root.trigger.start,raw.indexOf('修复'));
  assert.equal(root.subject?.how,'alias');
  assert.equal(root.years?.last,1474);
});

test('third person memory stops at quote boundaries and does not guess among two people',()=>{
  const text='徐澄和沈斐到馆。其登记旧函。有人说：“我收藏拓片。”他修复木板。';
  const result=analyse(validated('Mix',text,{anchor:era}),catalog());
  const [first,second,last]=result.statements;
  assert.equal(first.subject?.person,null);
  assert.deepEqual(first.subject?.candidates,['AncientXu','Fei']);
  assert.equal(first.subject?.status,'ambiguous');
  assert.equal(second.voice,'unclear');
  assert.equal(second.subject?.status,'unattributed');
  assert.equal(last.voice,'narration');
  assert.equal(last.subject?.status,'ambiguous');
  const dated=analyse(validated('NoAnchor','徐澄修复旧册。'),catalog());
  assert.equal(dated.statements[0].subject?.status,'ambiguous');
  assert.deepEqual(dated.statements[0].subject?.candidates,['AncientXu','ModernXu']);
  const modern=analyse(validated('Now','徐馆员登记目录。',{anchor:present}),catalog());
  assert.equal(modern.statements[0].subject?.person,'ModernXu');
  const outside=analyse(validated('Then','1400年守简登记目录。'),catalog());
  assert.equal(outside.statements[0].subject?.status,'outside-era');
  assert.equal(outside.statements[0].subject?.person,null);
});

test('question, hypothetical and negative evidence retain their own positions',()=>{
  const result=analyse(validated('Questions','1474年徐澄不曾修复古板。是不是徐澄登记卷册？若徐澄收藏无名札；他修葺木屋。',{anchor:era}),catalog());
  assert.deepEqual(result.statements.map(s=>[s.verb,s.position]),[
    ['restore','negated'],['register','question'],['collect','hypothetical'],['restore','affirmed'],
  ]);
  assert.ok(result.statements.every(s=>s.subject?.person==='AncientXu'));
  assert.equal(result.statements.at(-1)?.timeSource,'context');
});

test('malformed quote marks stay quotable with uncertainty and report exact location',()=>{
  const text='1474年徐澄登记校牒。‘吾修复木函。』';
  const d=validated('Loose',text,{anchor:era,cues:[{...segment(text,'吾修复'),speaker:'AncientXu'}]});
  const q=quotes(d);
  assert.equal(q.scopes.length,2);
  assert.equal(q.scopes[1].closed,false);
  assert.deepEqual(q.issues.map(i=>i.code),['unclosed-quote','cue-not-exact-quote','unexpected-quote-close']);
  assert.equal(q.issues[0].start,text.indexOf('‘'));
  assert.equal(q.issues[0].end,text.length);
  const items=clauses(d,q.scopes);
  assert.equal(items.filter(item=>item.scope===q.scopes[0].id).length,1);
  const result=analyse(d,catalog());
  assert.equal(result.statements[1].voice,'unclear');
  assert.ok(result.statements[1].warnings.includes('unclosed-quote'));
});

test('absolute and relative years stay within independent scope memory',()=>{
  const text='从一四七〇年至一四七二年；二年后。';
  const result=dates(text,5,null);
  assert.deepEqual(result.tags.map(item=>[item.years,item.type]),[
    [{first:1470,last:1472},'explicit'],[{first:1472,last:1474},'relative'],
  ]);
  assert.equal(result.tags[0].start,6);
  assert.equal(timeAt(result.tags,100,null).timeSource,'relative');
  assert.equal(dates('去年',0,null).tags[0].issue,'relative-without-usable-anchor');
  assert.equal(dates('1480年至1450年',0,null).tags[0].issue,'invalid-year-range');
  assert.deepEqual(dates('一千四百七十年',0,null).anchor,{first:1470,last:1470});
  const raw='1465年徐澄登记旧册。引文：“次年吾收藏木牌。”他修复存本。';
  const part=segment(raw,'次年吾收藏木牌。');
  const doc=validated('Clock',raw,{anchor:era,cues:[{...part,world:'documented',speaker:'AncientXu',
    anchor:{first:1480,last:1480}}]});
  const s=analyse(doc,catalog()).statements;
  assert.deepEqual(s.map(x=>x.years?.first),[1465,1481,1465]);
});

test('ranges reject half-surrogates, gaps, duplicate forms and unregistered narrators',()=>{
  const raw='📝徐澄登记卷册。第二段';
  const d=source('Input',raw);
  failure(()=>document({...d,passages:[{...d.passages[0],end:1}]},catalog()),'invalid-offset');
  failure(()=>document({...d,passages:[{...d.passages[0],start:2}]},catalog()),'invalid-coverage');
  failure(()=>document({...d,revision:3,parent:1},catalog()),'invalid-parent');
  failure(()=>document({...d,passages:[{...d.passages[0],narrator:'Missing'}]},catalog()),'missing-person');
  const r=catalog();
  failure(()=>registry({...r,predicates:[...r.predicates,{id:'Other',forms:['修复']}] }), 'duplicate-form');
  failure(()=>document({...d,text:'\ud800'},catalog()),'invalid-unicode');
});
