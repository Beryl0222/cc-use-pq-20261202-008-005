import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import type { Repository } from '../src/repository.js';
import { material } from './support.js';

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
  console.log('原文归属、转载归组、独立反证和离线证据包已通过服务验收。');
} finally {
  stdout.close();
  child.kill('SIGTERM');
  await closed;
  clearTimeout(timer);
}
