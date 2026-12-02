import { fields,integer,key,list,object,word } from './input.js';
import { need,splitBoundary } from './model.js';
import type { Analysis,Document,Span } from './model.js';
import { digest } from './evidence.js';
import type { Evidence } from './evidence.js';

function lineAt(text:string,offset:number) {
  const start=offset===0?-1:text.lastIndexOf('\n',offset-1);
  const line=text.slice(0,offset).split('\n').length;
  return {line,column:offset-start};
}

function excerpt(text:string,part:Span) {
  return {
    start:part.start,end:part.end,
    from:lineAt(text,part.start),to:lineAt(text,part.end),
    value:text.slice(part.start,part.end),
  };
}

function lineage(result:Analysis,match:Evidence) {
  const index=new Map(result.scopes.map(scope=>[scope.id,scope]));
  let scope=index.get(match.statement.scope);
  const ordered=[];
  while(scope) {
    ordered.push(scope);
    scope=scope.parent===null?undefined:index.get(scope.parent);
  }
  return ordered.reverse();
}

export function packet(doc:Document,result:Analysis,row:Evidence,edition:string,editionDigest:string) {
  const scopes=lineage(result,row);
  const section=doc.passages.find(item=>item.id===row.statement.passage)!;
  const body={schema:1,edition,editionDigest,document:doc.id,revision:doc.revision,
    statement:row.statement.id,basis:row.basis,
    passage:excerpt(doc.text,section),
    evidence:excerpt(doc.text,row.statement),trigger:excerpt(doc.text,row.statement.trigger),
    subject:row.statement.subject&&row.statement.subject.end>row.statement.subject.start?
      excerpt(doc.text,row.statement.subject):null,
    provenance:scopes.map(scope=>({
      id:scope.id,voice:scope.voice,anchor:scope.anchor,speaker:scope.speaker,
      depth:scope.depth,closed:scope.closed,
    })),
    interpretation:{person:row.person,position:row.statement.position,years:row.statement.years,
      verb:row.statement.verb,review:row.review,resolution:row.resolution},
  };
  return {...body,fingerprint:digest(body)};
}

function readSpan(raw:unknown,path:string) {
  const row=object(raw,path);
  const start=integer(row.start,path+'.start',0,100000);
  const end=integer(row.end,path+'.end',start,100000);
  const value=word(row.value,path+'.value',100000);
  need(typeof row.value==='string'&&row.value.length===end-start,'invalid-packet',path+' 坐标与长度不符');
  return {start,end,value:row.value,valueTrimmed:value};
}

function under(container:ReturnType<typeof readSpan>,child:ReturnType<typeof readSpan>) {
  const a=child.start-container.start,b=child.end-container.start;
  return a>=0&&b<=container.value.length&&splitBoundary(container.value,a)&&
    splitBoundary(container.value,b)&&container.value.slice(a,b)===child.value;
}

export function verifyPacket(raw:unknown) {
  const p=object(raw,'packet');
  const {fingerprint,...body}=p;
  const basis=word(p.basis,'basis',64);
  const expected=word(fingerprint,'fingerprint',64);
  need(p.schema===1&&/^[0-9a-f]{64}$/.test(basis)&&/^[0-9a-f]{64}$/.test(expected),
    'invalid-packet','证据包版本或指纹格式错误');
  const passage=readSpan(p.passage,'passage');
  const text=readSpan(p.evidence,'evidence');
  const trigger=readSpan(p.trigger,'trigger');
  const subject=p.subject===null?null:readSpan(p.subject,'subject');
  const offsets=under(passage,text)&&under(text,trigger)&&(!subject||under(passage,subject));
  const matches=digest(body)===expected;
  const display=key(p.document,'document');
  return {valid:matches&&offsets,checksumMatches:matches,offsetsMatch:offsets,document:display,basis};
}

export function readPacketKeys(raw:unknown) {
  const data=object(raw,'packet selection');
  fields(data,['bases'],'packet selection');
  const bases=list(data.bases,'bases',1,75,(x,f)=>{
    const value=word(x,f,64);
    need(/^[0-9a-f]{64}$/.test(value),'invalid-digest',f+' 不是有效证据指纹');
    return value;
  });
  need(new Set(bases).size===bases.length,'duplicate-basis','证据包的指纹不能重复');
  return bases;
}
