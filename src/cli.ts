import { readFileSync,statSync,writeFileSync } from 'node:fs';
import { sampleRegistry } from './default-registry.js';
import { parseJson } from './http.js';
import { key } from './input.js';
import { need,TextError } from './model.js';
import { verifyPacket } from './packets.js';
import { Repository } from './repository.js';

function file(path:string) {
  const item=statSync(path);
  need(item.isFile()&&item.size<=2_000_000,'invalid-file','输入须为 2 MB 以内的普通文件');
  try { return parseJson(new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(path))); }
  catch(error) {
    if(error instanceof TextError) throw error;
    throw new TextError('invalid-encoding','文件须为 UTF-8');
  }
}

interface Action {
  args:string[];
  description:string;
  run:(repo:Repository,values:string[])=>unknown;
}

const actions:Record<string,Action>={
  import:{args:['bundle.json'],description:'原子导入文稿、复核和展册',
    run:(repo,[input])=>repo.import(file(input))},
  source:{args:['id','revision'],description:'查看原文、解析和依据指纹',
    run:(repo,[id,revision])=>{
      need(/^\d{1,5}$/.test(revision)&&Number(revision)>=1&&Number(revision)<=10000,
        'invalid-revision','文稿版本须为有效序号');
      return repo.document(key(id,'document'),Number(revision));
    }},
  query:{args:['edition','query.json'],description:'检索展册并显示同源数量',
    run:(repo,[id,input])=>repo.query(key(id,'edition'),file(input))},
  compare:{args:['before','after'],description:'按证据对照两版展册',
    run:(repo,[before,after])=>repo.compare(key(before,'before'),key(after,'after'))},
  check:{args:['edition','gold.json'],description:'对比按原文坐标登记的人工标注',
    run:(repo,[id,input])=>repo.quality(key(id,'edition'),file(input))},
  packet:{args:['edition','selection.json','output.json'],description:'导出可独立核对的原文证据包',
    run:(repo,[id,input,destination])=>{
      const value=repo.packets(key(id,'edition'),file(input));
      writeFileSync(destination,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
      return {destination,count:value.packets.length,editionDigest:value.evidenceDigest};
    }},
  replay:{args:['edition'],description:'重放归属与检索证据，核对封存结果',
    run:(repo,[id])=>repo.replay(key(id,'edition'))},
  link:{args:['id','revision'],description:'查看双语对应、语义检查与译审状态',
    run:(repo,[id,revision])=>{
      need(/^\d{1,5}$/.test(revision)&&Number(revision)>=1&&Number(revision)<=10000,
        'invalid-revision','对应版本须为有效序号');
      return repo.link(key(id,'link'),Number(revision));
    }},
  bilingual:{args:['edition'],description:'查看展册封存的双语对应、分歧与译审',
    run:(repo,[id])=>repo.bilingual(key(id,'edition'))},
};

function help() {
  console.log('用法：npm run archive -- <命令>，通过 EXHIBIT_DB 指定档案库');
  for(const [name,action] of Object.entries(actions)) console.log('  '+[name,...action.args].join(' ')+'  '+action.description);
  console.log('  verify packet.json  校对导出包的指纹和原文坐标');
}

function main([name,...values]:string[]) {
  if(!name||name==='--help') { help();return; }
  if(name==='verify') {
    need(values.length===1,'bad-arguments','verify 需要导出证据包文件');
    const raw=file(values[0]);
    if(raw!==null&&typeof raw==='object'&&'packets' in raw&&Array.isArray(raw.packets)) {
      need(raw.packets.length>0,'invalid-packet','证据包列表为空');
      const checks=raw.packets.map(verifyPacket);
      console.log(JSON.stringify(checks,null,2));
      if(checks.some(check=>!check.valid)) process.exitCode=2;
    } else {
      const check=verifyPacket(raw);
      console.log(JSON.stringify(check,null,2));
      if(!check.valid) process.exitCode=2;
    }
    return;
  }
  const action=Object.hasOwn(actions,name)?actions[name]:null;
  need(action&&action.args.length===values.length,'bad-arguments','未知命令或参数不足');
  const db=process.env.EXHIBIT_DB;
  need(db&&db!==':memory:','missing-database','请用 EXHIBIT_DB 指定档案库');
  const config=process.env.EXHIBIT_REGISTRY;
  const repo=new Repository(db,config?file(config):sampleRegistry);
  try { console.log(JSON.stringify(action.run(repo,values),null,2)); }
  finally { repo.close(); }
}

try { main(process.argv.slice(2)); }
catch(error) {
  console.error(error instanceof Error?error.message:String(error));
  process.exitCode=1;
}
