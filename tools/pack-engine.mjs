// 构建便携引擎（Windows x64）。先 pnpm build；正式包只能由对应 tag 的干净检出生成。
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createZip } from '../packages/editor-core/src/product/zip.ts';

const root=fileURLToPath(new URL('../',import.meta.url));
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true}).trim();
const target=process.platform+'-'+process.arch;
if(target!=='win32-x64') throw Error('当前仅支持在 Windows x64 制作便携包');
const {version}=JSON.parse(readFileSync(path.join(root,'package.json'),'utf8'));
const tag='v'+version, commit=git('rev-parse','HEAD');
const release=process.argv.includes('--release');
if(release && (git('rev-parse','refs/tags/'+tag+'^{commit}')!==commit || git('status','--porcelain')))
  throw Error('正式包要求干净工作树和匹配的 '+tag+' 标签');
const tmp=mkdtempSync(path.join(tmpdir(),'shanque-pack-'));
const stage=path.join(tmp,'stage'),engine=path.join(stage,'engine');
const out=path.join(root,'build','releases',release?tag:'local');
const name='shanque-engine-'+target;
try {
  execFileSync(process.execPath,['packages/desktop/scripts/pack.mjs','--stage-only'],{
    cwd:root,env:{...process.env,SHANQUE_ZIP_STAGE:stage},stdio:'inherit',windowsHide:true});
  const runtime=path.join(engine,'runtime');
  mkdirSync(runtime);
  copyFileSync(process.execPath,path.join(runtime,'node.exe'));
  copyFileSync(path.join(path.dirname(process.execPath),'LICENSE'),path.join(runtime,'LICENSE'));
  // status 使用 MCP SDK，便携版不依赖开发机的 node_modules。
  await build({entryPoints:[path.join(root,'tools/mcp-install.mjs')],platform:'node',target:'node24',format:'esm',
    banner:{js:"import {createRequire as makeRequire} from 'node:module'; const require=makeRequire(import.meta.url);"},
    bundle:true,outfile:path.join(engine,'tools/mcp-install.mjs')});
  const cliVersion=execFileSync(path.join(runtime,'node.exe'),[path.join(engine,'packages/cli/dist/aige.mjs'),'version'],
    {cwd:engine,windowsHide:true,encoding:'utf8'}).trim();
  if(cliVersion!==version) throw Error('根目录与 CLI 版本不一致');
  const id={format:'shanque.engine-package/1',tag,version,commit,target,release};
  writeFileSync(path.join(engine,'shanque-package.json'),JSON.stringify(id,null,2)+'\n');
  const entries=[];
  function walk(dir){
    for(const f of readdirSync(dir,{withFileTypes:true})){
      const file=path.join(dir,f.name);
      if(f.isDirectory()) walk(file);
      else if(f.isFile()) entries.push({name:path.relative(engine,file).split(path.sep).join('/'),data:readFileSync(file)});
      else throw Error('不支持链接：'+file);
    }
  }
  walk(engine);
  const zip=createZip(entries);
  const meta={...id,bytes:zip.length,sha256:createHash('sha256').update(zip).digest('hex')};
  mkdirSync(out,{recursive:true});
  writeFileSync(path.join(out,name+'.zip'),zip);
  writeFileSync(path.join(out,name+'.json'),JSON.stringify(meta,null,2)+'\n');
  console.log(path.join(out,name+'.zip'),meta.bytes,meta.sha256);
} finally {
  rmSync(tmp,{recursive:true,force:true,maxRetries:4});
}
