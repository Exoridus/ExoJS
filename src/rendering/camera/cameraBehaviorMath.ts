import { trimRotation } from '#math/utils';

export const poseKeys = ['x', 'y', 'rotation', 'zoom'] as const;

export const requireFinite = (value: number, name: string, min = -Infinity): void => {
  if (!Number.isFinite(value) || value < min) {
    throw new RangeError(`Camera ${name} must be a finite number greater than or equal to ${min}.`);
  }
};

export const closestAngle = (current: number, target: number): number => current + (trimRotation(target - current + 180) - 180);
