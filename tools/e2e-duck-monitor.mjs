import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const [project,pw='playwright-core',ip,shot]=process.argv.slice(2);
const {chromium}=createRequire(import.meta.url)(pw);
const {url}=JSON.parse(readFileSync(path.resolve(project,'.aige/session.json'),'utf8'));
const browser=await chromium.launch({channel:'msedge',headless:true});
try {
  const page=await browser.newPage({viewport:{width:1360,height:900}});
  page.setDefaultTimeout(8000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const f=page.frameLocator('iframe[title="山雀机器人实验室"]');
  const click=name=>f.getByRole('button',{name,exact:true}).click();
  const sample={seq:1,age:1,hz:100,online:true,raw:2048,angle:0,calibrated:false,
    imuSeq:1,imuHz:100,acc:[1,2,3],gyro:[4,5,6],gravity:[0,0,1]};
  let count=0,mode=ip?'real':'mock';
  await page.route('**/api/robotics/status?*',route=>{
    count++;
    assert.equal(route.request().method(),'GET');
    if(mode==='real')return route.continue();
    if(mode==='fail')return route.fulfill({status:502,body:'{}'});
    if(mode==='mock'){sample.seq++;sample.imuSeq++}
    return route.fulfill({json:sample});
  });
  await page.goto(url+'&robotics=1&lang=zh-CN');
  await click('实体设备');
  await f.getByLabel('IPv4').fill(ip||'192.168.1.7');
  await click('连接设备');
  await f.getByText('设备在线',{exact:true}).waitFor();
  await page.waitForTimeout(1800);
  const panel=f.locator('.dm');
  console.log((await panel.innerText()).slice(0,410));
  assert.ok(count>3);
  assert.equal(await panel.locator('svg path[stroke-width="2"]').count(),7);
  if(shot)await page.screenshot({path:shot});
  mode='freeze';
  await f.getByText('反馈过期',{exact:true}).waitFor();
  mode='fail';
  await f.getByText('连接失败，自动重试中').waitFor();
  mode='mock';
  await f.getByText('设备在线',{exact:true}).waitFor();
  await click('返回实验室');
  await page.waitForTimeout(300);
  const stopped=count;
  await page.waitForTimeout(500);
  assert.equal(count,stopped);
  assert.deepEqual(errors,[]);
  console.log('Monitor passed');
} finally {await browser.close()}
