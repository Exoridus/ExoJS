import type { ReadonlyRectangle } from '@codexo/exojs/math';

import { OccluderField } from './OccluderField';
import type { OccluderSource, OccluderTransmission } from './OccluderSource';

/** Two RGBA texels per sheet: endpoints, then linear RGB transmission. @internal */
export const transmissionStride = 8;

// shortcut: direct per-fragment ray tests are for a small number of panes. Add a spatial index before increasing this bound.
export const maxTransmissionSegments = 64;

/** Adds the opt-in thin sheet stream without retaining its code in opaque-only lighting models. @internal */
export class TransmissionOccluderField extends OccluderField {
  private _transmissionSegments: Float32Array | undefined;
  public transmissionCount = 0;

  public get transmissionSegments(): Float32Array {
    return (this._transmissionSegments ??= new Float32Array(maxTransmissionSegments * transmissionStride));
  }

  public override collect(sources: readonly OccluderSource[], bounds: ReadonlyRectangle): void {
    this.transmissionCount = 0;
    super.collect(sources, bounds);
  }

  public override clear(): void {
    this.transmissionCount = 0;
    super.clear();
  }

  public addTransmissionSegment(x1: number, y1: number, x2: number, y2: number, transmission: OccluderTransmission): void {
    const [red, green, blue] = transmission;

    if (!Number.isFinite(x1 + y1 + x2 + y2) || !(red >= 0 && red <= 1 && green >= 0 && green <= 1 && blue >= 0 && blue <= 1)) {
      throw new RangeError('A thin filter needs finite endpoints and RGB multipliers in [0, 1].');
    }

    if ((x1 === x2 && y1 === y2) || (red === 1 && green === 1 && blue === 1)) {
      return;
    }

    if (this.transmissionCount === maxTransmissionSegments) {
      throw new RangeError('Too many thin filters in one lightmap.');
    }

    const offset = this.transmissionCount * transmissionStride;
    const data = this.transmissionSegments;
    data[offset] = x1;
    data[offset + 1] = y1;
    data[offset + 2] = x2;
    data[offset + 3] = y2;
    data[offset + 4] = red;
    data[offset + 5] = green;
    data[offset + 6] = blue;
    this.transmissionCount++;
  }
}
