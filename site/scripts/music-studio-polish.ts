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
      const active = new Set<AudioBufferSourceNode>();
      const telemetry = { starts: [] as number[], peak: 0, active: 0 };
      Object.assign(window, { telemetry });

      AudioBufferSourceNode.prototype.start = function (...args: Parameters<typeof originalStart>) {
        telemetry.starts.push(args[0] ?? this.context.currentTime);
        active.add(this);
        telemetry.active = active.size;
        this.addEventListener(
          'ended',
          () => {
            active.delete(this);
            telemetry.active = active.size;
          },
          { once: true },
        );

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
    assert.equal(await button('Follow playhead').getAttribute('aria-pressed'), 'true', 'Follow playhead must start enabled');
    assert.equal(await button('Snap').getAttribute('aria-pressed'), 'true', 'Shared Snap toggle must start enabled');
    assert.ok(await button('File').isVisible(), 'File menu must be visible');
    assert.ok(await button('Edit').isVisible(), 'Edit menu must be visible');
    assert.ok(await button('View').isVisible(), 'View menu must be visible');
    assert.equal(
      await page.locator('[aria-label="Select time"], [aria-label="Add to selection"], [aria-label="Section markers"]').count(),
      0,
    );

    // Zoom in slightly for comfortable note placement tests (first open fits full 24 bars cleanly).
    for (let i = 0; i < 6; i++) {
      await button('Zoom in').click();
    }

    await page.waitForTimeout(50);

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

    // 2. Hold-to-audition existing notes: starts immediately on pointerdown, no mouse-up chirp, vertical drag switches pitch promptly, horizontal drag does NOT retrigger!
    const placed = page.locator('.note').last();
    const placedBox = await placed.boundingBox();
    assert.ok(placedBox);
    await resetTelemetry();
    await page.mouse.move(placedBox.x + placedBox.width / 2, placedBox.y + placedBox.height / 2);
    await page.mouse.down();
    await page.waitForFunction(() => (Reflect.get(window, 'telemetry') as { starts: number[] }).starts.length >= 1);
    assert.equal((await readTelemetry()).starts.length, 1, 'Holding existing note must audition immediately on pointerdown');
    await page.mouse.up();
    await page.waitForTimeout(80);
    assert.equal((await readTelemetry()).starts.length, 1, 'Releasing held note must not fire a redundant mouse-up chirp');

    await resetTelemetry();
    await page.mouse.move(placedBox.x + placedBox.width / 2, placedBox.y + placedBox.height / 2);
    await page.mouse.down();
    await page.waitForFunction(() => (Reflect.get(window, 'telemetry') as { starts: number[] }).starts.length >= 1);
    await page.mouse.move(placedBox.x + placedBox.width / 2, placedBox.y + placedBox.height / 2 - 20, { steps: 3 });
    await page.waitForFunction(() => (Reflect.get(window, 'telemetry') as { starts: number[] }).starts.length >= 2);
    await page.mouse.move(placedBox.x + placedBox.width / 2, placedBox.y + placedBox.height / 2 - 40, { steps: 3 });
    await page.waitForFunction(() => (Reflect.get(window, 'telemetry') as { starts: number[] }).starts.length >= 3);
    await page.mouse.up();
    await page.waitForTimeout(80);
    assert.equal(
      (await readTelemetry()).starts.length,
      3,
      'Initial hold + 2 vertical semitone steps must fire 3 auditions with no mouse-up chirp',
    );

    const movedBox = await placed.boundingBox();
    assert.ok(movedBox);
    await resetTelemetry();
    await page.mouse.move(movedBox.x + movedBox.width / 2, movedBox.y + movedBox.height / 2);
    await page.mouse.down();
    await page.waitForFunction(() => (Reflect.get(window, 'telemetry') as { starts: number[] }).starts.length >= 1);
    await page.mouse.move(movedBox.x + movedBox.width / 2 + 46, movedBox.y + movedBox.height / 2, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(60);
    assert.equal(
      (await readTelemetry()).starts.length,
      1,
      'Horizontal-only move must keep only the initial pointerdown hold audition without retriggering',
    );

    // Keyboard pitch change auditions cleanly, and all audition voices release with zero leaks.
    await resetTelemetry();
    await placed.focus();
    await page.keyboard.press('ArrowUp');
    await page.waitForFunction(() => (Reflect.get(window, 'telemetry') as { starts: number[] }).starts.length >= 1);
    assert.equal((await readTelemetry()).starts.length, 1);
    await page.waitForFunction(() => (Reflect.get(window, 'telemetry') as { active: number }).active === 0, undefined, { timeout: 6000 });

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

    // Fit timeline shows full arrangement, stays aligned, and hides the redundant horizontal scrollbar strip when no overflow exists!
    await button('Fit timeline').click();
    await page.waitForTimeout(60);
    const zFit = Number(await input('Timeline zoom').inputValue());
    assert.ok(zFit < zWheel);
    await assertAligned('after fit');
    assert.equal(await page.locator('.timeline-scrollbar').count(), 0, 'No blank horizontal scrollbar strip when timeline fits');
    await button('Hide velocity lane').click();
    assert.equal(
      await page.locator('.timeline-scrollbar').count(),
      0,
      'No blank horizontal scrollbar strip when timeline fits and velocity is collapsed',
    );
    await button('Velocity lane').click();
    assert.match(
      (await page.locator('[data-elapsed-time]').textContent()) ?? '',
      /^\d+:\d{2}\.\d \/ \d+:\d{2}\.\d$/,
      'Transport clock must display elapsed and total wall-clock time',
    );

    // 4. Consolidated single-band rulers: adaptive ticks + elapsed time, 9px loop drag threshold, Arrangement edits loop + top-down handles, Piano Roll ruler passive seek/scrub only.
    for (let i = 0; i < 6; i++) {
      await button('Zoom in').click();
    }

    const zLoop = Number(await input('Timeline zoom').inputValue());
    const rulerBox = await button('Seek').boundingBox();
    const rollRulerBox = await button('Seek within clip').boundingBox();
    assert.ok(rulerBox && rollRulerBox);

    // Verify adaptive ticks render clean non-float bar/beat labels AND readable elapsed-time captions.
    const rulerCheck = await page.locator('.arrange .ruler-track .tick').evaluateAll(els => {
      const bars: string[] = [];
      const times: string[] = [];

      for (const el of els) {
        const textNode = Array.from(el.childNodes)
          .filter(n => n.nodeType === Node.TEXT_NODE)
          .map(n => n.textContent?.trim() ?? '')
          .join('');

        if (textNode) {
          bars.push(textNode);
        }

        const timeEl = el.querySelector('.tick-time');

        if (timeEl?.textContent?.trim()) {
          times.push(timeEl.textContent.trim());
        }
      }

      return { bars, times };
    });
    assert.ok(rulerCheck.bars.length >= 4);
    assert.ok(
      rulerCheck.bars.every(t => /^\d+(?:\.\d+)?$/.test(t)),
      `Unexpected ruler labels: ${rulerCheck.bars.join(',')}`,
    );
    assert.ok(rulerCheck.times.length >= 2, 'Arrangement ruler must show spaced elapsed-time captions');
    assert.ok(
      rulerCheck.times.every(t => /^\d+:\d{2}$/.test(t)),
      `Unexpected ruler time labels: ${rulerCheck.times.join(',')}`,
    );

    // Split at cursor starts disabled when prerequisites are unmet.
    await page.keyboard.press('Escape');
    assert.equal(await button('Split at cursor').isDisabled(), true, 'Split at cursor must be disabled with no eligible selection');

    // Clear 9px drag threshold: a small 4px click-jitter on Arrangement ruler seeks cleanly and MUST NOT create a micro-loop!
    await page.mouse.move(rulerBox.x + zLoop * 4, rulerBox.y + rulerBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(rulerBox.x + zLoop * 4 + 4, rulerBox.y + rulerBox.height / 2, { steps: 2 });
    await page.mouse.up();
    await page.waitForTimeout(60);
    assert.equal(await page.locator('.studio output').textContent(), '002 · 1.00');
    assert.equal(
      await page.locator('.loop-range[data-active="true"]').count(),
      0,
      'Sub-threshold 4px ruler jitter must not spawn a micro-loop',
    );
    await assertAligned('after ruler click seek');
    await page.mouse.move(rollRulerBox.x + zLoop * 1, rollRulerBox.y + rollRulerBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(rollRulerBox.x + zLoop * 2.5, rollRulerBox.y + rollRulerBox.height / 2, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(50);
    assert.equal(await page.locator('.studio output').textContent(), '001 · 3.50');
    assert.equal(await page.locator('.loop-range[data-active="true"]').count(), 0, 'Piano Roll ruler drag must not activate loop');

    // Drag Arrangement ruler to create loop [2, 6] with top-down handles -> auto-activates Loop!
    await page.mouse.move(rulerBox.x + zLoop * 2, rulerBox.y + rulerBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(rulerBox.x + zLoop * 6, rulerBox.y + rulerBox.height / 2, { steps: 6 });
    await page.mouse.up();
    await page.locator('.loop-range[data-active="true"]').waitFor();
    assert.equal(await page.locator('[data-loop-handle="start"]').count(), 1, 'Loop start top-down handle required');
    assert.equal(await page.locator('[data-loop-handle="end"]').count(), 1, 'Loop end top-down handle required');
    assert.equal(await page.locator('.loop-band').count(), 1, 'Piano roll ruler must mirror active loop');
    assert.equal(await button('Loop').first().getAttribute('aria-pressed'), 'true');
    const loopRects = await page.evaluate(() => [
      document.querySelector<HTMLElement>('.loop-range')!.getBoundingClientRect(),
      document.querySelector<HTMLElement>('.loop-band')!.getBoundingClientRect(),
    ]);
    assert.ok(Math.abs(loopRects[0].left - loopRects[1].left) <= 1);
    assert.ok(Math.abs(loopRects[0].width - loopRects[1].width) <= 1);

    // Toggling Loop off preserves inactive bounds visibly; toggling Loop on restores [2, 6].
    await button('Loop').first().click();
    assert.equal(await page.locator('.loop-range[data-active="false"]').count(), 1, 'Inactive loop bounds must remain visibly distinct');
    await button('Loop').first().click();
    assert.equal(await page.locator('.loop-range[data-active="true"]').count(), 1, 'Toggling Loop back on restores bounds');

    // Drag loop bar body in Arrangement ruler right by 2 beats -> moves [2, 6] to [4, 8] preserving length.
    await page.mouse.move(rulerBox.x + zLoop * 4, rulerBox.y + rulerBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(rulerBox.x + zLoop * 6, rulerBox.y + rulerBox.height / 2, { steps: 6 });
    await page.mouse.up();
    await button('Loop range').click();
    assert.equal(Number(await input('In').inputValue()), 4);
    assert.equal(Number(await input('Out').inputValue()), 8);
    await page.keyboard.press('Escape');

    // Dragging inside the Piano Roll ruler over the active loop scrubs playhead and NEVER edits the loop.
    await page.mouse.move(rollRulerBox.x + zLoop * 4, rollRulerBox.y + rollRulerBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(rollRulerBox.x + zLoop * 3, rollRulerBox.y + rollRulerBox.height / 2, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(50);
    assert.equal(await page.locator('.studio output').textContent(), '001 · 4.00');
    await button('Loop range').click();
    assert.equal(Number(await input('In').inputValue()), 4);
    assert.equal(Number(await input('Out').inputValue()), 8);
    await page.keyboard.press('Escape');

    // Loop [4, 8]: Stop jumps to loop start (beat 4 = 002 · 1.00), Play starts at beat 4, and explicit seek after loop (beat 12 -> 14) suspends loop without snapping back!
    await button('Stop').click();
    await page.waitForTimeout(60);
    assert.equal(await page.locator('.studio output').textContent(), '002 · 1.00', 'Stop must reset to nonzero loop start');
    await button('Play').click();
    await page.waitForFunction(() => document.querySelector('[role=status]')?.textContent?.toLowerCase() === 'playing');
    await page.waitForTimeout(180);
    const barAfterLoopPlay = (await page.locator('.studio output').textContent()) ?? '';
    assert.ok(barAfterLoopPlay.startsWith('002'), `Play from Stop must start inside nonzero loop [4,8], got ${barAfterLoopPlay}`);

    // While actively looping inside [4, 8] (NOT suspended), dragging a brand-new loop [10, 14] must seek to beat 10 without clamping to old loop end 8!
    await page.mouse.move(rulerBox.x + zLoop * 10, rulerBox.y + rulerBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(rulerBox.x + zLoop * 14, rulerBox.y + rulerBox.height / 2, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(220);
    assert.ok(await button('Pause').isVisible(), 'Committing new loop while actively looping must continue playing');
    const barAfterActiveLoopCommit = (await page.locator('.studio output').textContent()) ?? '';
    assert.ok(
      barAfterActiveLoopCommit.startsWith('003 · 3'),
      `Committing new loop [10,14] while actively looping in [4,8] must seek to beat 10 (003 · 3.x), got ${barAfterActiveLoopCommit}`,
    );

    // Explicit seek after loop end (beat 16 = bar 5) during playback, followed immediately by a scrub past beat 18, must NOT snap back into [10, 14].
    await page.mouse.move(rollRulerBox.x + zLoop * 16, rollRulerBox.y + rollRulerBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(rollRulerBox.x + zLoop * 18, rollRulerBox.y + rollRulerBox.height / 2, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(350);
    const barAfterOutsideSeek = (await page.locator('.studio output').textContent()) ?? '';
    assert.ok(
      barAfterOutsideSeek.startsWith('005'),
      `Explicit outside-loop scrub must stay past loop end without snapping back, got ${barAfterOutsideSeek}`,
    );
    assert.equal(await page.locator('.loop-range').getAttribute('data-suspended'), 'true', 'Loop indicator should show suspended state');

    // Committing a new loop [6, 10] from suspended state also seeks to beat 6 and resumes looping cleanly.
    await page.mouse.move(rulerBox.x + zLoop * 6, rulerBox.y + rulerBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(rulerBox.x + zLoop * 10, rulerBox.y + rulerBox.height / 2, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(220);
    assert.ok(await button('Pause').isVisible(), 'Committing new loop during playback must continue playing');
    const barAfterNewLoop = (await page.locator('.studio output').textContent()) ?? '';
    assert.ok(
      barAfterNewLoop.startsWith('002 · 3'),
      `Committing new loop [6,10] during playback must seek to beat 6 (002 · 3.x), got ${barAfterNewLoop}`,
    );

    // Explicit ruler click while PAUSED seeks immediately and starts playback from that point!
    await button('Pause').click();
    await page.waitForFunction(() => document.querySelector('[role=status]')?.textContent?.toLowerCase() === 'paused');
    await page.mouse.click(rulerBox.x + zLoop * 5, rulerBox.y + rulerBox.height / 2);
    await page.waitForFunction(() => document.querySelector('[role=status]')?.textContent?.toLowerCase() === 'playing');
    await button('Stop').click();

    // Disable loop cleanly, and verify Split at cursor enables when clip covers cursor.
    await button('Loop').first().click();
    await page.mouse.click(rulerBox.x + zLoop * 4, rulerBox.y + rulerBox.height / 2);
    await page.locator('.clip').first().click();
    assert.equal(await button('Split at cursor').isDisabled(), false, 'Split at cursor must enable when selected clip covers playhead');

    // Ctrl+Shift+E must open Export dialog and NEVER be intercepted as Split even while a clip covers the playhead!
    const clipCountBeforeExportShortcut = await page.locator('.clip').count();
    await page.keyboard.press('Control+Shift+E');
    await page.getByRole('button', { name: 'ExoJS + TypeScript' }).waitFor();
    assert.equal(
      await page.locator('.clip').count(),
      clipCountBeforeExportShortcut,
      'Ctrl+Shift+E must open Export without splitting the selected clip',
    );
    await page.keyboard.press('Escape');

    // Snap OFF allows true unquantized loop boundary without grid quantization!
    await button('Snap').click();
    assert.equal(await button('Snap').getAttribute('aria-pressed'), 'false');
    await page.mouse.move(rulerBox.x + zLoop * 1.13, rulerBox.y + rulerBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(rulerBox.x + zLoop * 3.37, rulerBox.y + rulerBox.height / 2, { steps: 6 });
    await page.mouse.up();
    await button('Loop range').click();
    const freeIn = Number(await input('In').inputValue());
    const freeOut = Number(await input('Out').inputValue());
    await page.keyboard.press('Escape');
    assert.ok(
      Math.abs(freeIn * 4 - Math.round(freeIn * 4)) > 0.05 || Math.abs(freeOut * 4 - Math.round(freeOut * 4)) > 0.05,
      `Snap off must allow unquantized loop bounds, got [${freeIn}, ${freeOut}]`,
    );
    await button('Loop').first().click();
    await button('Snap').click();

    // 4b. Multi-clip / 5-track Arrangement <-> Piano Roll linkage: same-track clips, 5-track selection, marquee note select, delete & one-step undo!
    await button('Fit timeline').click();
    await page.waitForTimeout(60);

    await page.locator('.clip').nth(0).click();
    const c0Notes = await page.locator('.note').count();
    await page
      .locator('.clip')
      .nth(1)
      .click({ modifiers: ['Control'] });
    const c01Notes = await page.locator('.note').count();
    assert.ok(c01Notes > c0Notes, `Selecting 2 clips on same track must show both clips' notes (${c0Notes} -> ${c01Notes})`);
    assert.ok(await input('Draw target').isVisible(), 'Draw target selector must appear when multiple clips are displayed');

    // Select all 5 tracks' clip 1 via Ctrl-click -> Piano Roll shows notes from ALL 5 tracks in their real track colors!
    await page.locator('.clip').nth(0).click();

    for (const clipIdx of [3, 6, 9, 12]) {
      await page
        .locator('.clip')
        .nth(clipIdx)
        .click({ modifiers: ['Control'] });
    }

    const representedTracks = await page
      .locator('.note')
      .evaluateAll(els => [...new Set(els.map(el => el.getAttribute('data-track')))].sort());
    assert.deepEqual(representedTracks, ['0', '1', '2', '3', '4'], 'All 5 selected tracks must appear as editable notes in Piano Roll');

    const allFiveCount = await page.locator('.note').count();
    await button('Select notes').click();
    const sheetBox = (await page.locator('.roll').boundingBox())!;
    await page.mouse.move(sheetBox.x + 170, sheetBox.y + 40);
    await page.mouse.down();
    await page.mouse.move(sheetBox.x + 420, sheetBox.y + 240, { steps: 6 });
    await page.mouse.up();
    const marqueeCount = await page.locator('.note[aria-pressed="true"]').count();
    assert.ok(marqueeCount >= 2, `Piano Roll marquee should select notes across displayed clips, got ${marqueeCount}`);
    await page.keyboard.press('Delete');
    assert.equal(
      await page.locator('.note').count(),
      allFiveCount - marqueeCount,
      'Delete must remove selected multi-track notes in one step',
    );
    await button('Undo').click();
    assert.equal(await page.locator('.note').count(), allFiveCount, 'One-step Undo must restore all deleted multi-track notes');
    await button('Draw').click();

    // Writing a new note into a chosen Draw target clip while multiple clips are displayed in Piano Roll.
    await input('Draw target').selectOption('1:0');
    const track1Before = await page.locator('.note[data-track="1"]').count();
    const track0Before = await page.locator('.note[data-track="0"]').count();
    await page.mouse.click(sheetBox.x + 190, sheetBox.y + 46);
    await page.waitForTimeout(40);
    assert.equal(await page.locator('.note[data-track="1"]').count(), track1Before + 1, 'New note must land in chosen Draw target clip');
    assert.equal(await page.locator('.note[data-track="0"]').count(), track0Before, 'Non-target displayed clip must remain unchanged');
    await button('Undo').click();

    // Arrangement empty-lane rectangle marquee selection + grouped clip drag (preserving track ownership & relative offsets) + one-step undo!
    await page.locator('.clip').nth(0).click();
    const clip0Before = await page.locator('.clip').nth(0).boundingBox();
    const clip3Before = await page.locator('.clip').nth(3).boundingBox();
    assert.ok(clip0Before && clip3Before);
    const clipOffsetBefore = clip3Before.x - clip0Before.x;
    const lane0Box = (await page.locator('.lane').nth(1).boundingBox())!;
    const clip2Before = (await page.locator('.clip').nth(2).boundingBox())!;
    const clip5Before = (await page.locator('.clip').nth(5).boundingBox())!;
    const startMarqueeX = Math.min(lane0Box.x + lane0Box.width - 8, clip2Before.x + clip2Before.width + 24);
    await page.mouse.move(startMarqueeX, clip2Before.y + 6);
    await page.mouse.down();
    await page.mouse.move(clip2Before.x + clip2Before.width - 20, clip5Before.y + clip5Before.height - 6, { steps: 6 });
    await page.mouse.up();
    const marqueeClips = await page.locator('.clip[aria-pressed="true"]').count();
    assert.ok(marqueeClips >= 2, `Arrangement rectangle marquee must select clips across tracks, got ${marqueeClips}`);
    const pairDiffBefore = clip5Before.x - clip2Before.x;
    await page.mouse.move(clip2Before.x + clip2Before.width / 2, clip2Before.y + clip2Before.height / 2);
    await page.mouse.down();
    await page.mouse.move(clip2Before.x + clip2Before.width / 2 + 44, clip2Before.y + clip2Before.height / 2, { steps: 6 });
    await page.mouse.up();
    const clip2After = (await page.locator('.clip').nth(2).boundingBox())!;
    const clip5After = (await page.locator('.clip').nth(5).boundingBox())!;
    assert.ok(clip2After.x > clip2Before.x + 12, 'Grouped clip drag must move first selected clip');
    assert.ok(clip5After.x > clip5Before.x + 12, 'Grouped clip drag must move second selected clip together');
    assert.ok(Math.abs(clip5After.x - clip2After.x - pairDiffBefore) <= 2, 'Grouped clip drag must preserve relative clip offset');
    await button('Undo').click();
    const clip2Undo = (await page.locator('.clip').nth(2).boundingBox())!;
    const clip5Undo = (await page.locator('.clip').nth(5).boundingBox())!;
    assert.ok(
      Math.abs(clip2Undo.x - clip2Before.x) <= 2 && Math.abs(clip5Undo.x - clip5Before.x) <= 2,
      'One-step Undo must restore both clips',
    );
    assert.ok(Math.abs(clipOffsetBefore) >= 0);

    // Single-edge note resize: dragging right edge keeps left edge fixed; dragging left edge keeps right edge fixed!
    await page.locator('.clip').nth(0).click();

    for (let i = 0; i < 6; i++) {
      await button('Zoom in').click();
    }

    const testNote = page.locator('.note').first();
    const nb0 = (await testNote.boundingBox())!;
    await page.mouse.move(nb0.x + nb0.width - 2, nb0.y + nb0.height / 2);
    await page.mouse.down();
    await page.mouse.move(nb0.x + nb0.width + 24, nb0.y + nb0.height / 2, { steps: 4 });
    await page.mouse.up();
    const nb1 = (await testNote.boundingBox())!;
    assert.ok(Math.abs(nb1.x - nb0.x) <= 1, `Right-edge resize must keep left edge fixed (${nb0.x} -> ${nb1.x})`);
    assert.ok(nb1.width > nb0.width + 8, 'Right-edge resize must extend note duration');
    const right1 = nb1.x + nb1.width;
    // Clear selection first so left-edge resize exercises an unselected note and proves zero leaked style.translate!
    await page.keyboard.press('Escape');
    await page.mouse.move(nb1.x + 2, nb1.y + nb1.height / 2);
    await page.mouse.down();
    await page.mouse.move(nb1.x + 16, nb1.y + nb1.height / 2, { steps: 4 });
    await page.mouse.up();
    const nb2 = (await testNote.boundingBox())!;
    assert.equal(await testNote.evaluate(el => el.style.translate), '', 'Left-edge resize must clear temporary translate on pointerup');
    assert.ok(
      Math.abs(nb2.x + nb2.width - right1) <= 1.5,
      `Left-edge resize must keep right edge fixed (${right1} -> ${nb2.x + nb2.width})`,
    );
    await button('Undo').click();
    await button('Undo').click();
    await button('Fit timeline').click();
    await page.waitForTimeout(40);

    // Focus-scoped Delete: selecting a clip in Arrangement, then focusing Piano Roll empty area and pressing Delete must NOT delete the clip.
    await page.locator('.clip').first().click();
    const clipsBefore = await page.locator('.clip').count();
    await page.locator('.roll .ruler-track').click({ position: { x: 40, y: 14 } });
    await page.keyboard.press('Delete');
    await page.waitForTimeout(50);
    assert.equal(await page.locator('.clip').count(), clipsBefore, 'Delete while focused in Piano Roll must not delete Arrangement clip');

    // Follow Playhead: re-enable explicitly, verify manual horizontal scroll suspends it without fighting or snapping back!
    if ((await button('Follow playhead').getAttribute('aria-pressed')) !== 'true') {
      await button('Follow playhead').click();
    }

    assert.equal(await button('Follow playhead').getAttribute('aria-pressed'), 'true');

    for (let i = 0; i < 6; i++) {
      await button('Zoom in').click();
    }

    await page.mouse.move(rollBox.x + 280, rollBox.y + 120);
    await page.mouse.wheel(180, 0);
    await page.waitForTimeout(80);
    assert.equal(
      await button('Follow playhead').getAttribute('aria-pressed'),
      'false',
      'Manual horizontal scroll must automatically suspend Follow Playhead',
    );
    const scrollAfterManual = await page.evaluate(() => document.querySelector<HTMLElement>('.arrange')!.scrollLeft);
    assert.ok(scrollAfterManual > 0, 'Manual horizontal wheel must advance shared timeline');

    await button('Follow playhead').click();
    assert.equal(await button('Follow playhead').getAttribute('aria-pressed'), 'true', 'Follow Playhead must re-enable explicitly');
    const thumbBox = await page.locator('.timeline-scrollbar .hbar-thumb').boundingBox();
    assert.ok(thumbBox && thumbBox.width >= 36 && thumbBox.height >= 5, 'Custom horizontal scrollbar thumb must be visibly rendered');
    await page.mouse.move(thumbBox.x + thumbBox.width / 2, thumbBox.y + thumbBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(thumbBox.x + thumbBox.width / 2 + 120, thumbBox.y + thumbBox.height / 2, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(40);
    assert.equal(await button('Follow playhead').getAttribute('aria-pressed'), 'false', 'Scrollbar drag must also suspend Follow Playhead');
    await assertAligned('after custom scrollbar thumb drag');
    await button('Follow playhead').click();
    await button('Fit timeline').click();
    await page.waitForTimeout(60);

    // 5. Space toggles play/pause even when focus is on toolbar buttons, never in text/numeric fields; editing during playback preserves play.
    for (let i = 0; i < 6; i++) {
      await button('Zoom in').click();
    }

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

    // 5b. Auto-create bar-aligned clip when drawing into empty space past existing clips + interactive waveform loop marker & live audition playhead.
    await button('Fit timeline').click();
    await page.waitForTimeout(60);
    // Delete the 3rd clip on Violin I so beats 64..96 are open empty space on track 0.
    await page.locator('.clip').nth(2).click();
    await page.keyboard.press('Delete');
    const clipsBeforeAuto = await page.locator('.clip').count();
    await page.locator('.clip').nth(0).click();
    const fitZoomVal = Number(await input('Timeline zoom').inputValue());
    const sheetBounds = (await page.locator('.sheet-body').boundingBox())!;
    const rollVisBox = (await page.locator('.roll').boundingBox())!;
    // Draw a note at beat 74 (bar 19, empty space beyond Violin I's 2 clips) -> auto-creates a bar-aligned clip!
    await page.mouse.click(sheetBounds.x + fitZoomVal * 74, rollVisBox.y + 80);
    await page.waitForTimeout(80);
    assert.equal(await page.locator('.clip').count(), clipsBeforeAuto + 1, 'Drawing into empty track space must auto-create a clip');
    await button('Undo').click();
    assert.equal(await page.locator('.clip').count(), clipsBeforeAuto, 'One-step Undo must remove auto-created clip');
    await button('Undo').click();

    // Interactive sample waveform: Hold-to-test envelope drives live audio-clock playhead; dragging loop start updates bounds and undoes cleanly.
    const loopReadoutBefore = (await page.locator('.wave-loop-readout').textContent()) ?? '';
    const startHandle = page.getByRole('button', { name: 'Sample loop start', exact: true });
    const shBox = (await startHandle.boundingBox())!;
    await page.mouse.move(shBox.x + shBox.width / 2, shBox.y + shBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(shBox.x + shBox.width / 2 - 28, shBox.y + shBox.height / 2, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(60);
    const loopReadoutAfter = (await page.locator('.wave-loop-readout').textContent()) ?? '';
    assert.notEqual(loopReadoutAfter, loopReadoutBefore, 'Dragging waveform loop start marker must update sample loop bounds');
    await button('Undo').click();
    assert.equal(
      (await page.locator('.wave-loop-readout').textContent()) ?? '',
      loopReadoutBefore,
      'Undo must restore original sample loop bounds',
    );

    const holdBtn = page.getByRole('button', { name: 'Hold to test envelope', exact: true });
    const hb = (await holdBtn.boundingBox())!;
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await page.mouse.down();
    await page.waitForFunction(
      () => {
        const head = document.querySelector<HTMLElement>('[data-wave-playhead]');

        return Boolean(head && head.style.opacity === '1' && Number.parseFloat(head.style.left) > 0);
      },
      undefined,
      { timeout: 4000 },
    );
    await page.mouse.up();
    await page.waitForFunction(() => document.querySelector<HTMLElement>('[data-wave-playhead]')?.style.opacity === '0', undefined, {
      timeout: 4000,
    });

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
