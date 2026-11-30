import { defineRuntimeModule } from '@codexo/exojs-config/rolldown';

// Two side-effect-free entries: the runtime and the Spine importer, so the
// importer never weighs on the runtime subpath. No package-internal `#`
// imports (all relative `./`), so no source condition is needed.
export default defineRuntimeModule({
  root: import.meta.dirname,
  sourceCondition: null,
  inputs: ['src/index.ts', 'src/spine.ts'],
});
