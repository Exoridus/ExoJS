import { defineRuntimeModule } from '@codexo/exojs-config/rolldown';

export default defineRuntimeModule({
  root: import.meta.dirname,
  sourceCondition: null,
  inputs: ['src/index.ts', 'src/navmesh/index.ts'],
});
