import { expect, it } from 'vitest';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createProject, ProjectService } from '@aige/editor-core';
import { ModuleManager } from '../src/module-manager';

const home = path.resolve(__dirname, '../../..');
const rules = '@aige/mod-rules', turns = '@aige/mod-turns';
async function demo() {
  const dest = path.join(await mkdtemp(path.join(os.tmpdir(), 'aige-mod-')), 'demo');
  await createProject({templateDir:path.join(home,'templates/blank-3d'),dest,name:'demo'});
  const p = await ProjectService.open(dest);
  const m = new ModuleManager(p,home);
  const file = path.join(dest,'project.json');
  const read = () => readFile(file,'utf8');
  const preview = async (add:string[], remove:string[] = []) => {
    const plan = await m.run({action:'preview',add,remove},'ai');
    if (!('token' in plan)) throw new Error('expected preview');
    return plan;
  };
  return {dest,p,m,file,read,preview};
}

it('添加依赖、阻止误删、撤销重做到原始字节', async () => {
  const {p,m,read,preview,dest,file} = await demo();
  try {
    const original = await read();
    const add = [turns];
    const plan = await preview(add);
    expect(plan.added).toEqual([turns,rules]);
    expect(await read()).toBe(original);
    await m.run({action:'apply',add,token:plan.token},'ai');
    const changed = await read();
    expect((await preview([],[rules])).conflicts).toHaveLength(1);
    await writeFile(file,changed + ' ');
    await expect(p.undo()).rejects.toThrow(/project.json/);
    expect(await read()).toBe(changed + ' ');
    await writeFile(file,changed);
    await p.undo();
    expect(await read()).toBe(original);
    await p.redo();
    expect(await read()).toBe(changed);
    const remove = [turns,rules];
    const pending = await preview([],remove);
    expect(pending.conflicts).toEqual([]);
    const script = path.join(dest,'scripts/test.ts');
    await writeFile(script,"import '@aige/mod-turns';");
    await expect(m.run({action:'apply',remove,token:pending.token},'ai')).rejects.toThrow(/test.ts/);
    await writeFile(script,'');
    await m.run({action:'apply',remove,token:pending.token},'ai');
    expect(JSON.parse(await read()).modules).toEqual({});
    await p.undo();
    expect(await read()).toBe(changed);
  } finally { await p.close(); }
});

it('配置变动要求重新预览，版本冲突可显式修复', async () => {
  const {p,m,file,read,preview} = await demo();
  try {
    const add = [turns];
    const old = await preview(add);
    const doc = JSON.parse(await read());
    await writeFile(file,JSON.stringify({...doc,name:'new'}));
    await expect(m.run({action:'apply',add,token:old.token},'ai')).rejects.toThrow(/preview/);
    await writeFile(file,JSON.stringify({...doc,modules:{[rules]:'9.0.0'}}));
    expect((await preview(add)).conflicts?.join()).toContain('9.0.0');
    expect((await preview([...add,rules])).updated).toEqual([rules]);
  } finally { await p.close(); }
});
