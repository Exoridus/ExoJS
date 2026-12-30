import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildSpecializationProof, runtimeDefines } from '../specialization.ts';

test('browser specialization removes optional native transport and preserves dynamic GPU validation', async () => {
  const output = await buildSpecializationProof('browser');
  assert.equal(output.nativeContractBytes, 0);
  assert.equal(output.source.includes('/__exo/'), false);
  assert.equal(output.source.includes('X-Exo-Request-Id'), false);
  assert.equal(output.source.includes('webgl2-branch'), false);
  const module = await import(`data:text/javascript,${encodeURIComponent(output.source)}`);
  assert.equal(await module.connect(), null);
  assert.equal(module.rendering, 'webgpu-branch');
  assert.throws(() => module.requireGpu(false), /Dynamic adapter/u);
  assert.equal(module.requireGpu(true), true);
});

test('desktop specialization includes native contracts while an ordinary browser still performs no probe', async () => {
  const output = await buildSpecializationProof('desktop');
  assert.ok(output.nativeContractBytes > 0);
  assert.equal(output.source.includes('/__exo/'), true);
  const module = await import(`data:text/javascript,${encodeURIComponent(output.source)}`);
  assert.equal(await module.connect(), null);
});

test('specialization flags describe included code and reject unknown target profiles', () => {
  assert.deepEqual(runtimeDefines({ target: 'desktop', rendering: 'webgl2', profile: 'profiling' }), {
    __EXO_TARGET_DESKTOP__: 'true',
    __EXO_RENDER_WEBGL2__: 'true',
    __EXO_RENDER_WEBGPU__: 'false',
    __EXO_DEBUG_VALIDATE__: 'false',
    __EXO_PROFILE__: 'true',
  });
  assert.throws(() => runtimeDefines({ target: 'browser', rendering: 'unknown' as 'webgpu', profile: 'release' }));
});
