import { defineRuntimeModule } from '@codexo/exojs-config/rolldown';

export default defineRuntimeModule({
  root: import.meta.dirname,
  sourceCondition: '@codexo/exojs-vfx-source',
  inputs: ['src/index.ts', 'src/formats/index.ts', 'src/lighting/index.ts'],
});
