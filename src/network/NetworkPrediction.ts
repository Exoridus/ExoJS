import { FixedTimestep } from '#core/FixedTimestep';

import { positive } from './connection';
import type { NetworkClient } from './NetworkClient';
import type { NetworkSnapshot } from './protocol';

/** Selects local state from a server snapshot and replays inputs with a pure step function. Sampling pauses at the pending command limit, which defaults to 64. */
export interface NetworkPredictionOptions<Input, World, Local> {
  /** Select immutable local simulation state from a complete authoritative world. */
  select(world: World, id: number): Local;
  /** Pure fixed-step reducer shared with the game. Never mutate the arguments. */
  step(state: Local, input: Input, sequence: number): Local;
  /** Non-negative finite correction in application units. */
  distance(before: Local, after: Local): number;
  /** Maximum unacknowledged commands (default 64). Pause sampling when full. */
  capacity?: number;
  /** Optional presentation-only offset decay. Default is an immediate snap. */
  present?(current: Local, before: Local, after: Local, elapsedMs: number): Local;
}

interface Command<Input> {
  readonly sequence: number;
  readonly input: Input;
  readonly sent: number;
}

/** Exclusive pump and sender for one step-mode NetworkClient. Use a fresh pair after reconnect. */
export class NetworkPrediction<Input, World, Local> {
  private readonly _pending: Array<Command<Input>> = [];
  private readonly _capacity: number;
  private _clock?: FixedTimestep;
  private _time = 0;
  private _tick = -1;
  private _local: Local | undefined;
  private _change: { before: Local; after: Local; time: number } | undefined;
  private _correction = 0;
  private _replayed = 0;
  private _stalls = 0;
  private _rtt: number | undefined;

  public constructor(
    private readonly _client: NetworkClient<Input, World>,
    private readonly _options: NetworkPredictionOptions<Input, World, Local>,
  ) {
    if (!_client.stepped || _client.sequence !== 0) {
      throw new Error('Prediction requires an unused step-mode sender');
    }

    this._capacity = positive(_options.capacity ?? 64);
  }

  /** Reconciled simulation state. Undefined before the first snapshot and after shutdown. */
  public get current(): Local | undefined {
    return this._local;
  }

  /** Draw this value. Never use presentation output for simulation or network input. */
  public get visible(): Local | undefined {
    const change = this._change;

    return change && this._local !== undefined && this._options.present
      ? this._options.present(this._local, change.before, change.after, this._time - change.time)
      : this._local;
  }

  public get pending(): number {
    return this._pending.length;
  }

  /** Fixed steps skipped due to a full history. */
  public get stalls(): number {
    return this._stalls;
  }

  /** Magnitude of the latest reconciliation after replay, before presentation. */
  public get correction(): number {
    return this._correction;
  }

  /** Commands replayed for the latest snapshot. */
  public get replayed(): number {
    return this._replayed;
  }

  /** Latest cumulative ack round trip, including queueing, server steps and polling. */
  public get rttMs(): number | undefined {
    return this._rtt;
  }

  /** Poll once per frame. Return undefined from sample to skip a turn without issuing a sequence. */
  public advance(ms: number, sample?: (state: Local) => Input | undefined): void {
    try {
      this._advance(ms, sample);
    } catch (error) {
      // A replica teardown hook may throw after the transport has already closed.
      if (this._client.state === 'closed') {
        this.close();
      }

      throw error;
    }
  }

  private _advance(ms: number, sample?: (state: Local) => Input | undefined): void {
    this._client.poll(ms);
    this._time += ms;
    const snapshot = this._client.latest;

    if (this._client.state === 'closed') {
      this.close();

      return;
    }

    if (!snapshot) {
      return;
    }

    if (snapshot.tick !== this._tick) {
      this._reconcile(snapshot);
    }

    this._clock ??= new FixedTimestep(1000 / this._client.tickRate, 5);
    const turns = this._clock.advance(ms);

    if (!sample) {
      return;
    }

    for (let i = 0; i < turns && this._local !== undefined; i++) {
      if (this.pending >= this._capacity) {
        this._stalls += turns - i;

        break;
      }

      const input = sample(this._local);

      if (input === undefined) {
        continue;
      }

      if (!this._client.send(input)) {
        this.close();

        return;
      }

      const sequence = this._client.sequence;
      this._pending.push({ sequence, input, sent: this._time });
      this._local = this._options.step(this._local, input, sequence);
    }
  }

  public close(): void {
    this._pending.length = 0;
    this._change = undefined;
    this._local = undefined;
    this._client.close();
  }

  private _reconcile(snapshot: NetworkSnapshot<World>): void {
    let consumed = 0;

    for (const command of this._pending) {
      if (command.sequence > snapshot.acknowledged) {
        break;
      }

      this._rtt = this._time - command.sent;
      consumed++;
    }

    if (consumed) {
      this._pending.splice(0, consumed);
    }

    let state = this._options.select(snapshot.value, this._client.id);

    for (const command of this._pending) {
      state = this._options.step(state, command.input, command.sequence);
    }

    const before = this._local;
    this._correction = before === undefined ? 0 : this._options.distance(before, state);

    if (before !== undefined && this._correction > 0) {
      this._change = { before, after: state, time: this._time };
    }

    this._tick = snapshot.tick;
    this._local = state;
    this._replayed = this.pending;
  }
}
