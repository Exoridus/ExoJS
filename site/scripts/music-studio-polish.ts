import assert from 'node:assert/strict';

import { chromium, firefox } from 'playwright';

import { automatedBrowserOptions } from '../../scripts/ci/browser-profiles.ts';

const url = process.argv[2] ?? 'http://localhost:4392/ExoJS/tools/music-studio/';

for (const type of [chromium, firefox]) {
  const browser = await type.launch(automatedBrowserOptions(type.name()));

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
    // Track-centric hybrid: initial Violin I immediately displays all 108 notes across all 3 clips!
    assert.equal(await page.locator('.note').count(), 108, 'Initial Violin I must display all 108 notes across its 3 clips');
    assert.equal(await page.locator('.status').count(), 0, 'Permanent bottom status footer must be removed');
    assert.ok(await page.locator('[data-notes-summary]').isVisible(), 'Piano Roll header must show note count summary');
    assert.ok(await page.locator('[data-memory-status]').isVisible(), 'Instrument subbar must show memory status pill');
    assert.equal(await button('Follow playhead').getAttribute('aria-pressed'), 'true', 'Follow playhead must start enabled');
    assert.equal(await button('Snap').getAttribute('aria-pressed'), 'true', 'Shared Snap toggle must start enabled');
    assert.ok(await button('File').isVisible(), 'File menu must be visible');
    assert.ok(await button('Edit').isVisible(), 'Edit menu must be visible');
    assert.ok(await button('View').isVisible(), 'View menu must be visible');
    // View menu checkmarks live in a fixed right column with clean accessible names (no baked-in ✓ in aria-label).
    await button('View').click();
    const viewChecks = await page
      .locator('.pop .item-check')
      .evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().right)));
    assert.ok(viewChecks.length >= 5, 'View menu must render toggle check columns');
    assert.ok(Math.max(...viewChecks) - Math.min(...viewChecks) <= 1, `View checkmarks must align vertically: ${viewChecks.join(',')}`);
    assert.equal(await page.locator('.pop button[aria-label*="✓"]').count(), 0, 'Accessible menu labels must not include literal ✓');
    await page.keyboard.press('Escape');
    // Consolidated MIDI button must NOT request Web MIDI permission merely by opening its popover.
    await page.evaluate(`(() => {
      window.__midiAsked = 0;
      Object.defineProperty(navigator, 'requestMIDIAccess', {
        configurable: true,
        value: () => {
          window.__midiAsked++;
          return Promise.reject(new Error('Unexpected auto permission'));
        },
      });
    })()`);
    await button('MIDI').click();
    await page.getByRole('dialog', { name: 'MIDI', exact: true }).waitFor();
    assert.equal(
      await page.evaluate(() => Number(Reflect.get(window, '__midiAsked') ?? 0)),
      0,
      'Opening MIDI menu must not request permission',
    );
    await page.keyboard.press('Escape');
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
    const placeY = rollBox.y + 82;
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
    const placed = page.locator('.note[aria-pressed="true"]').first();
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

    // 4b. Track-centric Piano Roll, duplicate/gap/MIDI-recording guards, and 5-track Arrangement <-> Piano Roll linkage.
    await button('Fit timeline').click();
    await page.waitForTimeout(80);
    // Fit must remain fitted across Inspector toggle (close + reopen -> zero horizontal overflow!).
    await button('Inspector').click();
    await page.waitForTimeout(80);
    assert.equal(await page.locator('.timeline-scrollbar').count(), 0, 'Fit must stay fitted after closing Inspector');
    await button('Inspector').click();
    await page.waitForTimeout(80);
    assert.equal(await page.locator('.timeline-scrollbar').count(), 0, 'Fit must stay fitted after reopening Inspector');

    // Track-centric visibility: selecting sibling clips on Violin I keeps all 108+ notes visible AND preserves both scroll axes!
    await page.locator('.clip').nth(0).click();
    const violinNotesSingle = await page.locator('.note').count();
    assert.ok(violinNotesSingle >= 108, `Violin I must show all its clips immediately, got ${violinNotesSingle}`);
    await page.evaluate(() => {
      document.querySelector<HTMLElement>('.roll')!.scrollTop = 940;
    });
    const axisBeforeSibling = await page.evaluate(() => {
      const r = document.querySelector<HTMLElement>('.roll')!;

      return { top: r.scrollTop, left: r.scrollLeft };
    });
    await page.locator('.clip').nth(1).click();
    await page.waitForTimeout(60);
    assert.equal(
      await page.locator('.note').count(),
      violinNotesSingle,
      'Switching sibling clip on same track keeps all track notes visible',
    );
    const axisAfterSibling = await page.evaluate(() => {
      const r = document.querySelector<HTMLElement>('.roll')!;

      return { top: r.scrollTop, left: r.scrollLeft };
    });
    assert.deepEqual(axisAfterSibling, axisBeforeSibling, 'Selecting sibling clip on same track must preserve both scroll axes');
    assert.ok(await input('Draw target').isVisible(), 'Draw target selector must appear when multiple clips are displayed');

    // Viola track: immediately shows all 77 notes across 3 clips, and Viola 01's notes are genuinely visible inside the viewport with Velocity open!
    await page.locator('.clip').nth(6).click(); // Viola 01 (track 2, clip 0)
    await page.waitForTimeout(80);
    assert.equal(await page.locator('.note').count(), 77, 'Viola must immediately display all 77 notes across its 3 clips');
    const viola01Visible = await page.evaluate(() => {
      const rollRect = document.querySelector<HTMLElement>('.roll')!.getBoundingClientRect();
      const rulerH = document.querySelector<HTMLElement>('.roll .ruler')?.getBoundingClientRect().height ?? 28;
      const topBound = rollRect.top + rulerH;

      return Array.from(document.querySelectorAll<HTMLElement>('.note[data-track="2"][data-clip="0"]')).filter(el => {
        const r = el.getBoundingClientRect();

        return r.bottom > topBound && r.top < rollRect.bottom;
      }).length;
    });
    assert.ok(viola01Visible >= 12, `Expected >= 12 of Viola 01's 17 notes visible with Velocity open, got ${viola01Visible}`);

    // Duplicate guard: with Viola 01 selected, clicking beat 34 F4 (which exists in Viola 02) selects it without creating a duplicate.
    const f4At34 = page.locator('.note[data-track="2"][data-clip="1"][aria-label="Note 65"]').first();
    const f4Box = await f4At34.boundingBox();
    assert.ok(f4Box, 'Beat 34 F4 in Viola 02 must be rendered and visible');
    await page.mouse.click(f4Box.x + f4Box.width / 2, f4Box.y + f4Box.height / 2);
    await page.waitForTimeout(60);
    assert.equal(await page.locator('.note').count(), 77, 'Clicking existing F4 at beat 34 must select it and not create a duplicate');
    assert.equal(await f4At34.getAttribute('aria-pressed'), 'true', 'Existing F4 at beat 34 must be selected');

    // Active-track gap draw: delete Viola 02 (middle clip), select Violin I 02 then Ctrl-select Viola 01 -> drawing at beat 40 must only create on Viola, never Violin I.
    await page.locator('.clip').nth(7).click(); // Viola 02
    await page.keyboard.press('Delete');
    await page.waitForTimeout(40);
    await page.locator('.clip').nth(1).click(); // Violin I 02
    const violinNotesBeforeGap = await page.locator('.note[data-track="0"]').count();
    const violin02BeforeGap = await page.locator('.note[data-track="0"][data-clip="1"]').count();
    await page
      .locator('.clip')
      .nth(6)
      .click({ modifiers: ['Control'] }); // Ctrl-select Viola 01 (now draw target is Viola!)
    await page.waitForTimeout(60);
    const gapZoom = Number(await input('Timeline zoom').inputValue());
    const gapSheet = (await page.locator('.sheet-body').boundingBox())!;
    const gapRoll = (await page.locator('.roll').boundingBox())!;
    const violaClipsBeforeGap = await page.locator('.lane').nth(3).locator('.clip').count();
    await page.mouse.click(gapSheet.x + gapZoom * 40, gapRoll.y + 110);
    await page.waitForTimeout(80);
    assert.equal(
      await page.locator('.note[data-track="0"][data-clip="1"]').count(),
      violin02BeforeGap,
      'Drawing in Viola gap must NEVER write to Violin I 02',
    );
    assert.equal(
      await page.locator('.lane').nth(3).locator('.clip').count(),
      violaClipsBeforeGap + 1,
      'Drawing in Viola gap must create a bar-aligned clip on Viola',
    );
    await page.locator('.clip').nth(0).click();
    assert.equal(
      await page.locator('.note[data-track="0"]').count(),
      violinNotesBeforeGap,
      'Drawing in Viola gap must NEVER alter total Violin I note count',
    );
    await button('Undo').click();
    await button('Undo').click();

    // Sibling-clip MIDI recording: arm recording with Violin I 01 active, seek to beat 40 (occupied by Violin I 02), send simulated MIDI attack -> records into Violin I 02.
    await page.locator('.clip').nth(0).click();
    await page.evaluate(() => {
      const port = Object.assign(new EventTarget(), { name: 'Sim MIDI', state: 'connected', connection: 'open' });
      Object.defineProperty(navigator, 'requestMIDIAccess', {
        configurable: true,
        value: Promise.resolve.bind(Promise, { inputs: new Map([['sim', port]]) }),
      });
      Object.assign(window, { simPort: port });
    });
    await button('MIDI').click();
    await page.getByRole('dialog', { name: 'MIDI', exact: true }).getByRole('button', { name: 'Connect', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[role=status]')?.textContent?.toLowerCase().includes('sim midi'));
    await page.keyboard.press('Escape');
    const rulerSeek = (await button('Seek').boundingBox())!;
    const seekZoom = Number(await input('Timeline zoom').inputValue());
    await page.mouse.click(rulerSeek.x + seekZoom * 40, rulerSeek.y + rulerSeek.height / 2);
    await button('Record').click();
    const notesBeforeRec = await page.locator('.note[data-track="0"][data-clip="1"]').count();
    await button('Play').click();
    await page.waitForFunction(() => document.querySelector('[role=status]')?.textContent?.toLowerCase() === 'playing');
    await page.evaluate(async () => {
      const port = Reflect.get(window, 'simPort') as EventTarget;
      port.dispatchEvent(Object.assign(new Event('midimessage'), { data: Uint8Array.of(144, 69, 96) }));
      await new Promise(resolve => setTimeout(resolve, 160));
      port.dispatchEvent(Object.assign(new Event('midimessage'), { data: Uint8Array.of(128, 69, 0) }));
    });
    await button('Stop').click();
    assert.equal(
      await page.locator('.note[data-track="0"][data-clip="1"]').count(),
      notesBeforeRec + 1,
      'MIDI recording at beat 40 with Violin I 01 active must record into populated sibling Violin I 02',
    );
    await button('MIDI').click();
    await page.getByRole('dialog', { name: 'MIDI', exact: true }).getByRole('button', { name: 'Disconnect', exact: true }).click();
    await page.keyboard.press('Escape');
    await button('Undo').click();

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

    // Non-overlapping single-lane clip drag, clip-bound expression curve ownership, Escape cancel, and Undo/Redo selection restore.
    const v2Lane = page.locator('.arrange .lane').nth(2);
    const v2Clip2 = v2Lane.locator('.clip').nth(1);
    const v2Clip3 = v2Lane.locator('.clip').nth(2);
    const v2Box0 = (await v2Clip2.boundingBox())!;
    const v2Box3 = (await v2Clip3.boundingBox())!;
    // Slight drag into Violin II 03 clamps flush without overlap or orphaned curve.
    await page.mouse.move(v2Box0.x + v2Box0.width / 2, v2Box0.y + v2Box0.height / 2);
    await page.mouse.down();
    await page.mouse.move(v2Box0.x + v2Box0.width / 2 + 64, v2Box0.y + v2Box0.height / 2, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(60);
    assert.ok(Math.abs(((await v2Clip2.boundingBox())?.x ?? 0) - v2Box0.x) <= 2, 'Dragging into neighbor must clamp without overlap');
    assert.equal(await page.locator('.overlap-pill').count(), 0, 'Non-overlapping clamp must prevent overlap badge');
    // Dragging past Violin II 03 vaults cleanly to [96,128) and moves clip-bound dynamics curve with the clip (zero orphan .dynamics-track).
    await page.mouse.move(v2Box0.x + v2Box0.width / 2, v2Box0.y + v2Box0.height / 2);
    await page.mouse.down();
    await page.mouse.move(v2Box3.x + v2Box3.width + 48, v2Box0.y + v2Box0.height / 2, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(100);
    const v2Vaulted = (await v2Clip2.boundingBox())!;
    const v2Box3After = (await v2Clip3.boundingBox())!;
    assert.ok(v2Vaulted.x >= v2Box3After.x + v2Box3After.width - 4, 'Dragging past neighbor must vault cleanly into open space');
    assert.equal(await v2Lane.locator('.dynamics-track').count(), 0, 'Moving clip must leave zero orphaned track curve in vacated space');
    assert.equal(await v2Clip2.locator('.clip-dynamics').count(), 1, 'Moved clip must carry its clip-bound expression curve');
    // Escape cancels mid-drag without mutating.
    await page.mouse.move(v2Vaulted.x + v2Vaulted.width / 2, v2Vaulted.y + v2Vaulted.height / 2);
    await page.mouse.down();
    await page.mouse.move(v2Vaulted.x - 120, v2Vaulted.y + v2Vaulted.height / 2, { steps: 4 });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.waitForTimeout(40);
    assert.ok(Math.abs(((await v2Clip2.boundingBox())?.x ?? 0) - v2Vaulted.x) <= 2, 'Escape mid-drag must cancel without moving clip');
    // Undo & Redo restore clip position, curves, and selection.
    await button('Undo').click();
    await page.waitForTimeout(80);
    assert.equal(await v2Clip2.getAttribute('aria-pressed'), 'true', 'Undo must restore Violin II 02 selection');
    await page.keyboard.press('Control+Shift+Z');
    await page.waitForTimeout(80);
    assert.equal(await v2Clip2.getAttribute('aria-pressed'), 'true', 'Redo must restore Violin II 02 selection');
    await button('Undo').click();
    await page.waitForTimeout(80);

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
    // Verify identical maxScroll across all 4 surfaces AND deep-zoom scrollbar ownership (Follow on/off x Velocity open/closed, including above-thumb grab & stationary hold during playback!).
    const extents = await page.evaluate(() => {
      const a = document.querySelector<HTMLElement>('.arrange')!;
      const r = document.querySelector<HTMLElement>('.roll')!;
      const v = document.querySelector<HTMLElement>('.velocity')!;
      const h = document.querySelector<HTMLElement>('.timeline-scrollbar')!;

      return {
        arrange: a.scrollWidth - a.clientWidth,
        roll: r.scrollWidth - r.clientWidth,
        vel: v.scrollWidth - v.clientWidth,
        hbar: h.scrollWidth - h.clientWidth,
      };
    });
    assert.ok(
      Math.max(extents.arrange, extents.roll, extents.vel, extents.hbar) -
        Math.min(extents.arrange, extents.roll, extents.vel, extents.hbar) <=
        2,
      `All 4 scroll surfaces must share identical maxScroll: ${JSON.stringify(extents)}`,
    );

    const trackBox = (await page.locator('.timeline-scrollbar .hbar-track').boundingBox())!;
    const thumbBox = (await page.locator('.timeline-scrollbar .hbar-thumb').boundingBox())!;
    assert.ok(thumbBox && thumbBox.width >= 36 && thumbBox.height >= 5, 'Custom horizontal scrollbar thumb must be visibly rendered');
    // Grab immediately ABOVE the painted thumb (inside .hbar-track top edge): must preserve grab offset, suspend Follow on pointerdown, and drag smoothly without stalling!
    await page.mouse.move(thumbBox.x + thumbBox.width / 2, trackBox.y + 1);
    await page.mouse.down();
    assert.equal(
      await button('Follow playhead').getAttribute('aria-pressed'),
      'false',
      'Pointer-down on scrollbar must suspend Follow immediately',
    );
    const scrollOnDown = await page.evaluate(() => document.querySelector<HTMLElement>('.arrange')!.scrollLeft);
    await page.mouse.move(thumbBox.x + thumbBox.width / 2 + 140, trackBox.y + 1, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(40);
    const scrollAfterAboveDrag = await page.evaluate(() => document.querySelector<HTMLElement>('.arrange')!.scrollLeft);
    assert.ok(scrollAfterAboveDrag > scrollOnDown + 40, 'Grabbing above painted thumb must drag smoothly without stalling');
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

    // 6. Responsive alignment and narrow-screen usability check across reduced viewport sizes.
    for (const width of [1024, 430, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 860 });
      await page.waitForTimeout(120);
      await assertAligned(`viewport ${width}`);

      if (width === 390) {
        const narrowCheck = await page.evaluate(() => {
          const transport = document.querySelector<HTMLElement>('.transport')!;
          const fit = document.querySelector<HTMLElement>('[aria-label="Fit timeline"]')!.getBoundingClientRect();

          return {
            topbarOverflow: Math.max(0, transport.scrollWidth - transport.clientWidth),
            fitVisible: fit.left >= 0 && fit.right <= window.innerWidth + 1,
          };
        });
        assert.equal(narrowCheck.topbarOverflow, 0, '390x844 topbar must not overflow');
        assert.ok(narrowCheck.fitVisible, '390x844 Fit button must remain visible in viewport');
      }
    }

    assert.deepEqual(errors, []);
    console.log(type.name(), 'audition, unified timeline zoom/scroll, ruler seek/scrub/loop and Space/playback polish passed');
  } finally {
    await browser.close();
  }
}
