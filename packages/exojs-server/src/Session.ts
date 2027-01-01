import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';

import type { Member, Outcome, SessionOptions } from './types.ts';
import { counter, datagramBytes, frameBytes, type Lane, SessionConnection, type Wire } from './Wire.ts';

interface Receipt {
  sequence: number;
  request: string;
  result: Outcome;
  revision: number;
}

interface Seat extends Member {
  token: string;
  expires: number;
  last: number;
  receipts: Receipt[];
}

interface Peer {
  seat: Seat;
  wire: Wire;
  network: SessionConnection;
  sample: number;
  confirmMs: number;
  served: Map<string, number>;
}

export interface Checkpoint {
  format: number;
  epoch: string;
  name: string;
  schema: number;
  tickRate: number;
  tick: number;
  revision: number;
  state: string;
  seats: Seat[];
}

export const limit = (value: number, max = 1000000, min = 1): number => {
  if (!counter(value) || value < min || value > max) {
    throw new RangeError('Invalid quota');
  }

  return value;
};

const identity = ({ id, subject }: Member): Member => ({ id, subject });

/** A single writer. Export checkpoints only over a trusted, access-controlled channel. */
export class Session<State, Intent, Sample, View> {
  /** Stable across a fenced handover, unique for each fresh session. */
  public readonly epoch: string;
  public readonly tickRate: number;
  public readonly stats = { accepted: 0, denied: 0, retries: 0, skipped: 0, samples: 0, filtered: 0, forwarded: 0, errors: 0 };
  private readonly _capacity: number;
  private readonly _fanout: number;
  private readonly _past: number;
  private readonly _future: number;
  private readonly _resume: number;
  private readonly _seats = new Map<string, Seat>();
  private readonly _peers = new Map<Wire, Peer>();
  private readonly _samples = new Map<Peer, { sample: Sample; encoded: unknown }>();
  private _state: string;
  private _revision = 0;
  private _tick = 0;
  private _elapsed = 0;
  private _dirty = false;
  private _closed = false;

  public constructor(
    public readonly name: string,
    private readonly _options: SessionOptions<State, Intent, Sample, View>,
    saved?: Checkpoint,
  ) {
    if (!/^[\w-]{1,64}$/.test(name)) {
      throw new Error('Invalid session name');
    }

    this.epoch = saved?.epoch ?? randomUUID();
    limit(this.version);
    this.tickRate = limit(_options.tickRate ?? 30, 240);
    this._past = limit(_options.pastTicks ?? 6, this.tickRate * 10, 0);
    this._future = limit(_options.futureTicks ?? 1, this.tickRate, 0);
    this._capacity = limit(_options.capacity ?? 32, 4096);
    this._fanout = limit(_options.fanout ?? 8, 128);
    this._resume = limit(_options.resumeMs ?? 30000, 3600000, 0);
    this._state = this._encode(_options.initial);

    if (saved) {
      this._restore(saved);
    }
  }

  public get version(): number {
    return this._options.schema.version;
  }

  public get tick(): number {
    return this._tick;
  }

  public get revision(): number {
    return this._revision;
  }

  public get size(): number {
    return this._peers.size;
  }

  public get state(): State {
    return this._options.state.decode(JSON.parse(this._state));
  }

  private _encode(state: State): string {
    const encoded = JSON.stringify(this._options.state.encode(state));

    if (encoded.length > 1048576) {
      throw new Error('State capacity');
    }

    this._options.state.decode(JSON.parse(encoded));

    return encoded;
  }

  private _restore(saved: Checkpoint): void {
    if (
      saved.format !== 2 ||
      typeof saved.epoch !== 'string' ||
      saved.epoch.length !== 36 ||
      saved.state.length > 1048576 ||
      saved.schema !== this.version ||
      saved.name !== this.name ||
      saved.tickRate !== this.tickRate ||
      saved.seats.length > this._capacity ||
      !counter(saved.tick) ||
      !counter(saved.revision)
    ) {
      throw new Error('Incompatible checkpoint');
    }

    this._state = this._encode(this._options.state.decode(JSON.parse(saved.state)));
    this._tick = saved.tick;
    this._revision = saved.revision;

    const ids = new Set<string>();

    for (const seat of saved.seats) {
      this._checkSeat(seat, ids);
      ids.add(seat.id);

      if (seat.expires > Date.now()) {
        this._seats.set(seat.subject, structuredClone(seat));
      }
    }
  }

  private _checkSeat(seat: Seat, ids: ReadonlySet<string>): void {
    if (
      !counter(seat.expires) ||
      !counter(seat.last) ||
      typeof seat.subject !== 'string' ||
      !seat.subject ||
      seat.subject.length > 256 ||
      typeof seat.id !== 'string' ||
      seat.id.length !== 36 ||
      ids.has(seat.id) ||
      typeof seat.token !== 'string' ||
      seat.token.length !== 36 ||
      this._seats.has(seat.subject) ||
      seat.receipts.length !== Math.min(seat.last, 32) ||
      seat.receipts.some(
        (r, i) =>
          r.sequence !== seat.last - seat.receipts.length + i + 1 ||
          typeof r.request !== 'string' ||
          Buffer.byteLength(r.request) >= frameBytes ||
          !counter(r.revision) ||
          r.revision > this._revision ||
          !['accepted', 'denied', 'late', 'conflict'].includes(r.result),
      )
    ) {
      throw new Error('Invalid reservation');
    }
  }

  private _expire(): void {
    const now = Date.now();

    for (const [subject, seat] of this._seats) {
      if (seat.expires && seat.expires <= now) {
        this._seats.delete(subject);
      }
    }
  }

  public join(wire: Wire, subject: string, token: string): void {
    this._expire();
    const previous = this._seats.get(subject);

    if (
      this._closed ||
      !this._options.admit(subject) ||
      (previous ? !previous.expires || previous.token !== token : token !== '' || this._seats.size >= this._capacity)
    ) {
      wire.close('admission denied');

      return;
    }

    const seat: Seat = previous ?? { subject, id: randomUUID(), last: 0, receipts: [], expires: 0, token: randomUUID() };
    const peer = {
      wire,
      seat,
      network: new SessionConnection(wire, false),
      sample: 0,
      served: new Map<string, number>(),
      confirmMs: previous ? 0 : 5000,
    };
    this._peers.set(wire, peer);

    if (this._options.connected?.(identity(seat), peer.network, !!previous) === false) {
      wire.close('application admission denied');

      return;
    }

    if (wire.reason !== undefined) {
      return;
    }

    const view = this._view(seat);

    if (
      wire.send('ordered', [
        'welcome',
        2,
        this.version,
        wire.profile,
        seat.id,
        seat.token,
        !!previous,
        seat.last,
        this.tickRate,
        this._tick,
        this._revision,
        view,
        this.epoch,
      ]) &&
      this._peers.has(wire)
    ) {
      peer.network.activate();
      seat.expires = 0;
      this._seats.set(subject, seat);
    }
  }

  public leave(wire: Wire): void {
    const peer = this._peers.get(wire);

    if (!peer) {
      return;
    }

    this._peers.delete(wire);
    this._samples.delete(peer);

    for (const recipient of this._peers.values()) {
      recipient.served.delete(peer.seat.id);
    }

    if (peer.confirmMs !== 0) {
      this._seats.delete(peer.seat.subject);
    } else if (peer.seat.expires === 0) {
      peer.seat.expires = Date.now() + this._resume;
    }

    try {
      this._options.disconnected?.(identity(peer.seat));
    } catch {
      this.stats.errors++;
    }
  }

  public receive(wire: Wire, lane: Lane, frame: unknown[]): void {
    const peer = this._peers.get(wire);

    if (!peer || this._closed) {
      throw new Error('Unknown member');
    }

    if (peer.confirmMs !== 0) {
      // QUIC can deliver a datagram or independent read before confirmation.
      if (lane !== 'ordered') {
        return;
      }

      if (frame.length !== 2 || frame[0] !== 'confirm' || frame[1] !== peer.seat.token) {
        throw new Error('Unconfirmed session');
      }

      peer.confirmMs = 0;

      return;
    }

    this._dispatch(peer, lane, frame);
  }

  private _dispatch(peer: Peer, lane: Lane, frame: unknown[]): void {
    const wire = peer.wire;
    const [kind, value] = frame;

    if (lane === 'ordered' && kind === 'action' && frame.length === 5) {
      this._action(peer, frame);
    } else if (lane === 'ordered' && kind === 'network' && frame.length === 2 && this._options.connected) {
      peer.network.push(value);
    } else if (lane === 'ordered' && kind === 'ping' && frame.length === 1) {
      wire.send('ordered', ['clock', this._tick]);
    } else if (lane === 'latest' && kind === 'sample' && frame.length === 4) {
      this._sample(peer, frame);
    } else if (lane === 'independent' && kind === 'read' && frame.length === 1) {
      this._publish(peer, 'independent');
    } else {
      throw new Error('Unexpected message');
    }
  }

  private _valid(tick: number): boolean {
    return tick >= this._tick - this._past && tick <= this._tick + this._future;
  }

  private _sample(peer: Peer, [, sequence, tick, value]: unknown[]): void {
    if (!counter(sequence) || !counter(tick)) {
      throw new Error('Invalid sample');
    }

    if (sequence <= peer.sample || !this._valid(tick)) {
      this.stats.skipped++;

      return;
    }

    const sample = this._options.schema.sample.decode(value);
    peer.sample = sequence;

    if (this._options.allowSample?.(identity(peer.seat), sample, this._tick) === false) {
      return;
    }

    // The sender ID can make an otherwise legal datagram too large to forward.
    // Budget the largest tick in the next pump before a source can claim a slot.
    const encoded = this._options.schema.sample.encode(sample);

    if (Buffer.byteLength(JSON.stringify(['sample', peer.seat.id, this._tick + 5, encoded])) >= datagramBytes) {
      this.stats.skipped++;

      return;
    }

    this.stats.samples++;

    if (this._samples.has(peer)) {
      this.stats.skipped++;
    }

    this._samples.set(peer, { sample, encoded });
  }

  private _action({ seat, wire }: Peer, frame: unknown[]): void {
    const [, sequence, tick, revision, value] = frame;

    if (!counter(sequence) || !sequence || !counter(tick) || !counter(revision) || sequence > seat.last + 1) {
      throw new Error('Invalid sequence');
    }

    const request = JSON.stringify(frame);

    // Normalizing a compact number can expand it. Only commit restorable receipts.
    if (Buffer.byteLength(request) >= frameBytes) {
      throw new Error('Receipt capacity');
    }

    if (sequence <= seat.last) {
      const prior = seat.receipts.find(entry => entry.sequence === sequence);

      if (prior && prior.request !== request) {
        throw new Error('Conflicting retry');
      }

      this.stats.retries++;
      wire.send('ordered', ['result', sequence, prior?.result ?? 'expired', prior?.revision ?? this._revision, this._tick]);

      return;
    }

    const intent = this._options.schema.intent.decode(value);
    const result = this._decide(seat, intent, tick, revision);

    if (result === 'accepted') {
      this.stats.accepted++;
    } else {
      this.stats.denied++;
    }

    seat.last = sequence;
    seat.receipts.push({ sequence, request, result, revision: this._revision });

    if (seat.receipts.length > 32) {
      seat.receipts.shift();
    }

    wire.send('ordered', ['result', sequence, result, this._revision, this._tick]);
  }

  private _decide(seat: Seat, intent: Intent, tick: number, revision: number): Outcome {
    let result: Outcome = 'denied';

    if (!this._valid(tick)) {
      result = 'late';
    } else if (revision > this._revision || (revision !== this._revision && this._options.allowRebase !== true)) {
      result = 'conflict';
    } else {
      const replacement = this._options.decide(this.state, identity(seat), intent, this._tick);

      if (replacement !== undefined && this._revision < Number.MAX_SAFE_INTEGER) {
        this._state = this._encode(replacement);
        this._revision++;
        this._dirty = true;
        result = 'accepted';
      }
    }

    return result;
  }

  private _view(seat: Seat): unknown {
    return this._options.schema.view.encode(this._options.project(this.state, identity(seat)));
  }

  private _publish(peer: Peer, lane: Lane): void {
    peer.wire.send(lane, ['view', this._tick, this._revision, this._view(peer.seat)]);
  }

  private _forward(peer: Peer): void {
    const chosen: Array<{ source: Peer; encoded: unknown; score: number }> = [];
    const recipient = identity(peer.seat);

    for (const [source, { sample, encoded }] of this._samples) {
      const score = this._options.priority(recipient, identity(source.seat), sample);

      if (score !== undefined && Number.isFinite(score)) {
        chosen.push({ source, encoded, score });
      }
    }

    chosen.sort((a, b) => b.score - a.score || (peer.served.get(a.source.seat.id) ?? -1) - (peer.served.get(b.source.seat.id) ?? -1));
    this.stats.filtered += this._samples.size - Math.min(chosen.length, this._fanout);

    for (const { source, encoded } of chosen.slice(0, this._fanout)) {
      const id = source.seat.id;

      if (peer.wire.send('latest', ['sample', id, this._tick, encoded], id)) {
        peer.served.set(id, this._tick);
        this.stats.forwarded++;
      }
    }
  }

  /** Send a disposable, recipient-specific simulation snapshot. At most one per tick is displayed. */
  public snapshot(project: (recipient: Member) => Sample | undefined): void {
    if (this._closed) {
      return;
    }

    for (const peer of this._peers.values()) {
      if (peer.confirmMs !== 0) {
        continue;
      }

      const value = project(identity(peer.seat));

      if (value !== undefined) {
        peer.wire.send('latest', ['snapshot', this._tick, this._options.schema.sample.encode(value)], 'snapshot');
      }
    }
  }

  /** Invalidate an active seat or an offline reservation. Enforce continuing bans in admit. */
  public revoke(subject: string): void {
    this._seats.delete(subject);

    for (const peer of this._peers.values()) {
      if (peer.seat.subject === subject) {
        peer.wire.close('revoked');
      }
    }
  }

  public advance(ms: number): void {
    if (this._closed) {
      return;
    }

    if (!Number.isFinite(ms) || ms < 0) {
      throw new RangeError('Invalid elapsed time');
    }

    for (const peer of this._peers.values()) {
      if (peer.confirmMs !== 0) {
        if (peer.confirmMs <= ms) {
          peer.wire.close('unconfirmed');
        } else {
          peer.confirmMs -= ms;
        }
      }
    }

    this._elapsed += ms * this.tickRate;
    const steps = Math.min(5, Math.floor(this._elapsed / 1000));
    this._elapsed %= 1000;

    if (!steps) {
      return;
    }

    this._expire();

    for (let i = 0; i < steps; i++) {
      this._tick++;
      this._options.step?.(this._tick);
    }

    for (const peer of this._peers.values()) {
      if (this._dirty) {
        this._publish(peer, 'ordered');
      }

      if (this._samples.size > 0) {
        this._forward(peer);
      }
    }

    this._dirty = false;
    this._samples.clear();
  }

  /** Fence the old owner before serializing. No live transports or external simulation state are transferred. */
  public stop(reason = 'shutdown'): Checkpoint {
    this._closed = true;

    for (const { wire } of this._peers.values()) {
      wire.close(reason);
    }

    this._expire();

    return {
      format: 2,
      epoch: this.epoch,
      name: this.name,
      schema: this.version,
      tickRate: this.tickRate,
      tick: this._tick,
      revision: this._revision,
      state: this._state,
      seats: structuredClone([...this._seats.values()]),
    };
  }
}
