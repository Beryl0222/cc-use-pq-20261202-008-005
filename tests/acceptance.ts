import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import type { Repository } from '../src/repository.js';
import { era,material,source } from './support.js';

const child=spawn(process.execPath,['dist/src/server.js'],{env:{...process.env,PORT:'0',EXHIBIT_DB:':memory:'},
  stdio:['ignore','pipe','inherit']});
const closed=once(child,'close');
const stdout=createInterface({input:child.stdout!});
const timer=setTimeout(()=>child.kill('SIGKILL'),15000);
try {
  const first=await Promise.race([once(stdout,'line').then(([value])=>String(value)),
    closed.then(()=>{ throw new Error('工作台在接受请求前退出'); })]);
  const base=first.match(/http:\/\/127\.0\.0\.1:\d+$/)?.[0];
  assert.ok(base,first);
  async function post<T>(path:string,value:unknown,code=200):Promise<T> {
    const response:Response=await fetch(base+path,{method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify(value)});
    const data=await response.json() as T;
    assert.equal(response.status,code,JSON.stringify(data));
    return data;
  }
  const {a,denial,mirror}=material();
  const bundle={id:'Desk',documents:[a,denial,mirror],
    edition:{id:'East',documents:[a,denial,mirror].map(({id,revision})=>({id,revision}))}};
  const registered=await post<ReturnType<Repository['import']>>('/bundles',bundle,201);
  assert.equal(registered.created,true);
  const same=await post<{created:boolean}>('/bundles',bundle);
  assert.equal(same.created,false);
  const title=await post<ReturnType<Repository['query']>>('/editions/East/search',{
    verb:'restore',person:'AncientXu',quotedPhrase:'徐馆员修复',
  });
  assert.equal(title.total,2);
  assert.equal(title.lineageCount,1);
  const found=await fetch(base+'/editions/East/conflicts');
  assert.equal(found.status,200);
  const conflicts=await found.json() as ReturnType<Repository['contradictions']>;
  assert.equal(conflicts.items.length,1);
  assert.deepEqual(conflicts.items[0].denyingLineages,['Independent']);
  const bundles=await post<ReturnType<Repository['packets']>>('/editions/East/packets',{
    bases:[title.matches[0].row.basis],
  });
  const outcome=await post<{valid:boolean}>('/verify',bundles.packets[0]);
  assert.equal(outcome.valid,true);
  const replay=await fetch(base+'/editions/East/replay');
  assert.equal(replay.status,200);
  assert.equal((await replay.json() as {evidenceDigest:string}).evidenceDigest,registered.evidenceDigest);
  const zh=source('ZhDraft','据说徐澄并未修复木函。',{world:'narration',anchor:era});
  const en=source('EnRendering','It is said that Xu did not repair the wooden case.',{anchor:era});
  assert.equal((await post<{created:boolean}>('/documents',zh,201)).created,true);
  assert.equal((await post<{created:boolean}>('/documents',en,201)).created,true);
  const link={id:'Pair',revision:1,parent:null,
    source:{document:'ZhDraft',revision:1},target:{document:'EnRendering',revision:1},
    alignments:[{id:'whole',source:[{start:0,end:zh.text.length}],target:[{start:0,end:en.text.length}]}],
    appellations:[],supplements:[]};
  assert.equal((await post<{created:boolean}>('/links',link,201)).created,true);
  const correspondence=await fetch(base+'/links/Pair/1');
  assert.equal(correspondence.status,200);
  const checked=await correspondence.json() as ReturnType<Repository['link']>;
  const kept=checked.report.findings.filter(row=>row.status==='kept').map(row=>row.kind).sort();
  assert.deepEqual(kept,['hearsay','negation']);
  const basis=checked.report.groups[0].basis;
  const review={id:'PairReview',link:'Pair',group:'whole',basis,action:'accept',note:'传闻与否定均在本句'};
  assert.equal((await post<{created:boolean}>('/translation-reviews',review,201)).created,true);
  const bilingualEdition={id:'EastBilingual',
    documents:[{id:'ZhDraft',revision:1},{id:'EnRendering',revision:1}],
    links:[{id:'Pair',revision:1}],translationReviews:['PairReview']};
  assert.equal((await post<{created:boolean}>('/editions',bilingualEdition,201)).created,true);
  const sealed=await fetch(base+'/editions/EastBilingual/bilingual');
  assert.equal(sealed.status,200);
  const bilingual=await sealed.json() as ReturnType<Repository['bilingual']>;
  assert.equal(bilingual.links[0].reviews[0].id,'PairReview');
  assert.equal(bilingual.links[0].report.source.document,'ZhDraft');
  assert.equal(bilingual.links[0].report.target.document,'EnRendering');
  const phrase=await post<ReturnType<Repository['linkSearch']>>('/links/Pair/1/search',{phrase:'did not'});
  assert.equal(phrase.target.total,1);
  assert.deepEqual(phrase.target.hits[0].groups,['whole']);
  const grouped=await post<ReturnType<Repository['query']>>('/editions/EastBilingual/search',{});
  assert.equal(grouped.lineageCount,1);
  console.log('原文归属、转载归组、独立反证和离线证据包已通过服务验收。');
  console.log('双语对应、语义检查、译审封存与译稿归组已通过服务验收。');
} finally {
  stdout.close();
  child.kill('SIGTERM');
  await closed;
  clearTimeout(timer);
}
