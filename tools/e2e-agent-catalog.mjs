// node tools/e2e-agent-catalog.mjs [--root 测试项目父目录]，使用 PLAYWRIGHT_CORE 或本地 playwright-core。
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { parseArgs } from 'node:util';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const { values } = parseArgs({ options: { root: { type: 'string' } } });
const root = values.root ? path.resolve(values.root) : mkdtempSync(path.join(tmpdir(), 'aige-catalog-'));
mkdirSync(root, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const client = new Client({ name: 'aige-catalog-test', version: '1' });
const command = process.execPath;
const args = [path.resolve(import.meta.dirname, '../packages/cli/bin/aige.mjs'), 'mcp', '--projects-root', root];
await client.connect(new StdioClientTransport({ command, args, stderr: 'ignore' }));
let browser;
try {
  const call = async (name, params) => {
    const reply = await client.callTool({ name, arguments: params });
    const result = JSON.parse(reply.content.find(c => c.type === 'text').text);
    assert.ok(result.ok, result.error?.message);
    return result.data;
  };
  const created = await call('project_create', { name: 'catalog-' + Date.now() });
  const url = new URL((await call('project_open', { path: created.path })).url);
  url.searchParams.set('noguide', '1');
  browser = await chromium.launch({ channel: 'msedge', args: ['--disable-features=WebGPU', '--use-angle=swiftshader'] });
  for (const en of [false, true]) {
    if (en) {
      const add = ['@aige/mod-levelkit'];
      const { token } = await call('module_manage', {action: 'preview', add});
      await call('module_manage', {action: 'apply', add, token});
    }
    const page = await browser.newPage({ viewport: { width: en ? 600 : 1280, height: 800 } });
    // Exercise copying without accessing the desktop clipboard.
    await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async text => { window.testPrompt = text; } },
    }));
    url.searchParams.set('lang', en ? 'en' : 'zh-CN');
    await page.goto(url.href);
    await page.waitForSelector('.conn.open');
    page.setDefaultTimeout(5000);
    if (en) await page.locator('.more-button').click();
    await page.getByTitle(en ? 'Help' : '帮助', { exact: true }).click();
    await page.getByText(en ? 'AI Skills' : 'AI 技能库', { exact: true }).first().click();
    const dialog = page.locator('dialog.agent-catalog');
    await dialog.waitFor();
    if (en) await dialog.getByText('mod-levelkit-routes', {exact: true}).waitFor();
    assert.equal(await dialog.locator('article').count(), en ? 33 : 32);
    assert.ok(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth));
    await dialog.getByRole('button', { name: en ? /^Art / : /^美术 / }).click();
    assert.equal(await dialog.locator('article').count(), en ? 6 : 5);
    await dialog.getByRole('searchbox').fill(en ? '地编' : 'terrain');
    assert.equal(await dialog.locator('code').textContent(), 'aige-terrain');
    await dialog.getByRole('searchbox').clear();
    await dialog.getByRole('button', { name: en ? /^Design / : /^策划 / }).click();
    await dialog.getByRole('searchbox').fill('aige-design-');
    assert.equal(await dialog.locator('article').count(), 20);
    await dialog.getByRole('searchbox').fill(en ? '三选一' : 'pick three');
    await dialog.locator('article button').click();
    assert.ok((await page.evaluate(() => window.testPrompt)).includes('skill_read(name="aige-design-pick-three")'));
    await dialog.getByRole('searchbox').fill('no-such-entry');
    assert.equal(await dialog.locator('article').count(), 0);
    await dialog.locator('header button').click();
    await dialog.waitFor({ state: 'detached' });
    await page.close();
  }
  console.log('AI catalog: Chinese, English, narrow layout, roles, search and copy passed');
} finally {
  await browser?.close();
  await client.close();
}
