import assert from 'node:assert/strict';
import { test } from 'node:test';

import { admitPhysicalAdapter, summarizeConsumer, summarizeSamples, type ConsumerSnapshot } from '../comparison-metrics.ts';

const snapshot = (): ConsumerSnapshot => ({
  complete: true,
  host: null,
  destroyed: false,
  errors: [],
  features: [],
  backendRequested: 'webgpu',
  backendObserved: 'webgpu',
  backendHealth: { deviceLost: false, contextLost: false },
  adapter: { source: 'actual-engine-webgpu-device', vendor: 'NVIDIA', description: 'NVIDIA GeForce RTX 5070 Ti', fallback: false },
  metrics: { callbackCpuMs: [1, 2, 60], rafCadenceMs: [16, 16, 48], drawCalls: [4, 4, 4] },
});

test('nearest-rank distribution retains long-tail samples without mutating input', () => {
  const values = [100, 1, 3, 2];
  const result = summarizeSamples(values);
  assert.deepEqual(values, [100, 1, 3, 2]);
  assert.deepEqual(result, { count: 4, min: 1, median: 2, p95: 100, p99: 100, max: 100, mean: 26.5 });
  for (const invalid of [[], [NaN], [Infinity], [-1]]) assert.throws(() => summarizeSamples(invalid));
});

test('actual device admission rejects software, missing identity, fallback and backend changes', () => {
  const valid = snapshot();
  assert.equal(admitPhysicalAdapter(valid).admitted, true);
  const variants: Partial<ConsumerSnapshot>[] = [
    { adapter: null },
    { adapter: { ...valid.adapter, description: 'SwiftShader RTX 5070 Ti' } },
    { adapter: { ...valid.adapter, fallback: true } },
    { adapter: { ...valid.adapter, fallback: undefined } },
    { adapter: { ...valid.adapter, source: 'navigator-api-presence' } },
    { adapter: { ...valid.adapter, description: 'NVIDIA adapter' } },
    { backendRequested: 'webgl2' },
    { backendRequested: 'invalid', backendObserved: 'invalid' },
  ];
  for (const variant of variants) assert.equal(admitPhysicalAdapter({ ...valid, ...variant }).admitted, false);
});

test('GL context and PCI identity are accepted only from actual engine evidence', () => {
  const gl = {
    ...snapshot(),
    backendRequested: 'webgl2',
    backendObserved: 'webgl2',
    adapter: { source: 'actual-engine-webgl-context', vendor: 'NVIDIA', renderer: 'ANGLE NVIDIA GeForce RTX 5070 Ti D3D11' },
  };
  assert.equal(admitPhysicalAdapter(gl).admitted, true);
  assert.equal(admitPhysicalAdapter({ ...gl, adapter: { ...gl.adapter, source: 'OS inventory' } }).admitted, false);
  assert.equal(
    admitPhysicalAdapter({
      ...snapshot(),
      adapter: { source: 'actual-engine-webgpu-device', vendor: '10de', device: '0x2c05', fallback: false },
    }).admitted,
    true,
  );
});

test('failed or incomplete consumers never contribute timing statistics', () => {
  const valid = snapshot();
  const summary = summarizeConsumer(valid);
  assert.equal(summary.longCallbacksOver50Ms, 1);
  assert.equal(summary.rafIntervalsOverOneAndHalfMedian, 1);
  assert.match(summary.presentationClaim, /No visible presentation/u);
  assert.throws(() => summarizeConsumer({ ...valid, complete: false }));
  assert.throws(() => summarizeConsumer({ ...valid, backendHealth: { deviceLost: true, contextLost: false } }));
  assert.throws(() => summarizeConsumer({ ...valid, metrics: { ...valid.metrics, drawCalls: [0, 0, 0] } }));
  assert.throws(() => summarizeConsumer({ ...valid, errors: ['GPU lost'] }));
  assert.throws(() => summarizeConsumer({ ...valid, features: [{ name: 'Blob AudioWorklet', status: 'fail' }] }));
});
