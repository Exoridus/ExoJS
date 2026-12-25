import assert from 'node:assert/strict';

import { chromium, firefox } from 'playwright';

const url = process.argv[2] ?? 'http://localhost:4392/ExoJS/tools/music-studio/';

for (const type of [chromium, firefox]) {
  const browser = await type.launch();

  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
    const errors: string[] = [];
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => {
      errors.push(error.message);
    });
    page.on('dialog', dialog => dialog.accept());

    await page.addInitScript(() => {
      const originalConnect = AudioNode.prototype.connect;
      const originalStart = AudioBufferSourceNode.prototype.start;
      const taps: AnalyserNode[] = [];
      const outputs = new WeakSet<AudioNode>();
      const pcm = new Float32Array(2048);
      const telemetry = { starts: [] as number[], peak: 0 };
      Object.assign(window, { telemetry });

      AudioBufferSourceNode.prototype.start = function (...args: Parameters<typeof originalStart>) {
        telemetry.starts.push(args[0] ?? this.context.currentTime);

        return Reflect.apply(originalStart, this, args);
      };

      AudioNode.prototype.connect = new Proxy(originalConnect, {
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

          for (const sample of pcm) {
            telemetry.peak = Math.max(telemetry.peak, Math.abs(sample));
          }
        }
      }, 20);
    });

    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const input = (name: string) => page.getByLabel(name, { exact: true });
    const resetTelemetry = () =>
      page.evaluate(() => {
        const t = Reflect.get(window, 'telemetry') as { starts: number[]; peak: number };
        t.starts.length = 0;
        t.peak = 0;
      });
    const readTelemetry = () => page.evaluate(() => Reflect.get(window, 'telemetry') as { starts: number[]; peak: number });

    const assertAligned = async (label: string) => {
      const m = await page.evaluate(() => {
        const rulers = Array.from(document.querySelectorAll<HTMLElement>('.ruler-track')).map(el => el.getBoundingClientRect());
        const rail = document.querySelector<HTMLElement>('.rail')!.getBoundingClientRect();
        const sheet = document.querySelector<HTMLElement>('.sheet-body')!.getBoundingClientRect();
        const vbars = document.querySelector<HTMLElement>('.vbars')!.getBoundingClientRect();
        const cursors = Array.from(document.querySelectorAll<HTMLElement>('.cursor')).map(el => el.getBoundingClientRect().left);
        const arrange = document.querySelector<HTMLElement>('.arrange')!;
        const roll = document.querySelector<HTMLElement>('.roll')!;
        const vel = document.querySelector<HTMLElement>('.velocity')!;

        return {
          r0: rulers[0],
          r1: rulers[1],
          railLeft: rail.left,
          sheetLeft: sheet.left,
          vbarsLeft: vbars.left,
          cursors,
          scroll: [arrange.scrollLeft, roll.scrollLeft, vel.scrollLeft],
        };
      });
      assert.ok(Math.abs(m.r0.left - m.r1.left) <= 1, `${label}: ruler left mismatch ${m.r0.left} vs ${m.r1.left}`);
      assert.ok(Math.abs(m.r0.width - m.r1.width) <= 1, `${label}: ruler width mismatch ${m.r0.width} vs ${m.r1.width}`);
      assert.ok(Math.abs(m.railLeft - m.sheetLeft) <= 1, `${label}: rail/sheet left mismatch ${m.railLeft} vs ${m.sheetLeft}`);
      assert.ok(Math.abs(m.sheetLeft - m.vbarsLeft) <= 1, `${label}: sheet/vbars left mismatch ${m.sheetLeft} vs ${m.vbarsLeft}`);
      assert.equal(m.cursors.length, 3, `${label}: expected 3 playheads`);
      assert.ok(Math.abs(m.cursors[0] - m.cursors[1]) <= 1, `${label}: playhead align ${m.cursors.join(',')}`);
      assert.ok(Math.abs(m.cursors[1] - m.cursors[2]) <= 1, `${label}: velocity playhead align ${m.cursors.join(',')}`);
      assert.ok(Math.abs(m.scroll[0] - m.scroll[1]) <= 1, `${label}: scroll mismatch ${m.scroll.join(',')}`);
      assert.ok(Math.abs(m.scroll[1] - m.scroll[2]) <= 1, `${label}: velocity scroll mismatch ${m.scroll.join(',')}`);
    };

    await page.goto(url);
    await button('Play').waitFor();
    await assertAligned('initial');

    // 1. Immediate note placement audition without starting full playback, and no duplicates on duration drag/commit.
    const roll = page.locator('.roll');
    await resetTelemetry();
    const noteCountBefore = await page.locator('.note').count();
    const rollBox = await roll.boundingBox();
    assert.ok(rollBox);
    const placeX = rollBox.x + 260;
    const placeY = rollBox.y + 180;
    await page.mouse.move(placeX, placeY);
    await page.mouse.down();
    await page.waitForFunction(() => (Reflect.get(window, 'telemetry') as { starts: number[] }).starts.length >= 1);
    const onDownStarts = (await readTelemetry()).starts.length;
    assert.equal(onDownStarts, 1, 'Note placement should trigger audition once on pointerdown');
    await page.mouse.move(placeX + 60, placeY, { steps: 6 });
    await page.mouse.up();
    await page.waitForFunction(() => (Reflect.get(window, 'telemetry') as { peak: number }).peak > 0.0001);
    const afterPlace = await readTelemetry();
    assert.equal(afterPlace.starts.length, 1, 'Duration drag and commit must not duplicate audition trigger');
    assert.equal(await page.locator('.note').count(), noteCountBefore + 1);
    assert.ok(await button('Play').isVisible(), 'Note placement must not start full playback');

    // 2. Vertical drag auditions each semitone change once; horizontal-only drag does not re-audition.
    const placed = page.locator('.note').last();
    const placedBox = await placed.boundingBox();
    assert.ok(placedBox);
    await resetTelemetry();
    await page.mouse.move(placedBox.x + placedBox.width / 2, placedBox.y + placedBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(placedBox.x + placedBox.width / 2, placedBox.y + placedBox.height / 2 - 20, { steps: 3 });
    await page.waitForFunction(() => (Reflect.get(window, 'telemetry') as { starts: number[] }).starts.length >= 1);
    await page.mouse.move(placedBox.x + placedBox.width / 2, placedBox.y + placedBox.height / 2 - 40, { steps: 3 });
    await page.waitForFunction(() => (Reflect.get(window, 'telemetry') as { starts: number[] }).starts.length >= 2);
    await page.mouse.up();
    await page.waitForTimeout(80);
    assert.equal((await readTelemetry()).starts.length, 2, 'Dragging across 2 semitones must trigger exactly 2 auditions');

    const movedBox = await placed.boundingBox();
    assert.ok(movedBox);
    await resetTelemetry();
    await page.mouse.move(movedBox.x + movedBox.width / 2, movedBox.y + movedBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(movedBox.x + movedBox.width / 2 + 46, movedBox.y + movedBox.height / 2, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(60);
    assert.equal((await readTelemetry()).starts.length, 0, 'Horizontal-only move must not fire pitch audition');

    // Keyboard pitch change auditions cleanly.
    await resetTelemetry();
    await placed.focus();
    await page.keyboard.press('ArrowUp');
    await page.waitForFunction(() => (Reflect.get(window, 'telemetry') as { starts: number[] }).starts.length >= 1);
    assert.equal((await readTelemetry()).starts.length, 1);

    // 3. Coherent horizontal zoom (button, pointer-anchored Ctrl+Wheel, Fit) and synchronized scroll.
    const z0 = Number(await input('Timeline zoom').inputValue());
    await button('Zoom in').click();
    const z1 = Number(await input('Timeline zoom').inputValue());
    assert.ok(z1 > z0);
    await assertAligned('after zoom in');

    // Horizontal scroll sync from arrangement to piano roll and vice versa.
    await page.evaluate(() => {
      document.querySelector<HTMLElement>('.arrange')!.scrollLeft = 240;
    });
    await page.waitForTimeout(60);
    await assertAligned('after arrange scroll');
    await page.evaluate(() => {
      document.querySelector<HTMLElement>('.roll')!.scrollLeft = 420;
    });
    await page.waitForTimeout(60);
    await assertAligned('after roll scroll');

    // Pointer-anchored Ctrl+Wheel zoom over piano roll keeps the beat under pointer anchored.
    const anchorX = rollBox.x + 420;
    const anchorY = rollBox.y + 200;
    const beatBefore = await page.evaluate(clientX => {
      const r = document.querySelector<HTMLElement>('.roll')!;
      const head = r.querySelector<HTMLElement>('.ruler strong')!.offsetWidth;
      const z = Number(document.querySelector<HTMLInputElement>('[aria-label="Timeline zoom"]')!.value);

      return (r.scrollLeft + (clientX - r.getBoundingClientRect().left - head)) / z;
    }, anchorX);
    await page.mouse.move(anchorX, anchorY);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -180);
    await page.keyboard.up('Control');
    await page.waitForTimeout(80);
    const zWheel = Number(await input('Timeline zoom').inputValue());
    assert.ok(zWheel > z1, 'Ctrl+Wheel up must zoom in');
    await assertAligned('after wheel zoom');
    const beatAfter = await page.evaluate(clientX => {
      const r = document.querySelector<HTMLElement>('.roll')!;
      const head = r.querySelector<HTMLElement>('.ruler strong')!.offsetWidth;
      const z = Number(document.querySelector<HTMLInputElement>('[aria-label="Timeline zoom"]')!.value);

      return (r.scrollLeft + (clientX - r.getBoundingClientRect().left - head)) / z;
    }, anchorX);
    assert.ok(Math.abs(beatAfter - beatBefore) < 0.35, `Pointer-anchored beat drifted: ${beatBefore} -> ${beatAfter}`);
    assert.equal(await page.locator('.note[aria-pressed=true]').count(), 1, 'Zoom must preserve note selection');

    // Fit timeline shows full arrangement and stays aligned.
    await button('Fit timeline').click();
    await page.waitForTimeout(60);
    const zFit = Number(await input('Timeline zoom').inputValue());
    assert.ok(zFit < zWheel);
    await assertAligned('after fit');

    // 4. Ruler seek, draggable/resizable loop range, and lower-ruler scrub.
    await button('Zoom in').click();
    await button('Zoom in').click();
    const zLoop = Number(await input('Timeline zoom').inputValue());
    const rulerBox = await button('Seek').boundingBox();
    assert.ok(rulerBox);

    // Click to seek on arrangement ruler, and scrub lower ruler even when loop is off.
    await page.mouse.click(rulerBox.x + zLoop * 4, rulerBox.y + 22);
    await page.waitForTimeout(60);
    assert.equal(await page.locator('.studio output').textContent(), '002 · 1.00');
    await assertAligned('after ruler click seek');
    await page.mouse.move(rulerBox.x + zLoop * 1, rulerBox.y + 24);
    await page.mouse.down();
    await page.mouse.move(rulerBox.x + zLoop * 2.5, rulerBox.y + 24, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(50);
    assert.equal(await page.locator('.studio output').textContent(), '001 · 3.50');
    assert.equal(await page.locator('.loop-range').count(), 0, 'Lower-ruler scrub with loop off must not create a loop');

    // Drag top loop lane to create loop [2, 6].
    await page.mouse.move(rulerBox.x + zLoop * 2, rulerBox.y + 6);
    await page.mouse.down();
    await page.mouse.move(rulerBox.x + zLoop * 6, rulerBox.y + 6, { steps: 6 });
    await page.mouse.up();
    await page.locator('.loop-range').waitFor();
    assert.equal(await page.locator('.loop-band').count(), 1, 'Piano roll ruler must mirror active loop');
    assert.equal(await button('Loop').first().getAttribute('aria-pressed'), 'true');
    const loopRects = await page.evaluate(() => [
      document.querySelector<HTMLElement>('.loop-range')!.getBoundingClientRect(),
      document.querySelector<HTMLElement>('.loop-band')!.getBoundingClientRect(),
    ]);
    assert.ok(Math.abs(loopRects[0].left - loopRects[1].left) <= 1);
    assert.ok(Math.abs(loopRects[0].width - loopRects[1].width) <= 1);

    // Drag loop bar body right by 2 beats -> moves [2, 6] to [4, 8] preserving length.
    await page.mouse.move(rulerBox.x + zLoop * 4, rulerBox.y + 6);
    await page.mouse.down();
    await page.mouse.move(rulerBox.x + zLoop * 6, rulerBox.y + 6, { steps: 6 });
    await page.mouse.up();
    await button('Loop range').click();
    assert.equal(Number(await input('In').inputValue()), 4);
    assert.equal(Number(await input('Out').inputValue()), 8);
    await page.keyboard.press('Escape');

    // Drag lower ruler directly under active loop start edge -> must scrub playhead without resizing loop.
    await page.mouse.move(rulerBox.x + zLoop * 4, rulerBox.y + 24);
    await page.mouse.down();
    await page.mouse.move(rulerBox.x + zLoop * 3, rulerBox.y + 24, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(50);
    assert.equal(await page.locator('.studio output').textContent(), '001 · 4.00');
    await button('Loop range').click();
    assert.equal(Number(await input('In').inputValue()), 4);
    assert.equal(Number(await input('Out').inputValue()), 8);
    await page.keyboard.press('Escape');

    // Collapsing and re-expanding a pane while horizontally scrolled preserves aligned scrollLeft.
    await page.evaluate(() => {
      document.querySelector<HTMLElement>('.arrange')!.scrollLeft = 220;
    });
    await page.waitForTimeout(40);
    await button('Collapse piano roll').click();
    await button('Show piano roll').click();
    await page.waitForTimeout(40);
    await assertAligned('after collapse/expand while scrolled');
    await page.evaluate(() => {
      document.querySelector<HTMLElement>('.arrange')!.scrollLeft = 0;
    });
    await page.waitForTimeout(40);

    // Arrow keys on a range slider while a time selection is active adjust the slider, not the time range.
    await button('Select time').click();
    const railBox = await page.locator('.rail').first().boundingBox();
    assert.ok(railBox);
    await page.mouse.move(railBox.x + zLoop * 1, railBox.y + 18);
    await page.mouse.down();
    await page.mouse.move(railBox.x + zLoop * 2, railBox.y + 18, { steps: 4 });
    await page.mouse.up();
    const rangeLabelBefore = await button('Selection actions').innerText();
    const zoomBeforeArrow = Number(await input('Timeline zoom').inputValue());
    await input('Timeline zoom').focus();
    await page.keyboard.press('ArrowRight');
    assert.ok(Number(await input('Timeline zoom').inputValue()) > zoomBeforeArrow, 'Slider arrow key must adjust zoom slider');
    assert.equal(await button('Selection actions').innerText(), rangeLabelBefore, 'Slider arrow key must not move time selection');
    await button('Select time').click();
    await page.keyboard.press('Escape');

    // 5. Space toggles play/pause even when focus is on toolbar buttons, never in text/numeric fields; editing during playback preserves play.
    await button('Draw').focus();
    await page.keyboard.press('Space');
    await page.waitForFunction(() => document.querySelector('[role=status]')?.textContent?.toLowerCase() === 'playing');

    // Place a note while playing -> note added AND playback stays running!
    const countWhilePlaying = await page.locator('.note').count();
    await page.mouse.click(placeX + 120, placeY + 20);
    await page.waitForTimeout(200);
    assert.equal(await page.locator('.note').count(), countWhilePlaying + 1);
    assert.ok(await button('Pause').isVisible(), 'Editing during playback must preserve playing state');

    // Edit while playing and immediately pause -> in-flight resync must not resurrect playback.
    await page.mouse.click(placeX + 160, placeY + 40);
    await button('Velocity lane').focus();
    await page.keyboard.press('Space');
    await page.waitForFunction(() => document.querySelector('[role=status]')?.textContent?.toLowerCase() === 'paused');
    await page.waitForTimeout(300);
    assert.ok(await button('Play').isVisible(), 'Pause during edit resync must stay paused');

    // Space in text/number field must not resume playback.
    await input('BPM').focus();
    await page.keyboard.press('Space');
    await page.waitForTimeout(80);
    assert.ok(await button('Play').isVisible());
    await page.keyboard.press('Escape');
    await button('Stop').click();

    // 6. Responsive alignment check across reduced viewport sizes.
    for (const width of [1024, 430]) {
      await page.setViewportSize({ width, height: 860 });
      await page.waitForTimeout(120);
      await assertAligned(`viewport ${width}`);
    }

    assert.deepEqual(errors, []);
    console.log(type.name(), 'audition, unified timeline zoom/scroll, ruler seek/scrub/loop and Space/playback polish passed');
  } finally {
    await browser.close();
  }
}
