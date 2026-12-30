import { type GainEnvelope, valueAt } from './musicalAutomation';
import type { MusicalControlValues, MusicalSequence } from './MusicalSequence';

interface ControlledNote {
  readonly voice: { setExpression?: (values: MusicalControlValues, at?: number, transition?: number) => void };
  readonly track: number;
  readonly attack: number;
  readonly release: number;
  readonly cycle: number;
  controls: number;
  controlOverrides?: Partial<Record<ControlKey, GainEnvelope>>;
}

const controlKeys = ['pitchBend', 'expression', 'pan'] as const;
type ControlKey = (typeof controlKeys)[number];
type ControlCurves = Record<ControlKey, readonly GainEnvelope[]>;
const nativeControlValue = (key: ControlKey, value: number): number => (key === 'pitchBend' ? 12 * Math.log2(value) : value);

/** @internal Compiled, bounded channel automation shared by the one native musical scheduler. */
export class TimelineControls {
  private readonly _curves: readonly ControlCurves[];
  private _anchorCycle = -1;
  private _anchors: Array<Partial<Record<ControlKey, GainEnvelope>>> = [];

  public constructor(sequence: MusicalSequence) {
    this._curves = sequence.tracks.map(track => {
      const curves: Record<ControlKey, GainEnvelope[]> = {
        pitchBend: [{ start: -Infinity, end: -Infinity, from: 1, to: 1 }],
        expression: [{ start: -Infinity, end: -Infinity, from: 1, to: 1 }],
        pan: [{ start: -Infinity, end: -Infinity, from: 0, to: 0 }],
      };

      for (const change of track.controls ?? []) {
        const start = sequence.tempo.beatToTime(change.beat);
        const end = sequence.tempo.beatToTime(change.beat + (change.transition ?? 0));

        for (const key of controlKeys) {
          if (change[key] === undefined) {
            continue;
          }

          const curve = curves[key];
          const previous = curve.at(-1)!;
          const from = valueAt(previous, start);

          if (previous.end > start) {
            curve[curve.length - 1] = { ...previous, end: start, to: from };
          }

          curve.push({ start, end, from, to: key === 'pitchBend' ? 2 ** (change[key] / 12) : change[key] });
        }
      }

      return curves;
    });
  }

  /** Keep current channel state consistent for both held and newly entering notes in this loop iteration. */
  public retain(previous: TimelineControls, from: number, through: number, cycle: number, mapping?: readonly number[]): void {
    this._anchorCycle = cycle;
    this._anchors = this._curves.map((curves, track) => {
      const old = mapping?.[track] ?? track;
      const prior = previous._curves[old];
      const result: Partial<Record<ControlKey, GainEnvelope>> = {};

      if (!prior) {
        return result;
      }

      for (const key of controlKeys) {
        const envelope = curves[key][this._controlIndex(curves[key], through)]!;

        if (envelope.end > through) {
          const oldCurve = prior[key][this._controlIndex(prior[key], from)]!;
          const oldEnvelope = previous._channelEnvelope(old, key, oldCurve, from, cycle);
          result[key] = { start: through, end: envelope.end, from: valueAt(oldEnvelope, from), to: envelope.to };
        }
      }

      return result;
    });
  }

  public capture(active: ControlledNote, localTime: number): MusicalControlValues | undefined {
    const curves = this._curves[active.track];

    if (!active.voice.setExpression || !curves) {
      return undefined;
    }

    const values: { pitchBend?: number; expression?: number; pan?: number } = {};
    let any = false;

    for (let index = 0; index < controlKeys.length; index++) {
      const key = controlKeys[index]!;
      const curve = curves[key];
      const position = this._controlIndex(curve, localTime);

      if (position > 0 || (active.controls & (1 << index)) !== 0) {
        const envelope = this._envelope(active, key, curve[position]!, localTime);
        values[key] = nativeControlValue(key, valueAt(envelope, localTime));
        any = true;
      }
    }

    return any ? values : undefined;
  }

  public initialize(active: ControlledNote, localTime: number, at: number, rate: number, preserved?: MusicalControlValues): void {
    const curves = this._curves[active.track];

    if (!active.voice.setExpression || !curves) {
      return;
    }

    if (preserved) {
      active.controlOverrides = {};

      for (const key of controlKeys) {
        const value = preserved[key];
        const curve = curves[key];
        const envelope = curve[this._controlIndex(curve, localTime)]!;

        if (value !== undefined && envelope.end > localTime) {
          active.controlOverrides[key] = {
            start: localTime,
            end: envelope.end,
            from: key === 'pitchBend' ? 2 ** (value / 12) : value,
            to: envelope.to,
          };
        }
      }
    }

    const values = this.capture(active, localTime);

    if (!values) {
      return;
    }

    active.voice.setExpression(values, at, 0);
    const segment = 60 * rate;

    for (let index = 0; index < controlKeys.length; index++) {
      const key = controlKeys[index]!;

      if (values[key] !== undefined) {
        active.controls |= 1 << index;
      }

      const curve = curves[key];
      const envelope = this._envelope(active, key, curve[this._controlIndex(curve, localTime)]!, localTime);

      if (envelope.end > localTime) {
        const next = envelope.start + (Math.floor((localTime - envelope.start) / segment) + 1) * segment;
        const end = Math.min(envelope.end, next);
        active.voice.setExpression({ [key]: nativeControlValue(key, valueAt(envelope, end)) }, at, (end - localTime) / rate);
      }
    }
  }

  public schedule(
    active: ControlledNote,
    offset: number,
    start: number,
    end: number,
    origin: number,
    rate: number,
    remaining: number,
  ): number {
    if (!active.voice.setExpression) {
      return remaining;
    }

    const segment = 60 * rate;
    const from = start - offset;
    const through = end - offset;

    for (let keyIndex = 0; keyIndex < controlKeys.length; keyIndex++) {
      const key = controlKeys[keyIndex]!;
      const curve = this._curves[active.track]![key];

      for (let index = Math.max(1, this._controlIndex(curve, from)); index < curve.length; index++) {
        const envelope = this._envelope(active, key, curve[index]!, from);

        if (envelope.start >= through) {
          break;
        }

        const first = Math.max(0, Math.ceil((from - envelope.start) / segment - 1e-10));

        for (let chunk = first; ; chunk++) {
          const time = envelope.start + chunk * segment;

          if (time >= through || (chunk > 0 && time >= envelope.end)) {
            break;
          }

          const at = origin + (time + offset) / rate;

          if (time >= from && at > active.attack && at < active.release) {
            if (--remaining < 0) {
              throw new RangeError('Track expression automation exceeds maxEventsPerRefill.');
            }

            const stop = Math.min(envelope.end, time + segment);
            active.voice.setExpression({ [key]: nativeControlValue(key, valueAt(envelope, stop)) }, at, (stop - time) / rate);
            active.controls |= 1 << keyIndex;
          }

          if (envelope.end <= time + segment) {
            break;
          }
        }
      }
    }

    return remaining;
  }

  private _envelope(active: ControlledNote, key: ControlKey, curve: GainEnvelope, time: number): GainEnvelope {
    const override = active.controlOverrides?.[key];

    return override && time >= override.start && curve.start <= override.start && curve.end === override.end
      ? override
      : this._channelEnvelope(active.track, key, curve, time, active.cycle);
  }

  private _channelEnvelope(track: number, key: ControlKey, curve: GainEnvelope, time: number, cycle: number): GainEnvelope {
    const anchor = cycle === this._anchorCycle ? this._anchors[track]?.[key] : undefined;

    return anchor && time >= anchor.start && curve.start <= anchor.start && curve.end === anchor.end ? anchor : curve;
  }

  private _controlIndex(curve: readonly GainEnvelope[], time: number): number {
    let first = 0;
    let last = curve.length;

    while (first < last) {
      const middle = Math.floor((first + last) / 2);

      if (curve[middle]!.start <= time) {
        first = middle + 1;
      } else {
        last = middle;
      }
    }

    return Math.max(0, first - 1);
  }
}
