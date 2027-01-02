/** Reliable messages are FIFO. Latest packets may be dropped or reordered. */
export type Delivery = 'ordered' | 'latest';
/** Pairs a serialized message with the delivery policy the transport should use. */
export interface NetworkPacket {
  readonly text: string;
  readonly delivery: Delivery;
}

/** One owner drains this endpoint. A false send never transfers ownership. */
export interface NetworkConnection {
  readonly state: 'connecting' | 'open' | 'closed';
  readonly reason: string | undefined;
  readonly supportsLatestDelivery: boolean;
  readonly queued: number;
  readonly bufferedBytes: number;
  send(text: string, delivery?: Delivery): boolean;
  receive(): NetworkPacket | undefined;
  close(reason?: string): void;
}

/** Bounds packet size and queue capacity and provides a high-water threshold for flow control. */
export interface NetworkLimits {
  /** UTF-8 bytes per message. Defaults to 16 KiB. */
  maxBytes?: number;
  /** Incoming messages. Defaults to 64. */
  capacity?: number;
  /** WebSocket outbound high water mark in bytes. Defaults to 64 KiB. */
  highWater?: number;
  signal?: AbortSignal;
}

export const positive = (value: number): number => {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError('Expected a positive safe integer');
  }

  return value;
};

const encoder = new TextEncoder();

export class Inbox {
  public readonly maxBytes: number;
  public readonly capacity: number;
  public readonly highWater: number;
  public readonly packets: NetworkPacket[] = [];

  public constructor(limits: NetworkLimits) {
    this.maxBytes = positive(limits.maxBytes ?? 16384);
    this.capacity = positive(limits.capacity ?? 64);
    this.highWater = positive(limits.highWater ?? 65536);
  }

  public size(text: string): number {
    return text.length > this.maxBytes ? text.length : encoder.encode(text).length;
  }
}
