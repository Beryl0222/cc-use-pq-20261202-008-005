import { choice,fields,integer,object,word } from './input.js';
import { compareText,need } from './model.js';
import { digest } from './evidence.js';
import type { Evidence } from './evidence.js';

type Reason='ambiguous-person'|'unknown-person'|'unknown-date'|'uncertain-voice'|'unclosed-scope';
const reasons:Reason[]=['ambiguous-person','unknown-person','unknown-date','uncertain-voice','unclosed-scope'];

interface Order {
  edition:string;
  filter:string;
  lastBasis:string;
}

function decode(value:string):Order {
  need(/^[a-zA-Z0-9_-]+$/.test(value),'invalid-cursor','游标格式错误');
  try {
    const body=object(JSON.parse(Buffer.from(value,'base64url').toString('utf8')),'cursor');
    fields(body,['edition','filter','lastBasis'],'cursor');
    return {edition:word(body.edition,'edition',64),filter:word(body.filter,'filter',64),lastBasis:word(body.lastBasis,'basis',64)};
  } catch { need(false,'invalid-cursor','不能读取复核游标'); }
}

function encode(content:Order) {
  return Buffer.from(JSON.stringify(content),'utf8').toString('base64url');
}

function filter(raw:unknown) {
  const data=object(raw,'triage');
  fields(data,['reason','includeAccepted','limit','cursor'],'triage');
  need(data.includeAccepted===undefined||typeof data.includeAccepted==='boolean','invalid-triage','includeAccepted 须为布尔值');
  const selected=data.reason===undefined?null:choice(data.reason,reasons,'reason');
  return {selected,includeAccepted:data.includeAccepted===true,
    limit:data.limit===undefined?20:integer(data.limit,'limit',1,100),
    cursor:data.cursor===undefined?null:decode(word(data.cursor,'cursor',500))};
}

function decisions(entry:Evidence) {
  const row=entry.statement;
  const issues:Reason[]=[];
  if(!entry.person) issues.push(row.subject?.status==='ambiguous'?'ambiguous-person':'unknown-person');
  if(!row.years) issues.push('unknown-date');
  if(row.voice==='unclear') issues.push('uncertain-voice');
  if(row.warnings.includes('unclosed-quote')) issues.push('unclosed-scope');
  const historical=row.voice==='narration'||row.voice==='documented';
  const high=historical&&['affirmed','negated'].includes(row.position);
  const impact=issues.reduce((sum,issue)=>sum+
    (issue==='unclosed-scope'?8:issue==='ambiguous-person'?5:issue==='unknown-person'?4:2),0);
  return {issues,impact:impact+(high?10:0)};
}

function view({item,issues,impact}:{item:Evidence;issues:Reason[];impact:number}) {
  const {statement}=item;
  return {document:item.document,revision:item.revision,lineage:item.lineage,
    basis:item.basis,statement:statement.id,reason:issues,impact,raw:statement.evidence,
    span:{start:statement.start,end:statement.end},voice:statement.voice,position:statement.position,
    person:item.person,candidates:statement.subject?.candidates??[],years:statement.years,review:item.review,
  };
}

export function triage(entries:Evidence[],raw:unknown,edition:string) {
  const f=filter(raw);
  const fingerprint=digest({selected:f.selected,includeAccepted:f.includeAccepted});
  if(f.cursor) {
    need(f.cursor.edition===edition&&f.cursor.filter===fingerprint,'stale-cursor','游标与展册或筛选条件不一致',409);
  }
  const rows=entries.flatMap(item=>{
    if(item.resolution==='suppressed'||!f.includeAccepted&&item.resolution==='accepted') return [];
    const info=decisions(item);
    if(!info.issues.length||f.selected&&!info.issues.includes(f.selected)) return [];
    return [{item,...info}];
  });
  rows.sort((a,b)=>b.impact-a.impact||compareText(a.item.lineage,b.item.lineage)||
    compareText(a.item.document,b.item.document)||a.item.statement.trigger.start-b.item.statement.trigger.start||
    compareText(a.item.basis,b.item.basis));
  const start=f.cursor?rows.findIndex(x=>x.item.basis===f.cursor!.lastBasis)+1:0;
  need(!f.cursor||start>0,'stale-cursor','游标指向的证据不在当前范围',409);
  const slice=rows.slice(start,start+f.limit);
  const counts=Object.fromEntries(reasons.map(reason=>[reason,rows.filter(item=>item.issues.includes(reason)).length]));
  const group=new Map<string,number>();
  for(const row of rows) group.set(row.item.lineage,1+(group.get(row.item.lineage)??0));
  return {
    total:rows.length,independentSources:group.size,counts,
    items:slice.map(view),
    next:start+slice.length<rows.length&&slice.length?
      encode({edition,filter:fingerprint,lastBasis:slice.at(-1)!.item.basis}):null,
  };
}
