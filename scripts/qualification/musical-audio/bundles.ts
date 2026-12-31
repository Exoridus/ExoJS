/** Measure optional musical entry points against independently built production distributions. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

import { createBuildDefinesFromRepo } from '@codexo/exojs-config/build-defines';
import { buildSync, version } from 'esbuild';

import { coreSourceRoots, hashSourceTree, readSourceStamp } from '../../source-hash.ts';
import { qualificationAliases } from '../runtime-aliases.ts';

const { values } = parseArgs({
  options: {
    baseline: { type: 'string' },
    candidate: { type: 'string', default: process.cwd() },
    output: { type: 'string' },
  },
});
assert(values.baseline && values.output, 'Provide --baseline and a new --output directory.');
const arms = { baseline: realpathSync(values.baseline), candidate: realpathSync(values.candidate) };
assert(arms.baseline !== arms.candidate, 'Independent baseline and candidate builds are required.');
const output = resolve(values.output);
assert(output.startsWith(resolve(arms.candidate, '.workspace') + sep), 'Keep measurements below the candidate .workspace.');
assert(!existsSync(output), 'Preserve prior measurements; choose a new output directory.');
mkdirSync(output, { recursive: true });
const hash = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');
const audio = "import { AudioSystem, Sound, Music } from '@codexo/exojs/audio';globalThis.audio={AudioSystem,Sound,Music};";
const instrument =
  "import { AudioSystem, Sound, AudioInstrument } from '@codexo/exojs/audio';globalThis.audio={AudioSystem,Sound,AudioInstrument};";
const cases = {
  'ordinary-2d':
    "import { Application, Scene } from '@codexo/exojs'; import { Sprite, Texture, Graphics } from '@codexo/exojs/rendering';globalThis.exo={Application,Scene,Sprite,Texture,Graphics};",
  'sound-music': audio,
  instrument,
  timeline: `${instrument}import { AudioTimeline } from '@codexo/exojs/audio/music';globalThis.AudioTimeline=AudioTimeline;`,
  'beat-detector': "export { BeatDetector } from '@codexo/exojs/audio/music';",
  'offline-analysis': "export { OfflineBeatAnalyser, BeatMap } from '@codexo/exojs/audio/music';",
  'midi-import': "export { MidiFile } from '@codexo/exojs/audio/music';",
  'midi-input': "export { MidiInstrumentInput } from '@codexo/exojs/audio/music';",
  sfz: "export { loadSfz } from '@codexo/exojs/audio/music';",
  'format-descriptors': "export { musicalAudioImports } from '@codexo/exojs/assets/formats';",
  'complete-audio-fx': `${audio}import * as fx from '@codexo/exojs/audio/dsp';import * as music from '@codexo/exojs/audio/music';globalThis.audioFx={...fx,...music};`,
};
const baselineCases = new Set(['ordinary-2d', 'sound-music', 'beat-detector', 'complete-audio-fx']);
const measurements: Array<Record<string, unknown>> = [];
const report: Record<string, unknown> = {
  format: 'exojs.musical-bundle-qualification',
  version: 1,
  status: 'running',
  bundler: `esbuild ${version}`,
  compression: 'gzip level 9',
  target: 'es2022 browser ESM',
  scope:
    'Fresh built distributions; identical retained consumer surfaces for comparable baseline rows. New optional features have no fictitious baseline. No size budget is changed.',
  measurements,
};

try {
  for (const [arm, root] of Object.entries(arms)) {
    assert.equal(hashSourceTree(coreSourceRoots(root)), readSourceStamp(join(root, 'dist')), `${arm} distribution is stale.`);
    report[arm] = {
      head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
      status: execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim(),
      sourceHash: readSourceStamp(join(root, 'dist')),
      packageSha256: hash(readFileSync(join(root, 'package.json'))),
      lockSha256: hash(readFileSync(join(root, 'pnpm-lock.yaml'))),
    };

    for (const [name, code] of Object.entries(cases)) {
      if (arm === 'baseline' && !baselineCases.has(name)) {
        continue;
      }

      const result = buildSync({
        absWorkingDir: root,
        stdin: { contents: code, loader: 'ts', resolveDir: root, sourcefile: 'qualified-musical-consumer.ts' },
        outfile: join(output, `${arm}-${name}.js`),
        platform: 'browser',
        format: 'esm',
        bundle: true,
        minify: true,
        target: 'es2022',
        write: false,
        metafile: true,
        alias: {
          ...qualificationAliases(root, false),
        },
        define: createBuildDefinesFromRepo({ mode: 'production', packageDir: root, cwd: root }),
        logLevel: 'silent',
      });
      const bytes = result.outputFiles[0].contents;
      const modules = Object.values(result.metafile.outputs)
        .flatMap(entry => Object.entries(entry.inputs))
        .filter(([, entry]) => entry.bytesInOutput > 0)
        .map(([path, entry]) => ({ path, bytesInOutput: entry.bytesInOutput }));
      const advanced = modules.filter(entry => /\/(?:audio-fx|audio\/(?:music|dsp))\//.test(entry.path));
      const instrumentModules = modules.filter(entry =>
        /\/(?:AudioInstrument|AudioRegion|SampleInstrumentVoice|InstrumentPerformance|InstrumentAutomation)\.js$/.test(entry.path),
      );

      if (name === 'ordinary-2d' || name === 'sound-music') {
        assert.equal(advanced.length, 0, 'Ordinary consumer emitted the optional audio-fx module.');
        assert.equal(instrumentModules.length, 0, 'Ordinary consumer emitted sample instrument implementations.');
      }

      if (name === 'format-descriptors') {
        assert(
          modules.every(entry => /\/(?:formats|musicalFormats|audio\/formats\/(?:index|musicalFormats))\.js$/.test(entry.path)),
          'Data-only descriptors pulled a playback runtime.',
        );
      }

      const row = {
        arm,
        name,
        bytes: bytes.byteLength,
        gzipBytes: gzipSync(bytes, { level: 9 }).byteLength,
        sha256: hash(bytes),
        consumerSha256: hash(code),
        moduleCount: modules.length,
        audioFxModules: advanced.length,
        instrumentModules: instrumentModules.length,
      };
      measurements.push(row);
      writeFileSync(join(output, `${arm}-${name}.js`), bytes);
      writeFileSync(join(output, `${arm}-${name}.meta.json`), JSON.stringify(result.metafile, null, 2));
      console.log(
        `${arm} ${name}: ${row.gzipBytes} gzip bytes; ${row.audioFxModules} audio-fx / ${row.instrumentModules} instrument modules`,
      );
    }
  }

  report['status'] = 'passed';
} catch (error) {
  report['status'] = 'failed';
  report['error'] = String(error);
  process.exitCode = 1;
} finally {
  writeFileSync(join(output, 'bundles.json'), JSON.stringify(report, null, 2));
}
