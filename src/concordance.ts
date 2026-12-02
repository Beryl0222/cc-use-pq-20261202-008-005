import { choice,fields,integer,key,object } from './input.js';
import { compareText,inYears,need } from './model.js';
import type { Span,YearRange } from './model.js';
import type { Evidence } from './evidence.js';

interface Filter {
  actor:string|null;
  verb:string|null;
  style:'all'|'historical'|'other';
  era:YearRange|null;
  size:number;
}

function filter(raw:unknown):Filter {
  const input=object(raw,'concordance');
  fields(input,['actor','verb','style','era','size'],'concordance');
  let era:YearRange|null=null;
  if(input.era!==undefined) {
    const t=object(input.era,'era');
    fields(t,['first','last'],'era');
    const first=integer(t.first,'era.first',1,9999);
    era={first,last:integer(t.last,'era.last',first,9999)};
  }
  return {actor:input.actor===undefined?null:key(input.actor,'actor'),
    verb:input.verb===undefined?null:key(input.verb,'verb'),
    style:input.style===undefined?'all':choice(input.style,['all','historical','other'],'style'),
    size:input.size===undefined?20:integer(input.size,'size',1,100),era};
}

function historical(e:Evidence) {
  return ['narration','documented'].includes(e.statement.voice);
}

function visible(e:Evidence,f:Filter) {
  const s=e.statement;
  return e.resolution!=='suppressed'&&(!f.actor||e.person===f.actor)&&
    (!f.verb||f.verb===s.verb)&&(!f.era||Boolean(s.years&&inYears(f.era,s.years)))&&
    (f.style==='all'||(f.style==='historical')===historical(e));
}

interface Witness {
  basis:string;
  document:string;
  revision:number;
  text:string;
  span:Span;
}

interface Lineage {
  lineage:string;
  witnesses:Witness[];
  voices:Map<string,number>;
  positions:Map<string,number>;
  missingPerson:number;
  missingDate:number;
  first:number|null;
  last:number|null;
}

function count<T>(numbers:Map<T,number>,k:T) {
  numbers.set(k,(numbers.get(k)??0)+1);
}

function add(source:Lineage,e:Evidence) {
  const s=e.statement;
  source.witnesses.push({basis:e.basis,document:e.document,
    revision:e.revision,text:s.evidence,span:{start:s.start,end:s.end}});
  count(source.voices,s.voice);
  count(source.positions,s.position);
  if(e.person===null) source.missingPerson++;
  if(s.years===null) source.missingDate++;
  else {
    source.first=source.first===null?s.years.first:Math.min(source.first,s.years.first);
    source.last=source.last===null?s.years.last:Math.max(source.last,s.years.last);
  }
}

function lineages(entries:Evidence[],options:Filter) {
  const result=new Map<string,Lineage>();
  for(const row of entries) {
    if(!visible(row,options)) continue;
    let group=result.get(row.lineage);
    if(!group) {
      group={lineage:row.lineage,witnesses:[],voices:new Map(),positions:new Map(),
        missingDate:0,missingPerson:0,first:null,last:null};
      result.set(row.lineage,group);
    }
    add(group,row);
  }
  return [...result.values()].sort((a,b)=>b.witnesses.length-a.witnesses.length||compareText(a.lineage,b.lineage));
}

export function concordance(entries:Evidence[],raw:unknown) {
  const options=filter(raw);
  const groups=lineages(entries,options);
  return {
    matched:groups.reduce((total,g)=>total+g.witnesses.length,0),
    independentSources:groups.length,
    lineages:groups.slice(0,options.size).map(group=>({
      lineage:group.lineage,
      count:group.witnesses.length,
      witnesses:group.witnesses.slice(0,5),
      missingPerson:group.missingPerson,
      missingDate:group.missingDate,
      years:group.first===null?null:{first:group.first,last:group.last},
      voices:Object.fromEntries(group.voices),
      positions:Object.fromEntries(group.positions),
    })),
  };
}

export function alignment(entries:Evidence[], person:string,verb:string,from:number,to:number) {
  need(to>=from&&to-from<=200,'invalid-timeline','按年比较最长 201 年');
  const rows=entries.filter(e=>e.person===person&&e.statement.verb===verb&&
    e.resolution!=='suppressed'&&historical(e));
  const unknown=rows.filter(e=>!e.statement.years).map(e=>e.basis);
  const timeline=[];
  for(let year=from;year<=to;year++) {
    const positives=new Set<string>(), negatives=new Set<string>(), uncertain=new Set<string>();
    for(const e of rows) {
      const s=e.statement;
      if(!s.years||year<s.years.first||year>s.years.last) continue;
      const target=s.position==='affirmed'?positives:s.position==='negated'?negatives:uncertain;
      target.add(e.lineage);
    }
    if(!(positives.size||negatives.size||uncertain.size)) continue;
    timeline.push({year,affirming:[...positives].sort(compareText),
      denying:[...negatives].sort(compareText),uncommitted:[...uncertain].sort(compareText),
      disagreement:[...positives].some(a=>[...negatives].some(b=>a!==b))});
  }
  return {person,verb,unknown,timeline};
}
