import { createExtensionBuildOptions } from '@codexo/exojs-config/rolldown';
import type { ChunkFileNamesFunction, OutputOptions } from 'rolldown';

// Tiled has no package-internal `#` imports (all same-directory `./`), so no
// source condition / node-resolve is needed; Core's `#` resolves to its dist.
const options = createExtensionBuildOptions({
  root: import.meta.dirname,
  sourceCondition: null,
  // The format definitions are a separate, Node-safe entry for build tooling.
  inputs: ['src/index.ts', 'src/xml.ts', 'src/formats.ts'],
});

// npm omits node_modules directories, even inside a published preserveModules tree.
const name: ChunkFileNamesFunction = chunk => {
  const dependency = chunk.facadeModuleId?.replaceAll('\\', '/').match(/\/node_modules\/((?:saxes|xmlchars)\/.+\.js)$/);

  return dependency ? `vendor/${dependency[1]}` : '[name].js';
};

export default {
  ...options,
  output: { ...(options.output as OutputOptions), entryFileNames: name, chunkFileNames: name },
};
