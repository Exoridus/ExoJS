import { defineRuntimeModule } from '@codexo/exojs-config/rolldown';

// Three side-effect-free entries: the runtime, the Spine importer and the
// Node-safe format definitions, so neither of the latter weighs on the runtime
// subpath. No package-internal `#`
// imports (all relative `./`), so no source condition is needed.
export default defineRuntimeModule({
  root: import.meta.dirname,
  sourceCondition: null,
  inputs: ['src/index.ts', 'src/spine.ts', 'src/formats.ts'],
});
