import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { cpus, platform, release, totalmem } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

interface TimingSummary {
  readonly medianMs: number;
  readonly p95Ms: number;
  readonly maxMs: number;
  readonly samplesMs: readonly number[];
}

interface SchedulerRecord {
  readonly workload: { readonly tracks: number; readonly authoredEvents: number };
  readonly preparation: TimingSummary;
  readonly refill: TimingSummary;
  readonly futureUpdate: TimingSummary;
  readonly adaptiveTransition: TimingSummary;
}

const root = fileURLToPath(new URL('../../../', import.meta.url));
const output = resolve(root, process.argv.find(argument => argument.startsWith('--output='))?.slice(9) ?? '.tmp/musical-timeline');
await mkdir(output, { recursive: true });
const sources = [
  'packages/exojs-audio-fx/src/AudioTimeline.ts',
  'packages/exojs-audio-fx/src/AudioTimelineTrack.ts',
  'packages/exojs-audio-fx/src/AudioTimelineVoice.ts',
  'packages/exojs-audio-fx/src/MusicalSequence.ts',
  'packages/exojs-audio-fx/src/MusicalSequencePlayer.ts',
  'packages/exojs-audio-fx/src/TempoMap.ts',
  'packages/exojs-audio-fx/src/TimeSignatureMap.ts',
  'packages/exojs-audio-fx/src/TimelineResources.ts',
  'packages/exojs-audio-fx/src/TimelineControls.ts',
  'packages/exojs-audio-fx/src/TimelineGainAutomation.ts',
  'packages/exojs-audio-fx/src/TimelineCleanup.ts',
  'packages/exojs-audio-fx/src/musicalAutomation.ts',
  'src/audio/SampleInstrumentVoice.ts',
  'src/audio/InstrumentAutomation.ts',
  'test/audio/browser/musical-timeline.audio.test.ts',
  'packages/exojs-audio-fx/test/browser/audio-timeline-live.audio.test.ts',
  'packages/exojs-audio-fx/test/musical-timeline-performance.test.ts',
  'scripts/qualification/musical-audio/timeline.ts',
  'scripts/qualification/musical-audio/vitest.config.ts',
];
const hashes = Object.fromEntries(
  await Promise.all(
    sources.map(async path => [
      path,
      createHash('sha256')
        .update(await readFile(resolve(root, path)))
        .digest('hex'),
    ]),
  ),
);

const run = async <Record>(name: string, args: readonly string[], marker: string) => {
  const started = performance.now();
  let log = '';
  const child = spawn('pnpm', ['exec', 'vitest', 'run', ...args], { cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', data => (log += data));
  child.stderr.on('data', data => (log += data));
  const code = await new Promise<number>((accept, reject) => {
    child.once('error', reject);
    child.once('exit', code => accept(code ?? 1));
  });
  await writeFile(resolve(output, `${name}.log`), log);
  const records = log.split('\n').flatMap(line => {
    const at = line.indexOf(`${marker} `);

    return at < 0 ? [] : [JSON.parse(line.slice(at + marker.length + 1)) as Record];
  });
  process.stdout.write(`${name}: exit ${code}; ${records.length} records; ${(performance.now() - started).toFixed(1)} ms\n`);

  return { command: ['pnpm', 'exec', 'vitest', 'run', ...args], exitCode: code, records };
};

const native = await run<Record<string, unknown>>(
  'native-render',
  [
    '--config',
    'scripts/qualification/musical-audio/vitest.config.ts',
    `--project=browser-audio-${process.env.EXOJS_AUDIO_BROWSER ?? 'chromium'}`,
    '--reporter=verbose',
    'test/audio/browser/musical-timeline.audio.test.ts',
    'packages/exojs-audio-fx/test/browser/audio-timeline-live.audio.test.ts',
  ],
  'timeline-pcm',
);
const scheduler = await run<SchedulerRecord>(
  'scheduler',
  ['--project=exojs-audio-fx', '--reporter=verbose', 'packages/exojs-audio-fx/test/musical-timeline-performance.test.ts'],
  'timeline-benchmark',
);
const result = {
  format: 'exojs.musical-timeline-qualification',
  version: 1,
  observedAt: new Date().toISOString(),
  revision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  workingTreeChanges: execFileSync('git', ['status', '--short'], { cwd: root, encoding: 'utf8' }).trim().split('\n').filter(Boolean),
  sourceSHA256: hashes,
  environment: {
    node: process.version,
    platform: platform(),
    release: release(),
    cpu: cpus()[0]?.model,
    logicalCpus: cpus().length,
    memoryBytes: totalmem(),
    browser: process.env.EXOJS_AUDIO_BROWSER ?? 'chromium',
    executable: process.env.EXOJS_AUDIO_EXECUTABLE ?? 'Playwright configured browser',
  },
  scope: {
    native:
      'Real OfflineAudioContext rendered PCM and live native AudioSystem graph captured with PcmCapture AudioWorklet. No physical output/device latency measurement.',
    scheduler:
      'Isolated scheduler submission and gain-plan generation with inert deadline-aware voice adapter. No native AudioNodes, sample layers or DSP are included.',
  },
  native,
  scheduler,
};
await writeFile(resolve(output, 'results.json'), `${JSON.stringify(result, null, 2)}\n`);

for (const record of scheduler.records) {
  process.stdout.write(
    `${JSON.stringify({
      tracks: record.workload.tracks,
      events: record.workload.authoredEvents,
      preparation: record.preparation.medianMs,
      refill: record.refill.medianMs,
      futureUpdate: record.futureUpdate.medianMs,
      adaptiveTransition: record.adaptiveTransition.medianMs,
    })}\n`,
  );
}

process.stdout.write(`Evidence: ${resolve(output, 'results.json')}\n`);
process.exitCode = native.exitCode || scheduler.exitCode || (native.records.length !== 19 || scheduler.records.length !== 3 ? 1 : 0);
