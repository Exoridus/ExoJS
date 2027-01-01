/** A conservative bound for one explicitly requested visual change. All sizes are bytes. */
export interface Refinement {
  readonly kind: 'texture' | 'geometry';
  /** New allocation in full, including retained CPU and GPU copies. */
  readonly bytes: number;
  /** Additional simultaneous staging and decode space. */
  readonly temporaryBytes?: number;
  readonly uploadBytes?: number;
  /** Estimated synchronous preparation time, in milliseconds. */
  readonly prepareMs?: number;
  /** Higher goes first. Integer from 0 to 7, with FIFO ties. */
  readonly priority?: number;
  /** Scene or owner lifetime. */
  readonly signal?: AbortSignal;
}

/** Release only after the owner has actually retired the resource. */
export interface StreamingResidency {
  readonly bytes: number;
  release(): void;
}

/** Tracks admission and cancellation of a streaming refinement. Inspect deferredBy to distinguish a memory limit from a busy resource. */
export interface RefinementTicket {
  readonly kind: Refinement['kind'];
  readonly signal: AbortSignal;
  readonly state: 'deferred' | 'reserved' | 'in-flight' | 'cancelling' | 'cancelled' | 'committed';
  /** Reason as of the most recent admission attempt. */
  readonly deferredBy: 'memory' | 'cpu' | 'busy' | null;
  /** Move the reservation into flight before reading or decoding. */
  begin(): boolean;
  /** Convert to residency immediately before activation. Returns null for stale or oversized work. */
  commit(bytes: number, uploadBytes?: number): StreamingResidency | null;
  /** Signal abort. Work already started remains charged until finish. */
  cancel(): void;
  /** Call in finally after disposing any uncommitted allocation. Safe after commit. */
  finish(): void;
}

interface Entry {
  ticket: RefinementTicket;
  peak: number;
  score: number;
  prepareMs: number;
  state: RefinementTicket['state'];
  deferredBy: RefinementTicket['deferredBy'];
}

const size = (value: number, minimum = 0): number => {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new RangeError('Expected a non-negative safe integer within the streaming limits.');
  }

  return value;
};

const milliseconds = (value: number): number => {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError('Expected finite non-negative milliseconds.');
  }

  return value;
};

/**
 * Scene-owned admission for optional visual refinements. No work starts automatically.
 * One outstanding transition, at most 64 queued. The owner controls activation and eviction.
 */
export class StreamingBudget {
  public readonly limitBytes: number;
  public readonly maxUploadBytes: number;
  private readonly _waiting = new Set<Entry>();
  private _active: Entry | null = null;
  private _resident = 0;
  private _peak = 0;
  private _closed = false;

  public constructor(limitBytes: number, maxUploadBytes = limitBytes) {
    this.limitBytes = size(limitBytes);
    this.maxUploadBytes = size(maxUploadBytes);
  }

  public get residentBytes(): number {
    return this._resident;
  }

  public get reservedBytes(): number {
    return this._active?.state === 'reserved' ? this._active.peak : 0;
  }

  public get inFlightBytes(): number {
    return (this._active?.peak ?? 0) - this.reservedBytes;
  }

  /** Highest total charge, including temporary space. */
  public get peakBytes(): number {
    return this._peak;
  }

  public get deferred(): number {
    return this._waiting.size;
  }

  /** Book a base level or another owned allocation against the same limit. */
  public retain(bytes: number): StreamingResidency | null {
    size(bytes, 1);

    if (this._closed || bytes > this.limitBytes - this._resident - (this._active?.peak ?? 0)) {
      return null;
    }

    this._resident += bytes;
    this._peak = Math.max(this._peak, this._resident + (this._active?.peak ?? 0));
    let live = true;

    return {
      bytes,
      release: () => {
        if (live) {
          this._resident -= bytes;
          live = false;
        }
      },
    };
  }

  /** Queue without starting I/O. Impossible requests and a full queue throw RangeError. */
  public request(change: Refinement): RefinementTicket {
    const { kind, signal, bytes, uploadBytes = 0, priority = 0, temporaryBytes = 0, prepareMs = 0 } = change;
    const peak = size(bytes, 1) + size(temporaryBytes);

    if (this._closed) {
      throw new Error('Streaming budget is closed.');
    }

    if (!['texture', 'geometry'].includes(kind)) {
      throw new TypeError('Only texture and geometry refinement are supported.');
    }

    if (size(priority) > 7 || peak > this.limitBytes || size(uploadBytes) > this.maxUploadBytes || this._waiting.size >= 64) {
      throw new RangeError('Refinement exceeds streaming limits.');
    }

    const controller = new AbortController();

    const cancel = (): void => {
      if (entry.state === 'committed' || controller.signal.aborted) {
        return;
      }

      signal?.removeEventListener('abort', cancel);
      this._waiting.delete(entry);

      if (entry.state === 'in-flight') {
        entry.state = 'cancelling';
      } else {
        if (this._active === entry) {
          this._active = null;
        }

        entry.state = 'cancelled';
      }

      entry.deferredBy = null;
      controller.abort();
    };

    const ticket: RefinementTicket = {
      kind,
      signal: controller.signal,
      get state() {
        return entry.state;
      },
      get deferredBy() {
        return entry.deferredBy;
      },
      begin: () => {
        if (entry.state !== 'reserved' || signal?.aborted === true) {
          return false;
        }

        entry.state = 'in-flight';

        return true;
      },
      commit: (actual, upload = uploadBytes) => {
        if (entry.state !== 'in-flight' || signal?.aborted === true || size(actual, 1) > bytes || size(upload) > uploadBytes) {
          return null;
        }

        signal?.removeEventListener('abort', cancel);
        entry.state = 'committed';
        this._active = null;

        return this.retain(actual);
      },
      cancel,
      finish: () => {
        cancel();

        if (entry.state === 'cancelling') {
          entry.state = 'cancelled';
          this._active = null;
        }
      },
    };
    const entry: Entry = { ticket, peak, score: priority, prepareMs: milliseconds(prepareMs), state: 'deferred', deferredBy: null };
    this._waiting.add(entry);

    if (signal?.aborted === true) {
      cancel();
    } else {
      signal?.addEventListener('abort', cancel, { once: true });
    }

    return ticket;
  }

  /** Call once per scheduling opportunity with the available CPU slice in ms. */
  public reserve(remainingMs = 0): RefinementTicket | null {
    milliseconds(remainingMs);

    if (this._closed) {
      return null;
    }

    let best: Entry | null = null;

    for (const entry of this._waiting) {
      if (this._active !== null) {
        entry.deferredBy = 'busy';
      } else if (entry.peak > this.limitBytes - this._resident) {
        entry.deferredBy = 'memory';
      } else if (entry.prepareMs > remainingMs) {
        entry.deferredBy = 'cpu';
      } else {
        entry.deferredBy = 'busy';

        if (best === null || entry.score > best.score) {
          best = entry;
        }
      }
    }

    if (best === null) {
      return null;
    }

    this._waiting.delete(best);

    // Age on actual grants, never on polling. An older fitting request eventually wins FIFO.
    for (const entry of this._waiting) {
      entry.score = Math.min(7, entry.score + 1);
    }

    this._active = best;
    this._peak = Math.max(this._peak, this._resident + best.peak);
    best.state = 'reserved';
    best.deferredBy = null;

    return best.ticket;
  }

  /** Stop new work. Live allocations still belong to their owners. */
  public destroy(): void {
    this._closed = true;
    this._active?.ticket.cancel();

    for (const entry of this._waiting) {
      entry.ticket.cancel();
    }
  }
}
