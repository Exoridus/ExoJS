import type { Delivery, NetworkConnection, NetworkPacket } from '@codexo/exojs/network';

import { type Profile, profiles } from './protocol.ts';

interface Pending extends NetworkPacket {
  due: number;
  size: number;
}

/** One outbound lane. Retransmission delays ordered sends, only latest may arrive out of order. */
export class FaultLink implements NetworkConnection {
  private queue: Pending[] = [];
  private clock = 0;
  private serial = 0;
  private ordered = 0;
  private held = 0;
  public retries = 0;
  public dropped = 0;
  public duplicates = 0;
  public delayed = 0;
  public bytes = 0;
  private encoder = new TextEncoder();

  public constructor(
    private wire: NetworkConnection,
    private profile: Profile,
    private seed: number,
  ) {}

  public get supportsLatestDelivery() {
    return this.wire.supportsLatestDelivery;
  }

  public get state() {
    return this.wire.state;
  }

  public get reason() {
    return this.wire.reason;
  }

  public get queued() {
    return this.wire.queued;
  }

  public get waiting() {
    return this.queue.length;
  }

  public get bufferedBytes() {
    return this.held + this.wire.bufferedBytes;
  }

  public receive() {
    return this.wire.receive();
  }

  private chance(percent: number) {
    this.seed = (this.seed * 16807) % 2147483647;

    return (this.seed / 2147483647) * 100 < percent;
  }

  public send(text: string, delivery: Delivery = 'ordered') {
    if (this.state !== 'open' || text.length > 16384 || (delivery === 'latest' && !this.supportsLatestDelivery)) {
      return false;
    }

    const size = this.encoder.encode(text).byteLength;

    if (size > 16384 || this.held + size > 65536 || this.waiting >= 128) {
      return false;
    }

    const conf = profiles[this.profile];
    let extra = 0;

    if (this.chance(conf.loss)) {
      if (delivery === 'latest') {
        this.dropped++;

        return true;
      }

      this.retries++;
      extra = 2 * conf.latency;
    }

    if (delivery === 'latest' && this.chance(conf.reorder)) {
      extra += 180;
      this.delayed++;
    }

    const copies = delivery === 'latest' && this.chance(conf.duplicate) && this.waiting < 127 && this.held + 2 * size <= 65536 ? 2 : 1;

    if (copies === 2) {
      this.duplicates++;
    }

    for (let i = 0; i < copies; i++) {
      this.serial = Math.max(this.clock, this.serial) + (conf.rate ? (size * 1000) / conf.rate : 0);
      this.seed = (this.seed * 16807) % 2147483647;
      let due = this.serial + extra + Math.max(0, conf.latency + conf.jitter * ((2 * this.seed) / 2147483647 - 1));

      if (delivery === 'ordered') {
        this.ordered = due = Math.max(this.ordered, due);
      }

      const index = this.queue.findIndex(p => p.due > due);
      this.queue.splice(index < 0 ? this.waiting : index, 0, { text, delivery, due, size });
      this.held += size;
    }

    return true;
  }

  public advance(ms: number) {
    if (!Number.isFinite(ms) || ms < 0) {
      throw new RangeError('Invalid delay');
    }

    this.clock += ms;

    if (this.state === 'closed') {
      this.close();

      return;
    }

    while (this.queue[0] && this.queue[0].due <= this.clock) {
      const p = this.queue.shift()!;
      this.held -= p.size;

      if (!this.wire.send(p.text, p.delivery)) {
        this.close('send limit');

        return;
      }

      this.bytes += p.size;
    }
  }

  public close(reason?: string) {
    this.held = 0;
    this.queue.length = 0;
    this.wire.close(reason);
  }
}
