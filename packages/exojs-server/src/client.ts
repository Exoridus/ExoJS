import type { NetworkConnection } from '@codexo/exojs/network';

import type { Outcome, Resume, SessionSchema } from './types.ts';
import { counter, type Lane, type Profile, SessionConnection, socketWire, transportWire, type Wire } from './Wire.ts';

export interface ConnectOptions {
  /** Omit either endpoint to require the other profile. */
  webTransport?: string;
  webSocket?: string;
  hashes?: WebTransportHash[];
  timeoutMs?: number;
  signal?: AbortSignal;
  fallback?(reason: unknown): void;
}

export interface JoinOptions {
  session: string;
  credential: string;
  resume?: Resume;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface IntentReceipt {
  readonly member: string;
  readonly sequence: number;
  readonly tick: number;
  readonly revision: number;
  readonly payload: unknown;
}

const timed = async <T>(promise: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;

  let cancel: () => void = () => undefined;

  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        cancel = () => reject(new Error('Connection cancelled'));

        if (signal?.aborted === true) {
          cancel();

          return;
        }

        signal?.addEventListener('abort', cancel, { once: true });
        timer = setTimeout(() => reject(new Error('Connection timeout')), ms);
      }),
    ]);
  } finally {
    signal?.removeEventListener('abort', cancel);
    clearTimeout(timer);
  }
};

/** Only negotiate fallback before transmitting credentials or session data. */
export const connect = async (options: ConnectOptions): Promise<Wire> => {
  options.signal?.throwIfAborted();
  const ms = options.timeoutMs ?? 3000;

  if (options.webTransport !== undefined) {
    let session: WebTransport | undefined;

    try {
      session = new WebTransport(options.webTransport, { requireUnreliable: true, serverCertificateHashes: options.hashes ?? [] });
      await timed(
        Promise.race([
          session.ready,
          session.closed.then(() => {
            throw new Error('Closed during setup');
          }),
        ]),
        ms,
        options.signal,
      );

      // Some Chromium versions honor requireUnreliable but expose no reliability property.
      if (('reliability' in session && session.reliability !== 'supports-unreliable') || !(session.datagrams.maxDatagramSize >= 1024)) {
        throw new Error('Datagrams unavailable');
      }

      return transportWire(session);
    } catch (error) {
      session?.close();
      options.signal?.throwIfAborted();

      if (options.webSocket === undefined) {
        throw error;
      }

      options.fallback?.(error);
    }
  }

  if (options.webSocket === undefined) {
    throw new Error('No endpoint');
  }

  const url = new URL(options.webSocket);

  if (url.protocol !== 'wss:' && !(url.protocol === 'ws:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw new Error('Expected wss outside loopback');
  }

  const socket = new WebSocket(url);

  try {
    await timed(
      new Promise<void>((resolve, reject) => {
        socket.onopen = () => resolve();
        socket.onerror = () => reject(new Error('WebSocket unavailable'));
      }),
      ms,
      options.signal,
    );

    return socketWire(socket);
  } catch (error) {
    socket.close();

    throw error;
  }
};

export class SessionClient<Intent, Sample, View> {
  public readonly profile: Profile;
  public readonly connection: NetworkConnection;
  public id = '';
  public resumed = false;
  public resume!: Resume;
  public view!: View;
  public revision = 0;
  public sequence = 0;
  public tickRate = 0;
  public draining = false;
  public onResult?: (sequence: number, result: Outcome, revision: number) => void;
  public onView?: (view: View, lane: Lane) => void;
  public onSnapshot?: (value: Sample, tick: number) => void;
  private _snapshot = -1;
  private _nextProbe = 0;
  public onSample?: (id: string, value: Sample, tick: number) => void;
  public onDrain?: () => void;
  public onClose?: (reason: string) => void;
  private _tick = 0;
  private _at = 0;
  private _sample = 0;
  private readonly _seen = new Map<string, number>();

  private constructor(
    private readonly _wire: Wire,
    private readonly _schema: SessionSchema<Intent, Sample, View>,
  ) {
    this.profile = _wire.profile;
    this.connection = new SessionConnection(_wire);
  }

  public static async join<I, T, V>(wire: Wire, schema: SessionSchema<I, T, V>, options: JoinOptions): Promise<SessionClient<I, T, V>> {
    const client = new SessionClient(wire, schema);
    const { session, resume, credential } = options;

    try {
      options.signal?.throwIfAborted();

      if (resume && (resume.session !== session || resume.schema !== schema.version || resume.version !== 2)) {
        throw new Error('Invalid resume');
      }

      await timed(
        new Promise<void>((resolve, reject) => {
          wire.onClose = reason => {
            reject(new Error(reason));
            client.onClose?.(reason);
          };

          wire.onFrame = (lane, frame) => {
            if (client.id) {
              client._read(lane, frame);
            } else if (lane === 'ordered') {
              client._welcome(options, frame);
              resolve();
            }
          };

          if (
            !wire.send('ordered', ['join', 2, session, schema.version, wire.profile, credential, resume?.token ?? '', resume?.epoch ?? ''])
          ) {
            reject(new Error('Join failed'));
          }
        }),
        options.timeoutMs ?? 5000,
        options.signal,
      );

      if (wire.reason !== undefined) {
        throw new Error(wire.reason);
      }

      if (!client.resumed && !wire.send('ordered', ['confirm', client.resume.token])) {
        throw new Error('Confirmation failed');
      }

      return client;
    } catch (error) {
      wire.close('join failed');

      throw error;
    }
  }

  public get tick(): number {
    return this._tick + Math.floor(((performance.now() - this._at) * this.tickRate) / 1000);
  }

  public close(): void {
    this.connection.close();
  }

  public ping(): boolean {
    return this._wire.send('ordered', ['ping']);
  }

  public read(): boolean {
    return this._wire.send('independent', ['read']);
  }

  public action(intent: Intent): IntentReceipt | undefined {
    const payload = structuredClone(this._schema.intent.encode(intent));
    const receipt = { member: this.id, sequence: this.sequence + 1, tick: this.tick, revision: this.revision, payload };

    if (this.draining || !this.retry(receipt)) {
      return undefined;
    }

    return receipt;
  }

  /** Replay the original envelope, including its original tick and revision. */
  public retry(receipt: IntentReceipt): boolean {
    if (receipt.member !== this.id || receipt.sequence > this.sequence + 1) {
      return false;
    }

    const sent = this._wire.send('ordered', ['action', receipt.sequence, receipt.tick, receipt.revision, receipt.payload]);

    if (sent) {
      this.sequence = Math.max(this.sequence, receipt.sequence);
    }

    return sent;
  }

  public sample(value: Sample): boolean {
    return this._wire.send('latest', ['sample', ++this._sample, this.tick, this._schema.sample.encode(value)]);
  }

  private _clock(tick: unknown): void {
    if (!counter(tick)) {
      throw new Error('Invalid clock');
    }

    if (tick >= this._tick) {
      this._tick = tick;
      this._at = performance.now();
    }
  }

  private _welcome(options: JoinOptions, frame: unknown[]): void {
    const [kind, version, schema, profile, id, token, resumed, last, rate, tick, revision, view, epoch] = frame;

    if (
      kind !== 'welcome' ||
      version !== 2 ||
      frame.length !== 13 ||
      typeof epoch !== 'string' ||
      epoch.length !== 36 ||
      (options.resume !== undefined && options.resume.epoch !== epoch) ||
      profile !== this.profile ||
      schema !== this._schema.version ||
      typeof id !== 'string' ||
      !id ||
      typeof token !== 'string' ||
      !token ||
      resumed !== !!options.resume ||
      !counter(last) ||
      !counter(rate) ||
      !rate ||
      !counter(revision)
    ) {
      throw new Error('Invalid welcome');
    }

    this.id = id;
    this.resumed = resumed;
    this.resume = { version: 2, epoch, session: options.session, schema, token };
    this.sequence = last;
    this.tickRate = rate;
    this._clock(tick);
    this.revision = revision;
    this.view = this._schema.view.decode(view);
  }

  private _read(lane: Lane, frame: unknown[]): void {
    const [kind, a, b, c] = frame;

    if (kind === 'view' && lane !== 'latest' && counter(b)) {
      if (b < this.revision) {
        return;
      }

      this._clock(a);
      this.revision = b;
      this.view = this._schema.view.decode(c);
      this.onView?.(this.view, lane);
    } else if (lane === 'latest') {
      this._latest(frame);
    } else if (lane === 'ordered') {
      this._ordered(frame);
    } else {
      throw new Error('Unexpected lane');
    }
  }

  private _latest(frame: unknown[]): void {
    const [kind, a, b, c] = frame;

    if (kind === 'snapshot' && frame.length === 3 && counter(a)) {
      if (a <= this._snapshot) {
        return;
      }

      if (this.tick - a > this.tickRate) {
        // Host catch-up is bounded. Ask for an ordered anchor instead of trusting an old datagram.
        const now = performance.now();

        if (a >= this._tick && now >= this._nextProbe) {
          this._nextProbe = now + 1000;
          this.ping();
        }

        return;
      }

      this._snapshot = a;
      this._clock(a);
      this.onSnapshot?.(this._schema.sample.decode(b), a);
    } else if (kind === 'sample' && typeof a === 'string' && counter(b)) {
      if (this.tick - b > this.tickRate || b <= (this._seen.get(a) ?? -1)) {
        return;
      }

      if (this._seen.size >= 4096) {
        const oldest = this._seen.keys().next().value;

        if (oldest !== undefined) {
          this._seen.delete(oldest);
        }
      }

      this._seen.set(a, b);
      this.onSample?.(a, this._schema.sample.decode(c), b);
    } else {
      throw new Error('Invalid sample');
    }
  }

  private _ordered([kind, a, b, c, tick]: unknown[]): void {
    if (kind === 'network' && this.connection instanceof SessionConnection) {
      this.connection.push(a);
    } else if (kind === 'drain') {
      this.draining = true;
      this.onDrain?.();
    } else if (kind === 'clock') {
      this._clock(a);
    } else if (
      kind === 'result' &&
      counter(a) &&
      counter(c) &&
      (b === 'accepted' || b === 'late' || b === 'denied' || b === 'conflict' || b === 'expired')
    ) {
      // A stalled host can discard whole ticks. A rejected write produces no view to correct the estimate.
      this._clock(tick);
      this.onResult?.(a, b, c);
    } else {
      throw new Error('Invalid server message');
    }
  }
}
