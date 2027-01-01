import { positive } from './connection';
import { counter, type NetworkCodec } from './protocol';

/** Both codecs must validate and return detached values. Bump version when wire formats or policies change. */
export interface NetworkSchema<State, Action> {
  readonly version: number;
  readonly state: NetworkCodec<State>;
  readonly action: NetworkCodec<Action>;
  /** Live objects (default 1024). */
  readonly capacity?: number;
  /** UTF-8 bytes per encoded state or intent (default 2048). Leave room for framing in the transport. */
  readonly maxBytes?: number;
}

/** IDs start at one and are never reused in a server lifetime. Owner zero means server-owned. */
export interface NetworkObject<State> {
  readonly id: number;
  readonly owner: number;
  readonly revision: number;
  readonly state: Readonly<State>;
}

/** Reports whether an action was accepted, denied, stale, rate limited or submitted after closure. */
export type NetworkActionResult = 'accepted' | 'denied' | 'stale' | 'limited' | 'closed';

export const validId = (id: unknown): id is number => counter(id) && id > 0;
const encoder = new TextEncoder();

export class ObjectCodec<State, Action> {
  public readonly capacity: number;
  public readonly bytes: number;
  public readonly version: number;

  public constructor(public readonly schema: NetworkSchema<State, Action>) {
    this.version = positive(schema.version);
    this.capacity = positive(schema.capacity ?? 1024);
    this.bytes = positive(schema.maxBytes ?? 2048);
  }

  public check(text: string): string {
    if (typeof text !== 'string' || text.length > this.bytes || encoder.encode(text).length > this.bytes) {
      throw new RangeError('Object payload limit');
    }

    return text;
  }

  public encode<T>(codec: NetworkCodec<T>, value: T): string {
    const text = this.check(JSON.stringify(codec.encode(value)));
    codec.decode(JSON.parse(text));

    return text;
  }
}
