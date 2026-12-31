import type { Delivery, NetworkConnection, NetworkPacket } from '@codexo/exojs/network';

/** Deterministic outbound delay for the lab. Drop samples before issuing ordered commands. */
export class LabLink implements NetworkConnection {
  private readonly _queue: Array<{ at: number; text: string }> = [];
  private _seed = 47;
  private _time = 0;
  public delay = 0;
  public jitter = 0;
  public dropped = 0;
  public readonly supportsLatestDelivery = false;

  public constructor(private readonly _wire: NetworkConnection) {}

  public get state(): NetworkConnection['state'] {
    return this._wire.state;
  }

  public get reason(): string | undefined {
    return this._wire.reason;
  }

  public get queued(): number {
    return this._wire.queued;
  }

  public get bufferedBytes(): number {
    return this._wire.bufferedBytes;
  }

  public get waiting(): number {
    return this._queue.length;
  }

  public receive(): NetworkPacket | undefined {
    return this._wire.receive();
  }

  public drop(percent: number): boolean {
    if (this._random() * 100 < percent) {
      this.dropped++;

      return true;
    }

    return false;
  }

  public send(text: string, delivery: Delivery = 'ordered'): boolean {
    if (delivery !== 'ordered' || this.state !== 'open' || this.waiting >= 64) {
      return false;
    }

    const delay = Math.max(0, this.delay + (this._random() * 2 - 1) * this.jitter);
    this._queue.push({ text, at: Math.max(this._time + delay, this._queue.at(-1)?.at ?? 0) });

    return true;
  }

  public advance(ms: number): void {
    this._time += ms;

    while (this._queue[0] && this._queue[0].at <= this._time) {
      if (!this._wire.send(this._queue.shift()!.text)) {
        this.close('send limit');
      }
    }
  }

  public close(reason?: string): void {
    this._queue.length = 0;
    this._wire.close(reason);
  }

  private _random(): number {
    this._seed = (this._seed * 16807) % 2147483647;

    return this._seed / 2147483647;
  }
}
