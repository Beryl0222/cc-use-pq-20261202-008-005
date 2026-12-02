import { Attribution,pronoun } from './attribution.js';
import type { Analysis,Document,Mention,Registry,Scope,Span,Statement,YearRange } from './model.js';
import { clauses,quotes } from './quotes.js';
import { dates,timeAt } from './time.js';
import { Lexicon,makeShadow } from './shadow.js';

function punctuation(text:string,mark:Span,index:number) {
  const n=index>=0&&index<text.length?text[index]:'';
  return /[，,。；：、！？]/.test(n)&&index>=mark.start&&index<mark.end;
}

function separating(text:string,span:Span,position:number) {
  for(let i=position-1;i>=span.start;i--) {
    if(punctuation(text,span,i)) return i+1;
  }
  return span.start;
}

function semanticPosition(text:string,span:Span,trigger:Span,question:boolean):Statement['position'] {
  if(question) return 'question';
  const previous=text.slice(separating(text,span,trigger.start),trigger.start);
  if(/(?:若|假如|倘若|如果|设想|拟议|可能)/.test(previous)) return 'hypothetical';
  if(/(?:并未|并非|未曾|从未|不曾|没有|未|不|无意)[^，。！？；：、]{0,5}$/.test(previous))
    return 'negated';
  return 'affirmed';
}

function uniqueSubject(values:Mention[]) {
  if(!values.length) return null;
  const best=values.at(-1)!;
  const combined=[...new Set(values.flatMap(item=>item.candidates))].sort();
  if(combined.length>1 && values.length>1) {
    return {...best,person:null,status:'ambiguous' as const,candidates:combined};
  }
  return best;
}

interface Context {
  years:YearRange|null;
  subjects:Mention[];
}

export function analyse(doc:Document,registry:Registry):Analysis {
  const quotation=quotes(doc);
  const attributor=new Attribution(registry.people);
  const predicates=new Lexicon<string>();
  for(const rule of registry.predicates) for(const form of rule.forms) predicates.add(form,rule.id);
  const scopes=new Map<string,Scope>();
  const context=new Map<string,Context>();
  for(const parsed of quotation.scopes) {
    const {cue:_,...scope}=parsed;
    const complete={...scope,speaker:attributor.speaker(parsed,doc)};
    scopes.set(scope.id,complete);
    context.set(scope.id,{years:scope.anchor,subjects:[]});
  }
  const issues=[...quotation.issues];
  const mentions:Mention[]=[];
  const statements:Statement[]=[];
  for(const clause of clauses(doc,quotation.scopes)) {
    const {start,end}=clause;
    const active=scopes.get(clause.scope)!;
    const memory=context.get(clause.scope)!;
    const raw=doc.text.slice(start,end);
    const shadow=makeShadow(raw,start);
    const d=dates(raw,start,memory.years);
    for(const token of d.tags) if(token.issue) issues.push({code:token.issue,start:token.start,end:token.end});
    const named=attributor.detect(doc,clause,null).map(found=>{
      const position=timeAt(d.tags,found.start,memory.years);
      return attributor.resolveMention(found,position.years);
    });
    const pronominal=pronoun(doc,clause,active.speaker,memory.subjects,named,start);
    const seen=[...named,...pronominal].sort((a,b)=>a.start-b.start||a.end-b.end);
    mentions.push(...seen);
    const triggers=predicates.matches(shadow);
    for(const match of triggers) {
      const trigger=match.span;
      const verb=match.entries[0];
      const left=separating(doc.text,clause,trigger.start);
      const nearby=seen.filter(item=>item.start>=left&&item.end<=trigger.start);
      const last=nearby.at(-1);
      let subject=last?.how==='pronoun'?last:uniqueSubject(nearby);
      if(!subject&&active.speaker) subject=active.speaker;
      const time=timeAt(d.tags,trigger.start,memory.years);
      const position=semanticPosition(doc.text,clause,trigger,clause.question);
      const warnings=[...time.warnings];
      if(!subject||subject.status!=='resolved') warnings.push(subject?.status??'unattributed');
      if(!active.closed) warnings.push('unclosed-quote');
      if(active.voice==='unclear') warnings.push('voice-not-established');
      statements.push({
        id:active.id+'/'+trigger.start+'/'+verb,passage:active.passage,scope:active.id,voice:active.voice,
        position,verb,trigger,subject,evidence:raw,start,end,years:time.years,timeSource:time.timeSource,warnings,
      });
    }
    if(named.length) memory.subjects=named;
    memory.years=d.anchor;
  }
  issues.sort((a,b)=>a.start-b.start||a.end-b.end||a.code.localeCompare(b.code));
  return {revision:doc.revision,document:doc.id,registry:registry.id,offsets:'utf16',
    scopes:[...scopes.values()],mentions,statements,issues};
}
