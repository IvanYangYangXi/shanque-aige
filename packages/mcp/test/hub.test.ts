import { afterEach,beforeEach,it,expect } from 'vitest';
import { mkdirSync,mkdtempSync,readFileSync,writeFileSync,rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Hub,projectLock,compatible } from '../src/hub';
import { launcherPage } from '../src/launcher-page';

const old=process.env.AIGE_USER_DIR;
let tmp:string,project:string,hub:Hub;
function createEngine(name:string){
  const root=path.join(tmp,name);
  for(const part of ['cli','editor-ui']) mkdirSync(path.join(root,'packages',part,'dist'),{recursive:true});
  writeFileSync(path.join(root,'package.json'),JSON.stringify({version:'0.1.0'}));
  writeFileSync(path.join(root,'packages/cli/dist/aige.mjs'),name);
  writeFileSync(path.join(root,'packages/editor-ui/dist/editor.js'),'ui');
  writeFileSync(path.join(root,'packages/editor-ui/dist/index.html'),'html');
  return root;
}
beforeEach(()=>{
  tmp=mkdtempSync(path.join(os.tmpdir(),'shanque-hub-'));
  process.env.AIGE_USER_DIR=path.join(tmp,'profile');
  project=path.join(tmp,'project');mkdirSync(project);
  writeFileSync(path.join(project,'project.json'),JSON.stringify({format:'aige.project/1',engine:{version:'^0.1.0'}}));
  hub=new Hub(createEngine('host'),'0.1.0');
});
afterEach(()=>{
  if(old===undefined) delete process.env.AIGE_USER_DIR; else process.env.AIGE_USER_DIR=old;
  rmSync(tmp,{recursive:true,force:true});
});
it('pins by fingerprint, independently of the default and across restarts',()=>{
  const original=hub.resolve(project);
  const other=hub.register(createEngine('other'),'old');
  expect(original.build).not.toBe(other.build);
  hub.track(project);hub.bind(project,original.build);hub.prefer(other.build);
  const restart=new Hub(hub.home,hub.version);
  expect(restart.projects()).toEqual([project]);
  expect(restart.resolve(project).build).toBe(original.build);
  expect(restart.select().build).toBe(other.build);
  restart.bind(project,other.build);
  expect(projectLock(project)?.build).toBe(other.build);
  const lock=path.join(project,'shanque.engine.json');
  expect(readFileSync(lock,'utf8')).not.toContain('home');
  expect(JSON.parse(readFileSync(lock+'.bak','utf8')).build).toBe(original.build);
});
it('rejects an altered build, even if a different version is available',()=>{
  const other=hub.register(createEngine('other'),'test');
  hub.bind(project,other.build);
  writeFileSync(path.join(other.home,'packages/cli/dist/aige.mjs'),'changed');
  expect(()=>hub.resolve(project)).toThrow();
  hub.remove(other.build);
  expect(()=>hub.resolve(project)).toThrow();
});
it('rejects corrupted locks and incomplete builds',()=>{
  writeFileSync(path.join(project,'shanque.engine.json'),'bad');
  expect(()=>hub.resolve(project)).toThrow();
  expect(()=>hub.register(project,'')).toThrow();
});
it('checks zero-major ranges and explicit versions',()=>{
  expect(compatible('^0.1.0','0.1.3')).toBe(true);
  expect(compatible('^0.1.0','0.2.0')).toBe(false);
  expect(compatible('^0.0.4','0.0.5')).toBe(false);
  expect(compatible('~1.3.0','1.4.0')).toBe(false);
  expect(compatible('1.3.0','1.3.1')).toBe(false);
});
it('escapes project names in the boot script and emits valid JavaScript',()=>{
  const html=launcherPage({token:'abc',version:'1',host:'cli',project:'</script><b>'});
  expect(html).not.toContain('</script><b>');
  expect(()=>new Function(html.split('<script>')[1]!.split('</script>')[0]!)).not.toThrow();
});
