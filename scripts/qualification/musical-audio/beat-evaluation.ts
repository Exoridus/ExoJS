/**
 * Bounded external MIR holdout and host-process comparison. Source audio stays
 * outside git. Native AudioWorklet/device qualification is a separate lane.
 *
 * node --import tsx scripts/qualification/musical-audio/beat-evaluation.ts --prepare
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { arch, cpus, endianness, platform, release } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { compileFunction } from 'node:vm';

import { build } from 'esbuild';

import { OfflineBeatAnalyser } from '../../../src/audio/music/OfflineBeatAnalyser.ts';
import { computeMirMetrics, matchMirEvents } from '../../../test/domains/audio-fx/harness/beat-metrics.ts';
import type { BeatMessage, WorkletMessage } from '../../../test/domains/audio-fx/harness/beat-sandbox.ts';

interface FileIdentity {
  readonly url: string;
  readonly bytes: number;
  readonly md5: string;
  readonly sha256: string;
}

interface Subset {
  readonly dataset: string;
  readonly version: string;
  readonly license: string;
  readonly algorithmFreeze: string;
  readonly startSeconds: number;
  readonly durationSeconds: number;
  readonly sampleRate: number;
  readonly files: ReadonlyArray<{
    readonly label: string;
    readonly flac: FileIdentity;
    readonly beats: FileIdentity;
    readonly pcm: { readonly bytes: number; readonly sha256: string };
  }>;
}

interface Processor {
  readonly port: { postMessage(message: WorkletMessage): void };
  process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean;
}

type ProcessorConstructor = new (options: { processorOptions: Record<string, unknown> }) => Processor;

const { values } = parseArgs({
  options: {
    input: { type: 'string', default: '.workspace/beat-evidence/candombe' },
    output: { type: 'string', default: '.workspace/beat-evidence/candombe-evaluation.json' },
    baseline: { type: 'string', default: '647838f4ade3628ca14c1d5e41c55bd73b2aed2b' },
    candidate: { type: 'string', default: 'HEAD' },
    repetitions: { type: 'string', default: '3' },
    prepare: { type: 'boolean', default: false },
    ablation: { type: 'boolean', default: false },
  },
});
const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const input = resolve(values.input);
const output = resolve(values.output);
const subset = JSON.parse(readFileSync(new URL('./candombe-subset.json', import.meta.url), 'utf8')) as Subset;
const repetitions = Number(values.repetitions);

if (!Number.isSafeInteger(repetitions) || repetitions < 1 || repetitions > 20 || endianness() !== 'LE') {
  throw new RangeError('Use 1..20 repetitions on a little-endian host for the raw f32le excerpts.');
}

mkdirSync(input, { recursive: true });
mkdirSync(dirname(output), { recursive: true });
const sha256 = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');

const identity = (path: string, expected: { readonly bytes: number; readonly sha256: string }): Buffer => {
  const bytes = readFileSync(path);

  if (bytes.length !== expected.bytes || sha256(bytes) !== expected.sha256) {
    throw new Error(`Source identity does not match the preselected holdout: ${path}`);
  }

  return bytes;
};

if (values.prepare) {
  for (const file of subset.files) {
    for (const extension of ['flac', 'beats'] as const) {
      const path = join(input, `${file.label}.${extension}`);
      const expected = file[extension];

      if (!existsSync(path)) {
        const response = await fetch(expected.url, { signal: AbortSignal.timeout(60_000) });

        if (!response.ok) {
          throw new Error(`Dataset download failed: ${response.status} ${expected.url}`);
        }

        const bytes = new Uint8Array(await response.arrayBuffer());

        if (bytes.length !== expected.bytes || sha256(bytes) !== expected.sha256) {
          throw new Error(`Dataset download failed its identity check: ${expected.url}`);
        }

        writeFileSync(path, bytes);
      }

      identity(path, expected);
    }

    const pcm = join(input, `${file.label}.f32`);

    if (!existsSync(pcm)) {
      execFileSync('ffmpeg', [
        '-hide_banner',
        '-loglevel',
        'error',
        '-ss',
        String(subset.startSeconds),
        '-i',
        join(input, `${file.label}.flac`),
        '-t',
        String(subset.durationSeconds),
        '-ar',
        String(subset.sampleRate),
        '-ac',
        '1',
        '-f',
        'f32le',
        pcm,
      ]);
    }

    identity(pcm, file.pcm);
  }
}

const bundle = async (revision: string): Promise<{ source: string; commit: string; hash: string }> => {
  const commit = execFileSync('git', ['rev-parse', '--verify', `${revision}^{commit}`], { cwd: root, encoding: 'utf8' }).trim();
  const result = await build({
    entryPoints: [join(root, 'src/audio/dsp/worklets/beat-detector.worklet.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    plugins: [
      {
        name: 'qualified-source-revision',
        setup(plugin) {
          plugin.onLoad({ filter: /\.ts$/ }, args => ({
            contents: execFileSync('git', ['show', `${commit}:${relative(root, args.path)}`], { cwd: root, encoding: 'utf8' }),
            loader: 'ts',
            resolveDir: dirname(args.path),
          }));
        },
      },
    ],
  });
  const source = result.outputFiles[0]!.text;

  return { source, commit, hash: sha256(source) };
};

const run = (
  source: string,
  samples: Float32Array,
  capture: boolean,
): { messages: WorkletMessage[]; timings: number[]; messageCount: number } => {
  let Constructor: ProcessorConstructor | undefined;
  const messages: WorkletMessage[] = [];
  let messageCount = 0;
  let audioTime = 0;
  // The committed production bundle executes with lexical worklet globals.
  // A separate vm.Context adds proxy/global lookup costs to every DSP operation
  // and is unsuitable for a representative host comparison.
  const factory = compileFunction(`let currentFrame = 0; ${source}; return frame => { currentFrame = frame; };`, [
    'sampleRate',
    'AudioWorkletProcessor',
    'registerProcessor',
  ]);
  const setFrame = factory(
    subset.sampleRate,
    class {
      public port = {
        onmessage: null,
        postMessage(message: WorkletMessage): void {
          messageCount++;

          if (capture) {
            messages.push({ ...structuredClone(message), _audioTimeSec: audioTime });
          }
        },
      };
    },
    (_name: string, processor: ProcessorConstructor): void => {
      Constructor = processor;
    },
  ) as (frame: number) => void;

  if (!Constructor) {
    throw new Error('The production bundle did not register a processor.');
  }

  const channels: Float32Array[] = [new Float32Array(128)];
  const inputs = [channels];
  const outputs: Float32Array[][] = [];
  const parameters = {};
  const timings: number[] = [];

  if (!capture) {
    const warmup = new Constructor({ processorOptions: {} });

    for (let frame = 0; frame < samples.length; frame += 128) {
      setFrame(frame);
      channels[0] = samples.subarray(frame, Math.min(frame + 128, samples.length));
      warmup.process(inputs, outputs, parameters);
    }

    messageCount = 0;
  }

  setFrame(0);
  const processor = new Constructor({ processorOptions: {} });

  for (let frame = 0; frame < samples.length; frame += 128) {
    audioTime = frame / subset.sampleRate;
    setFrame(frame);
    channels[0] = samples.subarray(frame, Math.min(frame + 128, samples.length));
    const start = performance.now();
    processor.process(inputs, outputs, parameters);

    if (!capture) {
      timings.push(performance.now() - start);
    }
  }

  return { messages, timings, messageCount };
};

const summary = (durations: readonly number[]) => {
  const sorted = durations.toSorted((a, b) => a - b);
  const percentile = (fraction: number): number => sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))]!;

  return {
    count: durations.length,
    medianMs: percentile(0.5),
    p95Ms: percentile(0.95),
    p99Ms: percentile(0.99),
    maxMs: sorted.at(-1),
    totalMs: durations.reduce((sum, duration) => sum + duration, 0),
  };
};

const quality = (reference: readonly number[], estimates: readonly number[]) => {
  const matches = matchMirEvents(
    estimates.map(audioTime => ({ audioTime })),
    [...reference],
    0.07,
    0,
  );
  const errors = matches.map(match => Math.abs(match.beat.audioTime - match.time) * 1000).sort((a, b) => a - b);

  return {
    referenceCount: reference.length,
    estimatedCount: estimates.length,
    matchedCount: matches.length,
    falsePositives: estimates.length - matches.length,
    misses: reference.length - matches.length,
    precision: estimates.length ? matches.length / estimates.length : null,
    recall: reference.length ? matches.length / reference.length : null,
    f1: estimates.length + reference.length ? (2 * matches.length) / (estimates.length + reference.length) : null,
    meanAbsoluteErrorMs: errors.length ? errors.reduce((sum, value) => sum + value, 0) / errors.length : null,
    p95AbsoluteErrorMs: errors.length ? errors[Math.min(errors.length - 1, Math.floor(errors.length * 0.95))] : null,
  };
};

const baseline = await bundle(values.baseline);
const candidate = await bundle(values.candidate);
const offlineFiles = [
  'music/OfflineBeatAnalyser.ts',
  'music/BeatMap.ts',
  'dsp/processors/fft.ts',
  'dsp/processors/mel.ts',
  'dsp/processors/spectralFlux.ts',
  'dsp/processors/tempogram.ts',
];
const measurements: unknown[] = [];
const report = {
  schemaVersion: 1,
  scope:
    'Preselected external holdout. Live and non-causal offline are different tasks. Host process() cost excludes native message delivery and does not qualify audio deadlines or hardware latency.',
  subset,
  host: { node: process.version, v8: process.versions.v8, platform: platform(), release: release(), arch: arch(), cpu: cpus()[0]?.model },
  source: {
    baseline: { commit: baseline.commit, bundleSha256: baseline.hash },
    candidate: { commit: candidate.commit, bundleSha256: candidate.hash },
    offlineAlgorithm: OfflineBeatAnalyser.algorithm,
    offlineVersion: OfflineBeatAnalyser.version,
    offlineSource: offlineFiles.map(path => ({ path, sha256: sha256(readFileSync(join(root, 'src/audio', path))) })),
  },
  toleranceMs: 70,
  startupTrimSeconds: 0,
  renderQuantum: 128,
  repetitions,
  warmupPasses: 1,
  measurements,
};
const save = (): void => writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);

for (const file of subset.files) {
  const raw = identity(join(input, `${file.label}.f32`), file.pcm);
  const samples = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  const annotations = identity(join(input, `${file.label}.beats`), file.beats)
    .toString('utf8')
    .trim()
    .split(/\r?\n/)
    .map(line => {
      const [time, beat] = line.trim().split(/\s+/).map(Number);

      return { time: time! - subset.startSeconds, beat: beat! };
    })
    .filter(event => event.time >= 0 && event.time < subset.durationSeconds);
  const beats = annotations.map(event => event.time);
  const downbeats = annotations.filter(event => event.beat === 1).map(event => event.time);

  const bpmAt = (time: number): number => {
    if (time < beats[0]! || time > beats.at(-1)!) {
      return 0;
    }

    let next = 1;

    while (next < beats.length - 1 && beats[next]! < time) {
      next++;
    }

    return 60 / (beats[next]! - beats[next - 1]!);
  };

  const fixture = { label: file.label, samples, bpm: bpmAt, beatTimesSec: beats };

  for (const [label, selected] of [
    ['baseline', baseline],
    ['candidate', candidate],
  ] as const) {
    const result = run(selected.source, samples, true);
    const timings: number[] = [];

    for (let repeat = 0; repeat < repetitions; repeat++) {
      const repetition = run(selected.source, samples, false);
      timings.push(...repetition.timings);
    }

    const liveBeats = result.messages.filter((message): message is BeatMessage => message.type === 'beat');
    const measurement = {
      label: file.label,
      mode: `live-${label}`,
      causal: true,
      quality: computeMirMetrics(result.messages, fixture),
      downbeats: quality(
        downbeats,
        liveBeats.filter(beat => beat.isDownbeat && beat.meterKnown).map(beat => beat.audioTime),
      ),
      processing: summary(timings),
      messageCount: result.messageCount,
      rawProcessMilliseconds: timings,
      messages: result.messages,
    };
    measurements.push(measurement);
    save();
    console.log(file.label, measurement.mode, measurement.quality.all.f1, measurement.processing);
  }

  for (const radius of values.ablation ? [1, 0] : [1]) {
    const analyser = new OfflineBeatAnalyser({ frequencyMaxRadius: radius });
    const map = await analyser.analyze({ channels: [samples], sampleRate: subset.sampleRate, sourceId: `sha256:${file.pcm.sha256}` });
    const measurement = {
      label: file.label,
      mode: `offline-radius-${radius}`,
      causal: false,
      quality: quality(
        beats,
        map.beats.map(beat => beat.time),
      ),
      downbeats: quality(
        downbeats,
        map.downbeats.map(beat => beat.time),
      ),
      metrics: analyser.lastMetrics,
      map: map.toJSON(),
    };
    measurements.push(measurement);
    save();
    console.log(file.label, measurement.mode, measurement.quality.f1, measurement.downbeats.f1);
  }
}

console.log(`Saved ${measurements.length} per-track measurements to ${output}.`);
