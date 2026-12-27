import { type NetworkConnection, positive } from './connection';
import type { NetworkReplica } from './NetworkReplica';
import { counter, elapsed, type NetworkProtocol, type NetworkSnapshot, readFrame, writeFrame } from './protocol';

/** One connection generation. Rejoin with a fresh client and empty history. */
export class NetworkClient<Input, State> {
  private readonly _objects: NetworkReplica<unknown, unknown> | undefined;
  private readonly _schema: number | undefined;
  private readonly _timeoutMs: number;
  private _hello = false;
  private _id = 0;
  private _tickRate = 0;
  private _sequence = 0;
  private _idle = 0;
  private _stale = 0;
  private readonly _history: Array<NetworkSnapshot<State>> = [];

  public constructor(
    private readonly _connection: NetworkConnection,
    private readonly _protocol: NetworkProtocol<Input, State>,
    options: number | { timeoutMs?: number; replication?: NetworkReplica<unknown, unknown> } = 10000,
  ) {
    positive(_protocol.version);
    this._timeoutMs = positive(typeof options === 'number' ? options : (options.timeoutMs ?? 10000));
    this._objects = typeof options === 'number' ? undefined : options.replication;
    this._schema = this._objects?._attach(_connection);
  }

  public get state(): 'joining' | 'active' | 'closed' {
    if (this._connection.state === 'closed') {
      return 'closed';
    }

    return this._id ? 'active' : 'joining';
  }

  public get id(): number {
    return this._id;
  }

  public get tickRate(): number {
    return this._tickRate;
  }

  public get stepped(): boolean {
    return this._protocol.inputMode === 'step';
  }

  public get sequence(): number {
    return this._sequence;
  }

  public get stale(): number {
    return this._stale;
  }

  public get latest(): NetworkSnapshot<State> | undefined {
    return this._history.at(-1);
  }

  public get reason(): string | undefined {
    return this._connection.reason;
  }

  /** Advance the silence timer and consume pending frames. No simulation or drawing. */
  public poll(ms: number): void {
    elapsed(ms);

    if (this.state === 'closed') {
      this._objects?._clear();

      return;
    }

    this._idle += ms;

    if (this._connection.state === 'open' && !this._hello) {
      const hello: unknown[] = ['hello', this._protocol.version];

      if (this._objects) {
        hello.push(this.stepped ? 'step' : 'held', this._schema);
      } else if (this.stepped) {
        hello.push('step');
      }

      this._hello = writeFrame(this._connection, hello);
    }

    try {
      while (this._connection.queued) {
        this._read();
      }
    } catch {
      this._connection.close('invalid server message');
    }

    if (this._idle >= this._timeoutMs) {
      this._connection.close('timeout');
    }

    if (this._connection.state === 'closed') {
      this._objects?._clear();
    }
  }

  /** Send a control or one fixed-step command. Acknowledgements refer to these sequence numbers. */
  public send(input: Input): boolean {
    if (this.state !== 'active') {
      return false;
    }

    if (this._sequence === Number.MAX_SAFE_INTEGER) {
      this._connection.close('sequence exhausted');
      this._objects?._clear();

      return false;
    }

    const sent = writeFrame(this._connection, ['input', this._sequence + 1, this._protocol.input.encode(input)]);

    if (sent) {
      this._sequence++;
    } else {
      this._objects?._clear();
    }

    return sent;
  }

  /** Sample in server ticks. Hold the nearest endpoint outside the retained range. */
  public sample(tick: number, interpolate: (from: State, to: State, ratio: number) => State): State | undefined {
    elapsed(tick);
    let previous: NetworkSnapshot<State> | undefined;

    for (const next of this._history) {
      if (tick <= next.tick) {
        if (!previous || tick === next.tick) {
          return next.value;
        }

        return interpolate(previous.value, next.value, (tick - previous.tick) / (next.tick - previous.tick));
      }

      previous = next;
    }

    return previous?.value;
  }

  public close(): void {
    this._connection.close();
    this._history.length = 0;
    this._objects?._clear();
  }

  private _validateAck(tick: number, sequence: number): void {
    const delta = sequence - (this.latest?.acknowledged ?? 0);

    if (delta < 0 || (this.stepped && delta > tick - (this.latest?.tick ?? 0))) {
      throw new Error('Invalid acknowledgement');
    }
  }

  private _read(): void {
    const frame = readFrame(this._connection);
    const [kind, a, b, c] = frame;

    if (frame.length !== (!this._id && this._objects ? 6 : 4)) {
      throw new Error('Invalid frame length');
    }

    if (!this._id) {
      this._welcome(frame);
    } else if (this._objects && (kind === 'objects' || kind === 'result')) {
      this._objects._read(frame);
    } else {
      if (kind !== 'state' || !counter(a) || !counter(b) || b > this._sequence) {
        throw new Error('Invalid snapshot');
      }

      if (this.latest && a <= this.latest.tick) {
        this._stale++;

        return;
      }

      this._validateAck(a, b);
      this._history.push({ tick: a, acknowledged: b, value: this._protocol.snapshot.decode(c) });

      if (this._history.length > 32) {
        this._history.shift();
      }
    }

    this._idle = 0;
  }

  private _welcome(frame: unknown[]): void {
    const [kind, a, b, c] = frame;

    if (kind !== 'welcome' || a !== this._protocol.version || !counter(b) || !b || !counter(c) || !c) {
      throw new Error('Invalid welcome');
    }

    if (this._objects) {
      if (frame[4] !== this._schema) {
        throw new Error('Schema mismatch');
      }

      this._objects._welcome(frame[5], b);
    }

    this._id = b;
    this._tickRate = c;
  }
}
