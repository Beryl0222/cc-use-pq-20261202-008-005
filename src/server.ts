import { readFileSync } from 'node:fs';
import { sampleRegistry } from './default-registry.js';
import { exhibitServer,parseJson } from './http.js';
import { Repository } from './repository.js';
import { need } from './model.js';

function run() {
  const port=process.env.PORT??'8080';
  need(/^\d{1,5}$/.test(port)&&Number(port)<=65535,'invalid-port','PORT 格式错误');
  const file=process.env.EXHIBIT_REGISTRY;
  const registry=file?parseJson(readFileSync(file,'utf8')):sampleRegistry;
  const repo=new Repository(process.env.EXHIBIT_DB??':memory:',registry);
  const service=exhibitServer(repo);
  let closed=false;
  function release() {
    if(!closed) {closed=true;repo.close();}
  }
  service.once('error',error=>{
    console.error(error.message);
    release();
    process.exitCode=1;
  });
  function stop(){service.close(release);}
  process.once('SIGTERM',stop);
  process.once('SIGINT',stop);
  service.listen(Number(port),'127.0.0.1',()=>{
    const address=service.address();
    if(address&&typeof address!=='string') console.log('展陈言语证据工作台 http://127.0.0.1:'+address.port);
  });
}
try { run(); }
catch(error) {
  console.error(error instanceof Error?error.message:String(error));
  process.exitCode=1;
}
