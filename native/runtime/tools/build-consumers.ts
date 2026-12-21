import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFile, cp, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { writeAssetPack } from '@codexo/exojs-build/asset-pack';

import { createPackData, packFixture } from '../consumers/src/packFixture.ts';
import { createShipPng } from './fixture-assets.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');

const createTone = () => {
  const sampleRate = 44_100;
  const count = sampleRate * 2;
  const wav = Buffer.alloc(44 + count * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(count * 2, 40);

  for (let index = 0; index < count; index++) {
    const fade = Math.min(1, index / 2000, (count - index) / 2000);
    wav.writeInt16LE(Math.round(Math.sin((index * 2 * Math.PI * 440) / sampleRate) * 3000 * fade), 44 + index * 2);
  }

  return wav;
};

/** Produces loose application content consumed by native, Chromium and comparison hosts alike. */
export const buildConsumers = async ({ out = path.join(root, '.workspace/runtime/consumer'), profile = 'development' } = {}) => {
  if (!['development', 'debug', 'profiling', 'release'].includes(profile)) {
    throw new Error('Unsupported runtime build profile.');
  }

  const output = path.resolve(out);
  const content = path.join(output, 'game');
  const source = path.join(here, '../consumers');
  await stat(path.join(root, 'dist/esm/index.js')).catch(() => {
    throw new Error('Build the engine with pnpm build before building consumers.');
  });
  await mkdir(output, { recursive: true });
  const existing = await readdir(output);

  if (existing.length > 0) {
    throw new Error(`Consumer output must be empty; choose a fresh --out directory: ${output}`);
  }

  await mkdir(path.join(content, 'assets'), { recursive: true });
  const aliases = {
    '@codexo/exojs': path.join(root, 'dist/esm/index.js'),
    '@codexo/exojs/renderer-sdk': path.join(root, 'dist/esm/renderer-sdk.js'),
    '@codexo/exojs/spatial': path.join(root, 'dist/esm/spatial/index.js'),
    '@codexo/exojs/vfx': path.join(root, 'dist/esm/vfx/index.js'),
    '@codexo/exojs/exopack': path.join(root, 'dist/esm/exopack.js'),
    '@codexo/exojs-runtime-contracts': path.join(here, '../typescript/src/index.ts'),
  };
  const built = await build({
    absWorkingDir: root,
    entryPoints: {
      main: path.join(source, 'src/main.ts'),
      worker: path.join(source, 'src/worker.ts'),
      'audio-worklet': path.join(source, 'src/audio-worklet.ts'),
    },
    outdir: path.join(content, 'modules'),
    chunkNames: 'chunks/[name]-[hash]',
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    alias: aliases,
    tsconfig: path.join(source, 'tsconfig.json'),
    sourcemap: true,
    minify: profile === 'release',
    metafile: true,
  });
  await cp(path.join(source, 'assets'), path.join(content, 'assets'), { recursive: true });
  const shipPng = createShipPng();
  await Promise.all([
    copyFile(path.join(source, 'index.html'), path.join(content, 'index.html')),
    copyFile(path.join(source, 'style.css'), path.join(content, 'style.css')),
    copyFile(path.join(root, 'examples/assets/fonts/font-kenney-future.ttf'), path.join(content, 'assets/font.ttf')),
    copyFile(path.join(root, 'examples/assets/licenses/kenney-fonts.txt'), path.join(content, 'assets/font-LICENSE.txt')),
    writeFile(path.join(content, 'assets/tone.wav'), createTone()),
    writeFile(path.join(content, 'assets/ship.png'), shipPng),
    writeFile(
      path.join(content, 'assets/add.wasm'),
      new Uint8Array([
        0, 97, 115, 109, 1, 0, 0, 0, 1, 7, 1, 96, 2, 127, 127, 1, 127, 3, 2, 1, 0, 7, 7, 1, 3, 97, 100, 100, 0, 0, 10, 9, 1, 7, 0, 32, 0,
        32, 1, 106, 11,
      ]),
    ),
    writeFile(
      path.join(content, 'assets/manifest.json'),
      JSON.stringify({
        fixture: 'loose-content',
        bytes: 4 * 1024 * 1024,
        pattern: 'byte offset modulo 251',
        format: 'reference fixture; not ExoPack',
      }),
    ),
  ]);
  const randomAccessFixture = Buffer.alloc(4 * 1024 * 1024);

  for (let index = 0; index < randomAccessFixture.length; index++) {
    randomAccessFixture[index] = index % 251;
  }

  await writeFile(path.join(content, 'assets/random.bin'), randomAccessFixture);
  const cookedFixture = await readFile(path.join(root, 'scripts/qualification/fixtures/exopack/player-uastc.ktx2'));
  const exopack = await writeAssetPack(
    path.join(content, packFixture.file),
    [
      {
        key: packFixture.answerKey,
        type: 'json',
        format: 'json',
        bytes: new TextEncoder().encode(JSON.stringify(packFixture.answer)),
        compression: 'deflate-raw',
      },
      {
        key: packFixture.dataKey,
        type: 'binary',
        format: 'bin',
        bytes: createPackData(),
        compression: 'auto',
      },
      {
        key: packFixture.textureKey,
        type: 'texture',
        format: 'png',
        bytes: shipPng,
        compression: 'none',
      },
      {
        key: packFixture.cookedKey,
        type: 'texture',
        format: 'ktx2',
        bytes: cookedFixture,
        compression: 'none',
      },
    ],
    { blockSize: 64 * 1024, compression: 'auto' },
  );
  const manifest = {
    formatVersion: 1,
    id: 'org.exojs.desktop.qualification',
    name: 'ExoJS Desktop Qualification',
    version: '0.1.0',
    entry: 'index.html',
    content: 'game',
    profile,
    window: { width: 1280, height: 800, minWidth: 960, minHeight: 640, fullscreen: false },
    runtime: { rendering: 'auto', distribution: 'fixed', path: 'runtime' },
    capabilities: { files: { saves: true, config: true, cache: true }, window: { fullscreen: true } },
    crossOriginIsolation: true,
  };
  let commit = 'unavailable';
  let dirty = true;

  try {
    commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    dirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=normal'], { cwd: root, encoding: 'utf8' }).trim() !== '';
  } catch {}

  const engineIdentity = JSON.parse(await readFile(path.join(root, 'dist/source-stamp.json'), 'utf8'));
  const buildInfo = {
    schemaVersion: 1,
    sourceCommit: commit,
    dirty,
    nodeVersion: process.version,
    profile,
    engineIdentity,
    esbuild: built.metafile,
    exopack: {
      file: packFixture.file,
      byteLength: exopack.byteLength,
      indexHash: exopack.indexHash,
      assets: exopack.assets,
      blocks: exopack.blocks,
    },
  };
  await writeFile(path.join(output, 'application.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  await writeFile(path.join(output, 'consumer-build.json'), `${JSON.stringify(buildInfo, null, 2)}\n`);
  await writeFile(
    path.join(content, 'THIRD_PARTY_NOTICES.txt'),
    'Kenney Future font: Kenney (kenney.nl), CC0-1.0. https://kenney.nl/assets/kenney-fonts\nSee assets/font-LICENSE.txt.\nThe ExoJS engine is MIT licensed; see the repository LICENSE.\nThe SVG, generated PNG, tone, WASM and byte fixture are authored qualification content.\n',
  );
  await copyFile(path.join(root, 'LICENSE'), path.join(content, 'ExoJS-LICENSE.txt'));

  return {
    output,
    manifest: path.join(output, 'application.json'),
    content,
    sourceCommit: commit,
    dirty,
    fixtures: ['minimal', 'advanced2d', 'spatial', 'vfx', 'content'],
  };
};

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const values = process.argv.slice(2);
  const options: Record<string, string> = {};

  for (let index = 0; index < values.length; index += 2) {
    if (!['--out', '--profile'].includes(values[index]) || values[index + 1] === undefined) {
      throw new Error('Usage: node native/runtime/tools/build-consumers.ts [--out DIR] [--profile development|debug|profiling|release]');
    }

    options[values[index].slice(2)] = values[index + 1];
  }

  console.log(JSON.stringify(await buildConsumers(options), null, 2));
}
