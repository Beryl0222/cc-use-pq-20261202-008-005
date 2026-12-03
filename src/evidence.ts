import { createHash } from 'node:crypto';
import { compareText,need } from './model.js';
import type { Analysis, Document, Mention, Review, Statement } from './model.js';

export function digest(value:unknown) {
  function stable(item:unknown):string {
    if (Array.isArray(item)) return '['+item.map(stable).join(',')+']';
    if(item!==null&&typeof item==='object') {
      const pairs=Object.entries(item).filter(([,v])=>v!==undefined).sort(([a],[b])=>compareText(a,b));
      return '{'+pairs.map(([k,v])=>JSON.stringify(k)+':'+stable(v)).join(',')+'}';
    }
    return JSON.stringify(item)??'null';
  }
  return createHash('sha256').update(stable(value)).digest('hex');
}

export function statementBasis(doc:Document,result:Analysis,claim:Statement,registryDigest:string) {
  const {id,revision,lineage}=doc;
  const scope=result.scopes.find(value=>value.id===claim.scope);
  return digest({id,revision,lineage,registryDigest,claim,scope,
    raw:doc.text.slice(claim.start,claim.end)});
}

export interface Evidence {
  document:string;
  title:string;
  revision:number;
  lineage:string;
  kind:Document['kind'];
  statement:Statement;
  basis:string;
  resolution:'unreviewed'|'accepted'|'resolved'|'suppressed';
  person:string|null;
  review:string|null;
  translationOf?:string;
}

export function formEvidence(doc:Document,result:Analysis,registryDigest:string,
  reviews:Review[]=[]):Evidence[] {
  const byId=new Map<string,Review>();
  for(const item of reviews) {
    need(item.document===doc.id&&item.revision===doc.revision,'review-scope','复核引用了另一文稿或版本',409);
    need(!byId.has(item.statement),'review-conflict','同一展册不能使用互相冲突的复核',409);
    byId.set(item.statement,item);
  }
  const records=result.statements.map(statement=>{
    const basis=statementBasis(doc,result,statement,registryDigest);
    const review=byId.get(statement.id);
    if(review) {
      byId.delete(statement.id);
      checkReview(statement,basis,review);
    }
    const person=review?.action==='resolve'?review.person!:statement.subject?.person??null;
    const resolution=({accept:'accepted',resolve:'resolved',suppress:'suppressed'} as const)[review?.action??'accept'];
    return {document:doc.id,title:doc.title,revision:doc.revision,lineage:doc.lineage,kind:doc.kind,
      statement,basis,person,resolution:review?resolution:'unreviewed',review:review?.id??null} satisfies Evidence;
  });
  need(byId.size===0,'missing-statement','复核引用的原始断言不存在',409);
  return records;
}

function admissible(mention:Mention|null,person:string|undefined) {
  return Boolean(person&&mention?.status==='ambiguous'&&mention.candidates.includes(person));
}

export function checkReview(statement:Statement,expected:string,review:Review) {
  need(review.basis===expected,'stale-evidence','复核依据与当前原文、归属或词表版本不一致',409);
  if(review.action==='resolve') {
    need(admissible(statement.subject,review.person),'invalid-resolution','只能从歧义人物的有效候选中确认',409);
  }
}

function usable(item:Evidence) {
  return item.resolution!=='suppressed'&&item.person!==null&&
    (item.statement.voice==='narration'||item.statement.voice==='documented')&&
    (item.statement.position==='affirmed'||item.statement.position==='negated')&&
    item.statement.years!==null;
}

function ordered(a:Evidence,b:Evidence) {
  return compareText(a.document,b.document)||a.revision-b.revision||a.statement.start-b.statement.start||
    a.statement.trigger.start-b.statement.trigger.start;
}

export function conflicts(items:Evidence[]) {
  const groups=new Map<string,{affirm:Evidence[];deny:Evidence[]}>();
  for(const item of items) {
    if(!usable(item)) continue;
    const key=item.person+'/'+item.statement.verb;
    let group=groups.get(key);
    if(!group) {
      group={affirm:[],deny:[]};
      groups.set(key,group);
    }
    (item.statement.position==='affirmed'?group.affirm:group.deny).push(item);
  }
  const report=[];
  for(const [group,{affirm,deny}] of groups) {
    if(!affirm.length||!deny.length) continue;
    const years=new Map<string,{first:number;last:number;affirm:Set<string>;deny:Set<string>;witnesses:Set<string>}>();
    for(const yes of affirm) {
      for(const no of deny) {
        if(yes.lineage===no.lineage) continue;
        const first=Math.max(yes.statement.years!.first,no.statement.years!.first);
        const last=Math.min(yes.statement.years!.last,no.statement.years!.last);
        if(first>last) continue;
        const index=first+'-'+last;
        const row=years.get(index)??{first,last,affirm:new Set(),deny:new Set(),witnesses:new Set()};
        row.affirm.add(yes.lineage);
        row.deny.add(no.lineage);
        row.witnesses.add(yes.basis);
        row.witnesses.add(no.basis);
        years.set(index,row);
      }
    }
    for(const row of [...years.values()].sort((a,b)=>a.first-b.first||a.last-b.last)) {
      const entries=items.filter(item=>row.witnesses.has(item.basis)).sort(ordered);
      report.push({group,first:row.first,last:row.last,
        affirmingLineages:[...row.affirm].sort(compareText),denyingLineages:[...row.deny].sort(compareText),
        witnesses:entries.map(item=>({document:item.document,revision:item.revision,basis:item.basis,
          statement:item.statement.id,position:item.statement.position,evidence:item.statement.evidence}))});
    }
  }
  return report.sort((a,b)=>compareText(a.group,b.group)||a.first-b.first||a.last-b.last);
}
