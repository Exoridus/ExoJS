import assert from 'node:assert/strict';
import { test } from 'node:test';

import { admitAdapter, runConsumers } from '../consumer-browser.ts';

const software = { vendor: 'Google', renderer: 'ANGLE (SwiftShader Device)', fallback: true };
const hardware = { vendor: 'NVIDIA', renderer: 'NVIDIA GeForce RTX 5070 Ti', fallback: false };

test('ordinary software-only and physical admission stay distinct', () => {
  assert.equal(admitAdapter(software, true).admitted, true);
  assert.equal(admitAdapter(hardware, true).admitted, false);
  assert.equal(admitAdapter(software, false).admitted, false);
  assert.equal(admitAdapter(hardware, false).admitted, true);
});

test('functional CDP admission accepts identified adapters without claiming physical qualification', () => {
  for (const adapter of [software, hardware]) {
    const admission = admitAdapter(adapter, false, true);
    assert.equal(admission.admitted, true);
    assert.equal(admission.expectation, 'identified-adapter-correctness');
    assert.match(admission.reason, /functional correctness only/u);
  }

  assert.equal(admitAdapter({ vendor: 'unidentified' }, false, true).admitted, false);
  assert.equal(admitAdapter(null, false, true).admitted, false);
});

test('functional software admission is rejected before launch unless attaching through CDP', async () => {
  await assert.rejects(runConsumers({ allowSoftware: true }), /CDP-only/u);
  await assert.rejects(runConsumers({ allowSoftware: true, software: true, cdp: 'http://127.0.0.1:9222' }), /cannot be combined/u);
});
