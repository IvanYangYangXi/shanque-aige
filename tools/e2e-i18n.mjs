import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

// Run against a fresh, already open platformer-2d project. Use an isolated browser profile.
const [project, pw = 'playwright-core'] = process.argv.slice(2);
const { chromium } = createRequire(import.meta.url)(pw);
const { url } = JSON.parse(readFileSync(path.resolve(project, '.aige/session.json'), 'utf8'));
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--enable-unsafe-webgpu'] });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 870 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(15000);
  const language = page.getByTestId('language');
  const play = page.locator('.play');
  const search = page.locator('.outliner-search');
  await page.goto(url);
  await page.waitForSelector('.conn.open');
  assert.equal(await page.locator('html').getAttribute('lang'), 'zh-CN');
  await search.fill('Player');
  await page.locator('.outliner .name').filter({ hasText: /^Player$/ }).click();
  const canvas = await page.locator('.vp-stage canvas').first().elementHandle();
  await language.click();
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  assert.equal(await search.inputValue(), 'Player');
  assert.equal(await page.locator('.details input').first().inputValue(), 'Player');
  assert.ok(await canvas.evaluate(el => el.isConnected));
  assert.match(await play.innerText(), /Play/);
  await page.getByRole('button', { name: '+ Create', exact: true }).click();
  await page.getByRole('button', { name: 'Cube', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.reload();
  await page.waitForSelector('.conn.open');
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  await page.getByRole('button', { name: 'UI', exact: true }).click();
  await page.locator('.ui-left').getByText('Button', { exact: false }).first().waitFor();
  await page.getByRole('button', { name: 'Scene', exact: true }).click();
  for (const name of ['Tables', 'Workflow', 'History', 'Logs', 'Problems', 'Animation', 'Assets']) {
    await page.locator('.bottom .tabs').getByRole('button', { name, exact: true }).click();
    if (name === 'Tables') await page.locator('[data-cell="default.jumpSpeed"]').waitFor();
    await language.click();
    await language.click();
  }
  await play.click();
  await page.getByTestId('play-debug').waitFor();
  await language.click();
  assert.match(await play.innerText(), /停止/);
  assert.ok(await page.getByTestId('play-debug').isVisible());
  await play.click();
  await page.getByTestId('play-debug').waitFor({ state: 'hidden' });
  for (const width of [1440, 1024, 900, 768, 420, 375, 320]) {
    await page.setViewportSize({ width, height: 820 });
    for (let i = 0; i < 2; ++i) {
      await language.click();
      const bounds = await play.boundingBox();
      assert.ok(bounds.x + bounds.width <= width, 'Play button clipped at ' + width);
    }
  }
  assert.deepEqual(errors, []);
  console.log('Bilingual editor checks passed');
} finally {
  await browser.close();
}
