import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { chromium, firefox, type Locator } from 'playwright';

import { automatedBrowserOptions } from '../../scripts/ci/browser-profiles.ts';

const url = process.argv[2] ?? 'http://localhost:4321/ExoJS/tools/music-studio/';

for (const type of [chromium, firefox]) {
  const browser = await type.launch(automatedBrowserOptions(type.name()));

  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
    const errors: string[] = [];
    page.setDefaultTimeout(7500);
    page.on('pageerror', error => {
      errors.push(error.message);
    });
    page.on('dialog', dialog => dialog.accept());
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const input = (name: string) => page.getByLabel(name, { exact: true });

    const menu = async (name: string, item: string) => {
      await button(name).click();
      await page.getByRole('dialog').getByRole('button', { name: item, exact: true }).click();
    };

    const edit = async (name: string, value: string) => {
      await input(name).fill(value);
      await input(name).press('Enter');
    };

    const exportFile = async (name: string) => {
      const download = page.waitForEvent('download');
      await menu('File', 'Export…');
      await page.getByRole('dialog', { name: 'Export', exact: true }).getByRole('button', { name, exact: true }).click();

      return readFile(await (await download).path());
    };

    const drag = async (loc: Locator, dx: number, dy: number, edge = false) => {
      await loc.scrollIntoViewIfNeeded();
      await loc.evaluate((el, rightEdge) => {
        const scroller = el.closest<HTMLElement>('.arrange, .roll');

        if (!scroller) {
          return;
        }

        const head = scroller.querySelector<HTMLElement>('.ruler strong')?.offsetWidth ?? 0;
        const rect = el.getBoundingClientRect();
        const view = scroller.getBoundingClientRect();
        const leftBound = view.left + head + 8;

        if (rightEdge) {
          if (rect.right > view.right - 16 || rect.right < leftBound + 16) {
            scroller.scrollLeft += rect.right - (view.right - 64);
          }
        } else if (rect.left < leftBound || rect.left > view.right - 48) {
          scroller.scrollLeft += rect.left - (leftBound + 24);
        }
      }, edge);
      await page.waitForTimeout(30);
      const box = await loc.boundingBox();
      assert.ok(box);
      const x = box.x + (edge ? box.width - 3 : Math.min(box.width / 2, 80));
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy, { steps: 5 });
      await page.mouse.up();
    };

    await page.goto(url);
    await button('Play').waitFor();
    await button('File').click();
    await page.keyboard.press('Tab');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Open project or MIDI');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'File');
    await menu('File', 'New project');
    assert.equal(await page.locator('.head').count(), 1);
    await button('File').click();
    await edit('Project name', 'Studio check');
    await page.keyboard.press('Escape');
    await button('Add track').click();
    assert.ok(
      await input('Find instrument').evaluate(el => {
        const rect = el.getBoundingClientRect();

        return document.elementFromPoint(rect.x + rect.width / 2, rect.top + 2) === el;
      }),
      'The site header covers the sound search field',
    );
    await input('Instrument family').selectOption('Winds');
    await input('Find instrument').fill('flut');
    await button('Preview Flute').click();
    await page.waitForFunction(() => Number(document.querySelector('meter')?.value) > 0);
    assert.equal(await page.locator('.head').count(), 1);
    await button('Flute').click();
    const fullCount = await input('Region').locator('option').count();
    await input('Sample quality').selectOption('Lite');
    assert.ok((await input('Region').locator('option').count()) < fullCount);
    await input('Sample quality').selectOption('Full');
    assert.equal(await input('Region').locator('option').count(), fullCount);
    await page.locator('.track-name').last().dblclick();
    await edit('Track name', 'Lead');
    await page.locator('.head').last().click({ button: 'right' });
    await button('Move track up').click();
    assert.match(await page.locator('.track-name').first().innerText(), /Lead/);
    await menu('Track options 1', 'Duplicate track');
    assert.equal(await page.locator('.head').count(), 3);
    await page.keyboard.press('Control+z');
    assert.equal(await page.locator('.head').count(), 2);
    await page.keyboard.press('Control+Shift+z');
    assert.equal(await page.locator('.head').count(), 3);
    await menu('File', 'The Death of Åse');
    const clip = page.locator('.clip').first();
    await page.getByRole('tab', { name: 'Details', exact: true }).click();
    const cents = input('Cents');
    await page.locator('.clip').nth(3).click();
    const secondTuning = await cents.inputValue();
    await clip.click();
    await cents.fill('39');
    await page.locator('.clip').nth(3).click();
    assert.equal(await cents.inputValue(), secondTuning);
    await clip.click();
    assert.equal(await cents.inputValue(), '39');
    await button('Undo').click();
    await page.getByRole('tab', { name: 'Sound', exact: true }).click();
    const originalNotes = page.locator('.note');
    const pitches = () => originalNotes.evaluateAll(els => els.map(el => el.getAttribute('aria-label')));
    const original = await pitches();
    await originalNotes.first().click();
    await originalNotes.nth(1).click({ modifiers: ['Shift'] });
    await button('Erase notes').click();
    await originalNotes.first().click({ modifiers: ['Shift'] });
    assert.deepEqual(await pitches(), original.slice(1));
    await button('Undo').click();
    await button('Draw').click();
    await originalNotes.first().click();
    await clip.click({ button: 'right' });
    await button('Delete clip').click();
    const adjacent = await pitches();
    await page.keyboard.press('Delete');
    assert.deepEqual(await pitches(), adjacent);
    await button('Undo').click();
    await clip.click({ button: 'right' });
    await button('Duplicate clip').click();
    assert.equal(await page.locator('.clip').count(), 16);
    await page.locator('.clip').nth(3).click({ button: 'right' });
    assert.equal(await input('Start').inputValue(), '96');
    await page.keyboard.press('Escape');
    await button('Undo').click();
    // Dragging clip 1 slightly right into adjacent clip 2 must clamp cleanly without overlapping.
    await drag(clip, 40, 0);
    await clip.click({ button: 'right' });
    assert.equal(Number(await input('Start').inputValue()), 0);
    await page.keyboard.press('Escape');
    // Dragging clip 3 right into open space moves it cleanly and Undo restores it.
    const lastClip = page.locator('.clip').nth(2);
    await drag(lastClip, 40, 0);
    await lastClip.click({ button: 'right' });
    assert.ok(Number(await input('Start').inputValue()) > 64);
    await page.keyboard.press('Escape');
    await button('Undo').click();
    await clip.click({ button: 'right' });
    const length = Number(await input('Length').inputValue());
    await page.keyboard.press('Escape');
    await drag(clip, -40, 0, true);
    await clip.click({ button: 'right' });
    assert.ok(Number(await input('Length').inputValue()) < length);
    await page.keyboard.press('Escape');
    await button('Undo').click();
    await page.evaluate(() => {
      document.querySelector<HTMLElement>('.arrange')!.scrollLeft = 0;
    });
    await page.waitForTimeout(30);
    const rulerBox = await button('Seek').boundingBox();
    assert.ok(rulerBox);
    await page.mouse.move(rulerBox.x + 120, rulerBox.y + 8);
    await page.mouse.down();
    await page.mouse.move(rulerBox.x + 220, rulerBox.y + 8, { steps: 5 });
    await page.mouse.up();
    await button('Loop range').click();
    assert.ok(Number(await input('In').inputValue()) > 0);
    await page.keyboard.press('Escape');
    await button('Undo').click();
    await edit('BPM', '110');
    await input('Meter').selectOption('3/4');
    await button('Metronome').click();
    assert.equal(await button('Metronome').getAttribute('aria-pressed'), 'true');

    for (let i = 0; i < 4; i++) {
      await button('Zoom in').click();
    }

    const notes = page.locator('.note');
    const first = notes.first();
    const left = await first.evaluate(el => el.getBoundingClientRect().left);
    await drag(first, 40, 0);
    assert.ok((await first.evaluate(el => el.getBoundingClientRect().left)) > left);
    const width = await first.evaluate(el => el.getBoundingClientRect().width);
    await drag(first, -32, 0, true);
    assert.ok((await first.evaluate(el => el.getBoundingClientRect().width)) < width);
    await notes.nth(1).click({ modifiers: ['Shift'] });
    const selectedNotes = await page.locator('.note[aria-pressed=true]').count();
    assert.ok(selectedNotes >= 2);
    await input('Grid').selectOption('1');
    await button('Quantize').click();
    const pitch = await first.getAttribute('aria-label');
    await menu('Note actions', 'Transpose down');
    assert.notEqual(await first.getAttribute('aria-label'), pitch);
    await drag(page.locator('.vbars button').first(), 0, 14);
    const copyCount = await page.locator('.note[aria-pressed=true]').count();
    assert.ok(copyCount >= 2);
    await page.keyboard.press('Control+c');
    const count = await notes.count();
    await page.keyboard.press('Control+v');
    assert.equal(await notes.count(), count + copyCount);
    await button('Undo').click();
    await page.getByRole('tab', { name: 'Details', exact: true }).click();
    await edit('Root', '67');
    await page.getByRole('tab', { name: 'Sound', exact: true }).click();
    await edit('Attack', '45');
    await button('Loop').first().click();
    await input('Layer').setInputFiles('public/music/Upright1.wav');
    await input('Region').locator('option').filter({ hasText: 'user-0.wav' }).waitFor({ state: 'attached' });
    await button('Mixer').click();
    const volume = Number(await input('Violin I volume').inputValue());
    await input('Violin I volume').press('ArrowDown');
    await button('Mute Violin II').first().click();
    await button('Solo Violin I').first().click();
    await input('Timeline zoom').press('ArrowRight');
    const rulerWidths = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.ruler-track'), el => Math.round(el.getBoundingClientRect().width)),
    );
    assert.equal(rulerWidths.length, 2);
    assert.equal(rulerWidths[0], rulerWidths[1]);
    assert.equal(await page.getByRole('button', { name: 'Game', exact: true }).count(), 0);
    const jsonDownload = page.waitForEvent('download');
    await menu('File', 'Project JSON');
    const json = await readFile(await (await jsonDownload).path());
    const project = JSON.parse(json.toString());
    assert.equal(project.tempo[0].bpm, 110);
    assert.equal(project.meter[0].numerator, 3);
    assert.equal(project.tracks[0].regions[0].rootNote, 67);
    assert.equal(project.tracks[0].regions[0].envelope.attack, 0.045);
    assert.ok(project.tracks[0].volume < volume);
    assert.ok(project.tracks[0].solo && project.tracks[1].muted);
    const events = project.tracks[0].clips[0].notes;
    assert.equal(events[0].velocity, events[1].velocity);
    assert.ok(Number.isInteger(events[0].beat) && Number.isInteger(events[1].beat));
    await page.keyboard.press('Control+s');
    await page.locator('[role=status]').getByText('Saved locally').waitFor();
    await page.reload();
    await menu('File', 'Recover autosave');
    await page.waitForFunction(() => document.querySelector<HTMLInputElement>('[aria-label="BPM"]')?.value === '110');
    const midi = await exportFile('MIDI file');
    assert.equal(midi.toString('ascii', 0, 4), 'MThd');
    await input('Open').setInputFiles({ name: 'check.mid', mimeType: 'audio/midi', buffer: midi });
    await page.waitForFunction(() => document.querySelector<HTMLElement>('[data-project-title]')?.dataset.projectTitle === 'check.mid');
    assert.deepEqual(await exportFile('Original MIDI'), midi);
    await input('Open').setInputFiles({ name: 'studio.json', mimeType: 'application/json', buffer: json });
    await page.waitForFunction(
      () => document.querySelector<HTMLElement>('[data-project-title]')?.dataset.projectTitle === 'The Death of Åse',
    );

    for (const [name, x, y] of [
      ['Resize arrangement', 0, 55],
      ['Resize inspector', -55, 0],
    ] as const) {
      const target = input(name);
      const before = await target.inputValue();
      await drag(target, x, y);
      assert.notEqual(await target.inputValue(), before);
    }

    const split = await input('Resize arrangement').inputValue();
    const side = await input('Resize inspector').inputValue();
    await page.waitForFunction(
      ([rows, inspector]) => localStorage.getItem('studio-rows') === rows && localStorage.getItem('studio-side') === inspector,
      [split, side],
    );
    await page.reload();
    await button('Play').waitFor();
    assert.equal(await input('Resize arrangement').inputValue(), split);
    assert.equal(await input('Resize inspector').inputValue(), side);
    await menu('View', 'Focus mode');
    await menu('View', 'Keyboard shortcuts');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('role')), 'dialog');
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.ok(await button('View').evaluate(el => document.activeElement === el));
    await button('Loop range').click();
    await edit('Out', '12');
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.ok(await button('Loop range').evaluate(el => document.activeElement === el));
    await menu('View', 'Focus mode');

    for (const width of [1920, 1024, 850, 430, 375]) {
      await page.setViewportSize({ width, height: 860 });
      await page.waitForTimeout(100);
      assert.ok(await page.locator('.transport').evaluate(el => el.scrollWidth <= el.clientWidth + 1), String(width));
      assert.ok(await button('Play').isVisible());
    }

    await button('Inspector').click();
    await button('Close inspector').click();
    assert.deepEqual(errors, []);
    console.log(type.name(), 'editing, playback, persistence, MIDI, layout and focus passed');
  } finally {
    await browser.close();
  }
}
