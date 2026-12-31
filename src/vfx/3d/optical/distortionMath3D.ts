import type { Matrix4 } from '#math/Matrix4';
import type { Vector3Like } from '#math/Vector3';

import { readSpatialNumber } from '#vfx/3d/spatialSampling';

/** Radius of an affine sphere projected onto a unit camera axis. @internal */
export const distortionProjectedRadius3D = (matrix: Matrix4, axis: Vector3Like, radius: number): number => {
  const m = matrix.elements;
  const x = readSpatialNumber(m, 0) * axis.x + readSpatialNumber(m, 1) * axis.y + readSpatialNumber(m, 2) * axis.z;
  const y = readSpatialNumber(m, 4) * axis.x + readSpatialNumber(m, 5) * axis.y + readSpatialNumber(m, 6) * axis.z;
  const z = readSpatialNumber(m, 8) * axis.x + readSpatialNumber(m, 9) * axis.y + readSpatialNumber(m, 10) * axis.z;

  return radius * Math.hypot(x, y, z);
};

/** Gershgorin bound on the largest singular value, including hierarchy-induced shear. @internal */
export const distortionBoundsRadius3D = (matrix: Matrix4, radius: number): number => {
  const m = matrix.elements;
  let maximum = 0;

  for (let row = 0; row < 3; row++) {
    let sum = 0;

    for (let column = 0; column < 3; column++) {
      let dot = 0;

      for (let axis = 0; axis < 3; axis++) {
        dot += readSpatialNumber(m, row * 4 + axis) * readSpatialNumber(m, column * 4 + axis);
      }

      sum += Math.abs(dot);
    }

    maximum = Math.max(maximum, sum);
  }

  return radius * Math.sqrt(maximum);
};

export const validateDistortionNumber3D = (value: number, minimum: number, maximum: number, label: string): number => {
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new RangeError(`Spatial distortion ${label} must be finite and within [${minimum}, ${maximum}].`);
  }

  return value;
};

export const wrapDistortionPhase3D = (phase: number): number => {
  if (!Number.isFinite(phase)) {
    throw new RangeError('Spatial distortion phase must be finite.');
  }

  const period = Math.PI * 2;

  return ((phase % period) + period) % period;
};
