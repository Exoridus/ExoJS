import { type NetworkConnection, positive } from './connection';
import { counter, writeFrame } from './protocol';
import { type NetworkActionResult, type NetworkObject, type NetworkSchema, ObjectCodec, validId } from './replication';

type Receipt = (result: NetworkActionResult) => void;

interface Observer<State> {
  apply(id: number, object: NetworkObject<State> | undefined): void;
}

/** One read-only object mirror for one NetworkClient. Discard on reconnect. */
export class NetworkReplica<State, Action> {
  private readonly _codec: ObjectCodec<State, Action>;
  private readonly _objects = new Map<number, NetworkObject<State>>();
  private readonly _pending = new Map<number, Receipt | undefined>();
  private readonly _observers = new Set<Observer<State>>();
  private _connection?: NetworkConnection;
  private _epoch = '';
  private _serial = 0;
  private _sequence = 0;
  private _ack = 0;
  private _highest = 0;
  private _closed = false;

  public constructor(
    schema: NetworkSchema<State, Action>,
    private readonly _maxPending = 16,
  ) {
    this._codec = new ObjectCodec(schema);
    positive(_maxPending);
  }

  /** Treat the returned snapshot and its nested values as immutable. */
  public get(id: number): NetworkObject<State> | undefined {
    return this._objects.get(id);
  }

  /** Replay live objects, then notify on changes. Undefined removes a binding. Call the returned function on detach. */
  public observe(apply: (id: number, object: NetworkObject<State> | undefined) => void): () => void {
    if (this._closed || this._observers.size >= this._codec.capacity) {
      throw new Error('Closed replica or observer limit');
    }

    for (const [id, object] of this._objects) {
      apply(id, object);
    }

    const observer = { apply };
    this._observers.add(observer);

    return () => this._observers.delete(observer);
  }

  /** Queue intent against the observed revision. False means no receipt will follow. Results may precede the next object batch. */
  public request(id: number, intent: Action, receipt?: Receipt): boolean {
    const object = this.get(id);

    if (!object || this._closed || this._connection?.state !== 'open' || this._pending.size >= this._maxPending) {
      return false;
    }

    const sequence = positive(this._sequence + 1);
    const payload = this._codec.encode(this._codec.schema.action, intent);

    if (!writeFrame(this._connection, ['action', this._epoch, sequence, id, object.revision, payload])) {
      this._clear();

      return false;
    }

    this._sequence = sequence;
    this._pending.set(sequence, receipt);

    return true;
  }

  /** @internal */
  public _attach(connection: NetworkConnection): number {
    if (this._connection || this._closed) {
      throw new Error('Replica already attached');
    }

    this._connection = connection;

    return this._codec.version;
  }

  /** @internal */
  public _welcome(epoch: unknown, id: number): void {
    const server = typeof epoch === 'string' ? Number(epoch.split('/')[0]) : 0;

    if (!validId(server) || epoch !== `${server}/${id}`) {
      throw new Error('Invalid epoch');
    }

    this._epoch = `${server}/${id}`;
  }

  /** @internal */
  public _read(frame: unknown[]): void {
    const [kind, epoch, sequence, data] = frame;

    if (epoch !== this._epoch || !validId(sequence)) {
      throw new Error('Invalid replication frame');
    }

    if (kind === 'result') {
      if (sequence <= this._ack) {
        return;
      }

      if (
        sequence !== this._ack + 1 ||
        sequence > this._sequence ||
        (data !== 'accepted' && data !== 'limited' && data !== 'stale' && data !== 'denied')
      ) {
        throw new Error('Invalid action result');
      }

      const receipt = this._pending.get(sequence);
      this._pending.delete(sequence);
      this._ack = sequence;
      receipt?.(data);

      return;
    }

    if (sequence <= this._serial) {
      return;
    }

    if (sequence !== this._serial + 1 || !Array.isArray(data) || data.length === 0 || data.length > this._codec.capacity * 2) {
      throw new Error('Missing or oversized object batch');
    }

    this._serial = sequence;

    for (const row of data) {
      if (this._closed) {
        break;
      }

      this._apply(row);
    }
  }

  /** @internal */
  public _clear(): void {
    if (this._closed) {
      return;
    }

    this._closed = true;
    const ids = [...this._objects.keys()];
    this._objects.clear();

    // One bad detach hook must not strand unrelated objects or pending receipts.
    let failure: unknown;

    for (const id of ids) {
      try {
        this._notify(id, undefined);
      } catch (error) {
        failure ??= error;
      }
    }

    this._observers.clear();

    for (const receipt of this._pending.values()) {
      try {
        receipt?.('closed');
      } catch (error) {
        failure ??= error;
      }
    }

    this._pending.clear();

    if (failure !== undefined) {
      throw failure instanceof Error ? failure : new Error('Replica cleanup failed', { cause: failure });
    }
  }

  private _apply(row: unknown): void {
    if (!Array.isArray(row)) {
      throw new Error('Invalid object');
    }

    const [id, revision, owner, payload] = row as unknown[];

    if (!validId(id)) {
      throw new Error('Invalid identity');
    }

    if (row.length === 1) {
      if (this._objects.delete(id)) {
        this._notify(id, undefined);
      }

      return;
    }

    if (row.length !== 4 || !validId(revision) || !counter(owner) || typeof payload !== 'string') {
      throw new Error('Invalid object state');
    }

    const prior = this.get(id);

    if (prior ? revision <= prior.revision : id <= this._highest) {
      return;
    }

    if (prior ? prior.owner !== owner : this._objects.size >= this._codec.capacity) {
      throw new Error('Owner or capacity mismatch');
    }

    const state = this._codec.schema.state.decode(JSON.parse(this._codec.check(payload)));
    const object = Object.freeze({ id, revision, owner, state });
    this._highest = Math.max(this._highest, id);
    this._objects.set(id, object);
    this._notify(id, object);
  }

  private _notify(id: number, object: NetworkObject<State> | undefined): void {
    let failure: Error | undefined;

    for (const observer of this._observers) {
      try {
        observer.apply(id, object);
      } catch (error) {
        failure ??= error instanceof Error ? error : new Error('Replica observer failed', { cause: error });
      }
    }

    if (failure) {
      throw failure;
    }
  }
}
