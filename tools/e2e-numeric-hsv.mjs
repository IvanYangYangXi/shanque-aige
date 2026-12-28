// Check numeric and HSV fields against a real scene.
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
const root = path.resolve(values.root ?? path.join(engine, '..', 'wt', 'projects-numeric-hsv'));
mkdirSync(root, { recursive: true });
const name = 'numeric-hsv-' + Date.now();
const pwDir = process.env.PLAYWRIGHT_CORE || 'playwright-core';
const { chromium } = createRequire(import.meta.url)(pwDir);
const env = { ...process.env }; delete env.AIGE_PROJECTS_ROOT;
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp'], env, stderr: 'ignore' });
const client = new Client({ name: 'aige-e2e-numeric-hsv', version: '0.1.0' });
await client.connect(transport);
const call = async (n, args = {}) => { const r = await client.callTool({ name: n, arguments: args }); return JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}'); };
const created = await call('project_create', { name, dir: root });
const opened = await call('project_open', { path: path.join(root, name) });
const url = opened.data?.url;
if (!created.ok || !url) throw new Error('新建/打开项目失败');
await call('scene_edit',{label:'数值与颜色验收',ops:[
  {op:'create',name:'Subject',components:{Transform:{pos:[0,1,0]},Primitive:{shape:'box',size:[2,2,2],color:'#d19865'}}},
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
  const drag=async (loc,x,y,button='left')=>{
    const b=await loc.boundingBox();
    await page.mouse.move(b.x+b.width/2,b.y+b.height*.4);
    await page.mouse.down({button});
    await page.mouse.move(b.x+b.width/2+x,b.y+b.height*.4+y,{steps:6});
    await page.mouse.up({button});
  };

  await page.getByText('Subject',{exact:true}).first().click();
  const field = page.getByRole('spinbutton',{name:'粗糙度',exact:true});
  const type = async (loc,v)=>{ await loc.fill(v); await loc.press('Enter'); };
  const check = (key,v)=>page.waitForFunction(([key,v])=>{
    const c=window.__aige.state().doc.entities.find(e=>e.name==='Subject').components;
    return (key==='x'?c.Transform.pos[0]:c.Primitive[key])===v;
  },[key,v]);
  await field.click();
  await page.keyboard.type('4');
  await page.keyboard.press('Enter');
  await check('roughness',1);
  console.log('clamp OK');
  await drag(field,-22,0);
  const r=Number(await field.inputValue());
  assert.ok(r>0 && r<1);
  await check('roughness',r);
  console.log('drag OK',r);
  await field.blur();
  await page.keyboard.press('Control+z');
  await check('roughness',1);
  console.log('undo OK');
  const x=page.locator('.vec3 input[type=number]').first();
  await drag(x,30,0,'middle');
  await check('x',1);
  console.log('middle OK');
  const swatch=page.locator('.color input[type=color]').first();
  await swatch.click();
  const panel=page.locator('.color-panel');
  await panel.locator('.picker-plane').click({position:{x:40,y:32}});
  await panel.getByText('取消').click();
  await check('color','#d19865');
  await swatch.click();
  const inputs=page.locator('.color-panel input[type=number]');
  await drag(panel.locator('.picker-hue'),0,30);
  assert.ok(+await inputs.first().inputValue()>180);
  await drag(inputs.nth(4),-20,0);
  assert.notEqual(await panel.getByLabel('HEX').inputValue(),'#d19865');
  await type(panel.getByLabel('HEX'),'#ff0000');
  await page.waitForFunction(()=>document.querySelector('.color-panel [aria-label="R 红"]').value==='255');
  assert.equal(await inputs.nth(3).inputValue(),'255');
  assert.equal(await inputs.nth(4).inputValue(),'0');
  await type(inputs.nth(2),'100');
  await type(inputs.nth(1),'100');
  await type(inputs.nth(0),'120');
  assert.equal(await panel.getByLabel('HEX').inputValue(),'#00ff00');
  assert.equal(await inputs.nth(4).inputValue(),'255');
  await page.waitForFunction(()=>{
    const e=window.__aige.state().doc.entities.find(e=>e.name==='Subject');
    return e.components.Primitive.color==='#d19865' && window.__aige.viewComponents(e.id).Primitive.color==='#00ff00';
  });
  if(process.env.INPUT_SCREENSHOT) await page.screenshot({path:process.env.INPUT_SCREENSHOT+'.picker.png'});
  await panel.getByText('确定').click();
  await check('color','#00ff00');
  console.log('HSV OK');

  await page.getByRole('button',{name:'新建材质',exact:true}).click();
  await page.getByLabel('母材质').waitFor();
  await field.waitFor();
  assert.equal(await field.getAttribute('min'),'0');
  assert.equal(await field.getAttribute('max'),'1');
  assert.equal(await field.getAttribute('step'),'0.01');
  await drag(field,40,0);
  const saved=await field.inputValue();
  assert.ok(+saved>.5 && +saved<=1);
  await page.reload();
  await page.waitForSelector('.conn.open');
  await page.getByText(/^NewMaterial/).first().click();
  await field.waitFor();
  assert.equal(await field.inputValue(),saved);
  console.log('Material persisted',saved);
  assert.deepEqual(errors,[]);
} finally {
  console.log(errors);
  if(process.env.INPUT_SCREENSHOT) await page.screenshot({path:process.env.INPUT_SCREENSHOT});
  await browser.close(); await client.close();
}
