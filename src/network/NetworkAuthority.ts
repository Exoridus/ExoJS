import { type NetworkConnection, positive } from './connection';
import { writeFrame } from './protocol';
import { type NetworkActionResult, type NetworkObject, type NetworkSchema, ObjectCodec, validId } from './replication';

interface RecordState {
  owner: number;
  revision: number;
  payload: string;
}

interface Subscriber {
  epoch: string;
  initial: boolean;
  serial: number;
  sequence: number;
  result: NetworkActionResult;
  tick: number;
  count: number;
  owned: Set<number>;
}

interface Policy<State, Action> {
  /** Pure authorization and reduction. Return undefined to deny. */
  decide(player: number, object: NetworkObject<State>, intent: Action, tick: number): State | undefined;
  /** Fresh positive integer per server lifetime, including restarts. */
  epoch: number;
  /** Per player per simulation tick (default 4). Excessive floods disconnect. */
  actionsPerTick?: number;
}

type Row = [number, number, number, string] | [number];

/** Ordered, object-granular replication. Attach to one NetworkServer. */
export class NetworkAuthority<State, Action> {
  private readonly _codec: ObjectCodec<State, Action>;
  private readonly _objects = new Map<number, RecordState>();
  private readonly _peers = new Map<number, Subscriber>();
  private readonly _dirty = new Set<number>();
  private readonly _limit: number;
  private readonly _epoch: number;
  private _next = 1;
  private _attached = false;
  private _published = 0;
  private _joining = false;
  private _baseline: Row[][] | undefined;
  private _delta: Row[][] | undefined;

  /** @internal */
  public get _changed(): boolean {
    return this._joining || this._dirty.size > 0;
  }

  public constructor(
    schema: NetworkSchema<State, Action>,
    private readonly _policy: Policy<State, Action>,
  ) {
    this._codec = new ObjectCodec(schema);
    this._epoch = positive(_policy.epoch);
    this._limit = positive(_policy.actionsPerTick ?? 4);
  }

  /** Share the same schema with local clients. */
  public get schema(): NetworkSchema<State, Action> {
    return this._codec.schema;
  }

  /** Owned objects are removed automatically on disconnect. */
  public spawn(state: State, owner = 0): number {
    if (this._objects.size >= this._codec.capacity || (owner !== 0 && !this._peers.has(owner))) {
      throw new RangeError('Object capacity or unknown owner');
    }

    const id = positive(this._next);
    const payload = this._codec.encode(this._codec.schema.state, state);
    this._next++;
    this._objects.set(id, { owner, revision: 1, payload });
    this._peers.get(owner)?.owned.add(id);
    this._dirty.add(id);

    return id;
  }

  /** A detached snapshot. Mutating even nested values cannot change authority. */
  public get(id: number): NetworkObject<State> | undefined {
    const entry = this._objects.get(id);

    if (entry) {
      return { id, owner: entry.owner, revision: entry.revision, state: this._codec.schema.state.decode(JSON.parse(entry.payload)) };
    }

    return undefined;
  }

  /** Replace one object's state. Identical encoded values do not dirty it. */
  public set(id: number, state: State): void {
    const entry = this._objects.get(id);

    if (!entry) {
      throw new RangeError('Unknown object');
    }

    const payload = this._codec.encode(this._codec.schema.state, state);

    if (payload !== entry.payload) {
      entry.revision = positive(entry.revision + 1);
      entry.payload = payload;
      this._dirty.add(id);
    }
  }

  public despawn(id: number): boolean {
    const entry = this._objects.get(id);

    if (!entry) {
      return false;
    }

    this._peers.get(entry.owner)?.owned.delete(id);
    this._objects.delete(id);

    if (id <= this._published) {
      this._dirty.add(id);
    } else {
      this._dirty.delete(id);
    }

    return true;
  }

  /** @internal */
  public _attach(): number {
    if (this._attached) {
      throw new Error('Authority already attached');
    }

    this._attached = true;

    return this._codec.version;
  }

  /** @internal */
  public _join(id: number): string {
    const epoch = `${this._epoch}/${id}`;
    this._joining = true;
    this._peers.set(id, { epoch, initial: true, serial: 0, sequence: 0, result: 'denied', tick: -1, count: 0, owned: new Set() });

    return epoch;
  }

  /** @internal */
  public _leave(id: number): void {
    const peer = this._peers.get(id);
    this._peers.delete(id);

    if (peer) {
      for (const object of peer.owned) {
        this.despawn(object);
      }
    }
  }

  /** @internal */
  public _request(id: number, tick: number, frame: unknown[], connection: NetworkConnection): void {
    const peer = this._subscriber(id);
    const [, epoch, sequence, target, revision, payload] = frame;

    if (peer.tick !== tick) {
      peer.tick = tick;
      peer.count = 0;
    }

    if (
      peer.initial ||
      frame.length !== 6 ||
      epoch !== peer.epoch ||
      !validId(sequence) ||
      !validId(target) ||
      !validId(revision) ||
      typeof payload !== 'string' ||
      sequence > peer.sequence + 1 ||
      ++peer.count > this._limit * 2
    ) {
      throw new Error('Invalid request');
    }

    if (sequence < peer.sequence) {
      return;
    }

    if (sequence > peer.sequence) {
      let result: NetworkActionResult = 'limited';

      if (peer.count <= this._limit) {
        const intent = this._codec.schema.action.decode(JSON.parse(this._codec.check(payload)));
        const object = this.get(target);
        result = 'stale';

        if (object?.revision === revision) {
          const next = this._policy.decide(id, object, intent, tick);
          result = 'denied';

          if (next !== undefined) {
            this.set(target, next);
            result = 'accepted';
          }
        }
      }

      peer.sequence = sequence;
      peer.result = result;
    }

    writeFrame(connection, ['result', epoch, sequence, peer.result]);
  }

  /** @internal */
  public _flush(id: number, connection: NetworkConnection): void {
    const peer = this._subscriber(id);

    if (!peer.initial && this._dirty.size === 0) {
      return;
    }

    // Build the common rows once. Each subscriber has an independent epoch and stream position.
    const batches = peer.initial ? (this._baseline ??= this._batches(this._objects.keys())) : (this._delta ??= this._batches(this._dirty));
    peer.initial = false;

    for (const rows of batches) {
      if (!writeFrame(connection, ['objects', peer.epoch, positive(++peer.serial), rows])) {
        return;
      }
    }
  }

  private _batches(keys: Iterable<number>): Row[][] {
    const batches: Row[][] = [];
    let rows: Row[] = [];
    let bytes = 0;

    for (const key of keys) {
      const entry = this._objects.get(key);
      // At most three UTF-8 bytes per UTF-16 unit, including escaped JSON quotes.
      const size = 64 + (entry ? entry.payload.length * 3 : 0);

      if (rows.length > 0 && bytes + size > 16000) {
        batches.push(rows);
        rows = [];
        bytes = 0;
      }

      rows.push(entry ? [key, entry.revision, entry.owner, entry.payload] : [key]);
      bytes += size;
    }

    if (rows.length > 0) {
      batches.push(rows);
    }

    return batches;
  }

  /** @internal */
  public _commit(): void {
    this._baseline = this._delta = undefined;
    this._joining = false;
    this._dirty.clear();
    this._published = this._next - 1;
  }

  private _subscriber(id: number): Subscriber {
    const peer = this._peers.get(id);

    if (!peer) {
      throw new Error('Unknown subscriber');
    }

    return peer;
  }
}
