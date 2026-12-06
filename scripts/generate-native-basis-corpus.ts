import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { type BasisCorpusPattern, basisCorpusPatterns, basisPatternHasAlpha, createBasisCorpusPixels } from './lib/basis-corpus.ts';

const revision = '99f52d63aa6799cbdaecfe977111dc5ec3b31d47';
const { values } = parseArgs({
  options: {
    output: { type: 'string', default: 'test/fixtures/basis-native/corpus' },
    sizes: { type: 'string', default: '64' },
    patterns: { type: 'string', default: basisCorpusPatterns.join(',') },
    modes: { type: 'string', default: 'etc1s,uastc,uastc-zstd' },
    odd: { type: 'boolean', default: false },
  },
});
const output = resolve(values.output);
const cache = resolve('.workspace/basis-encoder', revision);
const sizes = values.sizes.split(',').map(Number);
const patterns = values.patterns.split(',') as BasisCorpusPattern[];
const modes = values.modes.split(',');

if (
  sizes.some(size => !Number.isInteger(size) || size < 1 || size > 4096) ||
  patterns.some(pattern => !basisCorpusPatterns.includes(pattern)) ||
  modes.some(mode => !['etc1s', 'uastc', 'uastc-zstd'].includes(mode))
) {
  throw new Error('Use integer sizes 1..4096 and the documented corpus patterns.');
}

interface Encoder {
  setCreateKTX2File(value: boolean): void;
  setUASTC(value: boolean): void;
  setKTX2UASTCSupercompression(value: boolean): void;
  setKTX2AndBasisSRGBTransferFunc(value: boolean): void;
  setPerceptual(value: boolean): void;
  setMipSRGB(value: boolean): void;
  setMipGen(value: boolean): void;
  setCheckForAlpha(value: boolean): void;
  setForceAlpha(value: boolean): void;
  setQualityLevel(value: number): void;
  setSliceSourceImage(slice: number, data: Uint8Array, width: number, height: number, type: number): void;
  encode(destination: Uint8Array): number;
  delete(): void;
}

mkdirSync(cache, { recursive: true });
mkdirSync(output, { recursive: true });
const encoderHashes: Record<string, string> = {};

for (const extension of ['js', 'wasm']) {
  const file = resolve(cache, extension === 'js' ? 'encoder.cjs' : 'encoder.wasm');
  let bytes: Uint8Array;

  try {
    bytes = readFileSync(file);
  } catch {
    const response = await fetch(
      `https://raw.githubusercontent.com/BinomialLLC/basis_universal/${revision}/webgl/encoder/build/basis_encoder.${extension}`,
    );

    if (!response.ok) {
      throw new Error(`Official fixture encoder download failed: HTTP ${response.status}.`);
    }

    bytes = new Uint8Array(await response.arrayBuffer());
    writeFileSync(file, bytes);
  }

  encoderHashes[extension] = createHash('sha256').update(bytes).digest('hex');
}

const create = createRequire(import.meta.url)(resolve(cache, 'encoder.cjs')) as (options: {
  wasmBinary: Uint8Array;
  print: () => void;
}) => Promise<{ initializeBasis(): void; BasisEncoder: new () => Encoder }>;
const module = await create({ wasmBinary: readFileSync(resolve(cache, 'encoder.wasm')), print: () => undefined });
module.initializeBasis();
const fixtures: Array<Record<string, unknown>> = [];

const saveManifest = (): void => {
  writeFileSync(
    resolve(output, 'manifest.json'),
    `${JSON.stringify({ revision, encoderHashes, license: 'CC0-1.0', fixtures }, null, 2)}\n`,
  );
};

for (const size of sizes) {
  for (const pattern of patterns) {
    const width = values.odd ? size + 3 : size;
    const height = values.odd ? Math.max(1, Math.floor(size / 2)) + 1 : size;
    const pixels = createBasisCorpusPixels(pattern, width, height);
    const sourceFile = `${pattern}-${width}x${height}.rgba`;
    writeFileSync(resolve(output, sourceFile), pixels);
    const alpha = basisPatternHasAlpha(pattern);
    const srgb = pattern !== 'normal';

    for (const mode of modes) {
      const encoder = new module.BasisEncoder();

      try {
        encoder.setCreateKTX2File(true);
        encoder.setUASTC(mode !== 'etc1s');
        encoder.setKTX2UASTCSupercompression(mode === 'uastc-zstd');
        encoder.setKTX2AndBasisSRGBTransferFunc(srgb);
        encoder.setPerceptual(srgb);
        encoder.setMipSRGB(srgb);
        encoder.setMipGen(true);
        encoder.setCheckForAlpha(true);
        encoder.setForceAlpha(alpha);
        encoder.setQualityLevel(255);
        encoder.setSliceSourceImage(0, pixels, width, height, 0);
        const storage = new Uint8Array(Math.max(1024 * 1024, width * height * 4 + 1024 * 1024));
        const length = encoder.encode(storage);

        if (length <= 0 || length > storage.length) {
          throw new Error(`Fixture encoding failed for ${pattern}/${mode}/${width}x${height}.`);
        }

        const file = `${pattern}-${width}x${height}-${mode}.ktx2`;
        const data = storage.subarray(0, length);
        writeFileSync(resolve(output, file), data);
        fixtures.push({
          file,
          sourceFile,
          pattern,
          width,
          height,
          mode,
          alpha,
          srgb,
          byteLength: length,
          sha256: createHash('sha256').update(data).digest('hex'),
          sourceSha256: createHash('sha256').update(pixels).digest('hex'),
        });
        saveManifest();
        console.info(`${file}: ${length} bytes`);
      } finally {
        encoder.delete();
      }
    }
  }
}

saveManifest();
