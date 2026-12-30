import { defineRuntimeModule } from '@codexo/exojs-config/rolldown';

// Keep the two solvers and their optional drawing code independently importable.
export default defineRuntimeModule({
  root: import.meta.dirname,
  sourceCondition: null,
  inputs: ['src/shared.ts', 'src/index.ts', 'src/debug/index.ts', 'src/3d/index.ts', 'src/3d/debug.ts'],
});
