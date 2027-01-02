import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';

import { chromium, firefox } from 'playwright';

import { automatedBrowserOptions } from '../../scripts/ci/browser-profiles.ts';

const url = process.argv[2] ?? 'http://127.0.0.1:4389/ExoJS/tools/music-studio/';
const evidenceDir = process.env.STUDIO_REMEDIATION;

for (const type of [chromium, firefox]) {
  const isChromium = type === chromium;
  const browser = await type.launch(automatedBrowserOptions(type.name()));

  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
    const errors: string[] = [];
    page.setDefaultTimeout(15000);
    page.on('pageerror', e => errors.push(e.message));
    page.on('dialog', d => void d.accept());

    await page.addInitScript(() => {
      const originalStart = AudioBufferSourceNode.prototype.start;
      const telemetry = { starts: [] as number[] };
      Object.assign(window, { telemetry });

      AudioBufferSourceNode.prototype.start = function (...args: Parameters<typeof originalStart>) {
        telemetry.starts.push(args[0] ?? this.context.currentTime);

        return Reflect.apply(originalStart, this, args);
      };
    });

    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const input = (name: string) => page.getByLabel(name, { exact: true });
    const readMem = () =>
      page.evaluate(() => {
        const el = document.querySelector<HTMLElement>('[data-memory-status]')!;

        return {
          text: el.textContent ?? '',
          bytes: Number(el.dataset.memoryBytes ?? 0),
          cached: Number(el.dataset.memoryCached ?? 0),
          pinned: Number(el.dataset.memoryPinned ?? 0),
          pending: Number(el.dataset.memoryPending ?? 0),
          evicted: Number(el.dataset.memoryEvicted ?? 0),
        };
      });
    const resetTelemetry = () =>
      page.evaluate(() => {
        (Reflect.get(window, 'telemetry') as { starts: number[] }).starts.length = 0;
      });
    const readStarts = () => page.evaluate(() => (Reflect.get(window, 'telemetry') as { starts: number[] }).starts.length);

    await page.goto(url);
    await button('Play').waitFor();

    // =========================================================================
    // 1. Decoded sample residency across repeated multi-track switching
    // =========================================================================
    const memReceipts: Array<{
      step: string;
      bytes: number;
      mib: number;
      cached: number;
      pinned: number;
      pending: number;
      evicted: number;
      status: string;
    }> = [];
    const presetSelect = input('Preset');
    const qualitySelect = input('Sample quality');
    const trackHeads = page.locator('.arrange .head .track-name');

    const recordStep = async (step: string) => {
      const mem = await readMem();
      const status = (await page.locator('.studio [role="status"]').textContent()) ?? '';
      memReceipts.push({
        step,
        bytes: mem.bytes,
        mib: Number((mem.bytes / (1024 * 1024)).toFixed(2)),
        cached: mem.cached,
        pinned: mem.pinned,
        pending: mem.pending,
        evicted: mem.evicted,
        status,
      });
      assert.ok(mem.bytes <= 256 * 1024 * 1024, `${step}: exceeded 256 MiB (${mem.bytes})`);
      assert.ok(!status.includes('Decoded sample limit'), `${step}: unexpected cap error (${status})`);
    };

    const switchPlan: Array<{ track: number; preset: string; quality?: 'Full' | 'Lite' }> = [
      { track: 0, preset: 'Grand', quality: 'Full' },
      { track: 1, preset: 'Upright', quality: 'Full' },
      { track: 2, preset: 'Electric piano', quality: 'Full' },
      { track: 3, preset: 'Cello', quality: 'Full' },
      { track: 0, preset: 'Grand', quality: 'Lite' },
      { track: 1, preset: 'Upright', quality: 'Lite' },
      { track: 2, preset: 'Flute', quality: 'Full' },
      { track: 0, preset: 'Upright', quality: 'Full' },
      { track: 1, preset: 'Grand', quality: 'Full' },
      { track: 2, preset: 'Electric piano', quality: 'Full' },
    ];

    for (const step of switchPlan) {
      await trackHeads.nth(step.track).click();
      await presetSelect.selectOption(step.preset);

      if (step.quality && (await qualitySelect.isVisible())) {
        await qualitySelect.selectOption(step.quality);
      }

      await page.locator('aside button.wave').click();
      await page.waitForTimeout(260);
      await recordStep(`t${step.track}:${step.preset}${step.quality ? `(${step.quality})` : ''}`);
    }

    // Play & stop after repeated switching, then delete and undo-restore a track, then save & reopen.
    await button('Play').click();
    await page.waitForFunction(() => Number(document.querySelector('meter')?.value) > 0.0001);
    await recordStep('playing-after-switches');
    await button('Stop').click();
    await page.waitForTimeout(150);
    await recordStep('stopped-after-switches');

    await button('Track options 1').click();
    await button('Delete track').click();
    await page.waitForTimeout(120);
    await recordStep('deleted-track-0');
    await button('Undo').click();
    await page.waitForTimeout(120);
    await recordStep('restored-track-0');

    // Transactional rollback on failed sample fetch (must not corrupt project, falsely claim playable preset, or shift layout).
    await trackHeads.nth(0).click();
    const beforeRollback = await presetSelect.inputValue();
    const workTopBefore = await page.locator('.work').evaluate(el => el.getBoundingClientRect().top);
    await page.route('**/music/harp-*.ogg', route => route.fulfill({ status: 500, body: 'error' }));
    await presetSelect.selectOption('Harp');
    await page.locator('.inline-error').waitFor();
    await page.locator('.toast-error').waitFor();
    const workTopAfter = await page.locator('.work').evaluate(el => el.getBoundingClientRect().top);
    assert.ok(Math.abs(workTopAfter - workTopBefore) <= 0.5, `Error feedback must not shift layout: ${workTopBefore} -> ${workTopAfter}`);
    assert.equal(await presetSelect.inputValue(), beforeRollback, 'Failed preset switch must roll back cleanly');
    await page.unroute('**/music/harp-*.ogg');
    await button('Dismiss error').click();

    // Reload reference score cleanly for remaining checks.
    await button('File').click();
    await page.getByRole('dialog', { name: 'File', exact: true }).getByRole('button', { name: 'The Death of Åse', exact: true }).click();
    await page.waitForTimeout(200);

    // =========================================================================
    // 2. Rapid left/right wheel reversal alignment & single scrollbar
    // =========================================================================
    for (let i = 0; i < 6; i++) {
      await button('Zoom in').click();
    }

    await page.waitForTimeout(80);

    const scrollAudit = await page.evaluate(() => {
      const arrange = document.querySelector<HTMLElement>('.arrange')!;
      const roll = document.querySelector<HTMLElement>('.roll')!;
      const hbar = document.querySelector<HTMLElement>('.timeline-scrollbar')!;

      return {
        arrangeOverflowX: getComputedStyle(arrange).overflowX,
        rollOverflowX: getComputedStyle(roll).overflowX,
        hbarOverflowX: getComputedStyle(hbar).overflowX,
      };
    });
    assert.equal(scrollAudit.arrangeOverflowX, 'hidden', 'Arrangement should not show a duplicate horizontal scrollbar');
    assert.equal(scrollAudit.rollOverflowX, 'hidden', 'Piano roll should not show a duplicate horizontal scrollbar');
    assert.equal(scrollAudit.hbarOverflowX, 'auto', 'Shared timeline horizontal scrollbar must be visible/scrollable');

    const arrangeBox = (await page.locator('.arrange').boundingBox())!;
    await page.mouse.move(arrangeBox.x + 360, arrangeBox.y + 90);
    await page.evaluate(() => {
      const hbar = document.querySelector<HTMLElement>('.timeline-scrollbar')!;
      hbar.scrollLeft = 500;
    });
    await page.waitForTimeout(60);

    const wheelDeltas = [160, 160, -220, -220, 200, -240, 180, -180, 150, -150];
    let maxWheelDivergence = 0;

    for (const dx of wheelDeltas) {
      await page.mouse.wheel(dx, 0);
      const diff = await page.evaluate(() => {
        const a = document.querySelector<HTMLElement>('.arrange')!.scrollLeft;
        const r = document.querySelector<HTMLElement>('.roll')!.scrollLeft;
        const v = document.querySelector<HTMLElement>('.velocity')?.scrollLeft ?? r;
        const h = document.querySelector<HTMLElement>('.timeline-scrollbar')!.scrollLeft;

        return Math.max(Math.abs(a - r), Math.abs(r - v), Math.abs(r - h));
      });
      maxWheelDivergence = Math.max(maxWheelDivergence, diff);
    }

    await page.waitForTimeout(100);
    const settledDiff = await page.evaluate(() => {
      const a = document.querySelector<HTMLElement>('.arrange')!.scrollLeft;
      const r = document.querySelector<HTMLElement>('.roll')!.scrollLeft;
      const h = document.querySelector<HTMLElement>('.timeline-scrollbar')!.scrollLeft;

      return Math.max(Math.abs(a - r), Math.abs(r - h));
    });
    assert.ok(maxWheelDivergence <= 2, `Rapid wheel intermediate divergence too high: ${maxWheelDivergence}`);
    assert.ok(settledDiff <= 1, `Settled scroll divergence: ${settledDiff}`);

    // =========================================================================
    // 3. Zero dead hit areas beside black keys + glissando + no pitch-rail
    // =========================================================================
    assert.equal(await page.locator('.pitch-rail').count(), 0, 'Duplicate pitch-rail gutter must be removed');
    const keyProbe = await page.evaluate(() => {
      const keys = document.querySelector<HTMLElement>('.keys')!;
      const blackBtn = keys.querySelector<HTMLElement>('button.black')!;
      blackBtn.scrollIntoView({ block: 'center' });
      const keysRect = keys.getBoundingClientRect();
      const blackRect = blackBtn.getBoundingClientRect();
      const rightX = blackRect.right + Math.max(6, (keysRect.right - blackRect.right) * 0.5);
      const midY = blackRect.top + blackRect.height / 2;
      const rightHit = document.elementFromPoint(rightX, midY);
      const blackHit = document.elementFromPoint(blackRect.left + blackRect.width * 0.4, midY);

      return {
        rightTag: rightHit?.tagName,
        rightClass: rightHit?.className,
        rightLabel: rightHit?.getAttribute('aria-label'),
        blackTag: blackHit?.tagName,
        blackClass: blackHit?.className,
        blackLabel: blackHit?.getAttribute('aria-label'),
      };
    });
    assert.equal(keyProbe.rightTag, 'BUTTON', 'Area right of black key must hit a white key button');
    assert.equal(keyProbe.rightClass, 'white', 'Area right of black key must play a white natural key');
    assert.equal(keyProbe.blackClass, 'black', 'Visible black key area must still play the black key');

    // All white and black keys display pitch+octave labels vertically centered on exact 20px semitone rows.
    const labelAudit = await page.evaluate(() => {
      const keysEl = document.querySelector<HTMLElement>('.keys')!;
      const keysTop = keysEl.getBoundingClientRect().top;
      const whiteBtns = Array.from(keysEl.querySelectorAll<HTMLElement>('button.white'));
      const blackBtns = Array.from(keysEl.querySelectorAll<HTMLElement>('button.black'));
      let maxOffsetErr = 0;
      let missingLabels = 0;

      for (const btn of [...whiteBtns, ...blackBtns]) {
        const label = btn.querySelector<HTMLElement>('.key-label');
        const text = label?.textContent?.trim() ?? '';

        if (!/^[A-G]#?-?\d+$/.test(text)) {
          missingLabels++;
          continue;
        }

        const aria = btn.getAttribute('aria-label') ?? '';
        const match = /^Play ([A-G]#?)(-?\d+)$/.exec(aria);

        if (match && label) {
          const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
          const midi = (Number(match[2]) + 1) * 12 + names.indexOf(match[1]);
          const expectedMid = (127 - midi) * 20 + 10;
          const r = label.getBoundingClientRect();
          const actualMid = r.top - keysTop + r.height / 2;
          maxOffsetErr = Math.max(maxOffsetErr, Math.abs(actualMid - expectedMid));
        }
      }

      return { whiteCount: whiteBtns.length, blackCount: blackBtns.length, missingLabels, maxOffsetErr };
    });
    assert.equal(labelAudit.whiteCount, 75);
    assert.equal(labelAudit.blackCount, 53);
    assert.equal(labelAudit.missingLabels, 0, 'Every white and black key must display pitch+octave');
    assert.ok(labelAudit.maxOffsetErr <= 1.5, `Key labels must center on exact semitone rows, max err=${labelAudit.maxOffsetErr}`);

    // Piano Roll header polish: no collapse chevron, no redundant Fit/C4 toolbar buttons, no ghost-note clutter.
    const pianoHeader = await page.evaluate(() => {
      const bar = document.querySelector<HTMLElement>('.lower-pane .pane-bar')!;

      return {
        hasCollapse: !!document.querySelector('[aria-label="Collapse piano roll"], [aria-label="Collapse arrangement"]'),
        hasFitBtn: !!bar.querySelector('[aria-label="Fit pitch range"]'),
        hasC4Btn: !!bar.querySelector('[aria-label="Full MIDI range"]'),
        hasGhostNotes: document.querySelectorAll('.ghost-note').length,
      };
    });
    assert.equal(pianoHeader.hasCollapse, false, 'Unnecessary collapse chevrons must be removed');
    assert.equal(pianoHeader.hasFitBtn, false, 'Prominent Fit pitch range button should be removed from Piano Roll bar');
    assert.equal(pianoHeader.hasC4Btn, false, 'Prominent C4 button should be removed from Piano Roll bar');
    assert.equal(pianoHeader.hasGhostNotes, 0, 'Unselectable ghost-note elements must be removed');

    // Glissando across 3 keys on the white key strip plays multiple notes cleanly.
    const keysBox = (await page.locator('.keys').boundingBox())!;
    const rollBox = (await page.locator('.roll').boundingBox())!;
    const glissX = keysBox.x + keysBox.width * 0.8;
    const glissY = rollBox.y + 120;
    await resetTelemetry();
    await page.mouse.move(glissX, glissY);
    await page.mouse.down();
    await page.waitForTimeout(250);
    await page.mouse.move(glissX, glissY + 80, { steps: 8 });
    await page.waitForTimeout(100);
    await page.mouse.up();
    await page.waitForTimeout(160);
    assert.ok((await readStarts()) >= 2, 'Vertical glissando across white keys must sound multiple notes');

    // =========================================================================
    // 4. Pitch auto-fit on track switch + Audition Notes toggle
    // =========================================================================
    for (const idx of [0, 3, 4]) {
      // Force roll viewport far out of range before clicking track head.
      await page.evaluate(() => {
        document.querySelector<HTMLElement>('.roll')!.scrollTop = 0;
      });
      await trackHeads.nth(idx).click();
      await page.waitForTimeout(120);
      const vis = await page.evaluate(() => {
        const roll = document.querySelector<HTMLElement>('.roll')!;
        const rect = roll.getBoundingClientRect();
        const rulerH = roll.querySelector<HTMLElement>('.ruler')?.getBoundingClientRect().height ?? 32;
        const top = rect.top + rulerH;
        const bottom = rect.bottom;
        const notes = Array.from(roll.querySelectorAll<HTMLElement>('.sheet-body button.note'));

        return notes.filter(n => {
          const r = n.getBoundingClientRect();

          return r.bottom > top && r.top < bottom;
        }).length;
      });
      assert.ok(vis > 0, `Track ${idx}: notes must be visible inside roll viewport after selection`);
    }

    // Audition Notes toggle (on by default): single-click auditions once, off suppresses note audition while keys still sound.
    await trackHeads.nth(0).click();
    await page.waitForTimeout(100);
    assert.equal(await button('Audition notes').getAttribute('aria-pressed'), 'true');
    const firstNote = page.locator('.note').first();
    await firstNote.scrollIntoViewIfNeeded();
    await resetTelemetry();
    await firstNote.click();
    await page.waitForTimeout(120);
    assert.equal(await readStarts(), 1, 'Single-click on existing note must audition once');

    // Turn Audition notes OFF: clicking note must NOT audition.
    await button('Audition notes').click();
    assert.equal(await button('Audition notes').getAttribute('aria-pressed'), 'false');
    await resetTelemetry();
    await firstNote.click();
    await page.waitForTimeout(100);
    assert.equal(await readStarts(), 0, 'With Audition notes off, clicking a note must not audition');
    // Re-enable Audition notes.
    await button('Audition notes').click();

    // Resizable & collapsible velocity lane.
    const velSplit = input('Resize velocity lane');
    const velBefore = Number(await velSplit.inputValue());
    await velSplit.focus();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    assert.ok(Number(await velSplit.inputValue()) > velBefore);
    await button('Hide velocity lane').click();
    assert.equal(await page.locator('.velocity').count(), 0);
    await button('Velocity lane').click();
    assert.equal(await page.locator('.velocity').count(), 1);
    // Delegated wheel handler keeps velocity lane scrolling synchronized after hide/show.
    const velBox = (await page.locator('.velocity').boundingBox())!;
    const scrollBeforeVelWheel = await page.evaluate(() => document.querySelector<HTMLElement>('.arrange')!.scrollLeft);
    await page.mouse.move(velBox.x + 260, velBox.y + velBox.height / 2);
    await page.mouse.wheel(140, 0);
    await page.waitForTimeout(50);
    const scrollAfterVelWheel = await page.evaluate(() => document.querySelector<HTMLElement>('.arrange')!.scrollLeft);
    assert.notEqual(scrollAfterVelWheel, scrollBeforeVelWheel, 'Velocity lane must scroll shared timeline after hide/show');

    // =========================================================================
    // 5. Section 4 & 5: Non-collapsible piano-style Key Mapping/ADSR + interactive waveform + Mixer/EQ tabs + WAV/Ogg export
    // =========================================================================
    // Shell: Export is inside File menu (no standalone top-right Export button); File, Edit, View are adjacent before Undo/Redo.
    assert.equal(
      await page.locator('.transport button[aria-label="Export"]').count(),
      0,
      'Standalone top-right Export button must be removed',
    );
    const menuOrder = await page
      .locator('.menu-bar > button')
      .evaluateAll(els => els.map(el => el.getAttribute('aria-label') ?? el.textContent?.trim() ?? ''));
    assert.deepEqual(menuOrder.slice(0, 5), ['File', 'Edit', 'View', 'Undo', 'Redo'], `Unexpected menu order: ${menuOrder.join(',')}`);

    assert.equal(
      await page.locator('aside details summary', { hasText: 'Sample layer' }).count(),
      0,
      'Sample layer & key mapping must not be collapsible',
    );
    assert.equal(await page.locator('.keymap.piano-mini .mini-white').count(), 75, 'Mini-keyboard must render 75 white keys');
    assert.equal(await page.locator('.keymap.piano-mini .mini-black').count(), 53, 'Mini-keyboard must render 53 black keys');

    // Interactive waveform: loop markers present when Loop active, Hold test icon in ADSR header drives real audio & playhead.
    assert.equal(await page.locator('.wave-marker.start').count(), 1, 'Looped sample must show draggable loop start marker');
    assert.equal(await page.locator('.wave-marker.end').count(), 1, 'Looped sample must show draggable loop end marker');
    await resetTelemetry();
    const holdBtn = button('Hold to test envelope');
    const holdBox = (await holdBtn.boundingBox())!;
    await page.mouse.move(holdBox.x + holdBox.width / 2, holdBox.y + holdBox.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(180);
    const playheadOpacity = await page.locator('[data-wave-playhead]').evaluate(el => getComputedStyle(el).opacity);
    await page.mouse.up();
    assert.ok((await readStarts()) >= 1, 'Hold test icon button must audition envelope');
    assert.equal(playheadOpacity, '1', 'Interactive waveform must display live audition progress playhead during hold');

    // Check Instrument default Sound view fits cleanly with zero vertical overflow at 1920x1080!
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.waitForTimeout(80);
    const instOverflow1080 = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('aside .details')!;

      return el.scrollHeight - el.clientHeight;
    });
    assert.ok(instOverflow1080 <= 2, `Default Instrument workflow should not overflow vertically at 1920x1080, got ${instOverflow1080}px`);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(80);

    const lowHandle = page.locator('.keymap-handle.low');
    await page.getByRole('tab', { name: 'Details', exact: true }).click();
    const lowBefore = await input('Low').getAttribute('data-midi');
    await page.getByRole('tab', { name: 'Sound', exact: true }).click();
    await lowHandle.focus();
    await page.keyboard.press('ArrowRight');
    await page.getByRole('tab', { name: 'Details', exact: true }).click();
    const lowAfter = await input('Low').getAttribute('data-midi');
    assert.equal(Number(lowAfter), Number(lowBefore) + 1, 'Key range handle must step by 1 semitone');
    // NoteField keeps keyboard focus across repeated ArrowUp steps.
    const rootInput = input('Root');
    const rootBefore = Number(await rootInput.getAttribute('data-midi'));
    await rootInput.focus();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    assert.equal(Number(await rootInput.getAttribute('data-midi')), rootBefore + 2, 'NoteField must keep focus across repeated arrows');
    assert.ok(await rootInput.evaluate(el => document.activeElement === el), 'NoteField must remain focused after stepping');
    await rootInput.fill('C7');
    await page.keyboard.press('Escape');
    assert.equal(Number(await rootInput.getAttribute('data-midi')), rootBefore + 2, 'Escape in NoteField must cancel typed edit');
    await page.getByRole('tab', { name: 'Sound', exact: true }).click();

    // Consolidated MIDI control sits next to Record and opens the MIDI input dialog without auto-requesting permission.
    assert.equal(await page.locator('aside details summary', { hasText: 'MIDI input' }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'MIDI settings', exact: true }).count(), 0);
    await button('MIDI').click();
    await page.getByRole('dialog', { name: 'MIDI', exact: true }).getByLabel('MIDI channel', { exact: true }).waitFor();
    await page.keyboard.press('Escape');

    const openExportDialog = async () => {
      await button('File').click();
      await button('Export…').click();
    };

    await openExportDialog();
    await page.getByRole('dialog', { name: 'Export', exact: true }).locator('details summary', { hasText: 'SMF track routing' }).click();
    const gmText = await input('Program').locator('option').nth(48).textContent();
    assert.match(gmText ?? '', /048 · String Ensemble 1/);
    await page.keyboard.press('Escape');

    // Mixer: dedicated EQ & Dynamics sibling tab (no collapsible accordion squeezing channels), all 5 demo tracks visible, real vectorscope + L/R meters.
    assert.equal(await page.getByRole('button', { name: 'Game', exact: true }).count(), 0);
    await button('Mixer').click();
    assert.equal(
      await page.locator('aside details summary', { hasText: 'Master EQ' }).count(),
      0,
      'Master EQ must be a dedicated tab, not a Mixer accordion',
    );
    const mixerMetrics = await page.evaluate(() => {
      const details = document.querySelector<HTMLElement>('.mixer-details')!.getBoundingClientRect();
      const channel = document.querySelector<HTMLElement>('.channels .channel')!.getBoundingClientRect();
      const fader = document.querySelector<HTMLElement>('.channels .channel .fader')!.getBoundingClientRect();
      const scope = document.querySelector<HTMLCanvasElement>('[data-vectorscope]');

      return {
        hasVectorscope: !!scope && scope.width > 0 && scope.height > 0,
        hasSpectrum: !!document.querySelector('.spectrum'),
        hasLrMeters: !!document.querySelector('[data-master-meter-l]') && !!document.querySelector('[data-master-meter-r]'),
        hasCorr: !!document.querySelector('[data-stereo-corr]'),
        faderHeight: fader.height,
        bottomGap: details.bottom - channel.bottom,
      };
    });
    assert.equal(mixerMetrics.hasVectorscope, true, 'Mixer must render stereo vectorscope canvas');
    assert.equal(mixerMetrics.hasSpectrum, false, 'Old decorative spectrum canvas must be removed');
    assert.equal(mixerMetrics.hasLrMeters, true, 'Mixer must show separate L/R meters');
    assert.equal(mixerMetrics.hasCorr, true, 'Mixer must show stereo correlation readout');
    assert.ok(mixerMetrics.bottomGap <= 36, `Channel strips should use available vertical space, bottomGap=${mixerMetrics.bottomGap}`);
    await button('EQ & Dynamics').click();
    await input('Enable 3-band EQ').check();
    await input('Enable compressor').check();
    await input('Enable peak limiter').check();
    await button('Mixer').click();

    // Set a compact 4-beat loop [0, 4] for fast deterministic WAV + Ogg/Opus export verification.
    await button('Loop range').click();
    await input('In').fill('0');
    await input('In').press('Enter');
    await input('Out').fill('4');
    await input('Out').press('Enter');
    await page.keyboard.press('Escape');

    // Verify live per-track meters and stereo L/R meters read real audio during playback (unmuted > 0, muted == 0).
    await button('Mute Violin II').first().click();
    await button('Play').click();
    await page.waitForFunction(() => {
      const m0 = document.querySelector<HTMLElement>('[data-track-meter="0"] .track-meter-fill');
      const ml = document.querySelector<HTMLElement>('[data-master-meter-l] .track-meter-fill');
      const mr = document.querySelector<HTMLElement>('[data-master-meter-r] .track-meter-fill');

      return (
        m0 &&
        ml &&
        mr &&
        Number.parseFloat(m0.style.height || '0') > 1 &&
        Number.parseFloat(ml.style.height || '0') > 1 &&
        Number.parseFloat(mr.style.height || '0') > 1
      );
    });
    const stereoLive = await page.evaluate(() => ({
      dbL: document.querySelector<HTMLElement>('[data-master-db-l]')?.textContent ?? '',
      dbR: document.querySelector<HTMLElement>('[data-master-db-r]')?.textContent ?? '',
      corr: document.querySelector<HTMLElement>('[data-stereo-corr]')?.textContent ?? '',
    }));
    assert.notEqual(stereoLive.dbL, '-∞', 'Left dB meter must report live level during playback');
    assert.notEqual(stereoLive.dbR, '-∞', 'Right dB meter must report live level during playback');
    assert.notEqual(stereoLive.corr, '0.00', 'Stereo correlation must reflect live signal');
    const mutedMeter = await page.evaluate(() => {
      const m1 = document.querySelector<HTMLElement>('[data-track-meter="1"] .track-meter-fill');

      return Number.parseFloat(m1?.style.height || '0');
    });
    assert.ok(mutedMeter < 0.5, `Muted track meter should stay near 0, got ${mutedMeter}`);
    await button('Stop').click();
    await button('Mute Violin II').first().click();

    // Deterministic offline WAV export of loop range [0, 4] (4 beats at 50 BPM = 4.8s).
    await openExportDialog();
    await page.getByRole('dialog', { name: 'Export', exact: true }).getByRole('button', { name: /Loop/ }).click();
    const wavDownload = page.waitForEvent('download');
    await button('Export WAV').click();
    const wavBytes = await readFile(await (await wavDownload).path());
    const wavView = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
    assert.equal(wavBytes.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.equal(wavBytes.subarray(8, 12).toString('ascii'), 'WAVE');
    const wavChannels = wavView.getUint16(22, true);
    const wavRate = wavView.getUint32(24, true);
    const wavBits = wavView.getUint16(34, true);
    const wavDataSize = wavView.getUint32(40, true);
    const wavDuration = wavDataSize / (wavRate * wavChannels * (wavBits / 8));
    assert.equal(wavChannels, 2);
    assert.equal(wavRate, 48000);
    assert.equal(wavBits, 16);
    assert.ok(Math.abs(wavDuration - 4.8) < 0.05, `Expected 4.8s loop WAV, got ${wavDuration.toFixed(3)}s`);

    // Verify audible non-silence, attack onset near start, and peak <= 1.0.
    let wavPeak = 0;
    let firstAttackSample = -1;

    for (let off = 44; off < wavBytes.length; off += 4) {
      const l = Math.abs(wavView.getInt16(off, true)) / 32768;
      const r = Math.abs(wavView.getInt16(off + 2, true)) / 32768;
      const m = Math.max(l, r);

      if (m > wavPeak) {
        wavPeak = m;
      }

      if (firstAttackSample < 0 && m > 0.01) {
        firstAttackSample = (off - 44) / 4;
      }
    }

    assert.ok(wavPeak > 0.03 && wavPeak <= 1, `WAV peak out of expected range: ${wavPeak}`);
    assert.ok(firstAttackSample >= 0 && firstAttackSample / wavRate < 0.35, `Expected early attack, got ${firstAttackSample / wavRate}s`);

    // On Chromium, verify feature-detected Ogg/Opus offline export produces a decodable Ogg Opus stream.
    let oggVerified = false;

    if (isChromium) {
      await openExportDialog();
      const oggBtn = page.getByRole('dialog', { name: 'Export', exact: true }).getByRole('button', { name: 'Ogg/Opus', exact: true });

      if (await oggBtn.isEnabled()) {
        await oggBtn.click();
        await page.getByRole('dialog', { name: 'Export', exact: true }).getByRole('button', { name: /Loop/ }).click();
        const oggDownload = page.waitForEvent('download');
        await button('Export Ogg/Opus').click();
        const oggBytes = await readFile(await (await oggDownload).path());
        assert.equal(oggBytes.subarray(0, 4).toString('ascii'), 'OggS');
        assert.ok(oggBytes.includes(Buffer.from('OpusHead')), 'Missing OpusHead packet');
        // Decode exported Ogg/Opus back inside the browser to prove real playable audio.
        const decodedDur = await page.evaluate(async b64 => {
          const raw = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
          const ctx = new AudioContext();

          try {
            const buf = await ctx.decodeAudioData(raw.buffer);

            return { duration: buf.duration, channels: buf.numberOfChannels };
          } finally {
            await ctx.close();
          }
        }, oggBytes.toString('base64'));
        assert.ok(Math.abs(decodedDur.duration - 4.8) < 0.15, `Decoded Ogg/Opus duration mismatch: ${decodedDur.duration}`);
        assert.equal(decodedDur.channels, 2);
        oggVerified = true;
      } else {
        await page.keyboard.press('Escape');
      }
    }

    // =========================================================================
    // 6. Responsive & theme layout verification (dark & light)
    // =========================================================================
    for (const theme of ['dark', 'light'] as const) {
      await page.evaluate(t => {
        document.documentElement.setAttribute('data-theme', t);
      }, theme);

      for (const [w, h] of [
        [1920, 916],
        [1440, 900],
        [1024, 768],
        [430, 860],
      ] as const) {
        await page.setViewportSize({ width: w, height: h });
        await page.waitForTimeout(80);
        assert.ok(
          await page.locator('.transport').evaluate(el => el.scrollWidth <= el.clientWidth + 1),
          `${theme} ${w}x${h}: transport overflowed`,
        );
        assert.ok(await button('Play').isVisible(), `${theme} ${w}x${h}: Play button hidden`);
      }
    }

    assert.deepEqual(errors, []);

    const summary = {
      browser: type.name(),
      memReceipts,
      maxWheelDivergence,
      settledDiff,
      wav: {
        duration: Number(wavDuration.toFixed(3)),
        sampleRate: wavRate,
        channels: wavChannels,
        peak: Number(wavPeak.toFixed(4)),
        firstAttackSec: Number((firstAttackSample / wavRate).toFixed(4)),
      },
      oggVerified,
    };

    if (evidenceDir && isChromium) {
      await writeFile(`${evidenceDir}/remediation-receipts.json`, JSON.stringify(summary, null, 2));
    }

    console.log(
      type.name(),
      'remediation suite passed:',
      JSON.stringify({
        maxWheelDivergence,
        wav: summary.wav,
        oggVerified,
        peakMib: Math.max(...memReceipts.map(r => r.mib)),
        maxEvicted: Math.max(...memReceipts.map(r => r.evicted)),
      }),
    );
  } finally {
    await browser.close();
  }
}
