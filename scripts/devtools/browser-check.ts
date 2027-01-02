import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { chromium } from 'playwright';

import { automatedBrowserOptions, browserProfile, CHROMIUM_WEBGL2_ARGS } from '../ci/browser-profiles.ts';
import type { evidence } from './decode.ts';
import { channel } from './protocol.ts';

const server = spawn(process.execPath, ['--import', 'tsx', 'scripts/devtools/build.ts', '--serve'], {
  stdio: ['ignore', 'pipe', 'inherit'],
});
const base = 'http://127.0.0.1:8177/';
const output = '.workspace/devtools/';
const gpu = process.argv.includes('--webgpu');
const executablePath = process.env['EXOJS_CHROMIUM'];
const profile = browserProfile(gpu ? 'chromium-webgpu' : 'chromium-webgl2', process.env);
const args = [...(profile.launchOptions.args ?? [])];

if (process.env['EXOJS_SINGLE_PROCESS'] === '1') {
  args.push('--single-process', '--no-zygote', '--enable-unsafe-swiftshader');
}

// Exercise the packaged MV3 relay with a disposable profile. Only the DevTools
// host's inspected tab ID and visibility event are supplied by the harness.
const checkRelay = async () => {
  const dir = resolve(output, 'chrome');
  const context = await chromium.launchPersistentContext(
    '',
    automatedBrowserOptions('chromium', {
      channel: 'chromium',
      args: [
        ...CHROMIUM_WEBGL2_ARGS,
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        `--disable-extensions-except=${dir}`,
        `--load-extension=${dir}`,
      ],
    }),
  );

  try {
    context.setDefaultTimeout(10000);
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    const page = await context.newPage();
    await page.goto(`${base}?reduced`);
    await page.getByText('WebGL2', { exact: true }).waitFor();
    const tabId = await worker.evaluate(async () => {
      interface Tabs {
        query(filter: { active: boolean }): Promise<Array<{ id: number }>>;
      }
      const { tabs } = (globalThis as unknown as { chrome: { tabs: Tabs } }).chrome;

      return (await tabs.query({ active: true }))[0]!.id;
    });
    const panel = await context.newPage();
    const errors: string[] = [];
    panel.on('pageerror', error => errors.push(error.message));
    await panel.addInitScript(id => {
      const globals = globalThis as unknown as { chrome: object; browser?: object };
      Object.assign(globals.browser ?? globals.chrome, { devtools: { inspectedWindow: { tabId: id } } });
    }, tabId);
    await panel.goto(new URL('panel.html', worker.url()).href);
    const bus = await panel.evaluateHandle(name => new BroadcastChannel(name), channel + tabId);
    await bus.evaluate(port => port.postMessage(true));
    await page.bringToFront();
    await panel.locator('.row.selected').waitFor();
    await panel.getByRole('button', { name: 'Capture frame' }).click();
    await panel.getByText('Next capture').waitFor();
    await panel.screenshot({ path: `${output}relay.png` });
    await page.reload();
    await page.getByText('WebGL2', { exact: true }).waitFor();
    await panel.getByRole('button', { name: 'Reconnect' }).click();
    await page.bringToFront();
    await panel.locator('.row.selected').waitFor();
    await bus.evaluate(port => port.postMessage(false));
    await panel.locator('.row.selected').waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
    console.log('Chromium MV3 relay passed capture, page reload, reconnect and detach');
  } finally {
    await context.close();
  }
};

try {
  const ready = new Promise<void>(resolve =>
    server.stdout.on('data', data => {
      if (String(data).includes(base)) {
        resolve();
      }
    }),
  );
  await Promise.race([
    ready,
    once(server, 'exit').then(() => {
      throw new Error('Demo server exited');
    }),
  ]);
  const chrome = JSON.parse(readFileSync(`${output}chrome/manifest.json`, 'utf8'));
  const firefox = JSON.parse(readFileSync(`${output}firefox/manifest.json`, 'utf8'));

  for (const manifest of [chrome, firefox]) {
    assert.equal(manifest.manifest_version, 3);
    assert.deepEqual(manifest.content_scripts[0].matches, ['http://127.0.0.1/*', 'http://localhost/*']);
    assert(!manifest.permissions && !manifest.host_permissions);
  }

  assert.equal(chrome.background.service_worker, firefox.background.scripts[0]);

  for (const file of ['panel.js', 'content.js', 'background.js', 'devtools.js']) {
    assert(readFileSync(`${output}chrome/${file}`).equals(readFileSync(`${output}firefox/${file}`)));
  }

  if (process.argv.includes('--extension')) {
    await checkRelay();
  }

  const browser = await chromium.launch(
    automatedBrowserOptions('chromium', {
      ...profile.launchOptions,
      ...(executablePath ? { executablePath } : {}),
      headless: profile.headless,
      args,
    }),
  );

  try {
    const page = await browser.newPage({ viewport: { width: 1380, height: 912 } });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const startupErrors: string[] = [];
    page.on('console', message => {
      if (message.type() === 'error' && startupErrors.length < 10) {
        startupErrors.push(message.text());
      }
    });
    const backend = gpu ? 'webgpu' : 'webgl2';
    const btn = (name: string) => page.getByRole('button', { name, exact: true }).first();
    const detail = page.locator('.detail');
    await page.goto(`${base}?panel&reduced&backend=${backend}`);

    try {
      const status = page.locator('#backend');
      await status.filter({ hasText: /WebGPU|WebGL2/ }).waitFor();
      assert.equal(await status.innerText(), gpu ? 'WebGPU' : 'WebGL2');
      const selection = page.locator('.row.selected');
      await selection.or(page.locator('#inspector .empty button')).first().waitFor();
      assert(await selection.isVisible(), 'Inspector disconnected before the first sample');
    } catch (error) {
      console.error(backend, 'inspector startup failed', errors, startupErrors);
      await page.screenshot({ path: `${output + backend}-startup.png`, timeout: 5000 }).catch(() => undefined);

      throw error;
    }

    await page.getByRole('searchbox').fill('Wake 638');
    await page.getByRole('searchbox').press('Enter');
    await detail.locator('h2').filter({ hasText: 'Wake 638' }).waitFor();
    assert((await page.locator('.row').count()) <= 100);
    await page.getByRole('searchbox').fill('Kestrel');
    await page.getByRole('searchbox').press('Enter');
    await detail.locator('h2').filter({ hasText: 'Kestrel' }).waitFor();
    await btn('Network').click();
    await btn('Mobile').click();
    await detail.getByText(/85 ± 45/).waitFor();
    await btn('Request boost').click();
    await detail.getByText(/server disallowed boost/i).waitFor();
    await btn('Capture frame').click();
    await detail.getByText('Next capture').waitFor();
    await btn('Run sonar').click();
    await page
      .locator('.foot')
      .getByText(/1[2-9] spatial draws/)
      .waitFor();
    await btn('Capture frame').click();
    await detail.getByText(/B − A/).waitFor();
    const download = page.waitForEvent('download');
    await btn('Export JSON').click();
    const data = readFileSync(await (await download).path(), 'utf8');
    const [a, b] = JSON.parse(data) as [ReturnType<typeof evidence>, ReturnType<typeof evidence>];
    assert.equal(a.backend, backend);
    assert.equal(a.selected, b.selected);
    assert(b.frame > a.frame);
    assert.equal(a.passes.length, 1);
    assert.equal(b.passes.length, 2);
    assert(b.estimatedBytes > a.estimatedBytes);
    assert(b.network?.peers[1]?.last);
    assert(!/Manta|Kestrel|Harbor|Sonar|http:/.test(data));
    writeFileSync(`${output + backend}.json`, data);
    await page.screenshot({ path: `${output + backend}-desktop.png` });
    await btn('Pause sonar').click();
    await btn('Resources').click();
    await detail.getByText(/still owns/).waitFor();
    await btn('Release target').click();
    await detail.getByText(/still owns/).waitFor({ state: 'detached' });
    await page
      .locator('.foot')
      .getByText(`${(a.estimatedBytes / 1048576).toFixed(2)} MiB backend est.`, { exact: true })
      .waitFor();
    await btn('Network').click();
    await btn('Disconnect').click();
    await btn('Reconnect').click();
    await btn('Disconnect').waitFor();
    await page.setViewportSize({ width: 390, height: 824 });
    await btn('Tree').click();
    await page.getByRole('searchbox').waitFor();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: `${output + backend}-compact.png` });
    await page.goto(`${base}?off&reduced&backend=${backend}`);
    await page
      .locator('#backend')
      .filter({ hasText: gpu ? 'WebGPU' : 'WebGL2' })
      .waitFor();
    assert(await page.locator('#inspector').isHidden());
    assert.deepEqual(errors, []);
    console.log(backend, 'embedded UI passed', a.frame, b.frame, a.estimatedBytes, b.estimatedBytes);
  } finally {
    await browser.close();
  }
} finally {
  server.kill();
}
