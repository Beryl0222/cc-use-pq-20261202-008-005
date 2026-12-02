import { choice,fields,integer,key,list,object,word } from './input.js';
import { compareText,need,positions,voices } from './model.js';
import type { Position,Registry,Span,Voice,YearRange } from './model.js';
import type { Evidence } from './evidence.js';

interface Mark {
  id:string;
  document:string;
  revision:number;
  trigger:Span;
  verb:string;
  voice:Voice;
  position:Position;
  person:string|null;
  years:YearRange|null;
}

type Attribute='verb'|'voice'|'position'|'person'|'years';

interface MarkSet {
  marks:Mark[];
  documents:Set<string>;
  unresolved:'count'|'separate';
}

function year(input:unknown,path:string):YearRange|null {
  if(input===null) return null;
  const raw=object(input,path);
  fields(raw,['first','last'],path);
  const first=integer(raw.first,path+'.first',1,9999);
  return {first,last:integer(raw.last,path+'.last',first,9999)};
}

function readMark(input:unknown,path:string,registry:Registry):Mark {
  const d=object(input,path);
  fields(d,['id','document','revision','trigger','verb','voice','position','person','years'],path);
  const span=object(d.trigger,path+'.trigger');
  fields(span,['start','end'],path+'.trigger');
  const start=integer(span.start,path+'.trigger.start',0,99999);
  const person=d.person===null?null:key(d.person,path+'.person');
  const verb=key(d.verb,path+'.verb');
  need(!person||registry.people.some(row=>row.id===person),'unknown-person','人工标注的人物未登记');
  need(registry.predicates.some(row=>row.id===verb),'unknown-predicate','人工标注的谓词未登记');
  return { id:key(d.id,path+'.id'),document:key(d.document,path+'.document'),
    revision:integer(d.revision,path+'.revision',1,10000),
    trigger:{start,end:integer(span.end,path+'.trigger.end',start+1,100000)},verb,
    voice:choice(d.voice,voices,path+'.voice'),position:choice(d.position,positions,path+'.position'),
    person,years:year(d.years,path+'.years')};
}

function readMarks(raw:unknown,registry:Registry):MarkSet {
  const data=object(raw,'reference set');
  fields(data,['marks','documents','unresolved'],'reference set');
  const documents=list(data.documents,'documents',1,35,(x,f)=>{
    const d=object(x,f);
    fields(d,['id','revision'],f);
    return key(d.id,f+'.id')+'/'+integer(d.revision,f+'.revision',1,10000);
  });
  need(documents.length===new Set(documents).size,'duplicate-reference','人工范围有重复文稿版本');
  const marks=list(data.marks,'marks',0,4000,(x,p)=>readMark(x,p,registry));
  const seen=new Set<string>(), anchors=new Set<string>(), scope=new Set(documents);
  for(const mark of marks) {
    need(scope.has(mark.document+'/'+mark.revision),'external-reference','人工标注不在已检查的文稿中');
    need(!seen.has(mark.id),'duplicate-reference','同一人工标注编号只能出现一次');
    const anchor=mark.document+'/'+mark.revision+'/'+mark.trigger.start+'/'+mark.trigger.end;
    need(!anchors.has(anchor),'conflicting-reference','同一触发区间只能有一个人工口径');
    seen.add(mark.id);anchors.add(anchor);
  }
  const unresolved=data.unresolved===undefined?'separate':choice(data.unresolved,['count','separate'],'unresolved');
  return {marks,documents:scope,unresolved};
}

function keyOf(row:{document:string;revision:number},anchor:Span) {
  return row.document+'/'+row.revision+'/'+anchor.start+'/'+anchor.end;
}

function attributes(a:Evidence,b:Mark):Attribute[] {
  const s=a.statement;
  const failures:Attribute[]=[];
  if(s.verb!==b.verb) failures.push('verb');
  if(s.voice!==b.voice) failures.push('voice');
  if(s.position!==b.position) failures.push('position');
  if(a.person!==b.person) failures.push('person');
  if((s.years?.first??null)!==(b.years?.first??null)||(s.years?.last??null)!==(b.years?.last??null)) failures.push('years');
  return failures;
}

interface Ratio {
  numerator:number;
  denominator:number;
  fraction:number|null;
}

function ratio(numerator:number,denominator:number):Ratio {
  return {numerator,denominator,fraction:denominator?numerator/denominator:null};
}

function pairMarks(rows:Evidence[],marks:Mark[]) {
  const table=new Map<string,Evidence>();
  for(const row of rows) {
    const ref=keyOf(row,row.statement.trigger);
    need(!table.has(ref),'non-unique-trigger','同一文稿产生了不唯一的触发坐标',500);
    table.set(ref,row);
  }
  const paired=[];
  const unextracted=[];
  for(const expected of marks) {
    const ref=keyOf(expected,expected.trigger);
    const actual=table.get(ref);
    if(actual) {
      table.delete(ref);
      paired.push({mark:expected.id,expected,actual,errors:attributes(actual,expected)});
    } else unextracted.push(expected);
  }
  return {paired,unextracted,extra:[...table.values()]};
}

export function validateReference(input:unknown,registry:Registry,expectedDocuments:Map<string,string>) {
  const reference=readMarks(input,registry);
  for(const scope of reference.documents) {
    need(expectedDocuments.has(scope),'external-reference','审阅范围必须属于所选展册',409);
  }
  for(const mark of reference.marks) {
    const text=expectedDocuments.get(mark.document+'/'+mark.revision)!;
    need(mark.trigger.end<=text.length&&!(text.charCodeAt(mark.trigger.start)>=0xdc00&&text.charCodeAt(mark.trigger.start)<=0xdfff)&&
      !(text.charCodeAt(mark.trigger.end)>=0xdc00&&text.charCodeAt(mark.trigger.end)<=0xdfff),
      'invalid-offset','人工触发坐标不属于完整字符');
  }
  return reference;
}

function view(row:Evidence) {
  return {document:row.document,revision:row.revision,basis:row.basis,span:row.statement.trigger,
    verb:row.statement.verb,voice:row.statement.voice,position:row.statement.position,
    years:row.statement.years,person:row.person,raw:row.statement.evidence,
  };
}

export function quality(entries:Evidence[],reference:MarkSet) {
  const rows=entries.filter(item=>item.resolution!=='suppressed'&&
    reference.documents.has(item.document+'/'+item.revision));
  const {paired,unextracted,extra}=pairMarks(rows,reference.marks);
  const unknown=extra.filter(row=>row.person===null||row.statement.voice==='unclear');
  const counted=reference.unresolved==='count'?extra:extra.filter(row=>!unknown.includes(row));
  const fields:Attribute[]=['verb','voice','position','person','years'];
  const attributes=Object.fromEntries(fields.map(f=>[f,ratio(paired.filter(v=>!v.errors.includes(f)).length,paired.length)]));
  const confusions=new Map<string,{expected:Voice;actual:Voice;count:number}>();
  for(const item of paired) {
    const {expected,actual}=item;
    const label=expected.voice+'/'+actual.statement.voice;
    const cell=confusions.get(label)??{expected:expected.voice,actual:actual.statement.voice,count:0};
    cell.count++;
    confusions.set(label,cell);
  }
  const complete=paired.filter(row=>!row.errors.length).length;
  return {
    selectedDocuments:[...reference.documents].sort(compareText),
    markCount:reference.marks.length,
    detection:{precision:ratio(paired.length,paired.length+counted.length),
      recall:ratio(paired.length,reference.marks.length),allAttributes:ratio(complete,reference.marks.length)},
    attributes,
    voiceMatrix:[...confusions.values()].sort((a,b)=>compareText(a.expected,b.expected)||compareText(a.actual,b.actual)),
    missed:unextracted,
    mismatches:paired.filter(x=>x.errors.length).map(x=>({mark:x.mark,fields:x.errors,expected:x.expected,actual:view(x.actual)})),
    extra:counted.map(view),
    uncommitted:reference.unresolved==='separate'?unknown.map(view):[],
  };
}
