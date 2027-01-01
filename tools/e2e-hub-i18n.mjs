// Start an isolated local Hub. No engine downloads or publishing.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)(process.argv[2] ?? 'playwright-core');
const home = fileURLToPath(new URL('../', import.meta.url));
const profile = mkdtempSync(path.join(tmpdir(), 'shanque-locale-'));
const port = String(18000 + Math.floor(Math.random() * 12000));
const origin = 'http://127.0.0.1:' + port;
const hub = spawn(process.execPath, [path.join(home, 'packages/cli/dist/aige.mjs'), 'launcher', '--port', port], {
  env: { ...process.env, AIGE_HOME: home, AIGE_USER_DIR: profile, AIGE_LAUNCHER_PORT: port },
  windowsHide: true, stdio: 'ignore',
});
let browser;
try {
  for (let i = 0; i < 100; ++i) {
    if (existsSync(path.join(profile, 'launcher.json')) && await fetch(origin + '/api/ping').then(r => r.ok).catch(() => false)) break;
    await delay(100);
  }
  assert.ok(existsSync(path.join(profile, 'launcher.json')));
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(origin);
  await page.getByText('我的工程', { exact: true }).waitFor();
  await page.fill('#search', '项目名');
  await page.click('#language');
  assert.equal(await page.inputValue('#search'), '项目名');
  assert.equal(await page.innerText('#heading'), 'My projects');
  await page.reload();
  await page.getByText('My projects', { exact: true }).waitFor();
  await page.click('#add');
  await page.fill('#project', 'relative');
  await page.click('#save');
  await page.locator('#error:not(:empty)').waitFor();
  assert.match(await page.innerText('#error'), /absolute path/);
  await page.click('#cancel');
  await page.click('#engines');
  assert.equal(await page.innerText('#heading'), 'Local engines');
  assert.doesNotMatch((await page.innerText('body')).replace('中文', '').replaceAll(home.slice(0, -1), ''), /[\u4e00-\u9fff]/);
  await page.click('#sites');
  assert.equal(await page.innerText('#heading'), 'Publish');
  const repo = page.locator('#list input').first();
  await repo.fill('local/draft');
  await page.click('#language');
  assert.equal(await repo.inputValue(), 'local/draft');
  assert.equal(await page.innerText('#heading'), '工坊发布');
  await page.goto(origin + '/?lang=en&keep=1');
  await page.getByText('My projects', { exact: true }).waitFor();
  assert.equal(new URL(page.url()).search, '?keep=1');
  assert.deepEqual(errors, []);
  console.log('Bilingual Hub checks passed');
} finally {
  await browser?.close();
  if (hub.exitCode === null && hub.signalCode === null) {
    const closed = once(hub, 'close');
    hub.kill();
    await closed;
  }
  rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
}
