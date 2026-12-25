import { defineRuntimeModule } from '@codexo/exojs-config/rolldown';

export default defineRuntimeModule({
  root: import.meta.dirname,
  sourceCondition: '@codexo/exojs-spatial-source',
  inputs: [
    'src/index.ts',
    'src/lighting/index.ts',
    'src/clustered-lights/index.ts',
    'src/GeometryLod.ts',
    'src/gpu.ts',
    'src/gltf/index.ts',
    'src/gltf/formats.ts',
    'src/pbr/index.ts',
    'src/animation/index.ts',
  ],
});
