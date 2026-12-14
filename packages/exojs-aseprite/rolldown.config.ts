import { createExtensionBuildOptions } from '@codexo/exojs-config/rolldown';

// exojs-aseprite has no package-internal `#` imports (all same-directory `./`),
// so no source condition / node-resolve is needed; Core's `#` resolves to its dist.
export default createExtensionBuildOptions({
  root: import.meta.dirname,
  sourceCondition: null,
  // The format definitions are a separate, Node-safe entry for build tooling.
  inputs: ['src/index.ts', 'src/binary.ts', 'src/formats.ts'],
});
