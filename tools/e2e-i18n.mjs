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
  const entry = new URL(url);
  entry.searchParams.set('lang', 'zh-CN');
  await page.goto(entry.href);
  await page.waitForSelector('.conn.open');
  assert.ok(!new URL(page.url()).searchParams.has('lang'));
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
    if (name === 'Workflow') {
      await page.locator('.wf-stage').first().waitFor();
      assert.doesNotMatch(await page.locator('.bottom').innerText(), /[\u4e00-\u9fff]/);
    }
    await language.click();
    await language.click();
  }
  await page.getByTestId('open-robotics').click();
  const lab = page.frameLocator('.robot-lab iframe');
  const clickLab = name => lab.getByRole('button', { name, exact: true }).click();
  await lab.getByText('17.32°', { exact: true }).waitFor();
  const checkLab = async () => assert.doesNotMatch((await lab.locator('main').innerText()).replace('中文', ''), /[\u4e00-\u9fff]/);
  await checkLab();
  await lab.locator('input[type=file]').setInputFiles({ name: 'bad.csv', mimeType: 'text/csv', buffer: Buffer.from('bad') });
  await lab.getByText(/CSV requires/).waitFor();
  await lab.getByTestId('language').click();
  await lab.getByText(/CSV 至少需要/).waitFor();
  await page.locator('html[lang="zh-CN"]').waitFor();
  await lab.getByTestId('language').click();
  await clickLab('Close');
  await clickLab('Batch tests');
  await clickLab('Run four checks');
  await lab.getByText('4 / 4 passed').waitFor();
  await checkLab();
  await clickLab('Live simulation');
  await clickLab('Step');
  await lab.getByTestId('steps').filter({ hasText: /^1$/ }).waitFor();
  await checkLab();
  await page.setViewportSize({ width: 375, height: 820 });
  await lab.getByTestId('language').click();
  await page.locator('html[lang="zh-CN"]').waitFor();
  await clickLab('单步');
  await lab.getByTestId('steps').filter({ hasText: /^2$/ }).waitFor();
  await page.setViewportSize({ width: 1440, height: 870 });
  await lab.getByTestId('language').click();
  await page.locator('html[lang="en"]').waitFor();
  await clickLab('‹ Editor');
  await page.locator('.robot-lab').waitFor({ state: 'detached' });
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
