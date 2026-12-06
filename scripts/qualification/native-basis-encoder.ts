/** Builds the pinned development encoder and reproduces fixtures beyond its WASM wrapper's 12 Mi-texel limit. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { type BasisCorpusPattern, basisCorpusPatterns, basisPatternHasAlpha, createBasisCorpusPixels } from '../lib/basis-corpus.ts';

const revision = '99f52d63aa6799cbdaecfe977111dc5ec3b31d47';
const sourceArchiveSha256 = '82fa2a5f3344d55ef97c6b3823ceee3588e912281cf72e7b6d6a0bcd5ab0c490';
const sourceUrl = `https://codeload.github.com/BinomialLLC/basis_universal/tar.gz/${revision}`;
const { values } = parseArgs({
  options: {
    output: { type: 'string', default: '.workspace/basis-performance-native-4096' },
    cache: { type: 'string', default: '.workspace/basis-native-encoder' },
    sizes: { type: 'string', default: '4096' },
    patterns: { type: 'string', default: 'detail,atlas' },
    modes: { type: 'string', default: 'etc1s,uastc,uastc-zstd' },
    cmake: { type: 'string', default: 'cmake' },
    cxx: { type: 'string', default: 'c++' },
    jobs: { type: 'string', default: '4' },
  },
});
const sizes = values.sizes.split(',').map(Number);
const patterns = values.patterns.split(',') as BasisCorpusPattern[];
const modes = values.modes.split(',');
const jobs = Number(values.jobs);

if (
  sizes.some(size => !Number.isInteger(size) || size < 1 || size > 4096) ||
  patterns.some(pattern => !basisCorpusPatterns.includes(pattern)) ||
  modes.some(mode => !['etc1s', 'uastc', 'uastc-zstd'].includes(mode)) ||
  !Number.isInteger(jobs) ||
  jobs < 1 ||
  jobs > 16
) {
  throw new Error('Use integer sizes 1..4096, documented corpus patterns/modes, and 1..16 build jobs.');
}

const cache = resolve(values.cache);
const output = resolve(values.output);
const archive = resolve(cache, 'source.tar.gz');
const prefix = `basis_universal-${revision}`;
const source = resolve(cache, prefix);
const build = resolve(cache, 'build');
const driver = resolve('scripts/qualification/native-basis-encoder.cpp');
const executable = resolve(cache, process.platform === 'win32' ? 'encode-raw.exe' : 'encode-raw');
const digest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const fileHash = (file: string): string => digest(readFileSync(file));
const buildCommands: Array<{ command: string; args: readonly string[] }> = [];

const run = (command: string, args: readonly string[]): string => {
  buildCommands.push({ command, args });

  return execFileSync(command, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
};

mkdirSync(cache, { recursive: true });
mkdirSync(output, { recursive: true });

if (!existsSync(archive)) {
  console.info(`Downloading official Basis Universal ${revision}.`);
  const response = await fetch(sourceUrl);

  if (!response.ok) {
    throw new Error(`Official native encoder source download failed: HTTP ${response.status}.`);
  }

  const bytes = new Uint8Array(await response.arrayBuffer());

  if (digest(bytes) !== sourceArchiveSha256) {
    throw new Error('Official native encoder archive hash does not match the pinned source.');
  }

  writeFileSync(archive, bytes);
}

if (fileHash(archive) !== sourceArchiveSha256) {
  throw new Error('Cached native encoder archive hash does not match the pinned source.');
}

const sourcePaths = [
  'CMakeLists.txt',
  'LICENSE',
  'basisu.manifest',
  'basisu_tool.cpp',
  'basisu_tool_help.h',
  'basisu_tool_test_codecs.inl',
  'basisu_text_image.cpp',
  'basisu_text_image.h',
  'encoder',
  'transcoder',
  'zstd',
];
run('tar', ['-xzf', archive, '--directory', cache, ...sourcePaths.map(path => `${prefix}/${path}`)]);
console.info('Building the native development encoder with unchanged upstream source.');
run(values.cmake, [
  '-S',
  source,
  '-B',
  build,
  '-DCMAKE_BUILD_TYPE=Release',
  `-DCMAKE_CXX_COMPILER=${values.cxx}`,
  '-DBASISU_EXAMPLES=OFF',
  '-DBASISU_SSE=OFF',
  '-DBASISU_OPENCL=OFF',
  '-DBASISU_ZSTD=ON',
]);
run(values.cmake, ['--build', build, '--target', 'basisu_encoder', '--parallel', String(jobs)]);
const library = resolve(build, 'libbasisu_encoder.a');
run(values.cxx, [
  '-std=c++17',
  '-O3',
  '-fno-strict-aliasing',
  '-DBASISU_SUPPORT_SSE=0',
  '-DBASISU_SUPPORT_OPENCL=0',
  '-DBASISU_SUPPORT_ASTCENC=0',
  '-DBASISD_SUPPORT_KTX2_ZSTD=1',
  '-I',
  source,
  driver,
  library,
  '-pthread',
  '-o',
  executable,
]);

const fixtures: Array<Record<string, unknown>> = [];
const manifest = {
  revision,
  license: 'CC0-1.0',
  encoderKind: 'native Basis Universal library with matching raw-RGBA driver',
  sourceUrl,
  encoderHashes: {
    sourceArchive: sourceArchiveSha256,
    nativeDriver: fileHash(driver),
    nativeLibrary: fileHash(library),
    nativeExecutable: fileHash(executable),
  },
  compiler: run(values.cxx, ['--version']).trim(),
  cmake: run(values.cmake, ['--version']).trim(),
  buildCommands,
  configuration: {
    buildType: 'Release',
    sse: false,
    opencl: false,
    zstandard: true,
    encoderThreads: 1,
    etc1sQualityLevel: 255,
    uastcEffort: 'upstream default, matching pinned WASM encoder',
    mipGeneration: true,
    sourcePixels: 'Original deterministic RGBA from scripts/lib/basis-corpus.ts; no image conversion.',
  },
  startedAt: new Date().toISOString(),
  fixtures,
};
const save = (): void => writeFileSync(resolve(output, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

for (const size of sizes) {
  for (const pattern of patterns) {
    const pixels = createBasisCorpusPixels(pattern, size, size);
    const sourceFile = `${pattern}-${size}x${size}.rgba`;
    const raw = resolve(output, sourceFile);
    const sourceSha256 = digest(pixels);
    const alpha = basisPatternHasAlpha(pattern);
    const srgb = pattern !== 'normal';
    writeFileSync(raw, pixels);

    for (const mode of modes) {
      const file = `${pattern}-${size}x${size}-${mode}.ktx2`;
      const target = resolve(output, file);
      console.info(`Encoding ${file}.`);
      const started = performance.now();
      const encodeArgs = [raw, String(size), String(size), mode, String(Number(alpha)), String(Number(srgb)), target];
      const log = execFileSync(executable, encodeArgs, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
      writeFileSync(resolve(output, `${file}.log`), log);
      const bytes = readFileSync(target);
      fixtures.push({
        file,
        sourceFile,
        pattern,
        width: size,
        height: size,
        mode,
        alpha,
        srgb,
        byteLength: bytes.byteLength,
        sha256: digest(bytes),
        sourceSha256,
        encodeArgs,
        generationSeconds: (performance.now() - started) / 1000,
      });
      save();
      console.info(`${file}: ${bytes.byteLength} bytes.`);
    }
  }
}

save();
