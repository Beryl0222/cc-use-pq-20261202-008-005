import { boundedWork,compareText } from './model.js';
import type { Evidence } from './evidence.js';
import { normalize } from './shadow.js';

interface Paired {
  before:Evidence;
  after:Evidence;
  score:number;
}

function wordKey(x:Evidence) {
  const s=x.statement;
  return x.document+'/'+s.passage+'/'+s.verb;
}

function signature(e:Evidence) {
  return normalize(e.statement.evidence).replace(/\s+/g,' ');
}

function sameClaim(a:Evidence,b:Evidence) {
  const x=a.statement,y=b.statement;
  return a.person===b.person&&x.voice===y.voice&&x.position===y.position&&
    (x.years?.first??null)===(y.years?.first??null)&&(x.years?.last??null)===(y.years?.last??null);
}

function textScore(a:string,b:string) {
  if(a===b) return 1;
  const build=(value:string)=>{
    const data=[...value];
    return new Set(data.slice(1).map((c,i)=>data[i]+c));
  };
  const left=build(a),right=build(b);
  const both=[...left].filter(x=>right.has(x)).length;
  return left.size+right.size-both===0?0:both/(left.size+right.size-both);
}

function detail(item:Evidence) {
  return {
    document:item.document,revision:item.revision,basis:item.basis,
    id:item.statement.id,person:item.person,voice:item.statement.voice,position:item.statement.position,
    years:item.statement.years,review:item.review,resolution:item.resolution,
    span:{start:item.statement.start,end:item.statement.end},text:item.statement.evidence,
  };
}

function unmatched(a:Evidence[],b:Evidence[]) {
  const ends=new Map<string,Evidence[]>();
  for(const item of b) {
    const key=wordKey(item);
    const group=ends.get(key)??[];
    group.push(item);
    ends.set(key,group);
  }
  const comparisons=a.reduce((sum,item)=>sum+(ends.get(wordKey(item))?.length??0),0);
  boundedWork(comparisons,250000,'版次证据比较');
  const immutableSignatures=new Map([...a,...b].map(item=>[item.basis,signature(item)]));
  const offers:Paired[]=[];
  for(const before of a) {
    for(const after of ends.get(wordKey(before))??[]) {
      const score=textScore(immutableSignatures.get(before.basis)!,immutableSignatures.get(after.basis)!);
      if(score>=0.45) offers.push({before,after,score});
    }
  }
  offers.sort((x,y)=>y.score-x.score||
    Number(sameClaim(y.before,y.after))-Number(sameClaim(x.before,x.after))||
    compareText(x.before.document,y.before.document)||x.before.statement.start-y.before.statement.start||
    x.after.statement.start-y.after.statement.start||compareText(x.before.basis,y.before.basis)||
    compareText(x.after.basis,y.after.basis));
  const usedBefore=new Set<string>(),usedAfter=new Set<string>();
  const paired:Paired[]=[];
  for(const offer of offers) {
    if(usedBefore.has(offer.before.basis)||usedAfter.has(offer.after.basis)) continue;
    usedBefore.add(offer.before.basis);
    usedAfter.add(offer.after.basis);
    paired.push(offer);
  }
  return {paired,removed:a.filter(x=>!usedBefore.has(x.basis)),added:b.filter(x=>!usedAfter.has(x.basis))};
}

export function editorialDelta(a:Evidence[],b:Evidence[]) {
  const {paired,added,removed}=unmatched(a,b);
  const classified=paired.map(({before,after,score})=>{
    const changes=[];
    if(!sameClaim(before,after)) changes.push('interpretation');
    if(signature(before)!==signature(after)) changes.push('wording');
    if(before.resolution!==after.resolution||before.review!==after.review) changes.push('review');
    if(before.statement.start!==after.statement.start||before.statement.end!==after.statement.end)
      changes.push('coordinates');
    return {before:detail(before),after:detail(after),similarity:Number(score.toFixed(4)),changes};
  });
  return {
    unchanged:classified.filter(item=>!item.changes.length).length,
    changed:classified.filter(item=>item.changes.length),
    added:added.map(detail),
    removed:removed.map(detail),
  };
}
