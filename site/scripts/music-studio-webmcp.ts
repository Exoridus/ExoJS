import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';

import { unzipSync } from 'fflate';
import { chromium } from 'playwright';

import { automatedBrowserOptions } from '../../scripts/ci/browser-profiles.ts';
import type { Command } from '../src/music/commands';
import type { Project } from '../src/music/project';

interface Context {
  getTools(): Promise<Array<{ name: string }>>;
  executeTool(tool: { name: string }, input: string): Promise<string>;
}

const browser = await chromium.launch(automatedBrowserOptions('chromium', { args: ['--enable-blink-features=WebMCP'] }));

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, colorScheme: 'dark' });
  const evidence = process.env.STUDIO_SHOTS;
  let approve = false;
  const prompts: string[] = [];
  page.on('dialog', async dialog => {
    prompts.push(dialog.message());

    if (approve) {
      await dialog.accept();
    } else {
      await dialog.dismiss();
    }
  });
  await page.goto(process.argv[2] ?? 'http://localhost:4321/ExoJS/tools/music-studio/');
  await page.locator('.play').waitFor();
  const trace: unknown[] = [];

  const call = async ({ name, ...args }: Command) => {
    const result = await page.evaluate(
      async ({ name, args }) => {
        const api = (document as Document & { modelContext: Context }).modelContext;
        const tools = await api.getTools();
        const tool = tools.find(t => t.name === name);

        if (!tool) {
          throw Error(`Missing ${name}`);
        }

        return JSON.parse(await api.executeTool(tool, JSON.stringify(args)));
      },
      { name, args },
    );
    trace.push({ name, args, result });

    return result;
  };

  const shot = async (name: string) => {
    if (evidence) {
      await page.screenshot({ path: `${evidence}/${name}.png` });
    }
  };

  const exportJSON = async (name: string) => {
    const download = page.waitForEvent('download');
    await call({ name: 'export_project' });
    const data = await readFile(await (await download).path());

    if (evidence) {
      await writeFile(`${evidence}/${name}.json`, data);
    }

    return JSON.parse(data.toString()) as Project;
  };

  const summary = await call({ name: 'get_project_summary' });
  assert.equal(summary.tracks.length, 5);
  assert.equal(summary.bpm, 50);
  assert.equal((await call({ name: 'inspect_track', track: 0, offset: 0 })).patterns.length, 3);
  assert.ok((await call({ name: 'list_instruments' })).instruments.includes('Solo violin'));
  assert.equal((await call({ name: 'inspect_instrument', track: 0 })).name, 'Violin');
  const ref = { track: 0, clip: 0, index: 0 };
  const inspect = () => call({ name: 'inspect_note', ...ref });
  const original = await inspect();
  assert.deepEqual((await call({ name: 'inspect_pattern', track: 0, clip: 0, offset: 0 })).notes[0], original);
  assert.equal(prompts.length, 0);
  await assert.rejects(call({ name: 'set_tempo', bpm: 54 }));
  assert.equal(prompts.length, 1);
  assert.equal((await call({ name: 'get_project_summary' })).bpm, 50);
  approve = true;
  await shot('01-reference');
  await exportJSON('reference');
  await call({ name: 'assign_instrument', track: 0, instrument: 'Solo violin' });
  await call({
    name: 'update_note',
    ...ref,
    note: original.note,
    beat: original.beat,
    duration: original.duration,
    velocity: original.velocity * 0.9,
  });
  const lower = { track: 3, clip: 1, index: 0 };
  const cello = await call({ name: 'inspect_note', ...lower });
  await call({
    name: 'update_note',
    ...lower,
    note: cello.note,
    beat: cello.beat,
    duration: cello.duration,
    velocity: cello.velocity * 0.95,
  });
  await call({ name: 'set_tempo', bpm: 54 });
  await call({ name: 'undo' });
  assert.equal((await call({ name: 'get_project_summary' })).bpm, 50);
  await call({ name: 'redo' });
  const changed = await inspect();
  assert.equal(changed.velocity, original.velocity * 0.9);
  assert.equal(changed.note, original.note);
  assert.equal(changed.duration, original.duration);
  assert.ok(Math.abs(changed.playback.durationSeconds - (original.duration * 60) / 54) < 1e-6);
  const editedCello = await call({ name: 'inspect_note', ...lower });
  assert.equal(editedCello.playback.beat, 32 + cello.beat);
  assert.equal(editedCello.velocity, cello.velocity * 0.95);
  assert.ok((await call({ name: 'save_project' })).saved);
  await call({ name: 'undo' });
  await call({ name: 'reopen_project' });
  assert.deepEqual(await inspect(), changed);
  assert.deepEqual(await call({ name: 'inspect_note', ...lower }), editedCello);
  assert.equal((await call({ name: 'validate_project' })).ok, true);
  await shot('02-reopened');
  await page.getByRole('button', { name: 'File', exact: true }).click();
  await page.keyboard.press('Escape');
  await call({ name: 'playback_control', action: 'play' });
  await page.waitForFunction(() => Number(document.querySelector('meter')?.value) > 0.0001);
  await shot('03-playing');
  await call({ name: 'playback_control', action: 'stop' });
  const project = await exportJSON('edited');
  assert.equal(project.tempo[0].bpm, 54);
  assert.equal(project.tracks[0].instrument, 'Solo violin');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'File', exact: true }).click();
  await page.getByRole('button', { name: 'Export…', exact: true }).click();
  await page.getByRole('button', { name: 'ExoJS + TypeScript' }).click();
  const files = unzipSync(await readFile(await (await download).path()));
  const score = JSON.parse(new TextDecoder().decode(files['assets/score.sequence.json']));
  assert.equal(score.tempo[0].bpm, 54);

  for (const edit of [changed, editedCello]) {
    const { track, clip, index, note, beat, duration, velocity } = edit;
    assert.deepEqual(project.tracks[track].clips[clip].notes[index], { note, beat, duration, velocity });
    const event = score.tracks[track].notes.find((n: { beat: number; note: number }) => n.beat === edit.playback.beat && n.note === note);
    assert.equal(event.duration, duration);
    assert.equal(event.velocity, velocity);
  }

  await call({ name: 'set_tempo', bpm: 50 });
  await page
    .getByLabel('Open', { exact: true })
    .setInputFiles({ name: 'edited.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)) });
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>('[aria-label="BPM"]')?.value === '54');
  assert.deepEqual(await inspect(), changed);
  assert.deepEqual(await call({ name: 'inspect_note', ...lower }), editedCello);

  if (evidence) {
    await writeFile(`${evidence}/workflow.json`, JSON.stringify({ browser: browser.version(), trace, prompts }, null, 2));
  }

  console.log(browser.version(), trace.length, 'WebMCP calls, two edited parts, save/reopen, playback and native export passed');
} finally {
  await browser.close();
}
