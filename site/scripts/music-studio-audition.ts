import assert from 'node:assert/strict';

import { chromium } from 'playwright';

import { automatedBrowserOptions } from '../../scripts/ci/browser-profiles.ts';
import { project, track } from '../src/music/project.ts';
import { connectStudio } from './music-studio-agent.ts';
import { exercise } from './music-studio-exercise.ts';

const browser = await chromium.launch(automatedBrowserOptions('chromium', { args: ['--enable-blink-features=WebMCP'] }));

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
  await page.addInitScript(() => {
    const outputs = new Set<AudioNode>();
    const { connect, disconnect } = AudioNode.prototype;
    Object.defineProperty(window, 'studioOutputs', {
      get() {
        return outputs.size;
      },
    });
    AudioNode.prototype.connect = function (this: AudioNode, ...args: unknown[]) {
      if (args[0] === this.context.destination) {
        outputs.add(this);
      }

      return Reflect.apply(connect, this, args);
    } as typeof connect;

    AudioNode.prototype.disconnect = function (...args: unknown[]) {
      if (!args.length || args[0] === this.context.destination) {
        outputs.delete(this);
      }

      return Reflect.apply(disconnect, this, args);
    };
  });
  let approve = true;
  const prompts: string[] = [];
  page.on('dialog', async dialog => {
    prompts.push(dialog.message());

    if (approve) {
      await dialog.accept();
    } else {
      await dialog.dismiss();
    }
  });
  const { call, audio } = await connectStudio(page);
  const outputs = () => page.evaluate(() => Reflect.get(window, 'studioOutputs'));
  const request = { name: 'capture_audio', revision: 0, start: 0, end: 10, tracks: 'master' } as const;
  const summary = () => call({ name: 'get_project_summary' });
  await assert.rejects(call(request));

  const p = project();
  p.title = 'Offbeat';
  p.tracks[0].clips[0].notes = exercise.map(([beat, note, duration, velocity]) => ({ beat, note, duration, velocity }));
  const test = track('Upright', 1);
  test.pan = -1;
  test.clips[0].notes.push({ beat: 2.5, note: 60, duration: 1, velocity: 0.9 });
  p.tracks.push(test);
  await page.getByLabel('Open', { exact: true }).setInputFiles({
    name: 'offbeat.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(p)),
  });
  await page.locator('[data-project-title="Offbeat"]').waitFor();
  await assert.rejects(call(request));
  const { revision } = await summary();
  assert.equal(prompts.length, 1);
  approve = false;
  await page.getByText('Allow this session').click();
  await page.getByText('Ready', { exact: true }).first().waitFor();
  const batch = (changes: Array<import('../src/music/commands').ScoreEdit>) => call({ name: 'edit_score', revision, changes });
  const tempo = { name: 'set_tempo_point', beat: 0, bpm: 108 } as const;
  await assert.rejects(batch([tempo, { name: 'remove_note', track: 0, clip: 0, index: 500 }]));
  await assert.rejects(batch([tempo, { ...tempo, bpm: 0 }]));
  await assert.rejects(batch(Array(257).fill(tempo)));
  await assert.rejects(call({ name: 'save_project' }));
  assert.equal((await summary()).revision, revision);
  assert.equal((await summary()).bpm, 120);
  assert.equal(prompts.length, 1);
  const offline = { ...request, revision, start: 2, end: 12, tracks: '1' };
  const cold = await call(offline);
  await assert.rejects(audio('wrong'));
  const fast = Buffer.from((await audio(cold.handle)).data, 'base64');
  const warm = await call(offline);
  assert.deepEqual(Buffer.from((await audio(warm.handle)).data, 'base64'), fast);
  console.log({ cold, warm });
  const selected = { ...request, revision, start: 2, end: 12, tracks: '1', mode: 'live' } as const;
  await assert.rejects(call({ ...selected, end: 11 }));
  await assert.rejects(call({ ...selected, tracks: '1,1' }));

  const cancel = page.getByText('Cancel capture');
  const aborted = assert.rejects(call(selected));
  await cancel.waitFor();
  await assert.rejects(call(selected));
  await cancel.click();
  await aborted;
  await cancel.waitFor({ state: 'hidden' });

  // Hold timeline setup past its scheduled start while the audio thread keeps filling the block pool.
  await page.evaluate(() => {
    const send = MessagePort.prototype.postMessage;

    MessagePort.prototype.postMessage = function (this: MessagePort, ...args: unknown[]) {
      Reflect.apply(send, this, args);
      const state = args[0] as { active?: boolean; earliestFrame?: number } | null;

      if (state?.active && state.earliestFrame !== undefined) {
        MessagePort.prototype.postMessage = send;
        const until = performance.now() + 200;

        while (performance.now() < until) {
          // Stall only this test page's main thread.
        }
      }
    };
  });
  await assert.rejects(call(selected));

  const transport = async (action: string) => {
    await page.locator('.play').click();
    await page.waitForFunction(
      a => document.querySelector('.play')?.getAttribute('aria-label') === (a === 'play' ? 'Pause' : 'Play'),
      action,
    );
  };

  await transport('play');
  const routes = await outputs();
  assert.ok(routes > 0, String(routes));
  const capturing = call(selected);
  await cancel.waitFor();
  assert.equal(await outputs(), routes);

  if (process.env.STUDIO_SHOTS) {
    await page.screenshot({ path: `${process.env.STUDIO_SHOTS}/capture.png` });
  }

  const meta = await capturing;
  assert.equal(await outputs(), routes);
  assert.equal((await summary()).playing, 'playing');
  await transport('pause');
  assert.equal(meta.startSeconds, 1);
  assert.equal(meta.duration, 5);
  assert.equal(meta.channels, 2);
  assert.equal(meta.droppedFrames, 0);
  assert.equal(meta.clippedSamples, 0);
  assert.ok(JSON.stringify(meta).length < 512);
  await assert.rejects(audio('wrong'));
  const block = await audio(meta.handle);
  await assert.rejects(audio(meta.handle));
  assert.equal(block.type, 'audio');
  assert.equal(block.mimeType, 'audio/wav');
  const bytes = Buffer.from(block.data, 'base64');
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
  assert.equal(bytes.readUInt16LE(22), 2);
  assert.equal(bytes.readUInt32LE(24), meta.sampleRate);
  assert.equal(bytes.length, 44 + 4 * meta.sampleRate * meta.duration);

  // The selected track has one left-only attack 250 ms into the requested range.
  let first = -1;
  let right = 0;
  let left = 0;

  for (let i = 44; i < bytes.length; i += 4) {
    left = Math.max(left, Math.abs(bytes.readInt16LE(i)));
    right = Math.max(right, Math.abs(bytes.readInt16LE(i + 2)));

    if (first < 0 && left > 16) {
      first = (i - 44) / 4 / meta.sampleRate;
    }
  }

  assert.ok(first >= 0.249 && first <= 0.28, String(first));
  assert.ok(right < 2 && left > 100, JSON.stringify({ right, left }));
  console.log({ live: meta.elapsedMs });
  let delta = 0,
    signal = 0;
  assert.equal(fast.length, bytes.length);

  for (let i = 44; i < fast.length; i += 2) {
    delta += (bytes.readInt16LE(i) - fast.readInt16LE(i)) ** 2;
    signal += bytes.readInt16LE(i) ** 2;
  }

  console.log({ relativeError: Math.sqrt(delta / signal) });
  assert.ok(delta / signal < 0.001);
  const paused = await summary();
  const a = await call({ ...request, revision, tracks: '0' });
  const after = await summary();
  assert.equal(after.beat, paused.beat);
  assert.equal(after.playing, 'paused');
  assert.deepEqual(after.loop, paused.loop);
  const notes = await call({ name: 'inspect_range', track: 0, start: 5.75, end: 6, offset: 0 });
  assert.equal(notes.count, 1);
  const { clip, index, beat, duration, note, velocity } = notes.notes[0];
  const edit = { name: 'update_note', track: 0, clip, index, beat, duration, note, velocity: 0.68 } as const;
  const outcomes = await Promise.allSettled([batch([edit]), batch([edit])]);
  assert.equal(outcomes.filter(o => o.status === 'fulfilled').length, 1);
  await assert.rejects(audio(a.handle));
  await assert.rejects(batch([edit]));
  const changed = await summary();
  assert.equal(changed.revision, revision + 1);
  assert.ok(await page.locator('.note[data-changed=true]').count());
  const b = await call({ ...request, revision: changed.revision, tracks: '0' });
  assert.ok(b.peak < a.peak);
  await page.getByText('Undo to A').click();
  await assert.rejects(audio(b.handle));
  assert.equal((await call({ name: 'inspect_note', track: 0, clip, index })).velocity, velocity);
  await page.getByText('Redo to B').click();
  const stale = assert.rejects(call({ ...selected, revision: (await summary()).revision }));
  await cancel.waitFor();
  const takeover = page.getByText('Take over');
  await takeover.focus();
  await page.keyboard.press('Space');
  await stale;
  await assert.rejects(call({ ...request, revision: (await summary()).revision }));
  assert.equal(prompts.length, 1);
  console.log({ browser: browser.version(), first, left, right, bytes: bytes.length, peaks: [a.peak, b.peak] });
} finally {
  await browser.close();
}
