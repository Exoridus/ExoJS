import { type Seconds, type SequenceHandle, Sequencer, Time } from '@codexo/exojs';

import { compile, type Registry, type Scope, type State } from './definition.ts';

export type { FlowDefinition, Registry, SequenceDefinition } from './definition.ts';

export interface Entry {
  readonly name: string;
  /** Capture this function when binding a button or starting external work. */
  readonly send: (event: string) => boolean;
}

type Status = 'idle' | 'running' | 'failed' | 'cancelled' | 'completed';

/** One scene-owned fixed-step system. An entry owns at most one Sequencer root. */
export class Flow<A> {
  private readonly scope: Scope = { channels: new Set(), choice: undefined };
  private readonly graph: ReturnType<typeof compile<A>>;
  private readonly delta: Seconds;
  private clock = new Sequencer();
  private task: SequenceHandle | undefined;
  private current: Entry | undefined;
  private pending: string | undefined;
  private result: Status = 'idle';
  private lastError: unknown;
  private busy = false;

  public constructor(json: string, registry: Registry<A>, hz = 60) {
    if (!Number.isSafeInteger(hz) || hz <= 0 || hz > 1000) {
      throw new RangeError('Invalid flow rate');
    }

    this.delta = Time.seconds(1 / hz);
    this.graph = compile(json, registry, this.scope);
  }

  public get status(): Status {
    return this.result;
  }

  public get entry(): Entry | undefined {
    return this.current;
  }

  public get error(): unknown {
    return this.lastError;
  }

  public get choice(): string | undefined {
    return this.scope.choice;
  }

  public start(): void {
    this.checkIdle();

    if (this.current) {
      throw new Error('Already running');
    }

    this.lastError = undefined;
    this.scope.choice = undefined;
    this.result = 'running';
    this.enter(this.graph.initial);
  }

  public fixedUpdate(step: Seconds): void {
    if (!Number.isFinite(step) || Math.abs(step - this.delta) > 1e-9) {
      throw new RangeError('Match the flow rate to Application.fixedTimeStep');
    }

    this.step();
  }

  public step(): void {
    this.checkIdle();

    if (!this.current) {
      return;
    }

    this.busy = true;

    try {
      const input = this.pending;

      if (input !== undefined) {
        const state = this.state(this.current);
        const choice = state.choices.get(input);

        if (choice !== undefined) {
          this.scope.choice = input;
        }

        this.enter(choice ?? state.events.get(input)!);
      }

      if (!this.task) {
        return;
      }

      // A private virtual second represents exactly one fixed tick. Fractional
      // additions can reorder a timer and a completion due on the same tick.
      this.clock.update(Time.seconds(1));
      const outcome = this.task.outcome;

      if (!outcome) {
        return;
      }

      const state = this.state(this.current);

      if (outcome.status === 'completed') {
        this.enter(state.done!);
      } else if (outcome.status === 'failed') {
        this.lastError = outcome.error;

        if (state.error !== undefined) {
          this.enter(state.error);
        } else {
          this.finish('failed');
        }
      } else {
        this.finish('cancelled');
      }
    } finally {
      this.busy = false;
    }
  }

  public onDetach(): void {
    this.cancel();
  }

  public cancel(): void {
    this.checkIdle();

    if (!this.current) {
      return;
    }

    this.busy = true;

    try {
      this.finish('cancelled');
    } finally {
      this.busy = false;
    }
  }

  private checkIdle(): void {
    if (this.busy) {
      throw new Error('Cannot re-enter flow execution. Send an event instead.');
    }
  }

  private state(entry: Entry): State {
    return this.graph.states.get(entry.name)!;
  }

  private leave(): void {
    // Invalidate event capabilities before any synchronous user cleanup.
    this.current = undefined;
    this.pending = undefined;
    this.task?.cancel();
    this.task = undefined;
  }

  private finish(status: Status): void {
    this.leave();
    this.result = status;
    this.clock = new Sequencer();
  }

  private enter(name: string): void {
    const state = this.graph.states.get(name)!;

    if (state.final) {
      this.finish('completed');

      return;
    }

    this.leave();
    const entry: Entry = {
      name,
      send: event => {
        if (this.current !== entry || this.pending !== undefined || (!state.events.has(event) && !state.choices.has(event))) {
          return false;
        }

        this.pending = event;

        return true;
      },
    };
    this.current = Object.freeze(entry);

    if (state.sequence) {
      this.task = this.clock.play(state.sequence);
      void this.task.done;
    }
  }
}
