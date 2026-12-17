import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp,readFile,rm,readdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createZip } from '@aige/editor-core';
import { downloadEngine, listReleases, target, unpackEngine } from '../src/hub-release';
import { parseRefs } from '../src/hub-online';

let tmp:string;
const identity={format:'shanque.engine-package/1',tag:'v0.2.1',version:'0.2.1',commit:'a'.repeat(40),target,release:true};
function fixture(name='packages/cli/dist/aige.mjs'){
  const zip=createZip([{name:'shanque-package.json',data:JSON.stringify(identity)},{name,data:'engine'.repeat(100)}]);
  const meta={...identity,bytes:zip.length,sha256:createHash('sha256').update(zip).digest('hex')};
  return {zip,meta};
}
beforeEach(async()=>{tmp=await mkdtemp(path.join(os.tmpdir(),'hub-zip-'));});
afterEach(async()=>{vi.unstubAllGlobals();await rm(tmp,{recursive:true,force:true});});

it('Git 仅列出维护线、主线及数字标签',()=>{
  const refs=['release/0.2','release/0.2.3','main','hotfix/0.2-data','feat/new'].map(r=>identity.commit+' refs/heads/'+r);
  expect(parseRefs(refs.join('\n')).map(r=>r.ref)).toEqual(['main','release/0.2']);
});
it('拒绝内容被修改、平台错误或非正式包，不产生文件',async()=>{
  const {zip,meta}=fixture();
  await expect(unpackEngine(zip,tmp,{...meta,release:false})).rejects.toThrow('清单');
  await expect(unpackEngine(zip,tmp,{...meta,target:'other'})).rejects.toThrow('清单');
  zip[80]^=1;
  await expect(unpackEngine(zip,tmp,meta)).rejects.toThrow('SHA-256');
  expect(await readdir(tmp)).toEqual([]);
});
it('拒绝越界路径和内外版本不一致的 ZIP',async()=>{
  const {zip,meta}=fixture('../elsewhere');
  await expect(unpackEngine(zip,tmp,meta)).rejects.toThrow('文件名');
  const clean=fixture();
  await expect(unpackEngine(clean.zip,path.join(tmp,'clean'),{...clean.meta,commit:'b'.repeat(40)})).rejects.toThrow('内外清单');
});
it.skipIf(target!=='win32-x64')('从 Release 资产列表选择正式包，忽略草稿、预发布和不完整资产，按标签下载',async()=>{
  const {zip,meta}=fixture();
  const assets=['zip','json'].map(ext=>({name:'shanque-engine-'+target+'.'+ext}));
  const req=vi.fn(async(url:string)=>{
    if(url.includes('api.github.com')) return Response.json([{tag_name:'v1.0.0',draft:true,assets},
      {tag_name:'v0.3.0',prerelease:true,assets},{tag_name:'v0.2.2',assets:assets.slice(1)},{tag_name:meta.tag,assets}]);
    if(url.endsWith('.json')) return Response.json(meta);
    return new Response(new Uint8Array(zip));
  });
  vi.stubGlobal('fetch',req);
  expect(await listReleases()).toEqual([meta.tag]);
  await downloadEngine(meta.tag,tmp,()=>{});
  expect(req.mock.calls[2][0]).toContain('/releases/download/v0.2.1/shanque-engine-win32-x64.zip');
  expect(await readFile(path.join(tmp,'packages/cli/dist/aige.mjs'),'utf8')).toBe('engine'.repeat(100));
});
it.skipIf(target!=='win32-x64')('API 限流时使用 latest 清单；下载失败不写文件',async()=>{
  const {meta}=fixture();
  vi.stubGlobal('fetch',async(url:string)=>url.endsWith('.json')?Response.json(meta):new Response('',{status:403}));
  expect(await listReleases()).toEqual([meta.tag]);
  await expect(downloadEngine(meta.tag,tmp,()=>{})).rejects.toThrow('403');
  expect(await readdir(tmp)).toEqual([]);
});
