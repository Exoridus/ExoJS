import type { Delivery, NetworkConnection, NetworkPacket, NetworkSocket } from '@codexo/exojs/network';

export type Lane = 'ordered' | 'independent' | 'latest';
export type Profile = 'h3' | 'websocket';

export const frameBytes = 16384;
const highWater = 65536;
export const datagramBytes = 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const tag = { ordered: 'O', independent: 'I', latest: 'D' };

export const counter = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;

export const parse = (text: string): unknown[] => {
  const values: unknown = JSON.parse(text);

  if (!Array.isArray(values)) {
    throw new Error('Expected tuple');
  }

  return values;
};

interface Write {
  text: string;
  size: number;
  key: string;
  lane: Lane;
}

/** One bounded FIFO per reliable lane. Transient keys replace only unsent work. */
export class Wire {
  public readonly stats = { transientWrites: 0, sent: 0, received: 0, peak: 0, dropped: 0, coalesced: 0 };
  public onFrame?: (lane: Lane, frame: unknown[]) => void;
  public onClose?: (reason: string) => void;
  public reason: string | undefined;
  private readonly _queues = new Map<Lane, Write[]>();
  private _bytes = 0;
  private _count = 0;

  public constructor(
    public readonly profile: Profile,
    private readonly _write: (lane: Lane, text: string) => Promise<void>,
    private readonly _close: () => void,
    private readonly _pending: () => number = () => 0,
  ) {}

  public get bufferedBytes(): number {
    return this._bytes + this._pending();
  }

  public close(reason = 'closed'): void {
    if (this.reason !== undefined) {
      return;
    }

    this.reason = reason;
    this._queues.clear();
    this._bytes = this._count = 0;

    try {
      this._close();
    } finally {
      this.onClose?.(reason);
    }
  }

  public read(text: string, expected?: Lane): void {
    if (this.reason !== undefined) {
      return;
    }

    try {
      let lane: Lane = 'latest';

      if (text.startsWith('O')) {
        lane = 'ordered';
      } else if (text.startsWith('I')) {
        lane = 'independent';
      }

      const max = lane === 'latest' ? datagramBytes : frameBytes;

      if (!text.startsWith(tag[lane]) || (expected && expected !== lane) || text.length > max) {
        throw new Error('Invalid lane');
      }

      const size = encoder.encode(text).length;

      if (size > max || !this.onFrame) {
        throw new Error('Frame rejected');
      }

      this.stats.received += size;
      this.onFrame(lane, parse(text.slice(1)));
    } catch {
      this.close('invalid frame');
    }
  }

  public send(lane: Lane, frame: unknown[], key = ''): boolean {
    if (this.reason !== undefined) {
      return false;
    }

    const text = tag[lane] + JSON.stringify(frame);
    const size = encoder.encode(text).length;
    const latest = lane === 'latest';
    const queue = this._queues.get(lane) ?? [];
    const old = latest ? queue.find((item, index) => index > 0 && item.key === key) : undefined;
    const extra = size - (old?.size ?? 0);

    if (
      size > (latest ? datagramBytes : frameBytes) ||
      this.bufferedBytes + extra > (latest ? highWater / 2 : highWater) ||
      (!old && this._count >= (latest ? 32 : 64))
    ) {
      if (latest) {
        this.stats.dropped++;
      } else {
        this.close('backpressure');
      }

      return false;
    }

    this._bytes += extra;
    this.stats.peak = Math.max(this.stats.peak, this.bufferedBytes);

    if (old) {
      this.stats.coalesced++;
      old.text = text;
      old.size = size;
    } else {
      queue.push({ text, size, key, lane });
      this._count++;
      this._queues.set(lane, queue);

      if (queue.length === 1) {
        void this._flush(queue);
      }
    }

    return this._stateOpen();
  }

  private _stateOpen(): boolean {
    return this.reason === undefined;
  }

  private async _flush(queue: Write[]): Promise<void> {
    try {
      while (queue.length > 0) {
        const first = queue[0];

        if (!first) {
          return;
        }

        await this._write(first.lane, first.text);

        if (this.reason !== undefined) {
          return;
        }

        this.stats.sent += first.size;

        if (first.lane === 'latest') {
          this.stats.transientWrites++;
        }

        this._bytes -= first.size;
        this._count--;
        queue.shift();
      }
    } catch {
      this.close('write failed');
    }
  }
}

/** An ordered subchannel for existing NetworkServer and NetworkClient instances. */
export class SessionConnection implements NetworkConnection {
  private readonly _packets: NetworkPacket[] = [];
  public readonly supportsLatestDelivery = false;

  public constructor(
    private readonly _wire: Wire,
    private _active = true,
  ) {}

  public activate(): void {
    this._active = true;
  }

  public get queued(): number {
    return this._packets.length;
  }

  public get reason(): string | undefined {
    return this._wire.reason;
  }

  public get state(): 'open' | 'closed' {
    return this.reason === undefined ? 'open' : 'closed';
  }

  public get bufferedBytes(): number {
    return this._wire.bufferedBytes;
  }

  public close(reason?: string): void {
    this._wire.close(reason);
  }

  public receive(): NetworkPacket | undefined {
    return this._packets.shift();
  }

  public send(text: string, delivery: Delivery = 'ordered'): boolean {
    return this._active && delivery === 'ordered' && this._wire.send('ordered', ['network', text]);
  }

  public push(text: unknown): void {
    if (typeof text !== 'string' || this.queued >= 64) {
      this.close('invalid network packet');
    } else {
      this._packets.push({ delivery: 'ordered', text });
    }
  }
}

export const socketWire = (socket: NetworkSocket): Wire => {
  const wire = new Wire(
    'websocket',
    (_lane, text) => {
      if (socket.readyState !== 1) {
        throw new Error('Socket closed');
      }

      socket.send(text);

      return Promise.resolve();
    },
    () => socket.close(4000),
    () => socket.bufferedAmount,
  );

  if (socket.readyState !== 1) {
    wire.close('socket not open');

    return wire;
  }

  socket.addEventListener('message', ({ data }) => {
    if (typeof data === 'string') {
      wire.read(data);
    } else {
      wire.close('expected text');
    }
  });
  socket.addEventListener('close', () => wire.close('disconnected'));
  socket.addEventListener('error', () => wire.close('socket error'));

  return wire;
};

const consume = async <T>(stream: ReadableStream<T>, accept: (value: T) => void): Promise<void> => {
  const reader = stream.getReader();

  try {
    for (;;) {
      const chunk = await reader.read();

      if (chunk.done) {
        return;
      }

      accept(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
};

// Frame on LF bytes before decoding so split UTF-8 and malicious partial lines stay bounded.
const lines = (wire: Wire, stream: ReadableStream<Uint8Array>, claimed: Set<Lane>): Promise<void> => {
  const buffer = new Uint8Array(frameBytes);
  let length = 0;
  let lane: Lane | undefined;

  return consume(stream, chunk => {
    for (const byte of chunk) {
      if (byte !== 10) {
        if (length === frameBytes) {
          throw new Error('Line too long');
        }

        buffer[length++] = byte;
        continue;
      }

      const text = decoder.decode(buffer.subarray(0, length));
      length = 0;

      if (!lane) {
        lane = text.startsWith('O') ? 'ordered' : 'independent';

        if (claimed.has(lane)) {
          throw new Error('Duplicate stream');
        }

        claimed.add(lane);
      }

      wire.read(text, lane);

      if (wire.reason !== undefined) {
        return;
      }
    }
  });
};

/** Native HTTP/3 only. Both directions use two long-lived unidirectional streams and QUIC datagrams. */
export const transportWire = (session: WebTransport): Wire => {
  const datagrams: WebTransportDatagramDuplexStream & { createWritable?: () => WritableStream<Uint8Array> } = session.datagrams;
  const writers = new Map<Lane, WritableStreamDefaultWriter<Uint8Array>>();
  const wire = new Wire(
    'h3',
    async (lane, text) => {
      let writer = writers.get(lane);

      if (!writer) {
        const stream =
          lane === 'latest' ? (datagrams.createWritable?.() ?? datagrams.writable) : await session.createUnidirectionalStream();
        writer = stream.getWriter();
        writers.set(lane, writer);
        void writer.closed.catch(() => wire.close('writer closed'));
      }

      await writer.write(encoder.encode(lane === 'latest' ? text : `${text}\n`));
    },
    () => session.close(),
  );
  const end = (): void => wire.close('transport closed');
  void session.closed.then(end, end);
  const claimed = new Set<Lane>();
  let streams = 0;
  void consume<ReadableStream<Uint8Array>>(session.incomingUnidirectionalStreams as ReadableStream<ReadableStream<Uint8Array>>, stream => {
    if (++streams > 2) {
      throw new Error('Stream limit');
    }

    void lines(wire, stream, claimed).then(end, end);
  }).then(end, end);
  void consume(session.incomingBidirectionalStreams, end).then(end, end);
  void consume<Uint8Array>(session.datagrams.readable as ReadableStream<Uint8Array>, bytes =>
    wire.read(decoder.decode(bytes), 'latest'),
  ).then(end, end);

  return wire;
};
