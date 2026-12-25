import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';

import { unzipSync } from 'fflate';
import { chromium, firefox } from 'playwright';

import type { Command } from '../src/music/commands';
import type { Project } from '../src/music/project';

const url = process.argv[2] ?? 'http://localhost:4392/ExoJS/tools/music-studio/';
const evidence = process.env.STUDIO_WORKFLOW;

for (const type of [chromium, firefox]) {
  const mcp = type === chromium;
  const record = mcp && evidence;
  const browser = await type.launch({ args: mcp ? ['--enable-blink-features=WebMCP'] : [] });
  const size = { width: 1440, height: 900 };
  const page = await browser.newPage({
    viewport: size,
    colorScheme: 'dark',
    hasTouch: true,
    recordVideo: record ? { dir: record, size } : undefined,
  });

  try {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('dialog', d => void d.accept());
    await page.addInitScript(() => {
      const starts: number[] = [];
      Object.assign(window, { starts });
      const play = AudioBufferSourceNode.prototype.start;

      AudioBufferSourceNode.prototype.start = function (...args: Parameters<typeof play>) {
        starts.push(args[0] ?? 0);

        return Reflect.apply(play, this, args);
      };
    });
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const input = (name: string) => page.getByLabel(name, { exact: true });
    const press = (key: string) => page.keyboard.press(key);
    const clip = page.locator('.clip'),
      track = page.locator('.track-name'),
      note = page.locator('.note');
    const selected = (type: string) => page.locator(`.${type}[aria-pressed=true]`).count();

    const shot = async (name: string) => {
      if (record) {
        await page.screenshot({ path: `${record}/${name}.png` });
        await page.waitForTimeout(500);
      }
    };

    const waitState = async (name: string) =>
      page.waitForFunction(value => document.querySelector('[role=status]')?.textContent?.toLowerCase() === value, name);
    const calls: unknown[] = [];

    const call = async ({ name, ...args }: Command) => {
      const result = await page.evaluate(
        async ({ name, args }) => {
          const api = (
            document as Document & {
              modelContext: {
                getTools(): Promise<Array<{ name: string }>>;
                executeTool(t: { name: string }, input: string): Promise<string>;
              };
            }
          ).modelContext;
          const tool = (await api.getTools()).find(t => t.name === name);

          if (!tool) {
            throw Error(`Missing ${name}`);
          }

          return JSON.parse(await api.executeTool(tool, JSON.stringify(args)));
        },
        { name, args },
      );
      calls.push({ name, args, result });

      return result;
    };

    await page.goto(url);
    await clip.first().waitFor();
    await input('Project name').focus();
    await press('Space');
    await press('Escape');
    await input('BPM').focus();
    await press('Space');
    await press('Control+d');
    assert.equal(await clip.count(), 15);
    assert.ok(await button('Play').isVisible());
    await track.first().click();
    await track.nth(2).click({ modifiers: ['Control'] });
    assert.equal(await selected('track-name'), 2);
    await press('Control+d');
    assert.equal(await track.count(), 7);
    await press('Control+z');
    assert.equal(await track.count(), 5);
    await clip.first().click();
    await clip.nth(4).click({ modifiers: ['Control'] });
    assert.equal(await selected('clip'), 2);
    await shot('selected');
    await press('Control+d');
    assert.equal(await clip.count(), 17);
    await shot('duplicate');
    await press('Control+z');
    assert.equal(await clip.count(), 15);
    await press('Control+Shift+z');
    assert.equal(await clip.count(), 17);
    await press('Control+z');
    await clip.first().click();
    await clip.nth(4).click({ modifiers: ['Shift'] });
    assert.equal(await selected('clip'), 4);
    await press('Control+x');
    assert.equal(await clip.count(), 11);
    await press('Control+z');
    await button('Add to selection').tap();
    await clip.first().tap();
    await clip.nth(3).tap();
    assert.equal(await selected('clip'), 2);
    await button('Add to selection').tap();
    await press('Escape');
    await clip.first().click();
    await note.first().click();
    await note.nth(2).click({ modifiers: ['Control'] });
    assert.equal(await selected('note'), 2);
    await press('Escape');
    await note.first().focus();
    await press('Enter');
    await note.nth(2).focus();
    await press('Shift+Enter');
    assert.equal(await selected('note'), 3);
    await press('Control+c');
    const count = await note.count();
    await press('Control+v');
    assert.equal(await note.count(), count + 3);
    await press('Control+z');
    await press('Space');
    await waitState('playing');
    await press('Space');
    await waitState('paused');
    await press('Space');
    await waitState('playing');
    await button('Stop').click();
    await button('Select time').click();
    const rect = await page.locator('.rail').first().boundingBox();
    assert.ok(rect);
    const z = Number(await input('Arrangement zoom').inputValue());
    await page.mouse.move(rect.x + z, rect.y + 18);
    await page.mouse.down();
    await page.mouse.move(rect.x + z * 2.25, rect.y + rect.height + 20, { steps: 8 });
    await page.mouse.up();
    assert.equal(await page.locator('.rail .time-band').count(), 2);
    const hovered = page.locator('.rail .time-tool').nth(1);
    assert.equal(await hovered.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
    await shot('slice');
    await page.evaluate(() => {
      (window as Window & { starts?: number[] }).starts!.length = 0;
    });
    await press('Space');
    await waitState('playing');
    await waitState('ended');
    const sliceStarts = await page.evaluate(() => (window as Window & { starts?: number[] }).starts!);
    assert.equal(sliceStarts.length, 4);
    await press('Shift+l');
    assert.equal(await button('Loop').first().getAttribute('aria-pressed'), 'true');
    await press('Space');
    await waitState('playing');
    await page.waitForTimeout(1800);
    assert.ok(await button('Pause').isVisible());
    await button('Stop').click();

    if (mcp) {
      const state = await call({ name: 'get_project_summary' });
      assert.deepEqual(state.selection, { kind: 'time', start: 1, end: 2.25, tracks: [0, 1] });
      assert.deepEqual(state.loop, { enabled: false, start: 0, end: 96 });
      assert.equal(state.repeatSelection, true);
    }

    await press('Control+l');
    await button('Select time').click();
    await press('Control+s');
    await page.getByText('Saved locally', { exact: true }).first().waitFor();
    await button('Project').click();
    await button('Reopen').click();
    await page.locator('.loop-range').waitFor();
    assert.equal(await page.locator('.time-band').count(), 0);
    await shot('reopened');
    assert.equal(Number(await input('Arrangement zoom').inputValue()), z);
    const ruler = await button('Seek').boundingBox();
    assert.ok(ruler);
    await page.mouse.move(ruler.x + z * 2.25, ruler.y + 5);
    await page.mouse.down();
    await page.mouse.move(ruler.x + z * 3.25, ruler.y + 5, { steps: 5 });
    await page.mouse.up();
    await button('Loop range').click();
    assert.equal(Number(await input('Out').inputValue()), 3.25);
    await press('Escape');
    await press('Control+z');
    await press('Control+Shift+l');
    assert.equal(await page.locator('.loop-range').count(), 0);
    await press('Control+z');
    await page.locator('.loop-range').waitFor();

    if (mcp) {
      const state = await call({ name: 'get_project_summary' });
      assert.deepEqual(state.loop, { enabled: true, start: 1, end: 2.25 });
      assert.equal(state.selection.kind, 'none');
      assert.equal(state.repeatSelection, false);
      await assert.rejects(call({ name: 'select_time', first: 0, last: 50, start: 0, end: 4 }));
      await assert.rejects(call({ name: 'select_clip', track: 0, clip: 0, mode: 'unknown' }));
      const pattern = () => call({ name: 'inspect_pattern', track: 0, clip: 1, offset: 0 });
      const before = (await pattern()).count;
      await call({ name: 'select_note', track: 0, clip: 1, index: 0, mode: 'replace' });
      await call({ name: 'edit_selection', action: 'copy' });
      await call({ name: 'select_time', first: 0, last: 0, start: 40, end: 42 });
      await call({ name: 'edit_selection', action: 'paste' });
      assert.equal((await pattern()).count, before + 1);
      const inserted = await call({ name: 'inspect_note', track: 0, clip: 1, index: before });
      assert.equal(inserted.beat, 8);
      assert.equal(inserted.playback.beat, 40);
      await call({ name: 'undo' });
      await call({ name: 'select_time', first: 0, last: 0, start: 40, end: 41 });
      await call({ name: 'repeat_selection', enabled: true });
      await page.evaluate(() => {
        const port = Object.assign(new EventTarget(), { name: 'Test input', state: 'connected', connection: 'open' });
        Object.defineProperty(navigator, 'requestMIDIAccess', {
          value: Promise.resolve.bind(Promise, { inputs: new Map([['test', port]]) }),
        });
        Object.assign(window, { port });
      });
      await button('MIDI').click();
      await waitState('test input');
      await button('Record').click();
      await call({ name: 'playback_control', action: 'play' });
      await page.evaluate(async key => {
        for (const status of [144, 128]) {
          if (status === 128) {
            await new Promise(resolve => setTimeout(resolve, 1350));
          }

          Reflect.get(window, 'port').dispatchEvent(Object.assign(new Event('midimessage'), { data: Uint8Array.of(status, key, 90) }));
        }
      }, inserted.note);
      await call({ name: 'playback_control', action: 'stop' });
      const recorded = await call({ name: 'inspect_note', track: 0, clip: 1, index: before });
      assert.ok(Math.abs(recorded.playback.beat + recorded.duration - 41) < 1e-6);
      await button('MIDI').click();
      await call({ name: 'undo' });
      await call({ name: 'select_clip', track: 0, clip: 0, mode: 'replace' });
      await call({ name: 'select_clip', track: 2, clip: 0, mode: 'toggle' });
      await call({ name: 'seek', beat: 0.625 });
      await call({ name: 'edit_selection', action: 'split' });
      assert.equal(await clip.count(), 17);
      await shot('webmcp-split');
      await call({ name: 'undo' });
      await call({ name: 'set_tempo_point', beat: 1.5, bpm: 75 });
      await call({ name: 'set_expression', beat: 0, track: 0, value: 0.45, transition: 2 });
      await call({ name: 'select_track', track: 0, mode: 'replace' });
      await button('Expression and tempo').click();
      await input('Automation point').selectOption('0');
      assert.equal(await input('Target %').inputValue(), '45');
      await shot('expression');
      await press('Escape');
      await call({ name: 'set_loop', enabled: true, start: 1, end: 2.25 });
      await call({ name: 'seek', beat: 0 });
      await page.evaluate(() => {
        (window as Window & { starts?: number[] }).starts!.length = 0;
      });
      await call({ name: 'playback_control', action: 'play' });
      await page.waitForFunction(() => new Set((window as Window & { starts?: number[] }).starts).size >= 6);
      await shot('looping');
      await call({ name: 'playback_control', action: 'stop' });
      const starts = await page.evaluate(() => (window as Window & { starts?: number[] }).starts!);
      const unique = [...new Set(starts)].sort((a, b) => a - b);
      const relative = unique.slice(0, 6).map(x => Number((x - unique[0]).toFixed(5)));
      assert.deepEqual(relative, [0, 1.2, 2.2, 2.4, 3.4, 3.6]);
      await call({ name: 'select_time', first: 1, last: 3, start: 3, end: 5 });
      await call({ name: 'repeat_selection', enabled: true });
      const download = page.waitForEvent('download');
      await button('Export').click();
      await button('ExoJS + TypeScript').click();
      const zip = unzipSync(await readFile(await (await download).path()));
      const asset = (name: string) => JSON.parse(new TextDecoder().decode(zip[`assets/${name}`]));
      const timeline = asset('music.audio-timeline.json');
      const score = asset('score.sequence.json');
      assert.deepEqual(timeline.loop, { start: 1, end: 2.25 });
      assert.equal(score.tempo[1].bpm, 75);
      assert.equal(score.tracks[0].controls[0].expression, 0.45);
      const file = page.waitForEvent('download');
      await call({ name: 'export_project' });
      const project = JSON.parse(await readFile(await (await file).path(), 'utf8')) as Project;
      assert.deepEqual([project.start, project.end, project.loop], [1, 2.25, true]);
      assert.ok(!('selection' in project));

      if (record) {
        await writeFile(`${record}/workflow.json`, JSON.stringify({ calls, relative, sliceStarts, exportedLoop: timeline.loop }, null, 2));
      }
    }

    assert.deepEqual(errors, []);
    console.log(
      type.name(),
      'selection, clipboard, history, audition, save/reopen passed',
      mcp ? 'WebMCP and fractional loop export passed' : '',
    );
  } finally {
    await page.close();
    await browser.close();
  }
}
