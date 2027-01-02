import assert from 'node:assert/strict';

import { Time } from '@codexo/exojs';
import { chromium } from 'playwright';

import { automatedBrowserOptions } from '../../scripts/ci/browser-profiles.ts';
import { defaultMixerFx, project, track } from '../src/music/project.ts';
import { connectStudio } from './music-studio-agent.ts';

const browser = await chromium.launch(automatedBrowserOptions('chromium', { args: ['--enable-blink-features=WebMCP'] }));

try {
  const page = await browser.newPage();
  const { call, audio } = await connectStudio(page);
  const p = project();
  p.title = 'Crossing';
  p.loop = false;
  p.tempo = [
    { beat: 0, bpm: 120 },
    { beat: 8, bpm: 80 },
  ];
  p.end = 24;
  p.fx = defaultMixerFx();
  Object.assign(p.fx.eq, { enabled: true, low: 3, mid: -1, high: 2 });
  p.fx.compressor.enabled = p.fx.limiter.enabled = true;
  p.pan = 0.12;

  p.cutoff = 7500;
  p.tracks = ['Grand', 'Cello', 'Flute', 'Bell'].map((name, i) => {
    const t = track(name, i);
    t.pan = [-0.45, 0.65, 0, 0][i];
    t.solo = i !== 3;
    t.muted = i === 2;
    t.clips[0].length = 26;

    // The change after note-off must leave the preceding note's release audible.
    for (const r of t.regions) {
      r.envelope.release = Time.seconds(1);
    }

    t.controls = [
      { beat: 0, expression: 0.46 },
      { beat: 1, expression: 0.94, transition: 9 },
      { beat: 14.05, expression: 0 },
      { beat: 14.9, expression: 0.94 },
      { beat: 17, expression: 0.31, transition: 9 },
    ];
    t.clips[0].notes = [
      [1, 4, 62, 0.68],
      [5, 0.25, 69, 0.83],
      [6.25, 1.3, 67, 0.53],
      [8, 6, 66, 0.77],
      [15, 2.1, 62, 0.65],
      [21, 4, 57, 0.58],
    ].map(([beat, duration, note, velocity]) => ({ beat, duration, note: note - i * 12, velocity }));

    return t;
  });
  page.once('dialog', d => d.accept());
  await page
    .getByLabel('Open', { exact: true })
    .setInputFiles({ name: 'crossing.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(p)) });
  await page.locator('[data-project-title="Crossing"]').waitFor();
  await page.getByText('Allow this session').click();
  const { revision } = await call({ name: 'get_project_summary' });

  const render = async (mode: 'live' | 'offline', tracks = 'master') => {
    const begin = performance.now();
    const result = await call({ name: 'capture_audio', revision, start: 2, end: 24, tracks, mode });
    const data = Buffer.from((await audio(result.handle)).data, 'base64');
    console.log({
      mode,
      tracks,
      render: result.elapsedMs,
      total: Math.round(performance.now() - begin),
      seconds: result.duration,
      peak: result.peak,
      rms: result.rms,
    });
    assert.equal(result.droppedFrames + result.clippedSamples, 0);
    assert.equal(data.length, 44 + 15 * result.sampleRate * 4);

    return data;
  };

  const cold = await render('offline');
  const warm = await render('offline');

  for (let i = 44; i < cold.length; i += 2) {
    assert.ok(Math.abs(cold.readInt16LE(i) - warm.readInt16LE(i)) <= 1);
  }

  const silent = await render('offline', '2,3');
  assert.ok(silent.subarray(44).every(v => !v));
  const live = await render('live');

  for (let channel = 0; channel < 2; channel++) {
    let signal = 0,
      error = 0;

    for (let i = 44 + channel * 2; i < live.length; i += 4) {
      signal += live.readInt16LE(i) ** 2;
      error += (live.readInt16LE(i) - cold.readInt16LE(i)) ** 2;
    }

    console.log({ channel, relativeError: Math.sqrt(error / signal) });
    assert.ok(signal > 0 && Math.sqrt(error / signal) < 0.03);
  }
} finally {
  await browser.close();
}
