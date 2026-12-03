import { createServer } from 'node:http';
import type { IncomingMessage,ServerResponse } from 'node:http';
import { integer,key,object,fields } from './input.js';
import { need,TextError } from './model.js';
import { verifyPacket } from './packets.js';
import type { Repository } from './repository.js';

export function parseJson(content:string) {
  try { return JSON.parse(content) as unknown; }
  catch { throw new TextError('invalid-json','不能读取 JSON 正文'); }
}

function send(res:ServerResponse,status:number,data:unknown) {
  const payload=JSON.stringify(data);
  res.writeHead(status,{'content-type':'application/json; charset=utf-8',
    'content-length':Buffer.byteLength(payload),'cache-control':'no-store','x-content-type-options':'nosniff'});
  res.end(payload);
}

async function read(req:IncomingMessage) {
  const max=1_500_000;
  const type=req.headers['content-type']?.split(';')[0].trim().toLowerCase();
  need(type==='application/json','invalid-media','请求应使用 application/json',415);
  need(Number(req.headers['content-length']??0)<=max,'too-large','请求正文超过上限',413);
  const chunks:Buffer[]=[];
  let size=0;
  for await(const item of req.iterator({destroyOnReturn:false}) as AsyncIterable<Buffer>) {
    size+=item.length;
    need(size<=max,'too-large','请求正文超过上限',413);
    chunks.push(item);
  }
  let source:string;
  try { source=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,size)); }
  catch { throw new TextError('invalid-encoding','请求正文须为 UTF-8'); }
  return parseJson(source);
}

function path(req:IncomingMessage) {
  const raw=req.url;
  need(typeof raw==='string'&&raw.startsWith('/')&&!raw.startsWith('//'),'invalid-path','路径格式错误');
  const url=new URL(raw,'http://localhost');
  try {
    return {segments:url.pathname.slice(1).split('/').map(value=>decodeURIComponent(value)),query:url.searchParams};
  } catch {
    throw new TextError('invalid-path','路径编码错误');
  }
}

function method(req:IncomingMessage,res:ServerResponse,verb:string) {
  if(req.method===verb) return;
  res.setHeader('allow',verb);
  throw new TextError('wrong-method','接口不接受此方法',405);
}

function parameters(input:URLSearchParams,permitted:string[]) {
  const seen=new Set<string>();
  for(const name of input.keys()) {
    need(permitted.includes(name)&&!seen.has(name),'invalid-query','查询含未知或重复字段 '+name);
    seen.add(name);
  }
}

function digits(value:string|null,label:string,low:number,high:number,fallback?:number) {
  if(value===null&&fallback!==undefined) return fallback;
  need(typeof value==='string'&&/^\d{1,8}$/.test(value),'invalid-query',label+' 应为整数');
  return integer(Number(value),label,low,high);
}

function named(name:string,part:string) {
  return key(name,part);
}

async function handle(repository:Repository,req:IncomingMessage,res:ServerResponse) {
  const {segments,query}=path(req);
  const [resource,id,action]=segments;
  if(segments.length===1) {
    parameters(query,[]);
    if(resource===''||resource==='health') {
      method(req,res,'GET');
      send(res,200,{status:'ready',engine:'exhibit-voice-index',registry:repository.registry.id});
      return;
    }
    if(resource==='registry') {
      method(req,res,'GET');
      send(res,200,{registry:repository.registry,digest:repository.registryDigest});
      return;
    }
    if(resource==='verify') {
      method(req,res,'POST');
      send(res,200,verifyPacket(await read(req)));
      return;
    }
    if(resource==='bundles') {
      method(req,res,'POST');
      const item=repository.import(await read(req));
      send(res,item.created?201:200,item);
      return;
    }
    if(resource==='documents') {
      method(req,res,'POST');
      const result=repository.putDocument(await read(req));
      send(res,result.created?201:200,result);
      return;
    }
    if(resource==='links') {
      method(req,res,'POST');
      const result=repository.putLink(await read(req));
      send(res,result.created?201:200,result);
      return;
    }
    if(resource==='translation-reviews') {
      method(req,res,'POST');
      const result=repository.putLinkReview(await read(req));
      send(res,result.created?201:200,result);
      return;
    }
    if(resource==='reviews') {
      method(req,res,'POST');
      const result=repository.putReview(await read(req));
      send(res,result.created?201:200,result);
      return;
    }
    if(resource==='editions') {
      method(req,res,'POST');
      const result=repository.putEdition(await read(req));
      send(res,result.created?201:200,result);
      return;
    }
  }
  if(resource==='documents'&&segments.length===2&&id) {
    method(req,res,'GET');
    parameters(query,['after','limit']);
    send(res,200,repository.history(id,digits(query.get('after'),'after',0,10000,0),
      digits(query.get('limit'),'limit',1,100,20)));
    return;
  }
  if(resource==='documents'&&segments.length===3&&!!id) {
    method(req,res,'GET');
    parameters(query,[]);
    send(res,200,repository.document(named(id,'document'),digits(action,'revision',1,10000)));
    return;
  }
  if(resource==='documents'&&segments.length===4&&id) {
    parameters(query,[]);
    const name=named(id,'document');
    const revision=digits(action,'revision',1,10000);
    if(segments[3]==='window') {
      method(req,res,'POST');
      send(res,200,repository.window(name,revision,await read(req)));
      return;
    }
    if(segments[3]==='audit') {
      method(req,res,'GET');
      send(res,200,repository.audit(name,revision));
      return;
    }
  }
  if(resource==='links'&&segments.length===2&&id) {
    method(req,res,'GET');
    parameters(query,['after','limit']);
    send(res,200,repository.linkHistory(named(id,'link'),digits(query.get('after'),'after',0,10000,0),
      digits(query.get('limit'),'limit',1,100,20)));
    return;
  }
  if(resource==='links'&&segments.length===3&&id) {
    method(req,res,'GET');
    parameters(query,[]);
    send(res,200,repository.link(named(id,'link'),digits(action,'revision',1,10000)));
    return;
  }
  if(resource==='links'&&segments.length===4&&id&&segments[3]==='search') {
    method(req,res,'POST');
    parameters(query,[]);
    send(res,200,repository.linkSearch(named(id,'link'),digits(action,'revision',1,10000),await read(req)));
    return;
  }
  if(resource==='editions'&&segments.length===2&&id) {
    method(req,res,'GET');
    parameters(query,[]);
    send(res,200,repository.edition(named(id,'edition')));
    return;
  }
  if(resource==='editions'&&segments.length===3&&id) {
    const name=named(id,'edition');
    if(action==='replay'||action==='conflicts'||action==='bilingual') {
      method(req,res,'GET');
      parameters(query,[]);
      send(res,200,action==='bilingual'?repository.bilingual(name):
        action==='replay'?repository.replay(name):repository.contradictions(name));
      return;
    }
    if(action==='timeline') {
      method(req,res,'GET');
      parameters(query,['person','verb','from','to']);
      send(res,200,repository.timeline(name,key(query.get('person'),'person'),key(query.get('verb'),'verb'),
        digits(query.get('from'),'from',1,9999),digits(query.get('to'),'to',1,9999)));
      return;
    }
    if(action==='search'||action==='concordance'||action==='packets'||action==='compare'||action==='quality'||action==='triage') {
      method(req,res,'POST');
      parameters(query,[]);
      const body=await read(req);
      if(action==='search') {
        send(res,200,repository.query(name,body));
      } else if(action==='concordance') {
        send(res,200,repository.concordance(name,body));
      } else if(action==='triage') {
        send(res,200,repository.triage(name,body));
      } else if(action==='quality') {
        send(res,200,repository.quality(name,body));
      } else if(action==='packets') {
        send(res,200,repository.packets(name,body));
      } else {
        const compared=object(body,'compare');
        fields(compared,['after'],'compare');
        send(res,200,repository.compare(name,key(compared.after,'after')));
      }
      return;
    }
  }
  throw new TextError('not-found','没有此资源',404);
}

export function exhibitServer(repo:Repository,onError=console.error) {
  return createServer({requestTimeout:25000,headersTimeout:10000},(req,res)=>{
    void handle(repo,req,res).catch((error:unknown)=>{
      req.resume();
      if(res.destroyed||res.headersSent) return;
      if(error instanceof TextError&&error.status<500) {
        send(res,error.status,{code:error.code,error:error.message});
        return;
      }
      if(error&&typeof error==='object'&&'errcode' in error&&(error.errcode===5||error.errcode===6)) {
        res.setHeader('retry-after','1');
        send(res,503,{code:'archive-busy',error:'档案库暂忙，可以用相同内容重试'});
        return;
      }
      onError(error);
      send(res,500,{code:'archive-error',error:'档案库无法核对当前请求'});
    });
  });
}
