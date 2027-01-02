// 在仓库之外解压，用包内 Node 运行，不继承源码目录或本机登记表。
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { unpackEngine,target } from '../packages/mcp/src/hub-release.ts';

const release=process.argv.includes('--release');
const version=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8')).version;
const base=new URL('../build/releases/'+(release?'v'+version:'local')+'/shanque-engine-'+target,import.meta.url);
const meta=JSON.parse(await readFile(new URL(base.href+'.json'),'utf8'));
const tmp=await mkdtemp(path.join(tmpdir(),'shanque-portable-'));
const dir=path.join(tmp,'便携引擎'),project=path.join(tmp,'demo');
const node=path.join(dir,'runtime/node.exe'),cli=path.join(dir,'packages/cli/dist/aige.mjs');
const env={...process.env,AIGE_USER_DIR:path.join(tmp,'profile'),AIGE_NO_LAUNCHER:'1'};
delete env.AIGE_HOME;delete env.NODE_PATH;
const run=(...args)=>execFileSync(node,args,{cwd:dir,env,encoding:'utf8',windowsHide:true,timeout:60000});
let child;
try {
  await mkdir(dir);
  await unpackEngine(await readFile(new URL(base.href+'.zip')),dir,meta,release);
  assert.equal(run(cli,'version').trim(),version);
  run(cli,'new','demo','--dir',tmp);
  run(cli,'build','web',project);
  const html=await readFile(path.join(project,'build/web/index.html'),'utf8');
  assert.match(html,/data-aige-player="game"/);
  const config=path.join(tmp,'agent.json');
  run('tools/mcp-install.mjs','install','--config',config);
  const tools=run('tools/mcp-install.mjs','status','--config',config);
  for (const name of ['project_status','skill_list','skill_search','skill_read']) assert.ok(tools.includes(name),name);
  run('tools/skills/aige-skills.mjs','verify');
  const client = new Client({name:'portable-library',version:'1'});
  await client.connect(new StdioClientTransport({command:node,args:[cli,'mcp'],cwd:dir,env,stderr:'ignore'}));
  try {
    const read = await client.callTool({name:'skill_read',arguments:{name:'aige-guide',file:'references/world.md'}});
    assert.match(JSON.parse(read.content[0].text).data.text, /terrain_edit/);
  } finally { await client.close(); }
  child=spawn(node,[cli,'core','--project',project],{cwd:dir,env,windowsHide:true,stdio:'ignore'});
  let healthy=false;
  for(let i=0;i<100;i++){
    await delay(100);
    const session=await readFile(path.join(project,'.aige/session.json'),'utf8').catch(()=>'');
    if(!session)continue;
    const {port,token}=JSON.parse(session);
    const r=await fetch('http://127.0.0.1:'+port+'/api/health',{headers:{'x-aige-token':token}});
    assert(r.ok);healthy=true;
    console.log('便携包验证通过：解压、内置运行时、创建工程、Web 构建、MCP、Core 健康检查');
    break;
  }
  assert(healthy,'Core 未在 10 秒内启动');
  assert.equal(JSON.parse(await readFile(path.join(project,'.aige/session.json'),'utf8')).pid,child.pid);
} finally {
  if(child && child.exitCode===null){const closed=once(child,'exit');child.kill();await closed;}
  await rm(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:300});
}
