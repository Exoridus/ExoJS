import { performance } from 'node:perf_hooks';

import { type Sequence, Sequencer, Time } from '@codexo/exojs';

import { Flow, type FlowDefinition } from './flow.ts';

let hits = 0;

const hit = (): undefined => {
  hits++;
};

const delta = Time.seconds(1 / 60);
const json = JSON.stringify({
  version: 1,
  initial: 'a',
  states: { a: { invoke: 'pair', done: 'b' }, b: { final: true } },
  sequences: {
    pair: [
      { op: 'parallel', join: 'all', lanes: [[{ op: 'wait', ticks: 3 }], [{ op: 'wait', ticks: 5 }]] },
      { op: 'cue', name: 'hit' },
    ],
  },
} satisfies FlowDefinition<Record<never, never>>);
const registry = { actions: {}, cues: { hit }, conditions: {} };

const original: Sequence = function* (context) {
  yield* context.all([c => c.wait(3 / 60), c => c.wait(5 / 60)]);
  hit();
};

const flow = new Flow(json, registry);
const clock = new Sequencer();

const generator = () => {
  clock.play(original);

  for (let i = 0; i < 6; i++) {
    clock.update(delta);
  }
};

const graph = () => {
  flow.start();

  for (let i = 0; i < 6; i++) {
    flow.step();
  }
};

const sample = (run: () => void, count: number, expected: number): number => {
  hits = 0;
  const start = performance.now();

  for (let i = 0; i < count; i++) {
    run();
  }

  const elapsed = performance.now() - start;

  if (hits !== expected) {
    throw new Error('Incorrect number of joined cues');
  }

  return (elapsed * 1000) / count;
};

const results = [[], [], []] as number[][];
const cases = [
  generator,
  graph,
  () => {
    new Flow(json, registry);
  },
];

for (let i = 0; i < 12; i++) {
  for (let k = 0; k < 3; k++) {
    const j = (i + k) % 3;
    const us = sample(cases[j]!, 10000, j === 2 ? 0 : 10000);

    if (i >= 3) {
      results[j]!.push(us);
    }
  }
}

for (const [i, times] of results.entries()) {
  times.sort((a, b) => a - b);
  console.log(['generator', 'flow', 'preflight'][i], 'median us / run', times[4]!.toFixed(3));
}
