// Exercise camera preview, navigation, history and locking in a disposable project.
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { root: { type: 'string' } } });
const root = path.resolve(values.root ?? path.join(engine, '..', 'wt', 'projects-camera-pilot'));
mkdirSync(root, { recursive: true });
const name = 'camera-pilot-' + Date.now();
const pwDir = process.env.PLAYWRIGHT_CORE || 'playwright-core';
const { chromium } = createRequire(import.meta.url)(pwDir);
const env = { ...process.env }; delete env.AIGE_PROJECTS_ROOT;
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp'], env, stderr: 'ignore' });
const client = new Client({ name: 'aige-e2e-camera-pilot', version: '0.1.0' });
await client.connect(transport);
const call = async (n, args = {}) => { const r = await client.callTool({ name: n, arguments: args }); return JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}'); };
const created = await call('project_create', { name, dir: root });
const opened = await call('project_open', { path: path.join(root, name) });
const url = opened.data?.url;
if (!created.ok || !url) throw new Error('新建/打开项目失败');
await call('scene_edit',{label:'镜头验收',ops:[
  {op:'create',name:'CloseUp',components:{Transform:{pos:[0,3,8],rot:[-15,0,0]},Camera:{main:false,fov:38}}},
  {op:'create',name:'Subject',components:{Transform:{pos:[0,1,0]},Primitive:{shape:'box',size:[2,2,2],color:'#d19865'}}},
  {op:'create',name:'Ball',components:{Transform:{pos:[2,1,1]},Primitive:{shape:'sphere',size:[2,2,2],color:'#628cd2'}}}
]});
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-angle=swiftshader', '--disable-features=WebGPU', '--force-device-scale-factor=1'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
await page.goto(url + '&noguide=1');
await page.waitForSelector('.conn.open', { timeout: 30000 });
await page.waitForFunction(() => !!window.__aige?.gfx?.(), null, { timeout: 15000 });

page.setDefaultTimeout(7000);
try {
  console.log(path.join(root,name));
  const switcher = page.getByLabel('视口相机');
  const camera = () => page.evaluate(()=>window.__aige.state().doc.entities.find(e=>e.name==='CloseUp'));
  const {id,components:{Transform:original}} = await camera();
  const drag = async button => {
    await page.mouse.move(560,310);
    await page.mouse.down({button});
    await page.mouse.move(627,335,{steps:6});
    await page.mouse.up({button});
  };
  await page.getByText('CloseUp',{exact:true}).first().click();
  await page.getByText('切到此相机视角',{exact:true}).click();
  assert.equal(await switcher.inputValue(),id);
  await page.waitForTimeout(500);
  await drag('right');
  await page.waitForFunction(()=>window.__aige.state().doc.entities.find(e=>e.name==='CloseUp').components.Transform.rot[1]!==0);
  const moved=(await camera()).components.Transform;
  assert.deepEqual(moved.pos,original.pos);
  await page.keyboard.press('Control+z');
  await page.waitForFunction(()=>window.__aige.state().doc.entities.find(e=>e.name==='CloseUp').components.Transform.rot[1]===0);
  assert.deepEqual((await camera()).components.Transform,original);
  await page.keyboard.press('Control+y');
  await page.waitForFunction(()=>window.__aige.state().doc.entities.find(e=>e.name==='CloseUp').components.Transform.rot[1]!==0);
  await page.getByText('跟随编辑',{exact:true}).click();
  await drag('middle');
  await page.mouse.wheel(0,130);
  await page.waitForTimeout(550);
  assert.deepEqual((await camera()).components.Transform,moved);
  await page.getByText('已锁定',{exact:true}).click();
  await drag('middle');
  await page.waitForFunction(()=>window.__aige.state().doc.entities.find(e=>e.name==='CloseUp').components.Transform.pos[0]!==0);
  await page.screenshot({path:path.join(root,'pilot.png')});
  await page.keyboard.press('Escape');
  assert.equal(await switcher.inputValue(),'');
  await switcher.selectOption(id);
  await page.mouse.move(600,360);
  const beforeFly = (await camera()).components.Transform.pos;
  await page.mouse.down({button:'right'});
  await page.keyboard.down('w');
  await page.waitForTimeout(160);
  await page.keyboard.up('w');
  await page.mouse.up({button:'right'});
  await page.waitForFunction(z=>window.__aige.state().doc.entities.find(e=>e.name==='CloseUp').components.Transform.pos[2]<z,beforeFly[2]);
  const afterFly = (await camera()).components.Transform.pos;
  await page.mouse.wheel(0,-80);
  await page.getByText('退出',{exact:true}).click();
  await page.waitForTimeout(500);
  const saved = (await camera()).components.Transform;
  assert.notDeepEqual(saved.pos,afterFly);
  await page.reload();
  await switcher.waitFor();
  assert.deepEqual((await camera()).components.Transform,saved);
  assert.deepEqual(errors,[]);
  console.log('Camera pilot passed');
} finally { await browser.close(); await client.close(); }
