// Verify persistent panel widths and editing a keyframe through an orthographic viewport.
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
const root = path.resolve(values.root ?? path.join(engine, '..', 'wt', 'projects-animation-views'));
mkdirSync(root, { recursive: true });
const name = 'animation-views-' + Date.now();
const pwDir = process.env.PLAYWRIGHT_CORE || 'playwright-core';
const { chromium } = createRequire(import.meta.url)(pwDir);
const env = { ...process.env }; delete env.AIGE_PROJECTS_ROOT;
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp'], env, stderr: 'ignore' });
const client = new Client({ name: 'aige-e2e-animation-views', version: '0.1.0' });
await client.connect(transport);
const call = async (n, args = {}) => { const r = await client.callTool({ name: n, arguments: args }); return JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}'); };
const created = await call('project_create', { name, dir: root });
const opened = await call('project_open', { path: path.join(root, name) });
const url = opened.data?.url;
if (!created.ok || !url) throw new Error('新建/打开项目失败');
await call('scene_edit',{label:'镜头验收',ops:[
  {op:'create',name:'CloseUp',components:{Transform:{pos:[0,7,10],rot:[-32,0,0]},Camera:{main:false,fov:38}}},
  {op:'create',name:'Subject',components:{Transform:{pos:[0,1,0]},Primitive:{shape:'box',size:[2,2,2],color:'#d19865'}}},
  {op:'create',name:'Occluder',components:{Transform:{pos:[2,2,4]},Primitive:{shape:'box',size:[4,4,1],color:'#478186'}}},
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
  const drag=async (loc,x,y,button='left')=>{
    const b=await loc.boundingBox();
    await page.mouse.move(b.x+b.width/2,b.y+b.height*.4);
    await page.mouse.down({button});
    await page.mouse.move(b.x+b.width/2+x,b.y+b.height*.4+y,{steps:6});
    await page.mouse.up({button});
  };
  const layout=page.getByLabel('视口布局');
  const camera=page.getByLabel('视口相机');
  const checkControls=async()=>{
    const a=await layout.boundingBox(), b=await camera.boundingBox();
    assert.ok(a && b && (b.x+b.width<=a.x || a.y+a.height<=b.y || b.y+b.height<=a.y));
    await layout.click({trial:true});
    await camera.click({trial:true});
  };
  for(const [width,count] of [[1800,'1'],[1400,'2'],[1000,'4']]){
    await page.setViewportSize({width,height:900});
    await layout.selectOption(count);
    await checkControls();
    await camera.selectOption({index:1});
    await page.locator('.camera-switcher.active').waitFor();
    await checkControls();
    await page.getByText('退出',{exact:true}).click();
  }
  await layout.selectOption('1');
  await page.setViewportSize({width:1400,height:900});
  await page.waitForFunction(()=>window.innerWidth===1400 && !document.querySelector('.side-view'));
  const width=async()=> (await page.locator('.left').boundingBox()).width;
  const before=await width();
  await drag(page.getByLabel('大纲宽度'),50,0);
  assert.equal(await width(),before+50);
  await page.reload();
  await page.waitForSelector('.conn.open');
  assert.equal(await width(),before+50);
  await page.getByText('Subject',{exact:true}).first().click();
  await page.getByRole('button',{name:'动画',exact:true}).click();
  await page.getByText('上浮',{exact:true}).click();
  await page.getByLabel('◆ 1s',{exact:true}).click();
  await page.getByLabel('视口布局').selectOption('4');
  const pin=page.locator('.move-pin').first();
  await pin.waitFor();
  await page.waitForTimeout(600);
  const entity=()=>page.evaluate(()=>window.__aige.state().doc.entities.find(e=>e.name==='Subject').components);
  const base=await entity();
  await drag(pin,36,-20);
  await page.waitForTimeout(600);
  const after=await entity();
  console.log(after.KeyframeMotion,errors);
  assert.deepEqual(base.Transform,after.Transform);
  assert.notEqual(base.KeyframeMotion.clip,after.KeyframeMotion.clip);
  assert.equal(await page.locator('.side-view canvas').count(),3);
  const angles=page.getByLabel('辅助视角');
  const wires=page.locator('.side-view button[aria-pressed]');
  const mainWire=page.locator('.view-controls').getByText('线框');
  await mainWire.click();
  await page.waitForTimeout(400);
  await mainWire.click();
  await angles.nth(1).selectOption('透视');
  await angles.nth(2).selectOption({label:'相机 · CloseUp'});
  await wires.first().click();
  const side=page.locator('.side-view canvas');
  const position=async()=> (await pin.boundingBox()).x;
  await page.waitForTimeout(400);
  const x0=await position();
  await drag(side.first(),35,0);
  assert.equal(await position(),x0);
  await drag(side.first(),35,0,'right');
  await page.waitForFunction(x=>Math.abs(document.querySelector('.move-pin').getBoundingClientRect().x-x-35)<2,x0);
  const pilotBefore=await page.getByLabel('视口相机').inputValue();
  await side.first().hover();
  await page.keyboard.press('f');
  await page.waitForFunction(()=>{
    const b=document.querySelector('.move-pin').getBoundingClientRect();
    const c=document.querySelector('.side-view canvas').getBoundingClientRect();
    return Math.abs(b.x+b.width/2-c.x-c.width/2)<3;
  });
  assert.equal(await page.getByLabel('视口相机').inputValue(),pilotBefore);
  await drag(side.nth(1),40,15,'right');
  for(const canvas of [side.first(),side.nth(1),page.locator('.vp-stage canvas').first()]){
    assert.ok(await canvas.evaluate(el=>['contextmenu','dragstart','auxclick','wheel'].every(type=>
      !el.dispatchEvent(type==='wheel'?new WheelEvent(type,{bubbles:true,cancelable:true}):new MouseEvent(type,{bubbles:true,cancelable:true})))));
  }
  await drag(page.locator('.view-split.cols'),-45,0);
  assert.equal(await angles.first().inputValue(),'正视');
  assert.equal(await wires.nth(1).getAttribute('aria-pressed'),'false');
  await checkControls();
  await page.waitForTimeout(400);
  await page.screenshot({path:path.join(root,'views.png')});
  const hold=async (canvas,key)=>{
    const b=await canvas.boundingBox();
    await page.mouse.move(b.x+55,b.y+95);
    await page.mouse.down({button:'right'});
    await page.keyboard.down(key);
    await page.waitForTimeout(260);
    await page.keyboard.up(key);
    await page.mouse.up({button:'right'});
    await page.waitForTimeout(320);
  };
  for(const n of [0,1,2]){
    const canvas=side.nth(n);
    const pixels=()=>canvas.evaluate(el=>el.toDataURL());
    const prior=await pixels();
    await hold(canvas,'d');
    assert.ok(prior!==await pixels(),'WASD in side view '+n);
    if(n===2)await page.getByText('回到镜头').click();
    else await page.locator('.side-view').nth(n).getByText('聚焦').click();
  }
  await page.getByLabel('时间标尺').click();
  await page.waitForTimeout(400);
  // Locate the bright red X arrow on the rendered gizmo, not an app test hook.
  const arrow=async n=>side.nth(n).evaluate(el=>{
    const {width:w,height:h}=el;
    const rgba=el.getContext('2d').getImageData(0,0,w,h).data;
    let tip;
    for(let y=10;y<h-10;y++)for(let x=5;x<w-5;x++){
      const i=(y*w+x)*4;
      if(rgba[i]>185 && rgba[i+1]<80 && rgba[i+2]<80 && (!tip || tip.x<x))tip={x,y};
    }
    return tip;
  });
  for(const n of [2,1]){
    const tip=await arrow(n);
    console.log('handle',n,tip);
    assert.ok(tip);
    const b=await side.nth(n).boundingBox();
    const prev=(await entity()).KeyframeMotion.clip;
    await page.mouse.move(b.x+tip.x-2,b.y+tip.y);
    await page.mouse.down();
    await page.mouse.move(b.x+tip.x+18,b.y+tip.y,{steps:5});
    await page.mouse.up();
    await page.waitForTimeout(500);
    const edited=await entity();
    assert.notEqual(prev,edited.KeyframeMotion.clip);
    assert.deepEqual(edited.Transform,base.Transform);
    assert.equal(JSON.parse(edited.KeyframeMotion.clip).keys.length,3);
  }
  const middle=page.locator('.seq-lane button').nth(1);
  await drag(middle,100,0);
  await page.waitForTimeout(400);
  assert.ok(JSON.parse((await entity()).KeyframeMotion.clip).keys[1].t>.5);
  await page.getByText('▶ 预览').click();
  await page.waitForTimeout(400);
  await page.getByText('还原',{exact:true}).click();
  await side.first().click({position:{x:20,y:80}});
  await page.waitForFunction(()=>window.__aige.state().selection.length===0);
  const rect=await side.first().boundingBox();
  await page.mouse.click(rect.x+rect.width/2,rect.y+rect.height/2);
  await page.waitForFunction(()=>window.__aige.state().selection.length===1);
  await page.getByText('Ball',{exact:true}).first().click();
  await page.getByText('＋ 添加关键帧动画').click();
  await page.waitForFunction(()=>document.querySelectorAll('.seq-clip').length===2);
  await page.locator('.seq-row.selected>button').click();
  assert.equal(await page.locator('.curves svg').count(),0);
  await page.getByRole('button',{name:'曲线',exact:true}).click();
  assert.equal(await page.locator('.curves svg').count(),3);
  await page.getByRole('button',{name:'曲线',exact:true}).click();
  await page.locator('.selected [data-key]').first().click({button:'right'});
  await page.getByText('复制帧',{exact:true}).click();
  await page.getByLabel('时间标尺').click();
  await page.keyboard.press('Control+v');
  await page.waitForFunction(()=>document.querySelectorAll('.selected [data-key]').length===3);
  await page.keyboard.press('Delete');
  await page.waitForFunction(()=>document.querySelectorAll('.selected [data-key]').length===2);
  await page.getByLabel('视口布局').selectOption('1');
  assert.deepEqual(errors,[]);
  console.log('Animation views passed');
} finally { console.log(errors); await browser.close();await client.close(); }
