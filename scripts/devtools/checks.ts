import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { MemoryConnection } from '@codexo/exojs/network';

import { decode, evidence } from './decode.ts';
import { FaultLink } from './FaultLink.ts';
import { Mission } from './Mission.ts';
import { type Profile, type Resource, type Row, type Sample, TreeBudget, validCommand } from './protocol.ts';

test('commands are finite and non-executable', () => {
  for (const item of ['capture', 'node:921', 'stop', 'mobile']) {
    assert(validCommand(item));
  }

  for (const item of [null, {}, 'node:0', 'node:-1', 'node:1;alert(1)', 'node:123456789', '__proto__', 'set', 'https://example.com']) {
    assert(!validCommand(item));
  }
});
test('bounded FIFO survives jitter and retry without duplication', () => {
  const [a, b] = MemoryConnection.pair({ capacity: 130 });
  const link = new FaultLink(a, 'burst', 47);

  for (let i = 0; i < 128; i++) {
    assert(link.send(String(i)));
  }

  assert(!link.send('overflow'));
  assert(link.retries > 0);
  link.advance(10000);

  for (let i = 0; i < 128; i++) {
    assert.deepEqual(b.receive(), { text: String(i), delivery: 'ordered' });
  }

  assert.equal(b.receive(), undefined);
  assert.equal(link.bufferedBytes, 0);
  assert.throws(() => link.advance(-1));
  assert.equal(link.send('🐳'.repeat(5000)), false);

  for (let i = 0; i < 4; i++) {
    assert(link.send('x'.repeat(16384)));
  }

  assert(!link.send('x'));
  link.close();
  assert.equal(link.waiting, 0);
  assert.equal(b.state, 'closed');
});
test('serialization delay, latest-only loss, copies and delayed delivery', () => {
  const [a, b] = MemoryConnection.pair({ capacity: 130 });
  const link = new FaultLink(a, 'burst', 47);
  link.send('x'.repeat(6500));
  link.advance(999);
  assert.equal(b.receive(), undefined);
  link.advance(1000);
  assert(b.receive());

  for (let i = 0; i < 100; i++) {
    assert(link.send(String(i), 'latest'));
    link.advance(25);
  }

  link.advance(1000);
  assert(link.dropped > 0 && link.duplicates > 0 && link.delayed > 0);
  assert.equal(b.queued, 100 - link.dropped + link.duplicates);
});

const run = (profile: Profile) => {
  const m = new Mission();
  m.reset(profile);

  for (let i = 0; i < 600; i++) {
    if (i === 210) {
      m.command('boost', 1);
    }

    m.advance(20);
  }

  const n = m.snapshot();
  assert(n.connected);
  assert.equal(n.peers.length, 2);
  assert(n.peers[0]!.last?.[4]);
  assert.equal(n.peers[1]!.corrections, 0);

  if (profile !== 'clean') {
    assert(n.probes.every(v => v > 0));
  }

  m.command('interpolate', 1);
  assert(m.position(0));
  m.command('snap', 1);
  assert(m.position(1));
  m.command('disconnect', 1);
  assert.equal(m.position(1), undefined);
  assert.deepEqual(m.snapshot().peers, []);
  m.command('reconnect', 1);
  assert.equal(m.snapshot().peers[0]!.pending, 0);
  m.close();

  return n;
};

for (const profile of ['clean', 'mobile', 'burst'] as const) {
  test(`seeded two-client reconciliation · ${profile}`, () => {
    const n = run(profile);
    assert.deepEqual(run(profile), n);
    console.log(profile, JSON.stringify(n));
  });
}

test('untrusted messages cannot introduce cycles or export labels, payloads or unknown fields', () => {
  const sample: Sample = {
    frame: 1,
    cpu: 4,
    backend: 'webgpu',
    elapsed: 16,
    encoder: 2,
    gpu: null,
    gpuFrame: null,
    scope: null,
    memory: 4096,
    spatial: 1200,
    uploads: 45,
    passes: [['secret', 2, 3, 1, 1, 1, 0]],
    selected: 1,
    position: [1, 2, 3],
    visible: true,
    picking: false,
    targets: [['secret', 512, 512, true]],
    network: null,
    overhead: 0,
    capture: true,
  };
  const raw = { sample: { ...sample, private: 'secret' }, truncated: false, tree: [[1, 0, 'secret', 0, 0, 0, 0]], resources: [] };
  assert(!JSON.stringify(evidence(decode(JSON.stringify(raw)).sample)).includes('secret'));
  assert.throws(() => decode(JSON.stringify({ ...raw, tree: [[1, 1, 'cycle', 0, 0, 0, 0]] })));
  assert.throws(() => decode(' '.repeat(600001)));
  assert.throws(() => decode(JSON.stringify({ sample: { ...sample, cpu: 'secret' } })));
  assert.throws(() => decode(JSON.stringify({ sample: { ...sample, targets: Array(17).fill(sample.targets[0]) } })));
});

test('fractional steering snapshots integer commands without changing the replay history', () => {
  const mission = new Mission();
  mission.reset('mobile');

  for (let i = 0; i < 600; i++) {
    if (i >= 200 && i < 260) {
      mission.targets[0]![0] += 320 / 60;
      mission.targets[1]![1] -= 160 / 60;
    }

    mission.advance(1000 / 60);
  }

  const n = mission.snapshot();
  assert(n.connected);
  assert(n.peers.every(p => p.corrections === 0 && p.ack > 150));
  assert.deepEqual(mission.position(0), [585, 160]);
  assert.deepEqual(mission.position(1), [735, 166]);
  mission.close();
});

test('callback-only Chromium installs both panel visibility handlers', async () => {
  const listeners: Array<() => void> = [];
  const messages: boolean[] = [];
  const hook = {
    addListener(fn: () => void) {
      listeners.push(fn);
    },
  };
  const panels = {
    create(name: string, _icon: string, path: string, ready: (panel: unknown) => void) {
      assert.equal(name, 'ExoJS');
      assert.equal(path, 'panel.html');
      ready({ onShown: hook, onHidden: hook });
    },
  };
  const original = globalThis.BroadcastChannel;
  assert(!('chrome' in globalThis));
  Object.assign(globalThis, {
    chrome: { devtools: { panels, inspectedWindow: { tabId: 1 } } },
    BroadcastChannel: class {
      postMessage(v: boolean) {
        messages.push(v);
      }
    },
  });

  try {
    await import('./devtools.ts');
    assert.equal(listeners.length, 2);
    listeners[0]!();
    listeners[1]!();
    assert.deepEqual(messages, [true, false]);
  } finally {
    Reflect.deleteProperty(globalThis, 'chrome');
    globalThis.BroadcastChannel = original;
  }
});

test('escaped labels leave room for the sample and only complete tree rows', () => {
  const budget = new TreeBudget();
  const tree: Row[] = [];
  const resources: Resource[] = [];

  for (let id = 1; id <= 4096; id++) {
    const row: Row = [id, id - 1, '\u0000'.repeat(48), id, 1, 128, 20];
    const resource: Resource = [id, '"'.repeat(40), 640];

    if (!budget.accept(row, resource)) {
      break;
    }

    tree.push(row);
    resources.push(resource);
  }

  assert(tree.length > 100 && tree.length < 4096);
  assert(JSON.stringify({ tree, resources, truncated: true }).length < 569000);
});
