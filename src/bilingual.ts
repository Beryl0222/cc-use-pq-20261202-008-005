import { choice,fields,integer,key,list,object,word } from './input.js';
import { boundedWork,includes,need,shares,splitBoundary } from './model.js';
import type { Analysis,Document,Link,LinkReview,Mention,Span,Statement } from './model.js';
import { digest } from './evidence.js';
import { Lexicon,makeShadow,normalize,original } from './shadow.js';

export type MarkerKind='negation'|'hypothesis'|'question'|'hearsay';
export const markerKinds:MarkerKind[]=['negation','hypothesis','question','hearsay'];

export interface MarkerHit { kind:MarkerKind; start:number; end:number; text:string }
export interface Ranged { start:number; end:number; text:string }

export interface SpeakerView {
  person:string|null;
  candidates:string[];
  status:string;
  surface:string;
  how:string;
}

export type FindingStatus='kept'|'moved'|'lost'|'added'|'supplement'|
  'flattened'|'added-layer'|'paired'|'unverified'|'no-source-mention';

export interface Finding {
  group:string|null;
  kind:MarkerKind|'layer'|'appellation';
  status:FindingStatus;
  source:Ranged[];
  target:Ranged[];
  toGroup?:string;
  speakers?:SpeakerView[];
  mention?:SpeakerView;
}

export interface GroupReport {
  id:string;
  basis:string;
  source:Ranged[];
  target:Ranged[];
  sourceMarkers:MarkerHit[];
  targetMarkers:MarkerHit[];
}

export interface LinkReport {
  link:string;
  revision:number;
  source:{document:string;revision:number;lineage:string};
  target:{document:string;revision:number;lineage:string};
  groups:GroupReport[];
  findings:Finding[];
  supplements:Ranged[];
  unmatched:{source:Ranged[];target:Ranged[]};
}

function span(raw:unknown,path:string):Span {
  const data=object(raw,path);
  fields(data,['start','end'],path);
  const start=integer(data.start,path+'.start',0,100000);
  return {start,end:integer(data.end,path+'.end',start+1,100000)};
}

function spans(raw:unknown,path:string):Span[] {
  const items=list(raw,path,1,8,(x,f)=>span(x,f));
  items.sort((a,b)=>a.start-b.start||a.end-b.end);
  for(let i=1;i<items.length;i++)
    need(items[i].start>=items[i-1].end,'invalid-alignment',path+' 的坐标段相互重叠');
  return items;
}

function endpoint(raw:unknown,path:string) {
  const data=object(raw,path);
  fields(data,['document','revision'],path);
  return {document:key(data.document,path+'.document'),
    revision:integer(data.revision,path+'.revision',1,10000)};
}

export function parseLink(raw:unknown):Link {
  const data=object(raw,'link');
  fields(data,['id','revision','parent','source','target','alignments','appellations','supplements'],'link');
  const revision=integer(data.revision,'link.revision',1,10000);
  const expected=revision===1?null:revision-1;
  need(data.parent===expected,'invalid-parent','前版编号必须紧邻本版');
  const source=endpoint(data.source,'link.source');
  const target=endpoint(data.target,'link.target');
  need(source.document!==target.document,'invalid-link','对应关系的原文与译稿须为不同文稿');
  const seen=new Set<string>();
  const alignments=list(data.alignments,'link.alignments',1,200,(item,path)=>{
    const group=object(item,path);
    fields(group,['id','source','target'],path);
    const id=key(group.id,path+'.id');
    need(!seen.has(id),'duplicate-key','link.alignments 含重复句组 '+id);
    seen.add(id);
    return {id,source:spans(group.source,path+'.source'),target:spans(group.target,path+'.target')};
  });
  alignments.sort((a,b)=>a.source[0].start-b.source[0].start||
    a.target[0].start-b.target[0].start||a.id.localeCompare(b.id,'en'));
  const appellations=list(data.appellations??[],'link.appellations',0,100,(item,path)=>{
    const pair=object(item,path);
    fields(pair,['source','target'],path);
    return {source:span(pair.source,path+'.source'),target:span(pair.target,path+'.target')};
  });
  appellations.sort((a,b)=>a.source.start-b.source.start||a.target.start-b.target.start);
  const supplements=list(data.supplements??[],'link.supplements',0,100,(x,f)=>span(x,f));
  supplements.sort((a,b)=>a.start-b.start||a.end-b.end);
  return {id:key(data.id,'link.id'),revision,parent:expected,source,target,alignments,appellations,supplements};
}

export function parseLinkReview(raw:unknown):LinkReview {
  const row=object(raw,'translation review');
  fields(row,['id','link','group','basis','action','note'],'translation review');
  const basis=word(row.basis,'basis',64);
  need(/^[a-f0-9]{64}$/.test(basis),'invalid-digest','译审依据指纹格式错误');
  return {id:key(row.id,'id'),link:key(row.link,'link'),group:key(row.group,'group'),basis,
    action:choice(row.action,['accept','flag'],'action'),note:word(row.note,'note',1000)};
}

export function validateLinkCoordinates(link:Link,sourceText:string,targetText:string) {
  const check=(s:Span,text:string,path:string)=>{
    need(s.end<=text.length&&splitBoundary(text,s.start)&&splitBoundary(text,s.end),
      'invalid-offset',path+' 切断完整字符或超出原文');
  };
  const covered={source:[] as Span[],target:[] as Span[]};
  for(const group of link.alignments) {
    for(const s of group.source) { check(s,sourceText,'alignments.source'); covered.source.push(s); }
    for(const t of group.target) { check(t,targetText,'alignments.target'); covered.target.push(t); }
  }
  for(const side of ['source','target'] as const) {
    const flat=covered[side].sort((a,b)=>a.start-b.start||a.end-b.end);
    for(let i=1;i<flat.length;i++)
      need(flat[i].start>=flat[i-1].end,'invalid-alignment','句组对齐在同一侧相互重叠');
  }
  for(const pair of link.appellations) {
    check(pair.source,sourceText,'appellations.source');
    check(pair.target,targetText,'appellations.target');
  }
  for(let i=0;i<link.supplements.length;i++) {
    const item=link.supplements[i];
    check(item,targetText,'supplements');
    if(i) need(item.start>=link.supplements[i-1].end,'invalid-alignment','译者补充相互重叠');
    need(!covered.target.some(t=>shares(t,item)),'supplement-overlap','译者补充不能与已对齐译段重叠');
  }
}

const englishMarkers:Record<Exclude<MarkerKind,'question'>,string[]>={
  negation:['not','never','nothing','none','nobody','nowhere','neither','nor','cannot',"can't",
    'could not',"couldn't",'did not',"didn't",'does not',"doesn't",'do not',"don't",'is not',"isn't",
    'are not',"aren't",'was not',"wasn't",'were not',"weren't",'will not',"won't",'would not',
    "wouldn't",'hardly','scarcely','without','deny','denies','denied','failed to','fails to','fail to','no'],
  hypothesis:['as if','if','would','could','might','may','perhaps','maybe','possibly','suppose',
    'supposing','hypothetically'],
  hearsay:['it is said','it was said','is said','was said','said to','according to','report has it',
    'reportedly','allegedly','alleged','rumored','rumoured','rumor','rumour','hearsay','reputedly'],
};

const attributionForms=['according to','said to','said','says','say','wrote','written','claimed',
  'claims','recalled','recalls','stated','states','remarked','told','replied','answered','noted',
  'reported','reports','added','adds'];

const chineseMarkers:Record<Exclude<MarkerKind,'question'>,string[]>={
  negation:['并未','并非','未曾','从未','不曾','没有','无意','未','不'],
  hypothesis:['假如','倘若','如果','设想','拟议','可能','若'],
  hearsay:['据说','传闻','传言','听说','据称','风闻'],
};

function lexicon(forms:string[]) {
  const lex=new Lexicon<null>();
  for(const form of forms) lex.add(form,null);
  return lex;
}

const englishLex={
  negation:lexicon(englishMarkers.negation),
  hypothesis:lexicon(englishMarkers.hypothesis),
  hearsay:lexicon(englishMarkers.hearsay),
};
const chineseLex={
  negation:lexicon(chineseMarkers.negation),
  hypothesis:lexicon(chineseMarkers.hypothesis),
  hearsay:lexicon(chineseMarkers.hearsay),
};
const attributionLex=lexicon(attributionForms);
const quoteMarks=/["“”‘’「」『』«»]/g;

function apostrophes(text:string) {
  return text.replace(/[‘’]/g,"'");
}

function orderMarkers(a:MarkerHit,b:MarkerHit) {
  return a.start-b.start||a.end-b.end||a.kind.localeCompare(b.kind,'en');
}

function scan(text:string,span:Span,lex:Lexicon<null>,kind:MarkerKind,hits:MarkerHit[]) {
  const shadow=makeShadow(apostrophes(text.slice(span.start,span.end)),span.start);
  for(const match of lex.matches(shadow)) {
    const at=match.span;
    if(!hits.some(h=>h.kind===kind&&h.start===at.start&&h.end===at.end))
      hits.push({kind,start:at.start,end:at.end,text:text.slice(at.start,at.end)});
  }
}

function targetMarkers(text:string,spans:Span[]):MarkerHit[] {
  const hits:MarkerHit[]=[];
  for(const span of spans) {
    scan(text,span,englishLex.negation,'negation',hits);
    scan(text,span,englishLex.hypothesis,'hypothesis',hits);
    scan(text,span,englishLex.hearsay,'hearsay',hits);
    const raw=text.slice(span.start,span.end);
    for(const q of raw.matchAll(/[?？]/g)) {
      const at={start:span.start+q.index,end:span.start+q.index+q[0].length};
      if(!hits.some(h=>h.kind==='question'&&h.start===at.start))
        hits.push({kind:'question',start:at.start,end:at.end,text:q[0]});
    }
  }
  return hits.sort(orderMarkers);
}

function locateKind(text:string,statement:Statement,kind:MarkerKind):Span {
  if(kind==='question') {
    const at=text.slice(statement.start,statement.end).search(/[？?]/);
    return at>=0?{start:statement.start+at,end:statement.start+at+1}:statement.trigger;
  }
  const lex=kind==='negation'?chineseLex.negation:kind==='hypothesis'?chineseLex.hypothesis:chineseLex.hearsay;
  const shadow=makeShadow(text.slice(statement.start,statement.end),statement.start);
  const found=lex.matches(shadow)[0];
  if(found) return found.span;
  return kind==='hearsay'?{start:statement.start,end:statement.end}:statement.trigger;
}

function sourceMarkers(doc:Document,analysis:Analysis,spans:Span[]):MarkerHit[] {
  const hits:MarkerHit[]=[];
  for(const span of spans) {
    for(const statement of analysis.statements) {
      if(!shares(statement,span)) continue;
      const kinds:MarkerKind[]=[];
      if(statement.position==='negated') kinds.push('negation');
      if(statement.position==='hypothetical') kinds.push('hypothesis');
      if(statement.position==='question') kinds.push('question');
      if(statement.voice==='tradition') kinds.push('hearsay');
      for(const kind of kinds) {
        const at=locateKind(doc.text,statement,kind);
        if(!hits.some(h=>h.kind===kind&&h.start===at.start&&h.end===at.end))
          hits.push({kind,start:at.start,end:at.end,text:doc.text.slice(at.start,at.end)});
      }
    }
    scan(doc.text,span,chineseLex.hearsay,'hearsay',hits);
    const raw=doc.text.slice(span.start,span.end);
    for(const q of raw.matchAll(/[？?]/g)) {
      const at={start:span.start+q.index,end:span.start+q.index+q[0].length};
      if(!hits.some(h=>h.kind==='question'&&h.start===at.start))
        hits.push({kind:'question',start:at.start,end:at.end,text:q[0]});
    }
  }
  return hits.sort(orderMarkers);
}

function mentionView(mention:Mention):SpeakerView {
  return {person:mention.person,candidates:mention.candidates,
    status:mention.status,surface:mention.surface,how:mention.how};
}

interface SourceLayer {
  layered:boolean;
  spans:Span[];
  speakers:SpeakerView[];
}

function sourceLayer(doc:Document,analysis:Analysis,spans:Span[],markers:MarkerHit[]):SourceLayer {
  const scopes=new Map(analysis.scopes.map(scope=>[scope.id,scope]));
  const intersecting=analysis.statements.filter(statement=>spans.some(span=>shares(statement,span)));
  const layered:Span[]=[];
  for(const statement of intersecting) {
    const scope=scopes.get(statement.scope);
    if(!scope||scope.depth===0&&scope.voice!=='tradition') continue;
    layered.push({start:statement.start,end:statement.end});
  }
  if(!layered.length) {
    for(const marker of markers) {
      if(marker.kind!=='hearsay') continue;
      layered.push({start:marker.start,end:marker.end});
    }
  }
  const speakers:SpeakerView[]=[];
  const seen=new Set<string>();
  if(layered.length) {
    for(const statement of intersecting) {
      const who=scopes.get(statement.scope)?.speaker;
      if(!who) continue;
      const view=mentionView(who);
      const slot=view.person+'/'+view.status+'/'+view.surface;
      if(!seen.has(slot)) { seen.add(slot); speakers.push(view); }
    }
  }
  return {layered:layered.length>0,spans:layered,speakers};
}

function targetLayerHits(text:string,spans:Span[],markers:MarkerHit[]):Ranged[] {
  const hits:Ranged[]=[];
  const push=(at:Span)=>{
    if(!hits.some(h=>h.start===at.start&&h.end===at.end))
      hits.push({start:at.start,end:at.end,text:text.slice(at.start,at.end)});
  };
  for(const marker of markers) if(marker.kind==='hearsay') push(marker);
  for(const span of spans) {
    const shadow=makeShadow(apostrophes(text.slice(span.start,span.end)),span.start);
    for(const match of attributionLex.matches(shadow)) push(match.span);
    const raw=text.slice(span.start,span.end);
    for(const q of raw.matchAll(quoteMarks))
      push({start:span.start+q.index,end:span.start+q.index+q[0].length});
  }
  return hits.sort((a,b)=>a.start-b.start||a.end-b.end);
}

function ranged(text:string,spans:Span[]):Ranged[] {
  return spans.map(s=>({start:s.start,end:s.end,text:text.slice(s.start,s.end)}));
}

function rangedHits(hits:MarkerHit[]):Ranged[] {
  return hits.map(h=>({start:h.start,end:h.end,text:h.text}));
}

function distance(a:Span[],b:Span[]) {
  let best=Infinity;
  for(const x of a) for(const y of b) {
    const gap=x.end<=y.start?y.start-x.end:y.end<=x.start?x.start-y.end:0;
    if(gap<best) best=gap;
  }
  return best;
}

function nearest<T extends {id:string;target:Span[]}>(from:Span[],candidates:T[]):T {
  let best=candidates[0],gap=distance(from,candidates[0].target);
  for(const candidate of candidates.slice(1)) {
    const current=distance(from,candidate.target);
    if(current<gap) { gap=current; best=candidate; }
  }
  return best;
}

function pushGap(text:string,start:number,end:number,out:Ranged[]) {
  const slice=text.slice(start,end);
  if(/[\p{L}\p{N}]/u.test(slice)) out.push({start,end,text:slice});
}

function gaps(text:string,covered:Span[]):Ranged[] {
  const sorted=[...covered].sort((a,b)=>a.start-b.start||a.end-b.end);
  const out:Ranged[]=[];
  let at=0;
  for(const span of sorted) {
    if(span.start>at) pushGap(text,at,span.start,out);
    at=Math.max(at,span.end);
  }
  pushGap(text,at,text.length,out);
  return out;
}

export function checkCorrespondence(link:Link,sourceDoc:Document,analysis:Analysis,targetDoc:Document) {
  const groups=link.alignments.map(group=>({
    id:group.id,source:group.source,target:group.target,
    sourceMarkers:sourceMarkers(sourceDoc,analysis,group.source),
    targetMarkers:targetMarkers(targetDoc.text,group.target),
  }));
  boundedWork(groups.length*groups.length,40000,'双语对应检查');
  const layers=groups.map(group=>({
    source:sourceLayer(sourceDoc,analysis,group.source,group.sourceMarkers),
    targetHits:targetLayerHits(targetDoc.text,group.target,group.targetMarkers),
  }));
  const findings:Finding[]=[];
  groups.forEach((group,index)=>{
    for(const kind of markerKinds) {
      const s=group.sourceMarkers.filter(m=>m.kind===kind);
      const t=group.targetMarkers.filter(m=>m.kind===kind);
      if(s.length&&t.length) {
        findings.push({group:group.id,kind,status:'kept',source:rangedHits(s),target:rangedHits(t)});
      } else if(s.length) {
        const elsewhere=groups.filter((other,i)=>i!==index&&other.targetMarkers.some(m=>m.kind===kind));
        if(elsewhere.length) {
          const to=nearest(group.target,elsewhere);
          findings.push({group:group.id,kind,status:'moved',toGroup:to.id,
            source:rangedHits(s),target:rangedHits(to.targetMarkers.filter(m=>m.kind===kind))});
        } else findings.push({group:group.id,kind,status:'lost',source:rangedHits(s),target:[]});
      } else if(t.length) {
        const from=groups.some((other,i)=>i!==index&&other.sourceMarkers.some(m=>m.kind===kind));
        if(!from) findings.push({group:group.id,kind,status:'added',source:[],target:rangedHits(t)});
      }
    }
  });
  groups.forEach((group,index)=>{
    const source=layers[index].source,target=layers[index].targetHits;
    if(source.layered&&!target.length) {
      const elsewhere=groups.filter((other,i)=>i!==index&&layers[i].targetHits.length);
      if(elsewhere.length) {
        const to=nearest(group.target,elsewhere);
        findings.push({group:group.id,kind:'layer',status:'moved',toGroup:to.id,
          source:ranged(sourceDoc.text,source.spans),target:layers[groups.indexOf(to)].targetHits,
          speakers:source.speakers});
      } else findings.push({group:group.id,kind:'layer',status:'flattened',
        source:ranged(sourceDoc.text,source.spans),target:[],speakers:source.speakers});
    } else if(!source.layered&&target.length) {
      const from=groups.some((other,i)=>i!==index&&layers[i].source.layered);
      if(!from) findings.push({group:group.id,kind:'layer',status:'added-layer',source:[],target});
    }
  });
  for(const pair of link.appellations) {
    const overlapping=analysis.mentions.filter(mention=>shares(mention,pair.source));
    const both={source:ranged(sourceDoc.text,[pair.source]),target:ranged(targetDoc.text,[pair.target])};
    if(!overlapping.length) {
      findings.push({group:null,kind:'appellation',status:'no-source-mention',...both});
      continue;
    }
    const best=overlapping.reduce((a,b)=>{
      const cover=(m:Mention)=>Math.min(m.end,pair.source.end)-Math.max(m.start,pair.source.start);
      return cover(a)>=cover(b)?a:b;
    });
    findings.push({group:null,kind:'appellation',
      status:best.status==='resolved'?'paired':'unverified',...both,mention:mentionView(best)});
  }
  const supplements=ranged(targetDoc.text,link.supplements);
  for(const supplement of link.supplements) {
    const markers=targetMarkers(targetDoc.text,[supplement]);
    for(const kind of markerKinds) {
      const inside=markers.filter(m=>m.kind===kind);
      if(inside.length) findings.push({group:null,kind,status:'supplement',source:[],target:rangedHits(inside)});
    }
  }
  const unmatched={
    source:gaps(sourceDoc.text,link.alignments.flatMap(group=>group.source)),
    target:gaps(targetDoc.text,[...link.alignments.flatMap(group=>group.target),...link.supplements]),
  };
  const groupReports=groups.map(group=>{
    const related=findings.filter(f=>f.group===group.id)
      .map(f=>({kind:f.kind,status:f.status,toGroup:f.toGroup}));
    const basis=digest({link:link.id,group:group.id,
      sourceTexts:group.source.map(s=>sourceDoc.text.slice(s.start,s.end)),
      targetTexts:group.target.map(s=>targetDoc.text.slice(s.start,s.end)),
      sourceMarkers:group.sourceMarkers.map(m=>({kind:m.kind,text:m.text})),
      targetMarkers:group.targetMarkers.map(m=>({kind:m.kind,text:m.text})),
      findings:related});
    return {id:group.id,basis,
      source:ranged(sourceDoc.text,group.source),target:ranged(targetDoc.text,group.target),
      sourceMarkers:group.sourceMarkers,targetMarkers:group.targetMarkers};
  });
  const report:LinkReport={
    link:link.id,revision:link.revision,
    source:{document:sourceDoc.id,revision:sourceDoc.revision,lineage:sourceDoc.lineage},
    target:{document:targetDoc.id,revision:targetDoc.revision,lineage:targetDoc.lineage},
    groups:groupReports,findings,supplements,unmatched,
  };
  return {...report,digest:digest(report)};
}

export function locatePhrase(text:string,phrase:string):Span[] {
  const shadow=makeShadow(text,0);
  const normalized=normalize(phrase);
  const edges=new Set(shadow.first);
  const spans:Span[]=[];
  for(let at=shadow.value.indexOf(normalized);at>=0;at=shadow.value.indexOf(normalized,at+normalized.length)) {
    const end=at+normalized.length;
    if(edges.has(at)&&edges.has(end)) spans.push(original(shadow,at,end));
  }
  return spans;
}

export function searchCorrespondence(link:Link,sourceDoc:Document,targetDoc:Document,raw:unknown) {
  const data=object(raw,'link search');
  fields(data,['phrase','limit'],'link search');
  const phrase=word(data.phrase,'phrase',200);
  need(normalize(phrase).length>0,'empty-search','检索词句不能为空');
  const limit=data.limit===undefined?50:integer(data.limit,'limit',1,200);
  const side=(doc:Document,part:'source'|'target')=>{
    const all=locatePhrase(doc.text,phrase);
    return {total:all.length,hits:all.slice(0,limit).map(at=>({
      start:at.start,end:at.end,text:doc.text.slice(at.start,at.end),
      groups:link.alignments.filter(group=>group[part].some(span=>includes(at,span))).map(group=>group.id),
    }))};
  };
  return {link:link.id,revision:link.revision,phrase,
    source:side(sourceDoc,'source'),target:side(targetDoc,'target')};
}
