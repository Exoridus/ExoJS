import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

import { build } from 'esbuild';

import { copyNativeBasisNotices, verifyNativeBasisArtifacts, verifyNativeBasisBuildImports } from './lib/native-basis-artifacts.ts';

const { values } = parseArgs({ options: { output: { type: 'string', default: '.workspace/native-basis-dist' } } });
const output = resolve(values.output);
const source = resolve('src/assets/factories/basis/native');
mkdirSync(output, { recursive: true });
const options = {
  absWorkingDir: process.cwd(),
  bundle: true,
  format: 'esm' as const,
  platform: 'browser' as const,
  target: 'es2022',
  minify: true,
  metafile: true as const,
  conditions: ['@codexo/exojs-source'],
  define: { __DEV__: 'false' },
};
const worker = await build({ ...options, entryPoints: [join(source, 'ktx2Native.worker.ts')], outfile: join(output, 'ktx2.worker.js') });
const library = await build({
  ...options,
  stdin: {
    contents: [
      "export { NativeBasisTranscoder } from '#assets/factories/basis/native/NativeBasisTranscoder';",
      "export { UastcTranscoder } from '#assets/factories/basis/native/uastc/UastcTranscoder';",
      "export { Etc1sTranscoder } from '#assets/factories/basis/native/etc1s/Etc1sTranscoder';",
      "export { NativeZstdDecoder } from '#assets/factories/basis/native/zstd/NativeZstdDecoder';",
      "export { parseKtx2Descriptor } from '#assets/factories/ktx2Descriptor';",
    ].join('\n'),
    resolveDir: process.cwd(),
    sourcefile: 'native-basis-qualification-entry.ts',
  },
  outfile: join(output, 'transcoder.mjs'),
});

verifyNativeBasisBuildImports({ ...worker.metafile.outputs, ...library.metafile.outputs });
copyNativeBasisNotices(source, output, resolve('LICENSE'));
const inputs = [...new Set([...Object.keys(worker.metafile.inputs), ...Object.keys(library.metafile.inputs)])].sort();

if (inputs.some(input => /basis_transcoder|\.wasm/.test(input))) {
  throw new Error('Native Basis candidate unexpectedly imports the compiled reference.');
}

const artifacts = ['ktx2.worker.js', 'transcoder.mjs'].map(file => {
  const bytes = readFileSync(join(output, file));

  return { file, bytes: bytes.length, gzipBytes: gzipSync(bytes).length };
});
writeFileSync(join(output, 'manifest.json'), `${JSON.stringify({ inputs, artifacts }, null, 2)}\n`);
console.info(JSON.stringify({ output, ...verifyNativeBasisArtifacts(output), artifacts }, null, 2));
