import { FixedTimestep } from '#core/FixedTimestep';

import { type NetworkConnection, positive } from './connection';
import { counter, elapsed, type NetworkPlayer, type NetworkProtocol, readFrame, writeFrame } from './protocol';

interface Peer<Input> {
  connection: NetworkConnection;
  player?: NetworkPlayer<Input>;
  idle: number;
}

export interface NetworkServerOptions {
  /** Simulation ticks per second (default 30). */
  tickRate?: number;
  /** Includes peers awaiting a hello (default 4). */
  maxPeers?: number;
  /** Maximum silence before eviction, in elapsed milliseconds (default 10000). */
  timeoutMs?: number;
}

/** Owns admission, command sequencing and the fixed clock. The game owns world state. */
export class NetworkServer<Input, State> {
  private readonly _peers = new Set<Peer<Input>>();
  private readonly _clock: FixedTimestep;
  private readonly _maxPeers: number;
  private readonly _timeout: number;
  private _nextId = 1;
  private _tick = 0;
  private _closed = false;
  public readonly tickRate: number;

  public constructor(
    private readonly _protocol: NetworkProtocol<Input, State>,
    options: NetworkServerOptions = {},
  ) {
    positive(_protocol.version);
    this.tickRate = positive(options.tickRate ?? 30);
    this._clock = new FixedTimestep(1000 / this.tickRate, 5);
    this._maxPeers = positive(options.maxPeers ?? 4);
    this._timeout = positive(options.timeoutMs ?? 10000);
  }

  public get tick(): number {
    return this._tick;
  }

  public get connections(): number {
    return this._peers.size;
  }

  /** Transfers ownership, including on rejection. */
  public accept(connection: NetworkConnection): boolean {
    for (const peer of this._peers) {
      if (peer.connection === connection) {
        return false;
      }
    }

    if (this._closed || this.connections >= this._maxPeers || connection.state !== 'open') {
      connection.close('unavailable');

      return false;
    }

    this._peers.add({ connection, idle: 0 });

    return true;
  }

  /** Pump even on frames with no simulation step. Return an immutable snapshot per step. */
  public advance(ms: number, simulate: (tick: number, players: ReadonlyArray<NetworkPlayer<Input>>) => State): number {
    elapsed(ms);

    if (this._closed) {
      return 0;
    }

    for (const peer of this._peers) {
      peer.idle += ms;

      try {
        while (peer.connection.queued && peer.connection.state === 'open') {
          this._read(peer);
        }
      } catch {
        peer.connection.close('invalid command');
      }

      if (peer.idle >= this._timeout) {
        peer.connection.close('timeout');
      }

      if (peer.connection.state === 'closed') {
        this._peers.delete(peer);
      }
    }

    const count = this._clock.advance(ms);

    for (let i = 0; i < count; i++) {
      const players: Array<NetworkPlayer<Input>> = [];

      for (const peer of this._peers) {
        if (peer.player) {
          players.push(peer.player);
        }
      }

      const state = simulate(++this._tick, players);
      const payload = this._protocol.snapshot.encode(state);

      for (const peer of this._peers) {
        if (peer.player && !writeFrame(peer.connection, ['state', this._tick, peer.player.sequence, payload])) {
          this._peers.delete(peer);
        }
      }
    }

    return count;
  }

  public close(): void {
    this._closed = true;

    for (const peer of this._peers) {
      peer.connection.close('shutdown');
    }

    this._peers.clear();
  }

  private _read(peer: Peer<Input>): void {
    const { connection, player } = peer;
    const frame = readFrame(connection);
    const [kind, sequence, payload] = frame;

    if (!player) {
      if (kind !== 'hello' || frame.length !== 2 || sequence !== this._protocol.version) {
        connection.close('protocol mismatch');

        return;
      }

      const id = this._nextId++;

      if (writeFrame(connection, ['welcome', sequence, id, this.tickRate])) {
        peer.player = { id, sequence: 0, input: undefined, receivedTick: this._tick };
        peer.idle = 0;
      }

      return;
    }

    if (kind !== 'input' || frame.length !== 3 || !counter(sequence) || sequence !== player.sequence + 1) {
      connection.close('invalid sequence');

      return;
    }

    peer.player = { id: player.id, sequence, input: this._protocol.input.decode(payload), receivedTick: this._tick };
    peer.idle = 0;
  }
}
