import { compareText,inYears } from './model.js';
import type { Document,Mention,Person,Registry,Span,YearRange } from './model.js';
import type { ParsedScope } from './quotes.js';
import { Lexicon,makeShadow,normalize } from './shadow.js';

type Alias={p:Person;years:YearRange};

function resolve(candidates:Alias[], years:YearRange|null, source:Span,
  surface:string,how:Mention['how']): Mention {
  const all=[...new Set(candidates.map(item=>item.p.id))].sort(compareText);
  const admitted=candidates.filter(item=>!years||inYears(item.years,years)&&inYears(item.p.years,years));
  const valid=[...new Set(admitted.map(item=>item.p.id))].sort(compareText);
  if(valid.length===1) return {...source,person:valid[0],surface,candidates:valid,status:'resolved',how};
  if(valid.length>1) return {...source,person:null,surface,candidates:valid,status:'ambiguous',how};
  return {...source,person:null,surface,candidates:all,status:all.length?'outside-era':'unattributed',how};
}

export class Attribution {
  private aliases=new Lexicon<Alias>();
  private exact=new Map<string,Alias[]>();
  private byId=new Map<string,Person>();
  constructor(people:Registry['people']) {
    for(const p of people) {
      this.byId.set(p.id,p);
      for(const a of [{text:p.label,years:p.years},...p.labels]) {
        const normalized=normalize(a.text);
        const entry={p,years:a.years};
        this.aliases.add(a.text,entry);
        const existing=this.exact.get(normalized)??[];
        existing.push(entry);
        this.exact.set(normalized,existing);
      }
    }
  }

  named(label:string,years:YearRange|null,span:Span):Mention {
    const byId=this.byId.get(label);
    const entries=byId?[{p:byId,years:byId.years}]:this.exact.get(normalize(label))??[];
    return resolve(entries,years,span,label,'speaker-cue');
  }

  speaker(scope:ParsedScope,doc:Document):Mention|null {
    const root=doc.passages.find(p=>p.id===scope.passage)!;
    const tag=(!scope.depth?root.narrator:scope.cue?.speaker);
    if(!tag) return null;
    const span={start:scope.start,end:scope.start};
    return this.named(tag,scope.anchor,span);
  }

  resolveMention(mention:Mention,years:YearRange|null) {
    const candidates=this.exact.get(normalize(mention.surface))??[];
    return resolve(candidates,years,mention,mention.surface,'alias');
  }

  detect(doc:Document,span:Span,years:YearRange|null) {
    const shadow=makeShadow(doc.text.slice(span.start,span.end),span.start);
    return this.aliases.matches(shadow).map(entry=>
      resolve(entry.entries,years,entry.span,doc.text.slice(entry.span.start,entry.span.end),'alias'));
  }
}

const pronouns=/(本人|我|吾|余|他|她|其)(?!(?:们|等))/gu;
const first=new Set(['本人','我','吾','余']);

export function pronoun(doc:Document, span:Span, speaker:Mention|null, recent:Mention[],
  locallyNamed:Mention[], previousBoundary:number):Mention[] {
  const segment=doc.text.slice(span.start,span.end);
  const hits=[];
  for(const term of segment.matchAll(pronouns)) {
    const start=span.start+term.index,end=start+term[0].length;
    if(locallyNamed.some(item=>item.start<end&&start<item.end)) continue;
    let values:Mention[]=[];
    if(first.has(term[0])) {
      if(speaker) values=[speaker];
    } else {
      const inClause=locallyNamed.filter(item=>item.end<=start&&item.start>=previousBoundary);
      values=inClause.length?inClause:recent;
    }
    const ids=[...new Set(values.flatMap(item=>item.person?[item.person]:item.candidates))].sort(compareText);
    const outside=values.length>0&&values.every(item=>item.status==='outside-era');
    const unique=ids.length===1&&!outside&&values.some(item=>item.person===ids[0]);
    hits.push({start,end,surface:term[0],person:unique?ids[0]:null,candidates:ids,
      status:outside?'outside-era':unique?'resolved':ids.length?'ambiguous':'unattributed',
      how:'pronoun'} satisfies Mention);
  }
  return hits;
}
