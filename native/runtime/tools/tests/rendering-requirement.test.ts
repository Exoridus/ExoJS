import assert from 'node:assert/strict';
import { test } from 'node:test';

import { resolveRenderingRequirement } from '../../consumers/src/renderingRequirement.ts';

test('consumer renderer policy honors host requirements and refuses incompatible explicit requests', () => {
  assert.equal(resolveRenderingRequirement('auto', 'webgpu'), 'webgpu');
  assert.equal(resolveRenderingRequirement('auto', 'webgl2'), 'webgl2');
  assert.equal(resolveRenderingRequirement('webgl2', 'auto'), 'webgl2');
  assert.equal(resolveRenderingRequirement('webgpu', 'webgpu'), 'webgpu');
  assert.equal(resolveRenderingRequirement('auto', 'auto'), 'auto');
  assert.throws(() => resolveRenderingRequirement('webgl2', 'webgpu'), /requires webgpu/u);
  assert.throws(() => resolveRenderingRequirement('webgpu', 'webgl2'), /requires webgl2/u);
});
