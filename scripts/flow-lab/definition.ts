import {
  type Cancelable,
  type Completion,
  type Sequence,
  type SequenceContext,
  type SequenceGenerator,
  SequenceHandle,
} from '@codexo/exojs';

type Action<A> = { [K in keyof A]: { op: 'action'; name: K; args: A[K] } }[keyof A];

export type SequenceDefinition<A> = ReadonlyArray<
  | Action<A>
  | { op: 'wait'; ticks: number }
  | { op: 'cue'; name: string }
  | { op: 'parallel'; join: 'all' | 'race'; lanes: ReadonlyArray<SequenceDefinition<A>> }
  | { op: 'branch'; when: string; yes: SequenceDefinition<A>; no: SequenceDefinition<A> }
>;

type Edges = Record<string, string>;
type StateDefinition =
  | { invoke: string; done: string; error?: string; on?: Edges }
  | { choice: Edges; on?: Edges }
  | { on: Edges }
  | { final: true };

export interface FlowDefinition<A> {
  version: 1;
  initial: string;
  states: Record<string, StateDefinition>;
  sequences: Record<string, SequenceDefinition<A>>;
}

/** Each execution owns its returned operation. Never return a shared or borrowed handle. */
export interface Registry<A> {
  actions: {
    [K in keyof A]: {
      channel?: string;
      accepts: (value: unknown) => value is A[K];
      start: (args: A[K]) => Completion<unknown> & Cancelable;
    };
  };
  cues: Record<string, () => undefined>;
  conditions: Record<string, (lastChoice: string | undefined) => boolean>;
}

export interface State {
  events: Map<string, string>;
  choices: Map<string, string>;
  sequence?: Sequence;
  done?: string;
  error?: string;
  final?: boolean;
}

export interface Scope {
  choice: string | undefined;
  channels: Set<string>;
}

const requireValid: (value: unknown, at: string) => asserts value = (value, at) => {
  if (!value) {
    throw new TypeError(`Invalid flow at ${at}`);
  }
};

const record = (value: unknown, at: string): Record<string, unknown> => {
  requireValid(value !== null && typeof value === 'object' && !Array.isArray(value), at);

  return value as Record<string, unknown>;
};

const fields = (data: Record<string, unknown>, allowed: string[], at: string): void => {
  for (const key of Object.keys(data)) {
    requireValid(allowed.includes(key), `${at}.${key}`);
  }
};

const name = (value: unknown, at: string): string => {
  requireValid(typeof value === 'string' && value.trim().length > 0, at);

  return value;
};

const lookup = <T extends object>(items: T, key: unknown, at: string): T[keyof T] => {
  const id = name(key, at);
  requireValid(Object.hasOwn(items, id), `${at}.${id}`);

  return items[id as keyof T];
};

/** Compile the finite tree once. No scheduler, expression evaluator or unchecked lookup on the tick path. */
export const compile = <A>(json: string, registry: Registry<A>, scope: Scope) => {
  requireValid(json.length <= 262144, 'document size');
  const data = record(
    JSON.parse(json, (_, value: unknown) => {
      requireValid(typeof value !== 'number' || Number.isFinite(value), 'number');

      return Object.freeze(value);
    }),
    'root',
  );
  fields(data, ['version', 'initial', 'states', 'sequences'], 'root');
  requireValid(data.version === 1, 'version');
  const definitions = record(data.states, 'states');

  const target = (id: unknown, at: string): string => {
    lookup(definitions, id, at);

    return name(id, at);
  };

  const initial = target(data.initial, 'initial');
  let count = 0;

  const node = (raw: unknown, at: string, depth: number): ((context: SequenceContext) => SequenceGenerator | undefined) => {
    requireValid(++count <= 960, at);
    const step = record(raw, at);

    switch (step.op) {
      case 'wait': {
        fields(step, ['op', 'ticks'], at);
        const ticks = step.ticks;
        requireValid(typeof ticks === 'number' && Number.isSafeInteger(ticks) && ticks >= 0 && ticks <= 0x7fffffff, `${at}.ticks`);

        return context => context.wait(ticks);
      }
      case 'cue': {
        fields(step, ['op', 'name'], at);
        const fire = lookup(registry.cues, step.name, at);

        return () => {
          const result: unknown = fire();
          requireValid(result === undefined, `${at}.cue result`);
        };
      }
      case 'action': {
        fields(step, ['op', 'name', 'args'], at);
        const { channel, accepts, start } = lookup(registry.actions, step.name, at);
        const args = step.args;
        requireValid(Object.hasOwn(step, 'args') && accepts(args) === true, `${at}.args`);

        return function* (context) {
          if (channel !== undefined) {
            if (scope.channels.has(channel)) {
              throw new Error(`Busy channel ${channel} at ${at}`);
            }

            scope.channels.add(channel);
          }

          try {
            const operation = start(args);

            // A foreign Sequencer handle would normally join by notification.
            // Observe it at the same tick boundary as a tween or animation.
            if (operation instanceof SequenceHandle) {
              void operation.done;
              yield* context.waitFor(
                {
                  get outcome() {
                    return operation.outcome;
                  },
                  cancel: () => operation.cancel(),
                },
                { cancelOnExit: true },
              );
            } else {
              yield* context.waitFor(operation, { cancelOnExit: true });
            }
          } finally {
            if (channel !== undefined) {
              scope.channels.delete(channel);
            }
          }
        };
      }
      case 'parallel': {
        fields(step, ['op', 'join', 'lanes'], at);
        const join = step.join;
        requireValid(join === 'all' || join === 'race', `${at}.join`);
        requireValid(Array.isArray(step.lanes) && step.lanes.length > 0 && step.lanes.length <= 32, `${at}.lanes`);
        const lanes = step.lanes.map((lane: unknown, i) => sequence(lane, `${at}.lanes.${i}`, depth + 1));

        return function* (context) {
          if (join === 'all') {
            yield* context.all(lanes);
          } else {
            yield* context.race(lanes);
          }
        };
      }
      case 'branch': {
        fields(step, ['op', 'when', 'yes', 'no'], at);
        const test = lookup(registry.conditions, step.when, at);
        const yes = sequence(step.yes, `${at}.yes`, depth + 1);
        const no = sequence(step.no, `${at}.no`, depth + 1);

        return function* (context) {
          const result = test(scope.choice);
          requireValid(typeof result === 'boolean', `${at}.condition`);
          yield* (result ? yes : no)(context);
        };
      }
      default:
        throw new TypeError(`Unknown operation at ${at}`);
    }
  };

  const sequence = (raw: unknown, at: string, depth: number): Sequence => {
    requireValid(Array.isArray(raw) && depth <= 24, at);
    const steps = raw.map((item: unknown, i) => node(item, `${at}.${i}`, depth));

    return function* (context: SequenceContext): SequenceGenerator {
      for (const run of steps) {
        const operation = run(context);

        if (operation) {
          yield* operation;
        }
      }
    };
  };

  const sequences = new Map<string, Sequence>();

  for (const [id, value] of Object.entries(record(data.sequences, 'sequences'))) {
    sequences.set(name(id, 'sequence'), sequence(value, id, 0));
  }

  const edges = (raw: unknown, at: string) => {
    const map = new Map<string, string>();

    for (const [key, value] of Object.entries(record(raw, at))) {
      map.set(name(key, at), target(value, `${at}.${key}`));
    }

    requireValid(map.size > 0, at);

    return map;
  };

  const states = new Map<string, State>();

  for (const [id, value] of Object.entries(definitions)) {
    const state = record(value, id);
    const events = state.on === undefined ? new Map<string, string>() : edges(state.on, `${id}.on`);
    const choices = state.choice === undefined ? new Map<string, string>() : edges(state.choice, `${id}.choice`);
    const result: State = { events, choices };

    if (state.final === true) {
      fields(state, ['final'], id);
      result.final = true;
    } else if (state.invoke !== undefined) {
      fields(state, ['invoke', 'done', 'on', 'error'], id);
      const run = sequences.get(name(state.invoke, `${id}.invoke`));
      requireValid(run, `${id}.invoke`);
      result.sequence = run;
      result.done = target(state.done, `${id}.done`);

      if (state.error !== undefined) {
        result.error = target(state.error, `${id}.error`);
      }
    } else {
      fields(state, ['on', 'choice'], id);
      requireValid(events.size + choices.size > 0, id);

      for (const key of choices.keys()) {
        requireValid(!events.has(key), `${id}.${key}`);
      }
    }

    states.set(name(id, 'state'), result);
  }

  return { initial, states };
};
