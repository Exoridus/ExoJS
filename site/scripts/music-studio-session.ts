import assert from 'node:assert/strict';

import { chromium, firefox, webkit } from 'playwright';

import { connectStudio } from './music-studio-agent.ts';
import { writeExercise } from './music-studio-exercise.ts';

const url = 'http://127.0.0.1:4321/ExoJS/tools/music-studio/';
const browser = await chromium.launch({ args: ['--enable-blink-features=WebMCP'] });

try {
  const page = await browser.newPage({ viewport: { width: 720, height: 700 } });
  page.setDefaultTimeout(6000);
  const dialogs: string[] = [];
  page.on('dialog', async d => {
    dialogs.push(d.message());
    await d.accept();
  });
  const button = (name: string) => page.getByRole('button', { name, exact: true });

  const grant = async () => {
    await button('Allow for 10 minutes').focus();
    await page.keyboard.press('Enter');
    await button('Take over').waitFor();
  };

  const studio = await connectStudio(page);
  const { call } = studio;
  const summary = () => call({ name: 'get_project_summary' });
  assert.equal((await summary()).title, 'Untitled');
  await button('File').click();
  await page.getByText('New project', { exact: true }).click();
  await page.locator('[data-project-title="Untitled"]').waitFor({ state: 'attached' });
  await grant();
  await page.evaluate(async () => {
    const api = Reflect.get(document, 'modelContext');
    const tools = await api.getTools();

    if (tools.some((t: { name: string }) => t.name === 'export_project')) {
      throw Error('Local session exposed downloads');
    }

    const tool = tools.find((t: { name: string }) => t.name === 'edit_score');
    const result = JSON.parse(
      await api.executeTool(
        tool,
        JSON.stringify({ session: 'wrong', revision: 1, changes: [{ name: 'set_tempo_point', beat: 0, bpm: 96 }] }),
      ),
    );

    if (!result.error?.includes('grant')) {
      throw Error('Unauthorized edit');
    }
  });
  const a = await writeExercise(studio);
  await page.getByLabel('Follow agent').uncheck();
  await page.locator('.note').nth(6).focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('.note[aria-pressed=true]').count(), 1);
  const edit = await call({
    name: 'edit_score',
    revision: a.revision,
    changes: [
      { name: 'create_track', instrument: 'Cello' },
      { name: 'arrange_clip', track: 1, clip: 0, start: 2, length: 6 },
      { name: 'create_clip', track: 1, start: 8, length: 4 },
      { name: 'add_note', track: 1, clip: 1, note: 50, velocity: 0.65, beat: 0, duration: 1 },
      { name: 'transform_phrase', track: 1, clip: 1, start: 0, end: 2, transpose: 2, offsetBeats: 0.25, gain: 0.9 },
      { name: 'set_expression', track: 1, beat: 8, value: 0.7, transition: 2 },
      { name: 'set_track_mix', track: 1, volume: 0.6, pan: -0.3, solo: false, muted: false },
      { name: 'set_tempo_point', beat: 8, bpm: 96 },
      { name: 'remove_note', track: 0, clip: 0, index: 5 },
    ],
  });
  assert.equal(edit.revision, a.revision + 1);
  assert.equal((await summary()).cursor.track, 0);
  assert.equal((await call({ name: 'inspect_range', track: 1, start: 8, end: 9, offset: 0 })).notes[0].note, 52);
  assert.equal(await page.locator('.note').count(), 15);
  assert.equal(await page.locator('.note[aria-pressed=true]').count(), 0);
  assert.ok(await button('Draw note').isDisabled());
  await page.keyboard.press('Control+z');
  assert.equal((await summary()).revision, edit.revision);
  await button('Undo to A').click();
  assert.equal((await summary()).tracks.length, 1);
  assert.equal(await page.locator('.note').count(), 16);
  assert.equal(await page.locator('.note[aria-pressed=true]').count(), 1);
  await button('Redo to B').click();
  assert.equal(await page.locator('.note[aria-pressed=true]').count(), 0);
  assert.equal((await summary()).tracks.length, 2);
  await page.setViewportSize({ width: 390, height: 780 });
  assert.ok(await button('Take over').evaluate(el => el.getBoundingClientRect().right <= innerWidth));

  if (process.env.STUDIO_SHOTS) {
    await page.screenshot({ path: `${process.env.STUDIO_SHOTS}/compact.png` });
  }

  const current = await summary();
  const attempt = () => call({ name: 'edit_score', revision: current.revision, changes: [{ name: 'set_tempo_point', beat: 0, bpm: 100 }] });
  // Revoke between the asynchronous request and the synchronous history commit.
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      if (document.querySelector('.agent-audition')?.getAttribute('data-state') === 'Editing') {
        observer.disconnect();
        document.querySelector<HTMLButtonElement>('.agent-primary')!.click();
      }
    });
    observer.observe(document.querySelector('.agent-audition')!, { attributes: true });
  });
  await assert.rejects(attempt());
  assert.equal((await summary()).revision, current.revision);
  assert.equal(dialogs.length, 1);
  await assert.rejects(attempt());
  await page.keyboard.press('Control+z');
  assert.equal((await summary()).tracks.length, 1);
  const again = await connectStudio(page);
  const resumed = await again.call({ name: 'get_project_summary' });
  assert.equal(resumed.tracks[0].notes, 16);
  assert.equal(resumed.agent, 'Awaiting permission');
  await grant();
  await assert.rejects(call({ name: 'edit_score', revision: resumed.revision, changes: [{ name: 'set_tempo_point', beat: 0, bpm: 123 }] }));
  assert.equal((await again.call({ name: 'get_project_summary' })).bpm, 120);
  await again.disconnect();
  await page.reload();
  const fresh = await connectStudio(page);
  await assert.rejects(call({ name: 'get_project_summary' }));
  await grant();
  const req = { name: 'capture_audio', revision: 0, tracks: 'master', start: 0, end: 10 } as const;
  await page.evaluate(() => {
    const render = OfflineAudioContext.prototype.startRendering;

    OfflineAudioContext.prototype.startRendering = function () {
      OfflineAudioContext.prototype.startRendering = render;

      return new Promise<AudioBuffer>((resolve, reject) => {
        Object.assign(window, { renderPending: true });
        window.addEventListener('finish-render', () => render.call(this).then(resolve, reject), { once: true });
      });
    };
  });
  const held = assert.rejects(fresh.call(req));
  await page.waitForFunction(() => Reflect.has(window, 'renderPending'));
  await button('Take over').click();
  const next = await connectStudio(page);
  await grant();
  await assert.rejects(next.call(req), /busy/i);
  await page.evaluate(() => window.dispatchEvent(new Event('finish-render')));
  await held;
  const completed = await next.call(req);
  await next.disconnect();
  await assert.rejects(next.audio(completed.handle));
  await fresh.disconnect();
  await assert.rejects(fresh.call(req));
  await page.reload();
  const timed = await connectStudio(page);
  await grant();
  await page.evaluate(() => {
    const now = performance.now();
    Object.defineProperty(performance, 'now', { value: Number.prototype.valueOf.bind(now + 600001) });
  });
  await assert.rejects(timed.call(req));
  await button('Take over').waitFor({ state: 'hidden' });
  console.log('Grant, revision, review, takeover, reconnect, expiry and compact layout passed');
} finally {
  await browser.close();
}

for (const type of [chromium, firefox, webkit]) {
  const b = await type.launch();

  try {
    const page = await b.newPage({ viewport: { width: 1024, height: 740 } });
    page.on('pageerror', e => console.log(type.name(), e.message));
    await page.goto(url);
    await page.locator('.play').waitFor();
    assert.equal(await page.locator('.agent-audition').count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Draw note', exact: true }).isEnabled(), true);
    const available = await page.evaluate(() => typeof AudioContext === 'function');
    await page.locator('.play').click();

    if (!available) {
      assert.equal(type, webkit);
      await page.getByRole('alert').filter({ hasText: 'AudioContext' }).waitFor();
      console.log(type.name(), b.version(), 'no AudioContext, unavailable state passed');
      continue;
    }

    await page.getByRole('button', { name: 'Pause', exact: true }).waitFor({ timeout: 15000 });
    await page.keyboard.press('Space');
    await page.getByRole('button', { name: 'Play', exact: true }).waitFor();
    console.log(type.name(), b.version(), 'ordinary playback passed');
  } finally {
    await b.close();
  }
}
