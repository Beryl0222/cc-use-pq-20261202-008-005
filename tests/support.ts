import assert from 'node:assert/strict';
import { sampleRegistry } from '../src/default-registry.js';
import { document,registry } from '../src/input.js';
import type { Cue,Passage } from '../src/model.js';
import { Repository } from '../src/repository.js';

export const catalog=()=>registry(structuredClone(sampleRegistry));

export function source(id:string,text:string, options:{
  kind?:'exhibit'|'letter'|'script'|'archive'; lineage?:string;revision?:number;
  world?:Passage['world'];anchor?:Passage['anchor'];narrator?:string;cues?:Cue[];passages?:Passage[];
}={}) {
  const revision=options.revision??1;
  return {
    id, title:id+' 讲解手稿',text, revision, parent:revision===1?null:revision-1,
    lineage:options.lineage??id,kind:options.kind??'exhibit',
    passages:options.passages??[{id:'Passage',start:0,end:text.length,
      world:options.world??'narration',anchor:options.anchor,narrator:options.narrator}],
    cues:options.cues??[],
  };
}

export function segment(raw:string,inside:string,start=0) {
  const from=raw.indexOf(inside,start);
  assert.ok(from>=0,inside);
  return {start:from,end:from+inside.length};
}

export function open() {
  return new Repository(':memory:',catalog());
}

export function validated(...args:Parameters<typeof source>) {
  const ref=catalog();
  return document(source(...args),ref);
}

export function failure(fn:()=>unknown,code:string) {
  assert.throws(fn,(e:unknown)=>typeof e==='object'&&e!==null&&'code' in e&&e.code===code);
}

export const era={first:1474,last:1474};
export const present={first:2026,last:2026};

export function material() {
  const raw='📝一四七四年徐馆员修复木函。馆记载：“吾未登记卷册。次年吾收藏其拓片。”来信：“想象我修复旧函，‘沈校书登记新册。’”';
  const outer='吾未登记卷册。次年吾收藏其拓片。';
  const visitor='想象我修复旧函，‘沈校书登记新册。’';
  const nested='沈校书登记新册。';
  const a=source('Archive',raw,{anchor:era,cues:[
    {...segment(raw,outer),speaker:'AncientXu',world:'documented',anchor:era},
    {...segment(raw,visitor),speaker:'Lin',world:'visitor',anchor:present},
    {...segment(raw,nested),speaker:'Fei',world:'documented',anchor:era},
  ]});
  const denial=source('Independent','1474年徐澄并未修复木函。',{kind:'archive',anchor:era});
  const mirror=source('Copy','１４７４年徐馆员修复木函。',{lineage:'Archive',anchor:era});
  return {raw,a,denial,mirror};
}

export function imported(repo:Repository,name='Exhibit') {
  const {a,denial,mirror}=material();
  for(const raw of [a,denial,mirror]) repo.putDocument(raw);
  return repo.putEdition({id:name,documents:[a,denial,mirror].map(({id,revision})=>({id,revision}))});
}
