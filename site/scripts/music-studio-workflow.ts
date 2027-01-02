import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';

import { unzipSync } from 'fflate';
import { chromium, firefox } from 'playwright';

import { automatedBrowserOptions } from '../../scripts/ci/browser-profiles.ts';
import type { Command } from '../src/music/commands';
import type { Project } from '../src/music/project';

const url = process.argv[2] ?? 'http://localhost:4392/ExoJS/tools/music-studio/';
const evidence = process.env.STUDIO_WORKFLOW;

for (const type of [chromium, firefox]) {
  const mcp = type === chromium;
  const record = mcp && evidence;
  const browser = await type.launch(automatedBrowserOptions(type.name(), { args: mcp ? ['--enable-blink-features=WebMCP'] : [] }));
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

    // Drag Arrangement ruler to create authored loop [1, 2.25] (zoomed in so 1.25 beats is crisp)
    await button('Zoom in').click();
    await button('Zoom in').click();
    await button('Zoom in').click();
    await button('Zoom in').click();
    await button('Zoom in').click();
    await button('Zoom in').click();
    const z = Number(await input('Timeline zoom').inputValue());
    const ruler0 = await button('Seek').boundingBox();
    assert.ok(ruler0);
    await page.mouse.move(ruler0.x + z * 1, ruler0.y + 12);
    await page.mouse.down();
    await page.mouse.move(ruler0.x + z * 2.25, ruler0.y + 12, { steps: 6 });
    await page.mouse.up();
    await press('Control+s');
    await page.getByText('Saved locally', { exact: true }).first().waitFor();
    await button('File').click();
    await button('Reopen').click();
    await page.locator('.loop-range').waitFor();
    await shot('reopened');
    assert.equal(Number(await input('Timeline zoom').inputValue()), z);
    const ruler = await button('Seek').boundingBox();
    assert.ok(ruler);
    await page.mouse.move(ruler.x + z * 2.25, ruler.y + 12);
    await page.mouse.down();
    await page.mouse.move(ruler.x + z * 3.25, ruler.y + 12, { steps: 5 });
    await page.mouse.up();
    await button('Loop range').click();
    assert.equal(Number(await input('Out').inputValue()), 3.25);
    await press('Escape');
    await press('Control+z');
    await press('Control+Shift+l');
    assert.equal(await page.locator('.loop-range[data-active="true"]').count(), 0);
    await press('Control+z');
    await page.locator('.loop-range[data-active="true"]').waitFor();

    if (mcp) {
      const state = await call({ name: 'get_project_summary' });
      assert.deepEqual(state.loop, { enabled: true, start: 1, end: 2.25 });
      await call({ name: 'select_time', start: 1, end: 2.25, first: 0, last: 1 });
      await call({ name: 'repeat_selection', enabled: true });
      const withTemp = await call({ name: 'get_project_summary' });
      assert.deepEqual(withTemp.selection, { kind: 'time', start: 1, end: 2.25, tracks: [0, 1] });
      assert.equal(withTemp.repeatSelection, true);
      await call({ name: 'edit_selection', action: 'clear' });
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
      await page.getByRole('dialog', { name: 'MIDI', exact: true }).getByRole('button', { name: 'Connect', exact: true }).click();
      await waitState('test input');
      await page.keyboard.press('Escape');
      await button('Record').click();
      await call({ name: 'playback_control', action: 'audition' });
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
      await page.getByRole('dialog', { name: 'MIDI', exact: true }).getByRole('button', { name: 'Disconnect', exact: true }).click();
      await page.keyboard.press('Escape');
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
      const starts = await page.evaluate(() => [...(window as Window & { starts?: number[] }).starts!]);
      const unique = [...new Set(starts)].sort((a, b) => a - b);
      const relative = unique.slice(0, 6).map(x => Number((x - unique[0]).toFixed(5)));
      assert.deepEqual(relative, [0, 1.2, 2.2, 2.4, 3.4, 3.6]);

      // Selection vs transport independence: WebMCP select_time, subsequent live edit resync, Pause/Play, and Stop/Play
      // must ALL stay governed by the authored project/loop; only explicit playback_control audition uses an audition crop!
      await call({ name: 'select_time', first: 1, last: 3, start: 6, end: 8 });
      const duringPlaySel = (await call({ name: 'inspect_selection' })) as { playing: string; beat: number };
      assert.equal(duringPlaySel.playing, 'playing', 'WebMCP select_time must not stop active playback');
      assert.ok(duringPlaySel.beat < 3, `WebMCP select_time must not jump playhead to range start, got ${duringPlaySel.beat}`);

      // Normal note edit triggering live resync while select_time [6,8] is active must stay in authored loop [1,2.25]!
      await call({ name: 'add_note', track: 0, clip: 0, beat: 0.5, note: 72, duration: 0.25, velocity: 0.7 });
      await page.waitForTimeout(260);
      const afterEditSel = (await call({ name: 'inspect_selection' })) as { playing: string; beat: number };
      assert.equal(afterEditSel.playing, 'playing', 'Live edit resync with active select_time must keep playing');
      assert.ok(afterEditSel.beat < 3, `Live edit resync must stay in authored loop [1,2.25], not jump to [6,8], got ${afterEditSel.beat}`);

      // Pause then Play WHILE actively playing with select_time [6,8] still selected must actually pause and resume authored loop!
      await call({ name: 'playback_control', action: 'pause' });
      const afterPause = (await call({ name: 'inspect_selection' })) as { playing: string; beat: number };
      assert.equal(afterPause.playing, 'paused', 'Pause during active playback must transition to paused');
      await call({ name: 'playback_control', action: 'play' });
      await page.waitForTimeout(200);
      const afterPausePlay = (await call({ name: 'inspect_selection' })) as { playing: string; beat: number };
      assert.equal(afterPausePlay.playing, 'playing', 'Pause/Play must resume authored playback');
      assert.ok(afterPausePlay.beat < 3, `Pause/Play must stay in authored loop, not jump to [6,8], got ${afterPausePlay.beat}`);

      // Undo removes the test note, then verify Stop/Play with select_time [6,8] resets to authored loop start 1 (not 6)!
      await call({ name: 'undo' });
      await call({ name: 'select_time', first: 1, last: 3, start: 6, end: 8 });
      await call({ name: 'playback_control', action: 'stop' });
      const afterStop = (await call({ name: 'inspect_selection' })) as { playing: string; beat: number };
      assert.equal(afterStop.beat, 1, `Stop must reset to authored loop start 1, not select_time start 6, got ${afterStop.beat}`);
      await call({ name: 'playback_control', action: 'play' });
      await page.waitForTimeout(200);
      const afterStopPlay = (await call({ name: 'inspect_selection' })) as { playing: string; beat: number };
      assert.equal(afterStopPlay.playing, 'playing');
      assert.ok(
        afterStopPlay.beat >= 1 && afterStopPlay.beat < 3,
        `Stop/Play must stay in authored loop [1,2.25], got ${afterStopPlay.beat}`,
      );

      // Explicit audition command MUST intentionally start at [6,8]; Pause -> ordinary Play and Seek both exit audition cleanly!
      await call({ name: 'playback_control', action: 'audition' });
      await page.waitForTimeout(160);
      const duringExplicitAudition = (await call({ name: 'inspect_selection' })) as { playing: string; beat: number };
      assert.equal(duringExplicitAudition.playing, 'playing', 'Explicit audition must start playback');
      assert.ok(
        duringExplicitAudition.beat >= 6 && duringExplicitAudition.beat <= 8.2,
        `Explicit audition must play selected range [6,8], got ${duringExplicitAudition.beat}`,
      );
      // Pause during audition -> ordinary Play must discard the audition crop and play authored project!
      await call({ name: 'playback_control', action: 'pause' });
      await call({ name: 'playback_control', action: 'play' });
      await page.waitForTimeout(180);
      const afterAuditionPausePlay = (await call({ name: 'inspect_selection' })) as { playing: string; beat: number };
      assert.equal(afterAuditionPausePlay.playing, 'playing', 'Ordinary Play after paused audition must play authored project');
      // Re-enter audition, clear selection while actively auditioning, then seek -> must stay on authored project!
      await call({ name: 'playback_control', action: 'audition' });
      await page.waitForTimeout(140);
      await call({ name: 'edit_selection', action: 'clear' });
      await page.waitForTimeout(180);
      await call({ name: 'seek', beat: 1.5 });
      await page.waitForTimeout(180);
      const afterAuditionClearSeek = (await call({ name: 'inspect_selection' })) as { playing: string; beat: number };
      assert.equal(
        afterAuditionClearSeek.playing,
        'playing',
        'Clearing selection + seeking during audition must keep playing authored project',
      );
      assert.ok(
        afterAuditionClearSeek.beat >= 1 && afterAuditionClearSeek.beat < 3,
        `Seek after audition clear must play authored loop, got ${afterAuditionClearSeek.beat}`,
      );

      await assert.rejects(call({ name: 'playback_control', action: 'audition' }));
      await call({ name: 'playback_control', action: 'stop' });
      await call({ name: 'select_time', first: 1, last: 3, start: 3, end: 5 });
      await call({ name: 'repeat_selection', enabled: true });
      const download = page.waitForEvent('download');
      await button('File').click();
      await button('Export…').click();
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
        await writeFile(`${record}/workflow.json`, JSON.stringify({ calls, relative, exportedLoop: timeline.loop }, null, 2));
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
