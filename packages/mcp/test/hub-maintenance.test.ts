import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Hub, projectLock } from '../src/hub';
import { ProjectHistory } from '../src/hub-history';
import { parseRefs } from '../src/hub-online';
import { maintenancePath } from '@aige/editor-core';

const profile=process.env.AIGE_USER_DIR;
let dir:string,root:string,hub:Hub,manifest:string;
function engine(name:string,version:string){
  const home=path.join(dir,name);
  for(const part of ['cli','editor-ui']) mkdirSync(path.join(home,'packages',part,'dist'),{recursive:true});
  writeFileSync(path.join(home,'package.json'),JSON.stringify({version}));
  writeFileSync(path.join(home,'packages/cli/dist/aige.mjs'),name);
  writeFileSync(path.join(home,'packages/editor-ui/dist/editor.js'),'ui');
  writeFileSync(path.join(home,'packages/editor-ui/dist/index.html'),'html');
  return home;
}
beforeEach(()=>{
  dir=realpathSync(mkdtempSync(path.join(os.tmpdir(),'aige-history-')));
  process.env.AIGE_USER_DIR=path.join(dir,'profile');
  root=path.join(dir,'工程');mkdirSync(root);
  manifest=path.join(root,'project.json');
  writeFileSync(manifest,JSON.stringify({format:'aige.project/1',engine:{version:'^0.1.0',other:19},name:'demo'}));
  hub=new Hub(engine('host','0.1.0'),'0.1.0');
});
afterEach(()=>{
  if(profile===undefined) delete process.env.AIGE_USER_DIR; else process.env.AIGE_USER_DIR=profile;
  rmSync(dir,{recursive:true,force:true});
});

it('解析 main、数字版本和附注标签，不将普通功能分支作为发行版本',()=>{
  const a='1'.repeat(40),b='2'.repeat(40);
  expect(parseRefs([a+' refs/heads/topic',b+' refs/tags/v1.2.0',a+' refs/tags/v1.10.0',
    b+' refs/tags/v1.10.0^{}',a+' refs/heads/main',a+' refs/tags/test'].join('\n')))
    .toEqual([{ref:'main',commit:a},{ref:'v1.10.0',commit:b},{ref:'v1.2.0',commit:b}]);
});
it('跨版本更新只修改清单和版本锁；回退恢复隐藏资源、空目录及旧锁，支持撤销回退',async()=>{
  const original=hub.select(),next=hub.register(engine('next','0.2.0'),'new');
  hub.bind(root,original.build);
  const asset=path.join(root,'.hidden'),empty=path.join(root,'空目录');
  writeFileSync(asset,Buffer.from([0,254]));mkdirSync(empty);
  const history=new ProjectHistory(hub,async copy=>{
    expect(hub.resolve(copy).build).toBe(next.build);
    expect(hub.resolve(root).build).toBe(original.build);
    writeFileSync(path.join(copy,'temp'),'validation');
    return 2;
  });
  const upgraded=await history.operate(root,'upgrade',next.build);
  expect(upgraded.warnings).toBe(2);
  expect(JSON.parse(readFileSync(manifest,'utf8')).engine).toEqual({version:'0.2.0',other:19});
  expect(existsSync(path.join(root,'temp'))).toBe(false);
  rmSync(empty,{recursive:true});writeFileSync(asset,'new');
  const rollback=await history.operate(root,'restore',upgraded.snapshot.id);
  expect(projectLock(root)?.build).toBe(original.build);
  expect(readFileSync(asset)).toEqual(Buffer.from([0,254]));
  expect(existsSync(empty)).toBe(true);
  await history.operate(root,'restore',rollback.snapshot.id);
  expect(readFileSync(asset,'utf8')).toBe('new');
  expect(hub.resolve(root).build).toBe(next.build);
});
it('校验失败或外部编辑时保持原工程，保留备份',async()=>{
  const next=hub.register(engine('next','1.0.0'),'new');
  const first=readFileSync(manifest,'utf8');
  const history=new ProjectHistory(hub,async()=>{throw Error('校验失败');});
  await expect(history.operate(root,'upgrade',next.build)).rejects.toThrow('校验失败');
  expect(readFileSync(manifest,'utf8')).toBe(first);
  expect(await history.list(root)).toHaveLength(1);
  const other=new ProjectHistory(hub,async()=>{writeFileSync(manifest,'external');return 0;});
  await expect(other.operate(root,'upgrade',next.build)).rejects.toThrow('已变化');
  expect(readFileSync(manifest,'utf8')).toBe('external');
  expect(projectLock(root)).toBeUndefined();
});
it('拒绝被篡改的备份、任意路径以及并发维护',async()=>{
  const history=new ProjectHistory(hub);
  const {snapshot}=await history.operate(root,'manual');
  const file=path.join(dir,'.工程.shanque-backups',snapshot.id,'files','project.json');
  writeFileSync(file,'damaged');
  await expect(history.operate(root,'restore',snapshot.id)).rejects.toThrow('损坏');
  await expect(history.operate(root,'restore','../')).rejects.toThrow('找不到');
  writeFileSync(maintenancePath(root),'busy');
  await expect(history.operate(root,'manual')).rejects.toThrow('维护');
  expect(hub.resolve(root).version).toBe('0.1.0');
});
