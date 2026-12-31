import { Bounds } from '#math/Bounds';
import type { PointLike } from '#math/PointLike';
import type { ReadonlyRectangle } from '#math/Rectangle';

import type { Light } from '#lighting/2d/lights/Light';
import { DirectionalLight } from '#lighting/2d/lights/DirectionalLight';
import { outsideShadowReach, shadowBlockSize } from '#lighting/2d/occluders/shadowMap';

export interface ShadowRowState {
  row: number;
  x: number;
  y: number;
  axisX: number;
  axisY: number;
  radius: number;
  geometryRevision: number;
  epoch: number;
}

export interface SunShadowRowState {
  row: number;
  alongX: number;
  alongY: number;
  spanMin: number;
  spanSize: number;
  depthMin: number;
  depthSpan: number;
  geometryRevision: number;
  epoch: number;
}

export interface SunShadowRange extends Omit<SunShadowRowState, 'row' | 'geometryRevision' | 'epoch'> {
  acrossX: number;
  acrossY: number;
  centerX: number;
  centerY: number;
  halfWidth: number;
  halfHeight: number;
}

const sunRange: SunShadowRange = {
  alongX: 1,
  alongY: 0,
  acrossX: 0,
  acrossY: 1,
  centerX: 0,
  centerY: 0,
  halfWidth: 1,
  halfHeight: 1,
  spanMin: 0,
  spanSize: 1,
  depthMin: 0,
  depthSpan: 1,
};

/** Count only rows the directional pass will write. */
export const activeSunCount = (lights: readonly Light[]): number => {
  let count = 0;

  for (const light of lights) {
    if (light instanceof DirectionalLight && light.enabled && light.intensity > 0) {
      count++;
    }
  }

  return count;
};

/** Project the visible world box onto a sun's travel/across axes. Scratch lasts until the next call. */
export const sunShadowRange = (view: ReadonlyRectangle, direction: PointLike): SunShadowRange => {
  sunRange.halfWidth = Math.max(1, view.width) / 2;
  sunRange.halfHeight = Math.max(1, view.height) / 2;
  sunRange.centerX = view.left + sunRange.halfWidth;
  sunRange.centerY = view.top + sunRange.halfHeight;
  sunRange.alongX = direction.x;
  sunRange.alongY = direction.y;
  sunRange.acrossX = -direction.y;
  sunRange.acrossY = direction.x;

  // An axis-aligned box's extent on an arbitrary axis is the sum of its sides' projections.
  const acrossReach = Math.abs(sunRange.acrossX) * sunRange.halfWidth + Math.abs(sunRange.acrossY) * sunRange.halfHeight;
  const alongReach = Math.abs(direction.x) * sunRange.halfWidth + Math.abs(direction.y) * sunRange.halfHeight;

  sunRange.spanMin = sunRange.acrossX * sunRange.centerX + sunRange.acrossY * sunRange.centerY - acrossReach;
  sunRange.spanSize = 2 * acrossReach;
  sunRange.depthMin = direction.x * sunRange.centerX + direction.y * sunRange.centerY - alongReach;
  sunRange.depthSpan = 2 * alongReach;

  return sunRange;
};

/**
 * Drop every light that was not written in pass `epoch`. A light's samples are
 * all claimed in the same pass, so its first one dates them all.
 */
export const removeStaleShadowRows = <T extends { epoch: number }>(rows: Map<Light, T | readonly T[]>, epoch: number): void => {
  for (const [light, state] of rows) {
    const first = Array.isArray(state) ? (state[0] as T | undefined) : (state as T);

    if (first?.epoch !== epoch) {
      rows.delete(light);
    }
  }
};

/**
 * Record `states[sample]` as built for this row, origin, axis, reach and
 * geometry in pass `epoch`, and answer whether the row has to be rebuilt:
 * changes outside an aligned row's reach cannot affect its depths.
 */
export const claimShadowRow = (
  states: ShadowRowState[],
  sample: number,
  row: number,
  x: number,
  y: number,
  axisX: number,
  axisY: number,
  radius: number,
  geometry: ShadowGeometryRevision,
  epoch: number,
): boolean => {
  const geometryRevision = geometry.current;
  const state = states[sample];

  if (state === undefined) {
    states[sample] = { row, x, y, axisX, axisY, radius, geometryRevision, epoch };

    return true;
  }

  state.epoch = epoch;

  // Only the last edit has bounds. Rotated rows keep the original light-space rejection test.
  if (
    state.row === row &&
    state.x === x &&
    state.y === y &&
    state.axisX === axisX &&
    state.axisY === axisY &&
    state.radius === radius &&
    (state.geometryRevision === geometryRevision ||
      (state.geometryRevision === geometryRevision - 1 && axisX === 1 && axisY === 0 && outsideShadowReach(geometry.changed, x, y, radius)))
  ) {
    state.geometryRevision = geometryRevision;

    return false;
  }

  state.row = row;
  state.x = x;
  state.y = y;
  state.axisX = axisX;
  state.axisY = axisY;
  state.radius = radius;
  state.geometryRevision = geometryRevision;

  return true;
};

/** Record a directional row's view-relative range and answer whether its depth samples changed. */
export const claimSunShadowRow = (
  states: Map<Light, SunShadowRowState>,
  light: Light,
  row: number,
  range: SunShadowRange,
  geometryRevision: number,
  epoch: number,
): boolean => {
  const state = states.get(light);
  const { alongX, alongY, spanMin, spanSize, depthMin, depthSpan } = range;

  if (state === undefined) {
    states.set(light, { row, alongX, alongY, spanMin, spanSize, depthMin, depthSpan, geometryRevision, epoch });

    return true;
  }

  state.epoch = epoch;

  if (
    state.row === row &&
    state.alongX === alongX &&
    state.alongY === alongY &&
    state.spanMin === spanMin &&
    state.spanSize === spanSize &&
    state.depthMin === depthMin &&
    state.depthSpan === depthSpan &&
    state.geometryRevision === geometryRevision
  ) {
    return false;
  }

  state.row = row;
  state.alongX = alongX;
  state.alongY = alongY;
  state.spanMin = spanMin;
  state.spanSize = spanSize;
  state.depthMin = depthMin;
  state.depthSpan = depthSpan;
  state.geometryRevision = geometryRevision;

  return true;
};

/**
 * The revision of a segment buffer's contents: it stays put while the count
 * and the first `count * 4` floats match the previous call, and increments
 * when either differs. `clear` drops the retained capacity and resets it.
 */
export class ShadowGeometryRevision {
  public readonly changed = new Bounds();
  public readonly blocks: Bounds[] = [];
  private _segments = new Float32Array(0);
  private _segmentCount = -1;
  private _revision = 0;

  public get current(): number {
    return this._revision;
  }

  public update(segments: Float32Array, count: number): number {
    const length = count * 4;
    const stride = shadowBlockSize * 4;
    const previous = this._segments;
    const resized = count !== this._segmentCount;

    if (previous.length < length) {
      this._segments = new Float32Array(Math.max(length, previous.length * 2, 256 * 4));
    }

    this.changed.reset();

    for (let start = 0; start < length; start += stride) {
      const end = Math.min(start + stride, length);

      if (!resized) {
        let index = start;

        while (index < end && previous[index] === segments[index]) {
          index++;
        }

        if (index === end) {
          continue;
        }
      }

      // Keep consecutive polygon edges together without assuming any particular topology.
      const block = (this.blocks[start / stride] ??= new Bounds());

      if (!resized) {
        this.changed.addCoords(block.minX, block.minY).addCoords(block.maxX, block.maxY);
      }

      block.reset();

      for (let at = start; at < end; at += 2) {
        const x = segments[at] ?? NaN;
        const y = segments[at + 1] ?? NaN;

        this._segments[at] = x;
        this._segments[at + 1] = y;
        block.addCoords(x, y);
      }

      this.changed.addCoords(block.minX, block.minY).addCoords(block.maxX, block.maxY);
    }

    if (resized) {
      this.changed.addCoords(-Infinity, -Infinity).addCoords(Infinity, Infinity);
    }

    if (!this.changed.isEmpty) {
      this._revision++;
    }

    this._segmentCount = count;

    return this._revision;
  }

  public clear(): void {
    this._segments = new Float32Array(0);
    this.blocks.length = 0;
    this._segmentCount = -1;
    this._revision = 0;
  }
}
