import type { Span,YearRange } from './model.js';

interface TimeTag extends Span {
  years:YearRange|null;
  type:'explicit'|'relative';
  issue?:string;
}

const hanDigits:Record<string,number>={'零':0,'〇':0,'一':1,'二':2,'两':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9};
const units:Record<string,number>={'十':10,'百':100,'千':1000};

function parseHan(value:string) {
  if(!/[十百千]/.test(value)) {
    if([...value].every(c=>Object.hasOwn(hanDigits,c))) return Number([...value].map(c=>hanDigits[c]).join(''));
    return NaN;
  }
  let last=10000, sum=0, term:number|undefined;
  for(const c of value) {
    if(Object.hasOwn(hanDigits,c)) {
      if(hanDigits[c]===0) {
        if(term!==undefined||!sum) return NaN;
        continue;
      }
      if(term!==undefined) return NaN;
      term=hanDigits[c];
      continue;
    }
    const curr=units[c];
    if(!curr||curr>=last) return NaN;
    if(term===undefined&&(sum>0||curr!==10)) return NaN;
    sum+=(term??1)*curr;
    last=curr;
    term=undefined;
  }
  return sum+(term??0);
}

function number(value:string) {
  const text=value.normalize('NFKC');
  return /^\d+$/.test(text)?Number(text):parseHan(text);
}

const years='[0-9０-９零〇一二两三四五六七八九十百千]{1,8}';
const anchors=new RegExp('(?<from>'+years+')年(?:(?:至|到|—|-)(?<end>'+years+')年)?(?<shift>之前|之后|前|后)?','gu');
const nameRelative=/(同年|当年|次年|翌年|前年|去年|明年)/gu;

function translate(base:YearRange|null,shift:number) {
  if(!base) return null;
  const first=base.first+shift,last=base.last+shift;
  return first>=1&&last<=9999?{first,last}:null;
}

export function dates(text:string, origin:number, context:YearRange|null) {
  const preliminary: {start:number;end:number;first?:string;last?:string;shift?:string;relative?:number}[]=[];
  for(const match of text.matchAll(anchors)) {
    const captures=match.groups!;
    preliminary.push({start:match.index,end:match.index+match[0].length,
      first:captures.from,last:captures.end,shift:captures.shift});
  }
  const offsets:Record<string,number>={同年:0,当年:0,次年:1,翌年:1,前年:-2,去年:-1,明年:1};
  for(const match of text.matchAll(nameRelative)) {
    preliminary.push({start:match.index,end:match.index+match[0].length,relative:offsets[match[0]]});
  }
  preliminary.sort((a,b)=>a.start-b.start);
  const result:TimeTag[]=[];
  let basis=context;
  for(const token of preliminary) {
    const span={start:origin+token.start,end:origin+token.end};
    if(token.relative!==undefined||token.shift) {
      const value=token.relative??number(token.first!)*(token.shift?.startsWith('前')||token.shift==='之前'?-1:1);
      const relative=translate(basis,value);
      result.push({...span,years:relative,type:'relative',issue:relative?undefined:'relative-without-usable-anchor'});
      if(relative) basis=relative;
      continue;
    }
    const first=number(token.first!);
    const last=token.last?number(token.last):first;
    const parsed=first>=1&&last<=9999&&first<=last?{first,last}:null;
    result.push({...span,years:parsed,type:'explicit',issue:parsed?undefined:'invalid-year-range'});
    if(parsed) basis=parsed;
  }
  return {tags:result,anchor:basis};
}

export function timeAt(tags:TimeTag[],position:number,context:YearRange|null) {
  const earlier=tags.filter(tag=>tag.end<=position).at(-1);
  const token=earlier??(tags.length===1?tags[0]:undefined);
  if(token) return {years:token.years,timeSource:token.years?token.type:'unknown' as const,
    warnings:token.issue?[token.issue]:[]};
  return {years:context,timeSource:context?'context' as const:'unknown' as const,warnings:[]};
}
