import type { Box3 } from '@codexo/exojs/math';

import type { Geometry3D } from './Geometry3D';
import type { Material3D } from './Material3D';
import type { SpatialInstanceInit } from './spatialTypes';

const maximumFloat = 3.402823466e38;
/** Every component of a vector at or below this squared length fits packed GPU storage; NaN never compares. */
export const storableLengthSquared = 1e76;

/**
 * Squared magnitude up to which a record can also be composed on the GPU: with a parent below its own limit, no
 * component of the product leaves float storage.
 */
export const composableLengthSquared = 1e40;
/** The matching limit for a parent matrix, including its translation. */
export const composableParentLengthSquared = 1e30;

/** False for NaN, infinities and doubles that would overflow packed GPU storage. */
export const isStorable = (x: number, y: number, z: number): boolean =>
  x * x + y * y + z * z <= storableLengthSquared ||
  (Math.abs(x) <= maximumFloat && Math.abs(y) <= maximumFloat && Math.abs(z) <= maximumFloat);

export const assertStorable = (value: number): void => {
  if (!(Math.abs(value) <= maximumFloat)) {
    throw new RangeError('Instance values must fit finite GPU float storage.');
  }
};

export const assertAffine = (value: ArrayLike<number>): void => {
  if (value.length < 16 || value[3] !== 0 || value[7] !== 0 || value[11] !== 0 || value[15] !== 1) {
    throw new RangeError('Instances require an affine Matrix4.');
  }
};

export const assertInstanceMatrix = (value: ArrayLike<number>): void => {
  assertAffine(value);

  if (
    !(
      isStorable(value[0] ?? NaN, value[1] ?? NaN, value[2] ?? NaN) &&
      isStorable(value[4] ?? NaN, value[5] ?? NaN, value[6] ?? NaN) &&
      isStorable(value[8] ?? NaN, value[9] ?? NaN, value[10] ?? NaN) &&
      isStorable(value[12] ?? NaN, value[13] ?? NaN, value[14] ?? NaN)
    )
  ) {
    throw new RangeError('Instance values must fit finite GPU float storage.');
  }
};

const assertTuple = (value: readonly number[], label: string): void => {
  if (!Array.isArray(value) || value.length !== 4) {
    throw new RangeError(`Instance ${label} must contain exactly four components.`);
  }

  for (let index = 0; index < 4; index++) {
    const component: unknown = value[index];

    if (typeof component !== 'number') {
      throw new RangeError(`Instance ${label} components must be numbers.`);
    }

    assertStorable(component);
  }
};

const assertMetadata = (init: SpatialInstanceInit, material: Material3D): void => {
  if (init.texSlot !== undefined && (!Number.isInteger(init.texSlot) || init.texSlot < 0 || init.texSlot >= 2048)) {
    throw new RangeError('Invalid instance texture slot.');
  }

  const flags = init.flags ?? material.flags;

  if (!Number.isInteger(flags) || flags < 0 || flags > 63) {
    throw new RangeError('Invalid instance flags.');
  }

  const emissive = init.emissive ?? material.emissive;
  const specular = init.specular ?? material.specular;
  assertStorable(emissive);
  assertStorable(specular);

  if (emissive < 0) {
    throw new RangeError('Invalid instance emission.');
  }

  if (specular < 0) {
    throw new RangeError('Invalid instance specular strength.');
  }

  if (init.userId !== undefined && !Number.isSafeInteger(init.userId)) {
    throw new RangeError('Instance userId must be a safe integer.');
  }
};

export const assertInstanceInit = (init: SpatialInstanceInit, material: Material3D): void => {
  if (init.color !== undefined) {
    assertTuple(init.color, 'color');

    if (init.color[0] < 0 || init.color[1] < 0 || init.color[2] < 0 || init.color[3] < 0 || init.color[3] > 1) {
      throw new RangeError('Invalid instance color.');
    }
  }

  if (init.uvRect !== undefined) {
    assertTuple(init.uvRect, 'UV rectangle');
  }

  if (init.billboardRoll !== undefined && !Number.isFinite(init.billboardRoll)) {
    throw new RangeError('Billboard roll must be finite.');
  }

  assertMetadata(init, material);
};

export const instanceMaximum = (maximum = 1_048_576): number => {
  if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 16_777_216) {
    throw new RangeError('Invalid spatial instance maximum capacity.');
  }

  return maximum;
};

export const assertInstanceResources = (geometry: Geometry3D, material?: Material3D): void => {
  if (geometry.destroyed || material?.destroyed === true) {
    throw new Error('Instances require live geometry and material.');
  }
};

export const assertInstanceBounds = (bounds: Box3): void => {
  const { min, max } = bounds;

  if (
    bounds.empty ||
    !Number.isFinite(min.x) ||
    !Number.isFinite(min.y) ||
    !Number.isFinite(min.z) ||
    !Number.isFinite(max.x) ||
    !Number.isFinite(max.y) ||
    !Number.isFinite(max.z)
  ) {
    throw new RangeError('Instance world bounds require a finite, nonempty envelope.');
  }
};

export const assertInstanceColor = (r: number, g: number, b: number, a: number): void => {
  assertStorable(r);
  assertStorable(g);
  assertStorable(b);
  assertStorable(a);

  if (r < 0 || g < 0 || b < 0 || a < 0 || a > 1) {
    throw new RangeError('Invalid linear instance color.');
  }
};

export const assertInstanceMaterialMeta = (textureSlot: number, flags: number, emissive: number, specular: number): void => {
  if (!Number.isInteger(textureSlot) || textureSlot < 0 || textureSlot >= 2048 || !Number.isInteger(flags) || flags < 0 || flags > 63) {
    throw new RangeError('Invalid spatial texture slot or instance flags.');
  }

  assertStorable(emissive);
  assertStorable(specular);

  if (emissive < 0 || specular < 0) {
    throw new RangeError('Material strength must be nonnegative.');
  }
};
