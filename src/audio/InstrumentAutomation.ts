interface Ramp {
  readonly start: number;
  end: number;
  readonly from: number;
  to: number;
}

/** @internal Bounded native-param automation in retained note seconds. */
export class InstrumentAutomation {
  private readonly _ramps: Ramp[] = [];

  public constructor(private _initial: number) {}

  public valueAt(time: number): number {
    let value = this._initial;

    for (const ramp of this._ramps) {
      if (time < ramp.start) {
        break;
      }

      if (time < ramp.end) {
        return ramp.from + ((ramp.to - ramp.from) * (time - ramp.start)) / (ramp.end - ramp.start);
      }

      value = ramp.to;
    }

    return value;
  }

  public schedule(value: number, at: number, duration: number, retainFrom: number): void {
    const current = this.valueAt(at);
    let discard = 0;

    while (discard < this._ramps.length && this._ramps[discard]!.end < retainFrom) {
      this._initial = this._ramps[discard]!.to;
      discard++;
    }

    if (discard > 0) {
      this._ramps.splice(0, discard);
    }

    const after = this._ramps.findIndex(ramp => ramp.start >= at);
    const length = after === -1 ? this._ramps.length : after;

    if (length >= 128) {
      throw new RangeError('A note can retain at most 128 future changes per expression parameter.');
    }

    this._ramps.length = length;
    const previous = this._ramps.at(-1);

    if (previous && previous.end > at) {
      previous.end = at;
      previous.to = current;
    }

    this._ramps.push({ start: at, end: at + duration, from: current, to: value });
  }

  /** Reconstruct only automation that can still affect the native parameter. */
  public apply(param: AudioParam, at: number, elapsed: number, multiplier = 1): void {
    param.cancelScheduledValues(at);
    param.setValueAtTime(this.valueAt(elapsed) * multiplier, at);

    for (const ramp of this._ramps) {
      if (ramp.end <= elapsed) {
        continue;
      }

      if (ramp.start > elapsed) {
        param.setValueAtTime(ramp.from * multiplier, at + ramp.start - elapsed);
      }

      if (ramp.end === ramp.start) {
        param.setValueAtTime(ramp.to * multiplier, at + ramp.end - elapsed);
      } else {
        param.linearRampToValueAtTime(ramp.to * multiplier, at + ramp.end - elapsed);
      }
    }
  }

  /** Integrate the k-rate values consumed by a native buffer source, without a per-quantum loop. */
  public integral(from: number, to: number, origin: number, quantum: number): number {
    if (to <= from) {
      return 0;
    }

    const first = Math.floor((origin + from) / quantum + 1e-10);
    const last = Math.floor((origin + to) / quantum + 1e-10);

    if (first === last) {
      return (to - from) * this.valueAt(first * quantum - origin);
    }

    let total = ((first + 1) * quantum - origin - from) * this.valueAt(first * quantum - origin);
    total += (to - (last * quantum - origin)) * this.valueAt(last * quantum - origin);
    let cursor = first + 1;
    let value = this._initial;

    for (const ramp of this._ramps) {
      const start = Math.ceil((origin + ramp.start) / quantum - 1e-10);
      const end = Math.ceil((origin + ramp.end) / quantum - 1e-10);
      const gapEnd = Math.min(last, Math.max(cursor, start));
      total += (gapEnd - cursor) * quantum * value;
      cursor = gapEnd;
      const rampEnd = Math.min(last, end);

      if (rampEnd > cursor && ramp.end > ramp.start) {
        const count = rampEnd - cursor;
        const meanTime = ((cursor + rampEnd - 1) * quantum) / 2 - origin;
        const mean = ramp.from + ((ramp.to - ramp.from) * (meanTime - ramp.start)) / (ramp.end - ramp.start);
        total += count * quantum * mean;
        cursor = rampEnd;
      }

      value = ramp.to;

      if (cursor >= last) {
        return total;
      }
    }

    return total + (last - cursor) * quantum * value;
  }
}
