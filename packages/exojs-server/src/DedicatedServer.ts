import { type Checkpoint, limit, Session } from './Session.ts';
import type { SessionOptions } from './types.ts';
import { type Lane, type Profile, type Wire } from './Wire.ts';

const validCredential = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 4096;
interface Hosted {
  readonly epoch: string;
  readonly name: string;
  readonly version: number;
  advance(ms: number): void;
  join(wire: Wire, subject: string, token: string): void;
  leave(wire: Wire): void;
  receive(wire: Wire, lane: Lane, frame: unknown[]): void;
  stop(reason?: string): Checkpoint;
}

export interface ServerOptions {
  /** Return a stable subject after authenticating the credential, or undefined to reject. */
  authenticate(credential: string, session: string, signal: AbortSignal): string | undefined | Promise<string | undefined>;
  observe?(event: { profile: Profile; reason: string }): void;
  /** A failed pump retires the room. Keep the error and credential-bearing checkpoint private. */
  onSessionError?(error: unknown, checkpoint: Checkpoint): void;
  maxConnections?: number;
  maxPending?: number;
  maxSessions?: number;
  messagesPerSecond?: number;
  bytesPerSecond?: number;
  admissionsPerSecond?: number;
  idleMs?: number;
  handshakeMs?: number;
}

interface Client {
  room?: Hosted;
  joining: boolean;
  signal: AbortController;
  idle: number;
  messages: number;
  bytes: number;
}

/** Pump regularly with monotonic elapsed milliseconds, including while draining. */
export class DedicatedServer {
  public readonly stats = { admitted: 0, rejected: 0, limited: 0, errors: 0, peak: 0, sent: 0, received: 0, dropped: 0, coalesced: 0 };
  private readonly _rooms = new Map<string, Hosted>();
  private readonly _clients = new Map<Wire, Client>();
  private readonly _limits;
  private _tokens: number;
  private _pending = 0;
  private _draining = false;

  public constructor(private readonly _options: ServerOptions) {
    this._limits = {
      connections: limit(_options.maxConnections ?? 256, 16384),
      pending: limit(_options.maxPending ?? 32),
      rooms: limit(_options.maxSessions ?? 64),
      messages: limit(_options.messagesPerSecond ?? 120),
      bytes: limit(_options.bytesPerSecond ?? 131072, 16777216),
      admissions: limit(_options.admissionsPerSecond ?? 64),
      idle: limit(_options.idleMs ?? 15000),
      handshake: limit(_options.handshakeMs ?? 5000),
    };
    this._tokens = this._limits.admissions;
  }

  /** Include live peers without retaining individual identities. */
  public metrics(): typeof this.stats {
    const total = { ...this.stats };

    for (const wire of this._clients.keys()) {
      total.peak = Math.max(total.peak, wire.stats.peak);

      for (const key of ['sent', 'received', 'dropped', 'coalesced'] as const) {
        total[key] += wire.stats[key];
      }
    }

    return total;
  }

  /** Listeners also enforce this limit while sockets finish closing. */
  public get maxConnections(): number {
    return this._limits.connections;
  }

  public get connections(): number {
    return this._clients.size;
  }

  public get available(): boolean {
    return !this._draining && this.connections < this._limits.connections && this._pending < this._limits.pending && this._tokens >= 1;
  }

  public register<S, I, T, V>(name: string, options: SessionOptions<S, I, T, V>, saved?: Checkpoint): Session<S, I, T, V> {
    if (this._rooms.has(name) || this._rooms.size >= this._limits.rooms || this._draining) {
      throw new Error('Unavailable session');
    }

    const session = new Session(name, options, saved);
    this._rooms.set(name, session);

    return session;
  }

  /** Stop one session while its neighbours continue. Re-register explicitly to restore it. */
  public retire(name: string): Checkpoint | undefined {
    const room = this._rooms.get(name);
    this._rooms.delete(name);

    return room?.stop();
  }

  public accept(wire: Wire): boolean {
    if (this._clients.has(wire)) {
      return false;
    }

    if (!this.available || wire.reason !== undefined) {
      this.stats.rejected++;
      wire.close('unavailable');

      return false;
    }

    this._tokens--;
    this._pending++;
    const client: Client = {
      signal: new AbortController(),
      idle: 0,
      messages: this._limits.messages,
      bytes: this._limits.bytes,
      joining: false,
    };
    this._clients.set(wire, client);
    let received = 0;

    wire.onFrame = (lane, frame) => {
      client.bytes -= wire.stats.received - received;
      received = wire.stats.received;

      if (--client.messages < 0 || client.bytes < 0) {
        this.stats.limited++;
        wire.close('rate limit');
      } else if (client.room) {
        client.idle = 0;
        client.room.receive(wire, lane, frame);
      } else {
        void this._hello(client, wire, lane, frame).catch(() => wire.close('admission denied'));
      }
    };

    wire.onClose = reason => {
      this._clients.delete(wire);

      if (!client.room) {
        if (!client.joining) {
          this._pending--;
        }

        this.stats.rejected++;
      }

      client.signal.abort();
      client.room?.leave(wire);
      this.stats.peak = Math.max(this.stats.peak, wire.stats.peak);

      for (const key of ['sent', 'received', 'dropped', 'coalesced'] as const) {
        this.stats[key] += wire.stats[key];
      }

      try {
        this._options.observe?.({ reason, profile: wire.profile });
      } catch {
        this.stats.errors++;
      }
    };

    return true;
  }

  private async _authenticate(client: Client, credential: string, name: string): Promise<string> {
    client.joining = true;

    try {
      const subject = await this._options.authenticate(credential, name, client.signal.signal);

      if (typeof subject !== 'string' || !subject || subject.length > 256) {
        throw new Error('Rejected');
      }

      return subject;
    } finally {
      this._pending--;
    }
  }

  private async _hello(client: Client, wire: Wire, lane: Lane, frame: unknown[]): Promise<void> {
    const [kind, version, name, schema, profile, credential, token, epoch] = frame;
    const room = typeof name === 'string' ? this._rooms.get(name) : undefined;

    if (
      client.joining ||
      !room ||
      lane !== 'ordered' ||
      kind !== 'join' ||
      version !== 2 ||
      frame.length !== 8 ||
      room.version !== schema ||
      profile !== wire.profile ||
      !validCredential(credential) ||
      typeof token !== 'string' ||
      token.length > 128 ||
      epoch !== (token.length > 0 ? room.epoch : '')
    ) {
      throw new Error('Invalid hello');
    }

    const subject = await this._authenticate(client, credential, room.name);

    if (client.signal.signal.aborted || this._draining || this._rooms.get(room.name) !== room) {
      throw new Error('Cancelled');
    }

    client.room = room;
    client.idle = 0;

    try {
      room.join(wire, subject, token);
    } catch {
      this.stats.errors++;
      wire.close('admission denied');
    }

    if (wire.reason === undefined) {
      this.stats.admitted++;
    } else {
      this.stats.rejected++;
    }
  }

  public advance(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) {
      throw new RangeError('Invalid elapsed time');
    }

    const refill = (remaining: number, rate: number): number => Math.min(rate, remaining + rate * (ms / 1000));
    this._tokens = refill(this._tokens, this._limits.admissions);

    for (const [wire, client] of this._clients) {
      client.idle += ms;
      client.messages = refill(client.messages, this._limits.messages);
      client.bytes = refill(client.bytes, this._limits.bytes);

      if (client.idle >= (client.room ? this._limits.idle : this._limits.handshake)) {
        wire.close('timeout');
      }
    }

    const failed: Array<{ room: Hosted; error: unknown; checkpoint: Checkpoint }> = [];

    for (const room of this._rooms.values()) {
      try {
        room.advance(ms);
      } catch (error) {
        this.stats.errors++;
        failed.push({ room, error, checkpoint: room.stop('session failed') });
      }
    }

    // A replacement registered by the handler starts on the next pump.
    for (const { room, error, checkpoint } of failed) {
      if (this._rooms.get(room.name) === room) {
        this._rooms.delete(room.name);
      }

      try {
        this._options.onSessionError?.(error, checkpoint);
      } catch {
        this.stats.errors++;
      }
    }
  }

  /** Refuse new joins and let existing peers finish until the operator calls stop. */
  public drain(): void {
    if (this._draining) {
      return;
    }

    this._draining = true;

    for (const [wire, client] of this._clients) {
      if (client.room) {
        wire.send('ordered', ['drain']);
      } else {
        wire.close('draining');
      }
    }
  }

  public stop(): Checkpoint[] {
    this.drain();
    const saved = [...this._rooms.values()].map(room => room.stop());
    this._rooms.clear();

    for (const wire of this._clients.keys()) {
      wire.close('shutdown');
    }

    return saved;
  }
}
