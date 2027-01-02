/** A single actor's live operation. Terminal steps release their resources. */
export interface NavigationExecution {
  step(seconds: number): 'running' | 'complete' | 'failed';
  cancel(): void;
}

/** Reports a failed traversal. Distinguish an incorrect exit from a timeout or stalled motion when planning a retry. */
export type NavigationFailure = 'failed' | 'timeout' | 'wrong-exit' | 'stalled';

/** Immutable handler set. Factories run only at entry and must return independent operations. */
export class NavigationActions<T> {
  private readonly handlers: Map<string, (edge: T) => NavigationExecution>;

  public constructor(
    handlers: Readonly<Record<string, (edge: T) => NavigationExecution>>,
    public readonly timeoutSeconds = 30,
  ) {
    if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) {
      throw new RangeError('Invalid traversal timeout');
    }

    this.handlers = new Map(Object.entries(handlers));
  }

  public has(kind: string): boolean {
    return typeof this.handlers.get(kind) === 'function';
  }

  public start(kind: string, edge: T): NavigationExecution {
    const handler = this.handlers.get(kind);

    if (!handler) {
      throw new Error('Missing traversal handler');
    }

    return handler(edge);
  }
}

/** @internal */
export class ActiveTraversal {
  private operation: NavigationExecution | null = null;
  private remaining = 0;
  private generation = 0;

  public get active(): boolean {
    return this.operation !== null;
  }

  public start<T>(actions: Pick<NavigationActions<T>, 'start' | 'timeoutSeconds'>, kind: string, edge: T): boolean {
    const generation = this.generation;
    this.remaining = actions.timeoutSeconds;
    const operation = actions.start(kind, edge);

    if (generation !== this.generation) {
      operation.cancel();

      return false;
    }

    this.operation = operation;

    return true;
  }

  public step(seconds: number): 'running' | 'complete' | 'failed' | 'timeout' {
    const operation = this.operation!;
    this.remaining -= seconds;
    let outcome: ReturnType<NavigationExecution['step']>;

    try {
      outcome = operation.step(seconds);
    } catch (error) {
      this.cancel();

      throw error;
    }

    if (this.operation !== operation) {
      return 'running';
    }

    if (outcome !== 'running') {
      this.operation = null;
    } else if (this.remaining <= 0) {
      this.cancel();

      return 'timeout';
    }

    return outcome;
  }

  public cancel(): void {
    this.generation++;
    const operation = this.operation;
    this.operation = null;
    operation?.cancel();
  }
}
