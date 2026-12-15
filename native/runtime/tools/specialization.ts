import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { DesktopProfile } from '../typescript/src/desktopTypes.ts';

export interface RuntimeBuildProfile {
  target: 'browser' | 'desktop';
  rendering: 'auto' | 'webgl2' | 'webgpu';
  profile: DesktopProfile;
}

/** Session C adapter. These input constants describe included code, never actual adapter support. */
export const runtimeDefines = (options: RuntimeBuildProfile): Record<string, string> => {
  if (
    !['browser', 'desktop'].includes(options.target) ||
    !['auto', 'webgl2', 'webgpu'].includes(options.rendering) ||
    !['development', 'debug', 'profiling', 'release'].includes(options.profile)
  ) {
    throw new Error('Unsupported runtime build profile.');
  }

  return {
    __EXO_TARGET_DESKTOP__: JSON.stringify(options.target === 'desktop'),
    __EXO_RENDER_WEBGL2__: JSON.stringify(options.rendering !== 'webgpu'),
    __EXO_RENDER_WEBGPU__: JSON.stringify(options.rendering !== 'webgl2'),
    __EXO_DEBUG_VALIDATE__: JSON.stringify(options.profile === 'development' || options.profile === 'debug'),
    __EXO_PROFILE__: JSON.stringify(options.profile === 'profiling'),
  };
};

export const buildSpecializationProof = async (target: 'browser' | 'desktop') => {
  const contracts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../typescript/src/index.ts');
  const result = await build({
    stdin: {
      contents: `import { connectDesktop } from 'exo-runtime-contracts';
        export const connect = __EXO_TARGET_DESKTOP__ ? connectDesktop : async () => null;
        export const rendering = __EXO_RENDER_WEBGL2__ ? 'webgl2-branch' : 'webgpu-branch';
        export function requireGpu(available) { if (__EXO_RENDER_WEBGPU__ && !available) throw new Error('Dynamic adapter validation remains required'); return available; }`,
      resolveDir: path.dirname(fileURLToPath(import.meta.url)),
      sourcefile: 'specialization-proof.ts',
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    write: false,
    minify: true,
    metafile: true,
    alias: { 'exo-runtime-contracts': contracts },
    define: runtimeDefines({ target, rendering: 'webgpu', profile: 'release' }),
  });
  const source = result.outputFiles[0].text;
  const optionalBytes = Object.values(result.metafile.outputs).reduce(
    (total, output) =>
      total +
      Object.entries(output.inputs)
        .filter(([name]) => name.includes('/typescript/src/'))
        .reduce((sum, [, contribution]) => sum + contribution.bytesInOutput, 0),
    0,
  );

  return { target, bytes: Buffer.byteLength(source), nativeContractBytes: optionalBytes, source };
};

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] !== '--out' || process.argv[3] === undefined || process.argv.length !== 4) {
    throw new Error('Usage: node native/runtime/tools/specialization.ts --out DIRECTORY');
  }

  const output = path.resolve(process.argv[3]);
  await mkdir(output, { recursive: false });
  const records = [];

  for (const target of ['browser', 'desktop'] as const) {
    const result = await buildSpecializationProof(target);
    await writeFile(path.join(output, `${target}.js`), result.source);
    records.push({ target, bytes: result.bytes, nativeContractBytes: result.nativeContractBytes });
  }

  await writeFile(
    path.join(output, 'specialization.json'),
    `${JSON.stringify({ schemaVersion: 1, records, scope: 'Optional runtime contracts and application feature branches; this does not specialize the existing engine renderer factory.' }, null, 2)}\n`,
  );
  console.log(JSON.stringify(records, null, 2));
}
