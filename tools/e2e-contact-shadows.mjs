import { build } from 'esbuild';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const bundle = await build({
  stdin: { resolveDir: 'packages/runtime', contents: `
import * as T from 'three/webgpu';
import { contactScenePass } from './src/contact-shadows';
window.run = async (webgpu,perspective) => {
  const r = new T.WebGPURenderer({ forceWebGL: !webgpu, antialias:true });
  await r.init();
  if (webgpu && !r.backend.isWebGPUBackend) throw Error("WebGPU unavailable");
  r.setSize(256, 256);
  r.shadowMap.enabled = true;
  const scene = new T.Scene();
  const camera = perspective ? new T.PerspectiveCamera(28,1,.01,10) : new T.OrthographicCamera(-.5,.5,.5,-.5,.01,10);
  camera.position.set(0,2,0);
  camera.up.set(0,0,-1);
  camera.lookAt(0,0,0);
  const floor = new T.Mesh(new T.PlaneGeometry(2,2), new T.MeshStandardMaterial());
  floor.rotation.x = -Math.PI/2;
  floor.receiveShadow = true;
  const box = new T.Mesh(new T.BoxGeometry(.1,.08,.3), new T.MeshStandardMaterial());
  box.position.y = .04;
  box.castShadow = true;
  scene.add(floor, box, new T.AmbientLight(0xffffff,.2));
  const p = new T.RenderPipeline(r);
  const main = contactScenePass(scene,camera,true);
  p.outputNode = main.getTextureNode('output');
  const c = document.createElement('canvas').getContext('2d', {willReadFrequently:true});
  c.canvas.width = c.canvas.height = 256;
  const read = async () => {
    await new Promise(requestAnimationFrame);
    p.render();
    c.drawImage(r.domElement,0,0);
    return [102,153].map(x => c.getImageData(x,110,1,36).data.reduce((s,v,i)=>s+(i%4===0?v:0),0)/36);
  };
  const result = {};
  for (const Light of [T.DirectionalLight,T.PointLight,T.SpotLight]) {
    const lamp = new Light(0xffffff, 2);
    lamp.castShadow = true;
    // Exclude all geometry from the regular shadow map, isolating the contact term.
    lamp.shadow.camera.near = 5;
    lamp.shadow.camera.far = 10;
    lamp.shadow.camera.updateProjectionMatrix();
    scene.add(lamp);
    lamp.position.set(1,1,0);
    const right = await read();
    lamp.position.x = -1;
    const left = await read();
    box.castShadow = false;
    const off = await read();
    box.castShadow = true;
    result[lamp.type] = { right, left, off };
    scene.remove(lamp);
    lamp.dispose();
  }

  // Two opposing lights should leave both sides darker than the unoccluded floor.
  const a = new T.DirectionalLight(0xff0000, 2);
  const b = new T.DirectionalLight(0x0000ff, 2);
  for (const lamp of [a,b]) {
    lamp.castShadow = true;
    lamp.shadow.camera.near = 5;
    lamp.shadow.camera.updateProjectionMatrix();
    scene.add(lamp);
  }
  a.position.set(1,1,0);
  b.position.set(-1,1,0);
  await read();
  const sample = x => {
    const data = c.getImageData(x,110,1,36).data;
    return [0,1,2].map(k => data.reduce((sum,v,i) => sum+(i%4===k?v:0),0)/36);
  };
  const l = sample(102), h = sample(153);
  console.log('RGB',JSON.stringify([l,h]));
  if (!(l[0]+15<h[0] && h[2]+15<l[2] && l[1]===h[1])) throw Error('Per-light isolation failed: '+[l,h]);
  main.dispose();
  p.dispose();
  r.dispose();
  return result;
};` },
  bundle: true, write: false
});
const browser = await chromium.launch(process.argv.includes('--webgpu')
  ? { channel: 'msedge', args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] }
  : { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage();
  page.on('console', m => console.log(m.text().slice(0,1200)));
  await page.route("http://localhost/**", route => route.fulfill({contentType:"text/html",body:"<html></html>"}));
  await page.goto("http://localhost/");
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  for (const perspective of [false,true]) {
    const result = await page.evaluate(args => window.run(...args), [process.argv.includes('--webgpu'), perspective]);
    console.log(result);
    for (const {right,left,off} of Object.values(result)) {
      assert(right[0]+15 < right[1] && left[1]+15 < left[0]);
      assert(off[1] > left[1]+15 && Math.abs(off[0]-left[0]) < 3);
    }
  }
} finally { await browser.close(); }
