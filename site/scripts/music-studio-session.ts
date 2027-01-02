import assert from 'node:assert/strict';

import { chromium, firefox, webkit } from 'playwright';

import { automatedBrowserOptions } from '../../scripts/ci/browser-profiles.ts';
import { connectStudio } from './music-studio-agent.ts';
import { writeExercise } from './music-studio-exercise.ts';

const url = 'http://127.0.0.1:4321/ExoJS/tools/music-studio/';
const browser = await chromium.launch(automatedBrowserOptions('chromium', { args: ['--enable-blink-features=WebMCP'] }));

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
    await button('Allow this session').focus();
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
  const mapping = await call({ name: 'inspect_instrument', track: 1 });
  assert.equal(mapping.layers[mapping.roots.indexOf(50)].start, 0.42);
  assert.equal((await summary()).cursor.track, 0);
  assert.equal((await call({ name: 'inspect_range', track: 1, start: 8, end: 9, offset: 0 })).notes[0].note, 52);
  assert.equal(await page.locator('.note').count(), 15);
  assert.equal(await page.locator('.note[aria-pressed=true]').count(), 0);
  assert.ok(await button('Draw note').isDisabled());
  await page.keyboard.press('Control+z');
  assert.equal((await summary()).revision, edit.revision);
  const choose = (revision: number, target: 'A' | 'B') => call({ name: 'select_revision', revision, target });
  const preview = { name: 'capture_audio', revision: edit.revision, start: 0, end: 10, tracks: 'master' } as const;
  await button('Play').click();
  await button('Pause').waitFor();
  const previous = await call({ ...preview, version: 'A' });
  assert.equal((await summary()).playing, 'playing');
  assert.equal(previous.duration, 5);
  await button('Pause').click();
  assert.equal(previous.version, 'A');
  assert.match(await page.locator('.agent-detail').innerText(), /Audition A/);
  assert.equal((await summary()).revision, edit.revision);
  assert.equal((await summary()).comparison, 'B');
  await assert.rejects(choose(a.revision, 'A'), /Stale/);
  await button('Undo to A').click();
  await assert.rejects(studio.audio(previous.handle));
  assert.equal((await summary()).tracks.length, 1);
  assert.equal(await page.locator('.note').count(), 16);
  assert.equal(await page.locator('.note[aria-pressed=true]').count(), 1);
  const reviewing = await summary();
  assert.equal(reviewing.comparison, 'A');
  await assert.rejects(
    call({ name: 'edit_score', revision: reviewing.revision, changes: [{ name: 'set_tempo_point', beat: 0, bpm: 107 }] }),
    /select_revision/,
  );
  const latest = await call({ ...preview, revision: reviewing.revision, version: 'B', tracks: '1' });
  assert.ok(latest.duration > previous.duration);
  assert.match(await page.locator('.agent-detail').innerText(), /Cello.*Audition B/);
  await choose(reviewing.revision, 'B');
  await assert.rejects(studio.audio(latest.handle));
  assert.equal(await page.locator('.note[aria-pressed=true]').count(), 0);
  assert.equal((await summary()).tracks.length, 2);
  const kept = await choose((await summary()).revision, 'A');
  assert.equal((await summary()).tracks.length, 1);
  await assert.rejects(choose(kept.revision, 'B'), /comparison/);
  const updated = await call({ name: 'edit_score', revision: kept.revision, changes: [{ name: 'set_tempo_point', beat: 0, bpm: 115 }] });
  assert.equal(updated.revision, kept.revision + 1);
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
  assert.equal((await summary()).bpm, 120);
  await page.keyboard.press('Control+z');
  assert.equal((await summary()).tracks.length, 2);
  await page.keyboard.press('Control+y');
  const again = await connectStudio(page);
  const resumed = await again.call({ name: 'get_project_summary' });
  assert.equal(resumed.tracks[0].notes, 16);
  assert.equal(resumed.agent, 'Awaiting permission');
  await grant();
  await assert.rejects(call({ name: 'edit_score', revision: resumed.revision, changes: [{ name: 'set_tempo_point', beat: 0, bpm: 123 }] }));
  assert.equal((await again.call({ name: 'get_project_summary' })).bpm, 120);
  const shape = {
    name: 'shape_phrase',
    track: 0,
    clip: 0,
    start: 0,
    end: 2,
    low: 65,
    high: 68,
    transpose: 2,
    offsetBeats: 0.125,
    gate: 0.5,
    fromGain: 1,
    toGain: 0.5,
  } as const;
  const gesture = { name: 'edit_score', revision: resumed.revision } as const;
  await assert.rejects(again.call({ ...gesture, changes: [shape, { ...shape, gate: 0 }] }), /Invalid phrase shape/);
  const shaped = await again.call({ ...gesture, changes: [shape] });
  const harmony = await again.call({ name: 'inspect_harmony', start: 0, end: 2, offset: 0 });
  assert.equal(harmony.revision, shaped.revision);
  const pattern = await again.call({ name: 'inspect_pattern', track: 0, clip: 0, offset: 0 });
  const [bass, upper, answer] = pattern.notes;
  assert.equal(bass.note, 46);
  assert.equal(bass.duration, 1.4);
  assert.equal(upper.beat, 0.625);
  assert.equal(upper.duration, 0.175);
  assert.equal(upper.note, 67);
  assert.equal(upper.velocity, 0.68 * 0.875);
  assert.equal(answer.velocity, 0.74 * 0.75);
  await again.disconnect();
  await page.getByText('Agent disconnected', { exact: true }).waitFor();
  assert.equal(await page.locator('.note').count(), 16);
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
  // Capture the real connection's pulse in this fixture only.
  await page.evaluate(() => {
    const dispatch = window.dispatchEvent.bind(window);

    window.dispatchEvent = function (event) {
      if (event.type === 'studio-audition') {
        window.dispatchEvent = dispatch;
        const accept = (event as CustomEvent).detail;

        return dispatch(
          new CustomEvent(event.type, {
            detail(connection: { pulse(): void }) {
              Object.assign(window, { testPulse: connection.pulse });
              accept(connection);
            },
          }),
        );
      }

      return dispatch(event);
    };
  });
  const timed = await connectStudio(page);
  await grant();
  await page.evaluate(() => {
    let now = performance.now();
    Object.defineProperty(performance, 'now', {
      value() {
        return now;
      },
    });

    for (let i = 0; i < 180; i++) {
      now += 4000;
      Reflect.get(window, 'testPulse')();
    }

    Object.assign(window, {
      loseHeartbeat() {
        now += 15001;
      },
    });
  });
  const long = await timed.call({ name: 'edit_score', revision: 0, changes: [{ name: 'set_tempo_point', beat: 0, bpm: 100 }] });
  const pending = await timed.call({ ...req, revision: long.revision });
  await page.evaluate(() => Reflect.get(window, 'loseHeartbeat')());
  await assert.rejects(timed.audio(pending.handle));
  await assert.rejects(timed.call({ ...req, revision: long.revision }));
  await page.getByText('Agent disconnected', { exact: true }).waitFor();
  await button('Take over').waitFor({ state: 'hidden' });
  assert.equal((await timed.call({ name: 'get_project_summary' })).bpm, 100);
  await page.reload();
  await button('File').click();
  await page.getByText('Recover autosave', { exact: true }).click();
  const recovered = await connectStudio(page);
  await page.getByText('Previous draft?', { exact: false }).waitFor({ state: 'hidden' });
  assert.equal((await recovered.call({ name: 'get_project_summary' })).bpm, 100);
  await assert.rejects(recovered.call({ ...req, revision: 1 }));
  await grant();
  const restored = await recovered.call({ name: 'get_project_summary' });
  const extra = await recovered.call({
    name: 'edit_score',
    revision: restored.revision,
    changes: [{ name: 'set_tempo_point', beat: 0, bpm: 121 }],
  });
  await button('Undo to A').click();
  await button('Keep A').click();
  assert.equal((await recovered.call({ name: 'get_project_summary' })).bpm, 100);
  await assert.rejects(recovered.call({ ...req, revision: extra.revision }));
  await page.evaluate(() => {
    location.hash = 'other';
  });
  await page.getByText('Agent disconnected', { exact: true }).waitFor();
  await page.goBack();
  await page.waitForURL(`${url}?audition`);
  const afterNavigation = await recovered.call({ name: 'get_project_summary' });
  assert.equal(afterNavigation.agent, 'Disconnected');
  await assert.rejects(recovered.call({ ...req, revision: afterNavigation.revision }));
  await page.keyboard.press('Control+z');
  assert.equal((await recovered.call({ name: 'get_project_summary' })).bpm, 121);
  console.log('Grant, revision, review, takeover, reconnect, heartbeat, recovery and compact layout passed');
} finally {
  await browser.close();
}

for (const type of [chromium, firefox, webkit]) {
  const b = await type.launch(automatedBrowserOptions(type.name()));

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
