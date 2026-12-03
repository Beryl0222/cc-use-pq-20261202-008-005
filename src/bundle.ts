import { fields,key,list,object } from './input.js';
import { compareText,need } from './model.js';
import type { Edition } from './model.js';
import { digest } from './evidence.js';
import type { Evidence } from './evidence.js';

export interface DocumentReceipt {
  id:string;
  revision:number;
  fingerprint:string;
  analysisDigest:string;
}

export interface BundleDraft {
  id:string;
  documents:unknown[];
  links:unknown[];
  reviews:unknown[];
  translationReviews:unknown[];
  edition:unknown;
}

export function bundle(raw:unknown):BundleDraft {
  const data=object(raw,'bundle');
  fields(data,['id','documents','reviews','links','translationReviews','edition'],'bundle');
  return {
    id:key(data.id,'bundle.id'),
    documents:list(data.documents,'bundle.documents',1,50,(x,f)=>object(x,f)),
    links:list(data.links??[],'bundle.links',0,50,(x,f)=>object(x,f)),
    reviews:list(data.reviews??[],'bundle.reviews',0,1000,(x,f)=>object(x,f)),
    translationReviews:list(data.translationReviews??[],'bundle.translationReviews',0,1000,(x,f)=>object(x,f)),
    edition:object(data.edition,'bundle.edition'),
  };
}

export function materialOrder(rows:unknown[]) {
  const inputs=rows.map(row=>{
    const doc=object(row,'document');
    const id=key(doc.id,'document.id');
    need(typeof doc.revision==='number'&&Number.isInteger(doc.revision)&&doc.revision>0,
      'invalid-revision','批量文稿有无效版本');
    return {id,revision:doc.revision,raw:row};
  });
  inputs.sort((a,b)=>compareText(a.id,b.id)||a.revision-b.revision);
  for(let i=1;i<inputs.length;i++) {
    need(inputs[i-1].id!==inputs[i].id||inputs[i-1].revision!==inputs[i].revision,
      'duplicate-version','同一次导入不能重复交付同一文稿版本');
  }
  return inputs.map(item=>item.raw);
}

export function account(manifest:Edition,statements:Evidence[],included:DocumentReceipt[]) {
  const chosen=new Set(manifest.documents.map(item=>item.id+'/'+item.revision));
  const active=new Map<string,{missingSpeaker:number;missingYear:number;suppressed:number;all:number}>();
  for(const e of statements) {
    const name=e.document+'/'+e.revision;
    const info=active.get(name)??{missingSpeaker:0,missingYear:0,suppressed:0,all:0};
    info.all++;
    if(e.person===null) info.missingSpeaker++;
    if(!e.statement.years) info.missingYear++;
    if(e.resolution==='suppressed') info.suppressed++;
    active.set(name,info);
  }
  const rows=included.map(item=>{
    const ref=item.id+'/'+item.revision;
    return {...item,selected:chosen.has(ref),
      counts:active.get(ref)??{missingSpeaker:0,missingYear:0,suppressed:0,all:0}};
  });
  return {documents:rows,selected:manifest.documents.length,evidence:statements.length,digest:digest(rows)};
}
