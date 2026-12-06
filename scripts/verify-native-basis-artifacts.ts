import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { verifyNativeBasisArtifacts } from './lib/native-basis-artifacts.ts';

const { values } = parseArgs({ options: { directory: { type: 'string' }, scope: { type: 'string', default: 'standalone' } } });

if (values.directory === undefined) {
  throw new Error('Pass --directory <artifact-tree> to verify the complete candidate distribution.');
}

const directory = resolve(values.directory);

if (values.scope !== 'standalone' && values.scope !== 'engine') {
  throw new Error('Use --scope standalone for the isolated codec, or --scope engine for a complete engine distribution.');
}

const audit = verifyNativeBasisArtifacts(directory, { javaScript: values.scope === 'engine' ? 'basis-workers' : 'all' });
console.info(JSON.stringify({ directory, scope: values.scope, ...audit, textureRuntimeWasmFree: true }, null, 2));
