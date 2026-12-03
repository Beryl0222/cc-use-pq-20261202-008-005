import { compareText, includes, kinds, need, splitBoundary, voices } from './model.js';
import type { Cue, Document, Edition, Passage, Person, Registry, Review, YearRange } from './model.js';

type ObjectInput = Record<string, unknown>;

export function object(raw: unknown, label: string): ObjectInput {
  need(raw !== null && typeof raw === 'object' && !Array.isArray(raw), 'invalid-object', label + ' 须为对象');
  return raw as ObjectInput;
}

export function fields(data: ObjectInput, allowed: string[], path: string) {
  const name = Object.keys(data).find(key => !allowed.includes(key));
  need(name === undefined, 'unknown-field', path + ' 含未定义字段 ' + name);
}

export function word(raw: unknown, label: string, max = 500) {
  need(typeof raw === 'string' && raw.trim().length > 0 && raw.length <= max,
    'invalid-text', label + ' 为空或长度超出限定');
  need(raw.isWellFormed(), 'invalid-unicode', label + ' 含不完整字符');
  return raw.trim();
}

export function key(raw: unknown, label: string) {
  const value = word(raw, label, 64);
  need(/^[A-Za-z][A-Za-z0-9_-]*$/.test(value), 'invalid-key', label + ' 不是有效编号');
  return value;
}

export function integer(raw: unknown, label: string, low: number, high: number): number {
  need(typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= low && raw <= high,
    'invalid-integer', label + ' 超出整数范围');
  return raw;
}

export function choice<T extends string>(raw: unknown, choices: readonly T[], label: string) {
  need(typeof raw === 'string' && (choices as readonly string[]).includes(raw),
    'invalid-value', label + ' 不在有效值中');
  return raw as T;
}

export function list<T>(raw: unknown, label: string, low: number, high: number,
  read: (item: unknown, path: string) => T): T[] {
  need(Array.isArray(raw) && raw.length >= low && raw.length <= high,
    'invalid-array', label + ' 数量超出范围');
  return raw.map((item, i) => read(item, label + '[' + i + ']'));
}

function yr(raw: unknown, path: string): YearRange {
  const data = object(raw, path);
  fields(data, ['first','last'], path);
  const first = integer(data.first, path + '.first', 1, 9999);
  return { first, last: integer(data.last, path + '.last', first, 9999) };
}

function unique<T>(data: T[], fn: (item: T) => string, path: string, sort = true) {
  const found = new Set<string>();
  for (const item of data) {
    const id = fn(item);
    need(!found.has(id), 'duplicate-key', path + ' 含重复项 ' + id);
    found.add(id);
  }
  return sort ? data.sort((a,b) => compareText(fn(a),fn(b))) : data;
}

function person(raw: unknown, path: string): Person {
  const data = object(raw, path);
  fields(data, ['id','label','years','labels'], path);
  return {
    id: key(data.id,path+'.id'), label: word(data.label,path+'.label',50), years: yr(data.years,path+'.years'),
    labels: unique(list(data.labels,path+'.labels',0,30,(item,label) => {
      const alias = object(item,label);
      fields(alias,['text','years'],label);
      return { text:word(alias.text,label+'.text',50), years:yr(alias.years,label+'.years') };
    }), item => item.text + '/' + item.years.first + '/' + item.years.last,path+'.labels'),
  };
}

export function registry(raw: unknown): Registry {
  const data = object(raw,'registry');
  fields(data,['id','people','predicates'],'registry');
  const people = unique(list(data.people,'people',1,160,person),x=>x.id,'people');
  const predicates = unique(list(data.predicates,'predicates',1,50,(item,label) => {
    const p = object(item,label);
    fields(p,['id','forms'],label);
    return { id:key(p.id,label+'.id'), forms:unique(list(p.forms,label+'.forms',1,20,
      (v,f)=>word(v,f,32)), t=>t,label+'.forms') };
  }),x=>x.id,'predicates');
  const forms = predicates.flatMap(p=>p.forms.map(text=>text.normalize('NFKC').toLowerCase()));
  need(new Set(forms).size===forms.length,'duplicate-form','不同谓词不能共享规范化后相同的触发词');
  return { id:key(data.id,'registry.id'),people,predicates };
}

function sourceSpan(data: ObjectInput, path: string, text: string) {
  const start = integer(data.start,path+'.start',0,text.length-1);
  const end = integer(data.end,path+'.end',start+1,text.length);
  need(splitBoundary(text,start)&&splitBoundary(text,end),'invalid-offset',path+' 切断了 Unicode 字符');
  return { start,end };
}

function passage(raw: unknown, path: string, text: string, ref: Registry): Passage {
  const data = object(raw,path);
  fields(data,['id','start','end','world','anchor','narrator'],path);
  const narrator=data.narrator===undefined?undefined:key(data.narrator,path+'.narrator');
  need(narrator===undefined||ref.people.some(item=>item.id===narrator),'missing-person',path+' 的叙述人未登记');
  return {
    ...sourceSpan(data,path,text), id:key(data.id,path+'.id'),world:choice(data.world,voices,path+'.world'),
    anchor:data.anchor===undefined?undefined:yr(data.anchor,path+'.anchor'),narrator,
  };
}

function cue(raw: unknown,path: string,text: string): Cue {
  const data=object(raw,path);
  fields(data,['start','end','speaker','anchor','world'],path);
  return {
    ...sourceSpan(data,path,text),
    speaker:data.speaker===undefined?undefined:word(data.speaker,path+'.speaker',50),
    anchor:data.anchor===undefined?undefined:yr(data.anchor,path+'.anchor'),
    world:data.world===undefined?undefined:choice(data.world,voices,path+'.world'),
  };
}

export function document(raw: unknown, ref: Registry): Document {
  const data=object(raw,'document');
  fields(data,['id','revision','parent','title','text','kind','lineage','passages','cues'],'document');
  word(data.text,'text',100_000);
  const text=data.text as string;
  const revision=integer(data.revision,'revision',1,10000);
  const expected=revision===1?null:revision-1;
  need(data.parent===expected,'invalid-parent','前版编号必须紧邻本版');
  const passages=unique(list(data.passages,'passages',1,400,(item,path)=>passage(item,path,text,ref)),
    row=>row.id,'passages').sort((a,b)=>a.start-b.start);
  let end=0;
  for(const section of passages) {
    need(section.start===end,'invalid-coverage','段落须连续覆盖原文且不能重叠');
    end=section.end;
  }
  need(end===text.length,'invalid-coverage','段落没有覆盖文稿末尾');
  const cues=unique(list(data.cues??[],'cues',0,1200,(x,f)=>cue(x,f,text)),
    item=>item.start+'/'+item.end,'cues').sort((a,b)=>a.start-b.start||b.end-a.end);
  for(const item of cues) {
    need(passages.some(p=>includes(item,p)),'cross-passage-cue','引语标记不能跨段');
  }
  return {
    id:key(data.id,'document.id'),revision,parent:expected,title:word(data.title,'title',120),
    kind:choice(data.kind,kinds,'kind'),lineage:key(data.lineage,'lineage'),text,passages,cues,
  };
}

export function review(raw: unknown): Review {
  const row=object(raw,'review');
  fields(row,['id','document','revision','statement','basis','action','person','note'],'review');
  const action=choice(row.action,['accept','suppress','resolve'],'action');
  const person=row.person===undefined?undefined:key(row.person,'person');
  need((action==='resolve')===(person!==undefined),'invalid-review','只有判定人物归属时填写人物');
  const basis=word(row.basis,'basis',64);
  need(/^[a-f0-9]{64}$/.test(basis),'invalid-digest','证据指纹格式错误');
  return { id:key(row.id,'id'),document:key(row.document,'document'),
    revision:integer(row.revision,'revision',1,10000),statement:word(row.statement,'statement',150),
    basis,action,person,note:word(row.note,'note',1000) };
}

export function edition(raw: unknown): Edition {
  const data=object(raw,'edition');
  fields(data,['id','documents','reviews','links','translationReviews'],'edition');
  const documents=unique(list(data.documents,'documents',1,35,(raw,path)=>{
    const d=object(raw,path);
    fields(d,['id','revision'],path);
    return {id:key(d.id,path+'.id'),revision:integer(d.revision,path+'.revision',1,10000)};
  }),item=>item.id,'documents');
  const reviews=unique(list(data.reviews??[],'reviews',0,1200,key),id=>id,'reviews');
  const links=unique(list(data.links??[],'links',0,35,(raw,path)=>{
    const d=object(raw,path);
    fields(d,['id','revision'],path);
    return {id:key(d.id,path+'.id'),revision:integer(d.revision,path+'.revision',1,10000)};
  }),item=>item.id,'links');
  const translationReviews=unique(list(data.translationReviews??[],'translationReviews',0,1200,key),id=>id,'translationReviews');
  return {id:key(data.id,'edition.id'),documents,reviews,links,translationReviews};
}
