import { choice,fields,integer,key,list,object,word } from './input.js';
import { compareText,inYears,need,positions,voices } from './model.js';
import type { Position,Span,Voice,YearRange } from './model.js';
import type { Evidence } from './evidence.js';
import { makeShadow, normalize, original, terms } from './shadow.js';

interface Query {
  text:string;
  person:string|null;
  verb:string|null;
  voices:Voice[];
  positions:Position[];
  years:YearRange|null;
  quotedPhrase:string|null;
  limit:number;
  collapse:boolean;
}

export function readQuery(raw:unknown):Query {
  const data=object(raw,'query');
  fields(data,['text','person','verb','voices','positions','years','quotedPhrase','limit','collapse'],'query');
  let years:YearRange|null=null;
  if(data.years!==undefined) {
    const limits=object(data.years,'years');
    fields(limits,['first','last'],'years');
    const first=integer(limits.first,'years.first',1,9999);
    years={first,last:integer(limits.last,'years.last',first,9999)};
  }
  need(data.collapse===undefined||typeof data.collapse==='boolean','invalid-collapse','collapse 应为布尔值');
  const selectedVoices=data.voices===undefined?[]:list(data.voices,'voices',1,6,(x,f)=>choice(x,voices,f));
  const selectedPositions=data.positions===undefined?[]:list(data.positions,'positions',1,4,(x,f)=>choice(x,positions,f));
  const text=data.text===undefined?'':word(data.text,'text',200);
  const phrase=data.quotedPhrase===undefined?null:word(data.quotedPhrase,'quotedPhrase',80);
  need(!text||terms(text).length,'empty-search','全文关键词缺少可索引字符');
  need(!phrase||normalize(phrase).length>0,'empty-search','引语不能为空');
  return { text,person:data.person===undefined?null:key(data.person,'person'),
    verb:data.verb===undefined?null:key(data.verb,'verb'), voices:[...new Set(selectedVoices)],
    positions:[...new Set(selectedPositions)], years,quotedPhrase:phrase,collapse:data.collapse!==false,
    limit:data.limit===undefined?20:integer(data.limit,'limit',1,100) };
}

function counts(input:string[]) {
  const result=new Map<string,number>();
  for(const token of input) result.set(token,(result.get(token)??0)+1);
  return result;
}

function candidate(row:Evidence,query:Query) {
  const s=row.statement;
  return row.resolution!=='suppressed'&&(!query.person||row.person===query.person)&&
    (!query.verb||s.verb===query.verb)&&(!query.voices.length||query.voices.includes(s.voice))&&
    (!query.positions.length||query.positions.includes(s.position))&&
    (!query.years||Boolean(s.years&&inYears(s.years,query.years)));
}

function occurrences(source:string,quote:string,offset:number) {
  const s=makeShadow(source,offset);
  const phrase=normalize(quote);
  const edges=new Set(s.first);
  const spans:Span[]=[];
  for(let start=s.value.indexOf(phrase);start>=0;start=s.value.indexOf(phrase,start+phrase.length)) {
    const end=start+phrase.length;
    if(edges.has(start)&&edges.has(end)) spans.push(original(s,start,end));
  }
  return spans;
}

interface Posting {
  term:string;
  frequency:number;
}

interface Entry {
  item:Evidence;
  length:number;
  postings:Posting[];
}

interface SearchMatch {
  row:Evidence;
  score:number;
  terms:string[];
  highlights:Span[];
}

function compare(a:SearchMatch,b:SearchMatch) {
  return b.score-a.score||compareText(a.row.document,b.row.document)||
    a.row.revision-b.row.revision||a.row.statement.trigger.start-b.row.statement.trigger.start;
}

function facet<T extends string>(rows:Evidence[], value:(item:Evidence)=>T) {
  const pairs=counts(rows.map(value));
  return Object.fromEntries([...pairs.entries()].sort(([a],[b])=>compareText(a,b)));
}

export class Search {
  private eligible:Entry[];
  private frequencies=new Map<string,number>();
  private average:number;

  constructor(items:Evidence[]) {
    this.eligible=items.filter(row=>row.resolution!=='suppressed').map(item=>{
      const tokens=terms(item.statement.evidence);
      const postings=[...counts(tokens)].map(([term,frequency])=>({term,frequency}));
      for(const {term} of postings) this.frequencies.set(term,(this.frequencies.get(term)??0)+1);
      return {item,length:tokens.length,postings};
    });
    this.average=this.eligible.reduce((total,x)=>total+x.length,0)/(this.eligible.length||1)||1;
  }

  private score(entry:Entry,keys:Set<string>) {
    let score=0;
    const matched=[];
    for(const {term,frequency} of entry.postings) {
      if(!keys.has(term)) continue;
      matched.push(term);
      const df=this.frequencies.get(term)!;
      const idf=Math.log(1+(this.eligible.length-df+0.5)/(df+0.5));
      const k=1.2,b=0.75;
      score+=idf*frequency*(k+1)/(frequency+k*(1-b+b*entry.length/this.average));
    }
    return {score:Number(score.toFixed(10)),matched:matched.sort(compareText)};
  }

  run(input:unknown) {
    const query=readQuery(input);
    const keys=new Set(terms(query.text));
    const records:SearchMatch[]=[];
    for(const entry of this.eligible) {
      const item=entry.item;
      if(!candidate(item,query)) continue;
      const score=this.score(entry,keys);
      if(keys.size&&!score.matched.length) continue;
      const highlights=query.quotedPhrase?
        occurrences(item.statement.evidence,query.quotedPhrase,item.statement.start):[];
      if(query.quotedPhrase&&!highlights.length) continue;
      records.push({row:item,score:score.score,terms:score.matched,highlights});
    }
    records.sort(compare);
    const matches=records.map(item=>item.row);
    const representatives=new Map<string,SearchMatch[]>();
    for(const match of records) {
      const name=match.row.lineage;
      const group=representatives.get(name)??[];
      group.push(match);
      representatives.set(name,group);
    }
    const page=query.collapse?[...representatives.values()].map(m=>m[0]):records;
    return {
      total:matches.length,
      lineageCount:representatives.size,
      facets:{voice:facet(matches,row=>row.statement.voice),position:facet(matches,row=>row.statement.position)},
      matches:page.slice(0,query.limit).map(match=>({
        ...match,groupSize:representatives.get(match.row.lineage)!.length,
      })),
    };
  }
}
