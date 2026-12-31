import { type Delivery, Inbox, type NetworkConnection, type NetworkLimits, type NetworkPacket, positive } from './connection';

/** A synchronous pair. Only receive() consumes a packet, so tests control every turn. */
export class MemoryConnection implements NetworkConnection {
  private readonly _inbox: Inbox;
  private _other?: MemoryConnection;
  private _reason: string | undefined;
  private _sent = 0;
  private readonly _abort = (): void => this.close('aborted');

  private constructor(
    private readonly _limits: NetworkLimits,
    private readonly _dropEvery: number,
  ) {
    this._inbox = new Inbox(_limits);
  }

  /** Drop every Nth latest packet in each direction. Ordered traffic is unaffected. */
  public static pair(limits: NetworkLimits = {}, dropEvery?: number): [MemoryConnection, MemoryConnection] {
    const interval = dropEvery === undefined ? 0 : positive(dropEvery);
    const a = new MemoryConnection(limits, interval);
    const b = new MemoryConnection(limits, interval);
    a._other = b;
    b._other = a;

    if (limits.signal?.aborted === true) {
      a.close('aborted');
    } else {
      limits.signal?.addEventListener('abort', a._abort, { once: true });
    }

    return [a, b];
  }

  public readonly supportsLatestDelivery = true;
  public readonly bufferedBytes = 0;

  public get queued(): number {
    return this._inbox.packets.length;
  }

  public get state(): 'open' | 'closed' {
    return this._other ? 'open' : 'closed';
  }

  public get reason(): string | undefined {
    return this._reason;
  }

  public send(text: string, delivery: Delivery = 'ordered'): boolean {
    const inbox = this._other?._inbox;

    if (!inbox || inbox.size(text) > inbox.maxBytes) {
      return false;
    }

    if (delivery === 'latest' && this._dropEvery && ++this._sent % this._dropEvery === 0) {
      return true;
    }

    if (inbox.packets.length >= inbox.capacity) {
      return false;
    }

    inbox.packets.push({ text, delivery });

    return true;
  }

  public receive(): NetworkPacket | undefined {
    return this._inbox.packets.shift();
  }

  public close(reason = 'closed'): void {
    const other = this._other;

    if (!other) {
      return;
    }

    delete this._other;
    this._reason = reason;
    this._limits.signal?.removeEventListener('abort', this._abort);
    this._inbox.packets.length = 0;
    other.close(reason);
  }
}
