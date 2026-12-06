import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

interface ReferenceFile {
  isValid(): boolean;
  isETC1S(): boolean;
  isUASTC(): boolean;
  getWidth(): number;
  getHeight(): number;
  getLevels(): number;
  getHasAlpha(): boolean;
  startTranscoding(): boolean;
  getImageTranscodedSizeInBytes(level: number, layer: number, face: number, target: number): number;
  transcodeImage(
    destination: Uint8Array,
    level: number,
    layer: number,
    face: number,
    target: number,
    flags: number,
    channel0: number,
    channel1: number,
  ): boolean;
  close(): void;
  delete(): void;
}

export interface BasisReference {
  initializeBasis(): void;
  KTX2File: new (bytes: Uint8Array) => ReferenceFile;
  HEAP8: Int8Array;
}

let referencePromise: Promise<BasisReference> | undefined;

/** Loads the unchanged, checked-in oracle in Node; production code never imports this helper. */
export const loadBasisReference = (): Promise<BasisReference> => {
  referencePromise ??= (async () => {
    const root = resolve(import.meta.dirname, '../../src/assets/factories/basis');
    const temporary = mkdtempSync(join(tmpdir(), 'exojs-basis-reference-'));

    try {
      // The distribution adds an ESM export to Emscripten's CommonJS-compatible wrapper.
      // Strip only that final export, preserving the actual codec and its generated glue.
      const source = readFileSync(join(root, 'basis_transcoder.mjs'), 'utf8');

      if (!source.endsWith('export default BASIS;\n')) {
        throw new Error('Basis reference wrapper no longer has the documented ESM suffix.');
      }

      const entry = join(temporary, 'reference.cjs');
      writeFileSync(entry, source.slice(0, -'export default BASIS;\n'.length));
      const create = createRequire(import.meta.url)(entry) as (options: { wasmBinary: Uint8Array }) => Promise<BasisReference>;
      const module = await create({ wasmBinary: readFileSync(join(root, 'basis_transcoder.wasm')) });
      module.initializeBasis();

      return module;
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  })();

  return referencePromise;
};

/** Exact target bytes from the official reference, including every authored mip. */
export const transcodeBasisReference = async (data: Uint8Array, target: number): Promise<Uint8Array[]> => {
  const module = await loadBasisReference();
  const file = new module.KTX2File(data);

  try {
    if (!file.isValid() || !file.startTranscoding()) {
      throw new Error('Basis reference rejected the texture.');
    }

    const levels: Uint8Array[] = [];

    for (let level = 0; level < file.getLevels(); level++) {
      const output = new Uint8Array(file.getImageTranscodedSizeInBytes(level, 0, 0, target));

      if (output.byteLength === 0 || !file.transcodeImage(output, level, 0, 0, target, 0, -1, -1)) {
        throw new Error(`Basis reference rejected target ${target}, level ${level}.`);
      }

      levels.push(output);
    }

    return levels;
  } finally {
    file.close();
    file.delete();
  }
};
