import { type CompletionOutcome, Sequencer, Time } from '@codexo/exojs';
import { TweenSystem } from '@codexo/exojs/animation';

import { Flow, type FlowDefinition, type Registry, type SequenceDefinition } from '../../scripts/flow-lab/flow';

interface Actions {
  move: number;
}
const plan = (steps: SequenceDefinition<Actions>) =>
  ({
    version: 1,
    initial: 'play',
    states: { play: { invoke: 'demo', done: 'end', on: { back: 'menu' } }, menu: { on: { start: 'play' } }, end: { final: true } },
    sequences: { demo: steps },
  }) satisfies FlowDefinition<Actions>;

const move = { op: 'action', name: 'move', args: 4 } as const;
const beat = { op: 'wait', ticks: 2 } as const;
const cue = { op: 'cue', name: 'ring' } as const;

const fixture = () => {
  const calls: string[] = [];
  const jobs: Array<{ outcome: CompletionOutcome | undefined; cancel: () => void }> = [];
  const registry: Registry<Actions> = {
    actions: {
      move: {
        channel: 'lens',
        accepts: (n): n is number => Number.isFinite(n),
        start: n => {
          calls.push(`move ${n}`);
          const job = { outcome: undefined, cancel: () => calls.push('stop') };
          jobs.push(job);

          return job;
        },
      },
    },
    cues: {
      ring: () => {
        calls.push('ring');
      },
      low: () => {
        calls.push('low');
      },
    },
    conditions: { left: choice => choice === 'west' },
  };
  const make = (data: unknown) => new Flow(JSON.stringify(data), registry);

  return { calls, jobs, registry, make };
};

describe('Sequence and flow lab', () => {
  test('a deadline is relative to first execution, with no progress between fixed ticks', () => {
    const { calls, make } = fixture();
    const flow = make(plan([beat, cue, beat, cue]));
    flow.start();
    flow.step();
    flow.step();
    expect(calls).toEqual([]);
    flow.step();
    expect(calls).toEqual(['ring']);
    flow.step();
    flow.step();
    expect(calls).toEqual(['ring', 'ring']);
    expect(flow.status).toBe('completed');
  });

  test('all starts in document order and waits for the slower completion exactly once', () => {
    const { calls, make, jobs } = fixture();
    const flow = make(plan([{ op: 'parallel', join: 'all', lanes: [[move], [cue, beat]] }, cue]));
    flow.start();

    for (let i = 0; i < 6; i++) {
      flow.step();
    }

    expect(calls).toEqual(['move 4', 'ring']);
    jobs[0]!.outcome = { status: 'completed', value: undefined };
    expect(flow.status).toBe('running');
    flow.step();
    flow.step();
    expect(calls).toEqual(['move 4', 'ring', 'ring']);
  });

  test('equal deadlines in a race select one winner and cancel the outstanding sibling', () => {
    const { calls, make } = fixture();
    const flow = make(plan([{ op: 'parallel', join: 'race', lanes: [[beat, cue], [beat, { op: 'cue', name: 'low' }], [move]] }]));
    flow.start();

    for (let i = 0; i < 3; i++) {
      flow.step();
    }

    expect(calls).toEqual(['move 4', 'ring', 'stop']);
  });

  test('interrupt before poll, invalidate captured callbacks, and re-enter from fresh work', () => {
    const { calls, jobs, make } = fixture();
    const flow = make(plan([move, cue]));
    flow.start();
    flow.step();
    const old = flow.entry!;
    expect(old.send('back')).toBe(true);
    expect(old.send('back')).toBe(false);
    flow.step();
    expect(calls).toEqual(['move 4', 'stop']);
    flow.entry!.send('start');
    flow.step();
    expect(old.send('back')).toBe(false);
    jobs[0]!.outcome = { status: 'completed', value: undefined };
    flow.step();
    expect(calls).toEqual(['move 4', 'stop', 'move 4']);
    flow.onDetach();
    flow.cancel();
    expect(flow.status).toBe('cancelled');
    expect(calls).toEqual(['move 4', 'stop', 'move 4', 'stop']);
  });

  test('a failed lane cancels siblings before recovery and releases its channel', () => {
    const { calls, make, registry } = fixture();

    registry.cues.ring = () => {
      throw new Error('device lost');
    };

    const data = plan([{ op: 'parallel', join: 'all', lanes: [[move], [cue]] }]);
    const flow = make({ ...data, states: { ...data.states, play: { ...data.states.play, error: 'menu' } } });
    flow.start();
    flow.step();
    expect(flow.entry?.name).toBe('menu');
    expect(flow.error).toEqual(new Error('device lost'));
    expect(calls).toEqual(['move 4', 'stop']);
    flow.entry!.send('start');
    flow.step();
    expect(calls).toEqual(['move 4', 'stop', 'move 4', 'stop']);
  });

  test('unhandled failure and simultaneous writers fail closed', () => {
    const { calls, make, jobs } = fixture();
    const flow = make(plan([{ op: 'parallel', join: 'all', lanes: [[move], [move]] }]));
    flow.start();
    flow.step();
    expect(flow.status).toBe('failed');
    expect(calls).toEqual(['move 4', 'stop']);
    const broken = make(plan([move, cue]));
    broken.start();
    broken.step();
    jobs[1]!.outcome = { status: 'failed', error: 'gone' };
    broken.step();
    expect(broken.error).toBe('gone');
    expect(broken.status).toBe('failed');
  });

  test('first valid choice wins, predicates see only the current run, and replay is deterministic', () => {
    const { calls, make } = fixture();
    const data = plan([{ op: 'branch', when: 'left', yes: [cue], no: [{ op: 'cue', name: 'low' }] }]);
    const flow = make({ ...data, initial: 'map', states: { ...data.states, map: { choice: { west: 'play', east: 'play' } } } });

    for (const input of ['west', 'east', 'west']) {
      flow.start();
      expect(flow.entry!.send('missing')).toBe(false);
      expect(flow.entry!.send(input)).toBe(true);
      expect(flow.entry!.send('east')).toBe(false);
      flow.step();
      expect(flow.status).toBe('completed');
    }

    expect(calls).toEqual(['ring', 'low', 'ring']);
  });

  test('an event from inside a handler cannot re-enter this tick', () => {
    const { make, registry, calls } = fixture();

    registry.cues.ring = () => {
      flow.entry!.send('back');
    };

    const flow = make(plan([cue, move]));
    flow.start();
    flow.step();
    expect(flow.entry!.name).toBe('play');
    flow.step();
    expect(flow.entry!.name).toBe('menu');
    expect(calls).toEqual(['move 4', 'stop']);
  });

  test('real TweenRun stops at its current pose on state exit', () => {
    const { registry, make } = fixture();
    const tweens = new TweenSystem();
    const pose = { x: 0 };
    registry.actions.move.start = x => tweens.create(pose).to({ x }, 1).start();
    const flow = make(plan([move]));
    flow.start();
    flow.step();
    tweens.preFrame(Time.seconds(0.5));
    expect(pose.x).toBeCloseTo(2);
    flow.entry!.send('back');
    flow.step();
    tweens.preFrame(Time.seconds(1));
    expect(pose.x).toBeCloseTo(2);
    tweens.destroy();
  });

  test('validates every edge and unused sequence before effects', () => {
    const { make, calls } = fixture();
    const data = plan([move]);

    for (const bad of [
      { ...data, initial: 'constructor' },
      { ...data, version: 2 },
      ...[
        { invoke: 'absent', done: 'end' },
        { invoke: 'demo', done: 'lost' },
        { on: { go: 'gone' } },
        { choice: { yes: 'gone' } },
        { final: true, on: { next: 'end' } },
      ].map(broken => ({ ...data, states: { ...data.states, broken } })),
      ...[
        { ...move, args: '4' },
        { ...move, name: 'toString' },
        { ...cue, name: 'missing' },
        { op: 'jump' },
        { ...beat, ticks: -1 },
        { ...beat, ticks: 1.2 },
        { op: 'parallel', join: 'any', lanes: [[]] },
        { op: 'branch', when: 'left', yes: [], no: [{ op: 'eval' }] },
      ].map(node => ({ ...data, sequences: { ...data.sequences, unused: [node] } })),
    ]) {
      expect(() => make(bad)).toThrow();
    }

    expect(calls).toEqual([]);
  });
});

describe('Entry ownership and scheduling', () => {
  test('preempts even an already settled operation before its cue is delivered', () => {
    const { make, jobs, calls } = fixture();
    const flow = make(plan([move, cue]));
    flow.start();
    flow.step();
    jobs[0]!.outcome = { status: 'completed', value: undefined };
    expect(flow.entry!.send('back')).toBe(true);
    flow.step();
    expect(flow.entry!.name).toBe('menu');
    expect(calls).not.toContain('ring');
  });

  test('an old entry cannot enqueue a transition from its cancellation callback', () => {
    const { make, jobs } = fixture();
    const flow = make(plan([move]));
    flow.start();
    flow.step();
    const old = flow.entry!;
    let accepted = true;

    jobs[0]!.cancel = () => {
      accepted = old.send('back');
    };

    flow.cancel();
    flow.start();
    expect(accepted).toBe(false);
    expect(old.send('back')).toBe(false);
    expect(() => flow.start()).toThrow('Already running');
    flow.step();
    expect(jobs).toHaveLength(2);
  });

  test('recursive stepping fails the invocation and idle ticks cannot repeat a cue', () => {
    const { make, registry } = fixture();

    registry.cues.ring = () => {
      flow.step();
    };

    const flow = make(plan([cue]));
    flow.start();
    flow.step();
    flow.step();
    expect(flow.status).toBe('failed');
    expect(String(flow.error)).toContain('re-enter');
  });

  test('a zero-duration cycle still crosses one fixed boundary for each invocation', () => {
    const { make, calls } = fixture();
    const data = plan([cue]);
    const flow = make({ ...data, states: { play: { invoke: 'demo', done: 'play' } } });
    flow.start();
    expect(() => flow.fixedUpdate(Time.seconds(1 / 30))).toThrow();

    for (let i = 0; i < 30; i++) {
      flow.fixedUpdate(Time.seconds(1 / 60));
    }

    expect(calls).toHaveLength(30);
  });

  test('a long deadline and a split deadline still meet on the exact integer tick', () => {
    const { make, calls } = fixture();
    const half = { op: 'wait', ticks: 45000 } as const;
    const flow = make(
      plan([
        {
          op: 'parallel',
          join: 'all',
          lanes: [
            [{ op: 'wait', ticks: 90000 }, cue],
            [half, half, { op: 'cue', name: 'low' }],
          ],
        },
        cue,
      ]),
    );
    flow.start();

    for (let i = 0; i < 90000; i++) {
      flow.step();
    }

    expect(calls).toEqual([]);
    flow.step();
    expect(calls).toEqual(['ring', 'low', 'ring']);
    expect(flow.status).toBe('completed');
  });

  test('a timer and a completion tied at the same tick have a stable winner across entries', () => {
    const { make, calls, jobs } = fixture();
    const flow = make({
      ...plan([
        {
          op: 'parallel',
          join: 'race',
          lanes: [
            [beat, cue],
            [move, { op: 'cue', name: 'low' }],
          ],
        },
      ]),
      states: { play: { invoke: 'demo', done: 'play' } },
    });
    flow.start();

    for (let i = 0; i < 60; i++) {
      flow.step();
      flow.step();
      jobs[i]!.outcome = { status: 'completed', value: undefined };
      flow.step();
    }

    expect(calls.filter(item => item === 'ring')).toHaveLength(60);
    expect(calls).not.toContain('low');
    flow.cancel();
  });

  test('a handle from another Sequencer is polled on the next step even when it already ended', () => {
    const { make, calls, registry } = fixture();
    const host = new Sequencer();

    registry.actions.move.start = () => {
      const handle = host.play(ctx => ctx.wait(0));
      host.update(Time.seconds(0));

      return handle;
    };

    const flow = make(plan([move, cue]));
    flow.start();
    flow.step();
    expect(calls).toEqual([]);
    flow.step();
    expect(calls).toEqual(['ring']);
  });

  test('an interrupted invocation cancels its foreign generator', () => {
    const { make, calls, registry } = fixture();
    const host = new Sequencer();
    registry.actions.move.start = () =>
      host.play(function* (context) {
        try {
          yield* context.wait(1);
        } finally {
          calls.push('closed');
        }
      });
    const flow = make(plan([move, cue]));
    flow.start();
    flow.step();
    host.update(Time.seconds(0.1));
    flow.entry!.send('back');
    flow.step();
    host.update(Time.seconds(1));
    expect(calls).toEqual(['closed']);
  });

  test('a cancelled host operation is distinct from failure and completion', () => {
    const { make, jobs, calls } = fixture();
    const flow = make(plan([move, cue]));
    flow.start();
    flow.step();
    jobs[0]!.outcome = { status: 'cancelled' };
    flow.step();
    expect(flow.status).toBe('cancelled');
    expect(flow.error).toBeUndefined();
    expect(calls).toEqual(['move 4']);
  });

  test('rejects oversized trees, ambiguous choices and non-finite JSON numbers', () => {
    const { make, registry } = fixture();
    expect(() => make(plan(Array.from({ length: 961 }, () => cue)))).toThrow();
    expect(() => make(plan([{ op: 'parallel', join: 'all', lanes: Array.from({ length: 33 }, () => []) }]))).toThrow();
    expect(() => make({ ...plan([]), states: { play: { choice: { go: 'play' }, on: { go: 'play' } } } })).toThrow();
    expect(() => new Flow(JSON.stringify(plan([beat])).replace('"ticks":2', '"ticks":1e999'), registry)).toThrow();
  });
});
