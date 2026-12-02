import { object,fields,integer } from './input.js';
import { includes,need,shares,splitBoundary } from './model.js';
import type { Analysis,Document,Span } from './model.js';
import { digest } from './evidence.js';

function window(input:unknown,text:string) {
  const data=object(input,'window');
  fields(data,['start','end'],'window');
  const start=integer(data.start,'window.start',0,text.length-1);
  const end=integer(data.end,'window.end',start+1,Math.min(text.length,start+4000));
  need(splitBoundary(text,start)&&splitBoundary(text,end),'invalid-offset','窗口切断了完整字符');
  return {start,end};
}

function clipped(a:Span,b:Span):Span {
  return {start:Math.max(a.start,b.start),end:Math.min(a.end,b.end)};
}

export function inspectWindow(doc:Document,analysis:Analysis,raw:unknown) {
  const w=window(raw,doc.text);
  const covering=analysis.scopes.filter(scope=>shares(scope,w)).map(scope=>({
    id:scope.id,parent:scope.parent,depth:scope.depth,closed:scope.closed,voice:scope.voice,
    speaker:scope.speaker,anchor:scope.anchor,
    clipped:clipped(scope,w),extent:{start:scope.start,end:scope.end},
  }));
  const marks=analysis.mentions.filter(item=>shares(item,w)).map(item=>({
    ...item,visible:clipped(item,w),complete:includes(item,w),
  }));
  const statements=analysis.statements.filter(item=>shares(item,w)).map(item=>({
    id:item.id,scope:item.scope,verb:item.verb,span:{start:item.start,end:item.end},
    trigger:item.trigger,triggerInWindow:includes(item.trigger,w),complete:includes(item,w),
    displayed:clipped(item,w),position:item.position,years:item.years,
  }));
  const body={document:doc.id,version:doc.revision,window:w,coordinates:'utf16',text:doc.text.slice(w.start,w.end),
    scopes:covering,mentions:marks,statements,
    issues:analysis.issues.filter(item=>shares(item,w)),
  };
  return {...body,digest:digest(body)};
}

export function auditPassages(doc:Document,result:Analysis) {
  const byPassage=new Map<string,typeof result.scopes>();
  for(const s of result.scopes) {
    const found=byPassage.get(s.passage)??[];
    found.push(s);
    byPassage.set(s.passage,found);
  }
  return doc.passages.map(part=>{
    const scopes=byPassage.get(part.id)??[];
    const entries=result.statements.filter(row=>row.passage===part.id);
    const bad=result.issues.filter(issue=>shares(issue,part));
    const unknownVoice=entries.filter(row=>row.voice==='unclear').map(row=>row.id);
    const unknownDate=entries.filter(row=>row.years===null).map(row=>row.id);
    const unknownActor=entries.filter(row=>row.subject?.person==null).map(row=>row.id);
    return {id:part.id,span:{start:part.start,end:part.end},world:part.world,statementCount:entries.length,
      parsedQuotes:scopes.filter(row=>row.closed&&row.depth>0).length,
      malformedQuotes:scopes.filter(row=>!row.closed).map(row=>({scope:row.id,start:row.start,end:row.end})),
      warnings:bad,unknownVoice,unknownDate,unknownActor};
  });
}
