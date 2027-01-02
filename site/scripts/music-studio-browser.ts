import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { build } from 'esbuild';
import { unzipSync } from 'fflate';
import { chromium, firefox, type Page } from 'playwright';

import { automatedBrowserOptions } from '../../scripts/ci/browser-profiles.ts';

const base = process.argv[2] ?? 'http://localhost:4321/ExoJS/tools/music-studio/';

const monitor = async (page: Page) => {
  await page.addInitScript(() => {
    const original = AudioNode.prototype.connect;
    const taps: AnalyserNode[] = [];
    const outputs = new WeakSet<AudioNode>();
    const active = new Set<AudioBufferSourceNode>();
    const pcm = new Float32Array(2048);
    const stats = { peak: 0, voices: 0, decoded: 0, lead: 0 };
    Object.assign(window, { stats });
    const start = AudioBufferSourceNode.prototype.start;

    AudioBufferSourceNode.prototype.start = function (...args) {
      stats.lead = Math.max(stats.lead, (args[0] ?? 0) - this.context.currentTime);
      active.add(this);
      stats.voices = Math.max(stats.voices, active.size);
      this.addEventListener('ended', () => active.delete(this), { once: true });
      start.apply(this, args);
    };

    const decode = BaseAudioContext.prototype.decodeAudioData;

    BaseAudioContext.prototype.decodeAudioData = function (...args) {
      const promise = decode.apply(this, args);
      void promise.then(buf => {
        stats.decoded += buf.numberOfChannels * buf.length * 4;
      });

      return promise;
    };

    AudioNode.prototype.connect = new Proxy(original, {
      apply(target, node, args) {
        if (args[0] instanceof AudioDestinationNode && !outputs.has(node)) {
          outputs.add(node);
          const analyser = node.context.createAnalyser();
          Reflect.apply(target, node, [analyser]);
          taps.push(analyser);
        }

        return Reflect.apply(target, node, args);
      },
    });
    setInterval(() => {
      for (const tap of taps) {
        tap.getFloatTimeDomainData(pcm);

        for (const n of pcm) {
          stats.peak = Math.max(stats.peak, Math.abs(n));
        }
      }
    }, 25);
  });
};

for (const type of [chromium, firefox]) {
  const browser = await type.launch(automatedBrowserOptions(type.name()));

  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
    const errors: string[] = [];
    page.on('pageerror', err => {
      errors.push(err.message);
    });
    page.on('dialog', dialog => dialog.accept());
    await monitor(page);
    const requested: string[] = [];
    page.on('request', req => {
      const path = new URL(req.url()).pathname;

      if (path.includes('/music/') && path.endsWith('.ogg')) {
        requested.push(path);
      }
    });
    await page.goto(base);
    await page.evaluate(() => document.querySelector('astro-dev-toolbar')?.remove());
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const play = page.locator('.play');

    const menu = async (name: string, item: string) => {
      await button(name).click();
      await page.getByRole('dialog', { name, exact: true }).getByRole('button', { name: item, exact: true }).click();
    };

    const fileMenu = (item: string) => menu('File', item);

    const exportAs = async (item: string) => {
      await fileMenu('Export…');
      await page.getByRole('dialog', { name: 'Export', exact: true }).getByRole('button', { name: item, exact: true }).click();
    };

    page.setDefaultTimeout(12000);
    await play.waitFor();
    const status = page.locator('.studio [role=status]');
    const initial = await page.evaluate(() =>
      performance.getEntriesByType('resource').reduce((n, r) => n + (r as PerformanceResourceTiming).transferSize, 0),
    );

    if (process.env.STUDIO_SHOTS) {
      await page.screenshot({ path: `${process.env.STUDIO_SHOTS}/${type.name()}-editor.png` });
    }

    await page.locator('.wave path[d]').waitFor({ state: 'attached' });
    assert.equal(requested.length, 1);
    const before = await page.locator('.note').count();
    await page.locator('.paper').click({ position: { x: 180, y: 900 } });
    assert.equal(await page.locator('.note').count(), before + 1);
    await button('Undo').click();
    assert.equal(await page.locator('.note').count(), before);
    await button('Redo').click();
    await fileMenu('Save');
    await status.getByText('Saved locally').waitFor();
    await button('Undo').click();
    await fileMenu('Reopen');
    await page.waitForFunction(count => document.querySelectorAll('.note').length === count, before + 1);
    await button('Track options 1').click();
    await button('Delete track').click();
    assert.equal(await page.locator('.head').count(), 4);
    await button('Undo').click();
    const start = Date.now();
    await play.click();
    await page.waitForFunction(() => Number(document.querySelector('meter')?.value) > 0.0001);
    const preparation = Date.now() - start;
    const loaded = [...requested];
    assert.ok(loaded.length > 1 && loaded.length < 48, JSON.stringify(loaded));
    assert.equal(new Set(loaded).size, 44);
    assert.ok(loaded.every(url => !/grand-|harp-|trumpet-/.test(url)));
    await page.waitForFunction(() => Reflect.get(window, 'stats').lead > 0.2);
    await play.click();
    await status.getByText('Paused').waitFor();
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const frozen = await page.locator('.studio output').textContent();
    await page.waitForTimeout(250);
    assert.equal(await page.locator('.studio output').textContent(), frozen);
    await play.click();
    await page.waitForTimeout(300);
    assert.notEqual(await page.locator('.studio output').textContent(), frozen);
    await page.getByLabel('Seek', { exact: true }).click({ position: { x: 280, y: 10 } });
    await button('Mixer').click();

    if (process.env.STUDIO_SHOTS) {
      await page.screenshot({ path: `${process.env.STUDIO_SHOTS}/${type.name()}.png` });
    }

    const stats = await page.evaluate(() => ({
      ...Reflect.get(window, 'stats'),
      webmcp: 'modelContext' in document || 'toolManager' in window,
      transfer: performance.getEntriesByType('resource').reduce((n, r) => n + (r as PerformanceResourceTiming).transferSize, 0),
    }));
    console.log(type.name(), { initial, preparation, ...stats });
    assert.ok(stats.peak > 0);
    assert.ok(stats.lead > 0.2, 'Studio should queue future attacks across short main-thread stalls');
    await button('Stop').click();
    const download = page.waitForEvent('download');
    await exportAs('ExoJS + TypeScript');
    const files = unzipSync(await readFile(await (await download).path()));
    assert.ok(Object.keys(files).some(key => key.endsWith('.ogg')));
    assert.ok(files['sources.json']);
    const app = await build({
      stdin: { contents: new TextDecoder().decode(files['main.ts']), loader: 'ts', resolveDir: process.cwd() },
      bundle: true,
      format: 'esm',
      write: false,
    });
    const consumer = await browser.newPage();
    await monitor(consumer);
    consumer.on('pageerror', err => {
      errors.push(err.message);
    });
    await consumer.route('**/*', route => {
      const file = new URL(route.request().url()).pathname.slice(1);
      const body = file === 'main.ts' ? app.outputFiles[0].contents : files[file];

      if (!body) {
        return route.abort();
      }

      const mime: Record<string, string> = { ts: 'text/javascript', html: 'text/html', wav: 'audio/wav', ogg: 'audio/ogg' };

      return route.fulfill({ body: Buffer.from(body), contentType: mime[file.split('.').pop() ?? ''] ?? 'application/json' });
    });
    await consumer.goto('http://localhost:9500/index.html');
    await consumer.locator('button').click();
    await consumer.waitForFunction(
      () => Reflect.get(window, 'stats').peak > 0 && document.querySelector('output')?.value.startsWith('playing'),
    );
    await consumer.waitForFunction(() => Reflect.get(window, 'stats').lead > 0.2);
    await consumer.getByLabel('State').selectOption({ index: 0 });
    const runtime = await consumer.evaluate(() => Reflect.get(window, 'stats'));
    console.log('Consumer', runtime);
    assert.ok(runtime.lead > 0.2, 'Exported playback should use the same scheduling window');
    await page.evaluate(() => {
      const port = Object.assign(new EventTarget(), { name: 'Test input', state: 'connected', connection: 'open' });
      Object.defineProperty(navigator, 'requestMIDIAccess', {
        value: Promise.resolve.bind(Promise, { inputs: new Map([['test', port]]) }),
      });
      Object.assign(window, { port });
    });
    await button('MIDI').click();
    await page.getByRole('dialog', { name: 'MIDI', exact: true }).getByRole('button', { name: 'Connect', exact: true }).click();
    await status.getByText('Test input').waitFor();
    await page.keyboard.press('Escape');
    await button('Instrument').click();
    const preset = page.getByLabel('Preset', { exact: true });
    const grandPattern = '**/music/grand-*.ogg';
    let resume!: () => void;
    const hold = new Promise<void>(resolve => {
      resume = resolve;
    });
    await page.route(grandPattern, async route => {
      await hold;
      await route.continue();
    });
    const firstGrand = page.waitForRequest(grandPattern);
    await preset.selectOption('Grand');
    await firstGrand;
    const lastUpright = page.waitForRequest('**/music/upright-96-0.ogg');
    await preset.selectOption('Upright');
    resume();
    await lastUpright;
    await page.unrouteAll({ behavior: 'wait' });
    assert.ok(requested.filter(path => path.includes('/grand-')).length <= 4, 'The discarded preset continued to load');
    await preset.selectOption('Flute');
    await page.locator('.wave path[d]').waitFor({ state: 'attached' });
    await button('Record').click();
    await play.click();
    await status.getByText('playing').waitFor();
    const send = (data: number[]) =>
      page.evaluate(
        message => Reflect.get(window, 'port').dispatchEvent(Object.assign(new Event('midimessage'), { data: Uint8Array.from(message) })),
        data,
      );
    const beforeRecord = await page.locator('.note').count();
    const key = Number((await page.locator('.note').first().getAttribute('aria-label'))?.split(' ')[1]);
    await send([144, key, 94]);
    await send([176, 64, 127]);
    await send([128, key, 0]);
    assert.equal(await page.locator('.note').count(), beforeRecord);
    await send([176, 64, 0]);
    await page.waitForFunction(count => document.querySelectorAll('.note').length === count, beforeRecord + 1);
    await page.evaluate(() => {
      const port = Reflect.get(window, 'port');
      port.state = 'disconnected';
      port.dispatchEvent(new Event('statechange'));
    });
    await status.getByText('MIDI disconnected').waitFor();
    await button('Stop').click();
    const portable = page.waitForEvent('download');
    await fileMenu('Project JSON');
    const project = JSON.parse(await readFile(await (await portable).path(), 'utf8'));
    const clip = project.tracks[0].clips[0];
    clip.notes = Array.from({ length: 2000 }, (_, i) => clip.notes[i % clip.notes.length]);
    const expectedNotes = project.tracks[0].clips.reduce((total: number, item: { notes: unknown[] }) => total + item.notes.length, 0);
    const time = Date.now();
    await page
      .getByLabel('Open', { exact: true })
      .setInputFiles({ name: 'large.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)) });
    await page.waitForFunction(count => document.querySelectorAll('.note').length === count, expectedNotes);
    console.log(`Import to ${expectedNotes} note elements (ms)`, Date.now() - time);
    await page.setViewportSize({ width: 430, height: 860 });
    assert.ok(await play.isVisible());
    await page.setViewportSize({ width: 1440, height: 940 });
    await fileMenu('New project');
    await preset.selectOption('Grand');
    await page.locator('.paper').click({ position: { x: 180, y: 900 } });
    await play.click();
    await fileMenu('The Death of Åse');
    await play.click();
    await status.getByText('playing').waitFor();
    await button('Stop').click();
    await fileMenu('New project');
    await preset.selectOption('Grand');
    await page.locator('.paper').click({ position: { x: 180, y: 900 } });
    await play.click();
    await status.getByText('playing').waitFor();
    await button('Stop').click();
    const grand = page.waitForEvent('download');
    await exportAs('ExoJS + TypeScript');
    const exported = unzipSync(await readFile(await (await grand).path()));
    assert.match(new TextDecoder().decode(exported['NOTICE.txt']), /Alexander Holm/);
    assert.equal(Object.keys(exported).filter(k => k.endsWith('.ogg')).length, 32);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
