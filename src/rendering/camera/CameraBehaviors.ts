import type { Seconds } from '#core/units';
import type { Rectangle } from '#math/Rectangle';
import { clamp, degreesToRadians, TAU, trimRotation } from '#math/utils';

import type { CameraBehavior, CameraBehaviorApply, CameraBehaviorPhase } from './CameraBehavior';
import type { CameraState } from './CameraState';

const poseKeys = ['x', 'y', 'rotation', 'zoom'] as const;

const behavior = (phase: CameraBehaviorPhase, apply: CameraBehaviorApply): CameraBehavior => Object.freeze({ phase, create: () => apply });

const requireFinite = (value: number, name: string, min = -Infinity): void => {
  if (!Number.isFinite(value) || value < min) {
    throw new RangeError(`Camera ${name} must be a finite number greater than or equal to ${min}.`);
  }
};

const closestAngle = (current: number, target: number): number => current + (trimRotation(target - current + 180) - 180);

const boundedCenter = (center: number, start: number, end: number, extent: number): number => {
  const min = start + extent;
  const max = end - extent;

  return min <= max ? clamp(center, min, max) : start / 2 + end / 2;
};

/** Common operations for assembling a {@link CameraRig}. */
export const CameraBehaviors = {
  /** Shift the tracked center by a fixed world-space offset. */
  offset(x: number, y: number): CameraBehavior {
    requireFinite(x, 'offset x');
    requireFinite(y, 'offset y');

    return behavior('framing', (pose, { target }) => {
      if (target === null) {
        return;
      }

      pose.x += x;
      pose.y += y;
    });
  },

  /** Place the framed point at normalized viewport coordinates, measured from the top left. */
  screenAnchor(x: number, y: number): CameraBehavior {
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) {
      throw new RangeError('Camera screen anchor coordinates must be within [0, 1].');
    }

    return behavior('framing', (pose, { target, width, height }) => {
      if (target === null) {
        return;
      }

      const radians = degreesToRadians(pose.rotation);
      const cos = Math.cos(radians);
      const sin = Math.sin(radians);
      const dx = ((x - 0.5) * width) / pose.zoom;
      const dy = ((y - 0.5) * height) / pose.zoom;

      pose.x -= dx * cos - dy * sin;
      pose.y -= dx * sin + dy * cos;
    });
  },

  /** Keep the framed point inside a centered rectangle sized in unzoomed view units. */
  deadZone(width: number, height: number): CameraBehavior {
    requireFinite(width, 'dead zone width', 0);
    requireFinite(height, 'dead zone height', 0);

    return behavior('framing', (pose, { target, base }) => {
      if (target === null) {
        return;
      }

      const radians = degreesToRadians(pose.rotation);
      const cos = Math.cos(radians);
      const sin = Math.sin(radians);
      const halfWidth = width / (2 * pose.zoom);
      const halfHeight = height / (2 * pose.zoom);
      const dx = pose.x - base.x;
      const dy = pose.y - base.y;
      const screenX = dx * cos + dy * sin;
      const screenY = -dx * sin + dy * cos;
      const excessX = screenX - clamp(screenX, -halfWidth, halfWidth);
      const excessY = screenY - clamp(screenY, -halfHeight, halfHeight);

      pose.x = base.x + excessX * cos - excessY * sin;
      pose.y = base.y + excessX * sin + excessY * cos;
    });
  },

  /** Predict the target's future position from consecutive samples, optionally limiting the world-space lead. */
  lookAhead(duration: Seconds, maxDistance = Infinity): CameraBehavior {
    requireFinite(duration, 'look-ahead duration', 0);

    if (maxDistance !== Infinity) {
      requireFinite(maxDistance, 'look-ahead distance', 0);
    }

    return Object.freeze({
      phase: 'framing',
      create(): CameraBehaviorApply {
        let previousX = 0;
        let previousY = 0;
        let hasSample = false;

        return (pose, { target, delta }) => {
          if (target === null) {
            hasSample = false;

            return;
          }

          if (hasSample && delta > 0) {
            const dx = target.x - previousX;
            const dy = target.y - previousY;
            const distance = Math.hypot(dx, dy);

            if (distance > 0) {
              const factor = Math.min(duration / delta, maxDistance / distance);

              pose.x += dx * factor;
              pose.y += dy * factor;
            }
          }

          previousX = target.x;
          previousY = target.y;
          hasSample = true;
        };
      },
    });
  },

  /**
   * Fit all available targets around the framed center. Padding is in world units on each side.
   * The zoom cap avoids magnifying tightly grouped targets without limit. Defaults to `1`.
   */
  autoFrame(padding = 0, maxZoom = 1): CameraBehavior {
    requireFinite(padding, 'frame padding', 0);
    requireFinite(maxZoom, 'frame zoom cap', 0.0001);

    return behavior('framing', (pose, { targets, width, height }) => {
      if (targets.length === 0 || width <= 0 || height <= 0) {
        return;
      }

      const radians = degreesToRadians(pose.rotation);
      const cos = Math.cos(radians);
      const sin = Math.sin(radians);
      let extentX = 0;
      let extentY = 0;

      for (const target of targets) {
        const dx = target.x - pose.x;
        const dy = target.y - pose.y;

        extentX = Math.max(extentX, Math.abs(dx * cos + dy * sin));
        extentY = Math.max(extentY, Math.abs(-dx * sin + dy * cos));
      }

      pose.zoom = clamp(Math.min(width / (2 * (extentX + padding)), height / (2 * (extentY + padding))), 0.0001, maxZoom);
    });
  },

  /** Close half the difference to a stationary desired pose after each half-life. A zero half-life snaps. */
  damping(halfLife: Seconds): CameraBehavior {
    requireFinite(halfLife, 'damping half-life', 0);

    return behavior('motion', (pose, { base, delta }) => {
      if (halfLife === 0) {
        return;
      }

      const alpha = -Math.expm1((-Math.LN2 * delta) / halfLife);

      for (const key of poseKeys) {
        const start = base[key];
        const end = key === 'rotation' ? closestAngle(start, pose.rotation) : pose[key];

        pose[key] = start + (end - start) * alpha;
      }
    });
  },

  /** Move toward the desired pose with a critically damped spring at the given frequency in Hz. */
  spring(frequency: number): CameraBehavior {
    requireFinite(frequency * TAU, 'spring angular frequency', Number.MIN_VALUE);
    const rate = frequency * TAU;

    return Object.freeze({
      phase: 'motion',
      create(): CameraBehaviorApply {
        const velocity: CameraState = { x: 0, y: 0, rotation: 0, zoom: 0 };

        return (pose, { base, delta }) => {
          const t = rate * delta;
          const decay = Math.exp(-t);

          for (const key of poseKeys) {
            if (decay === 0) {
              velocity[key] = 0;

              continue;
            }

            const start = base[key];
            const end = key === 'rotation' ? closestAngle(start, pose.rotation) : pose[key];
            const error = start - end;
            const movement = velocity[key] * delta;

            // Closed-form critical damping keeps the same trajectory when a fixed goal's time step is subdivided.
            pose[key] = end + (error * (1 + t) + movement) * decay;
            velocity[key] = (velocity[key] * (1 - t) - rate * error * t) * decay;
          }

          if (pose.zoom < 0.0001) {
            pose.zoom = 0.0001;
            velocity.zoom = 0;
          }
        };
      },
    });
  },

  /** Clamp the camera zoom. Place before world bounds so they use the clamped zoom. */
  zoomLimits(min: number, max: number): CameraBehavior {
    requireFinite(min, 'minimum zoom', 0.0001);
    requireFinite(max, 'maximum zoom', min);

    return behavior('constraint', pose => {
      pose.zoom = clamp(pose.zoom, min, max);
    });
  },

  /** Keep the selected world coordinates at their incoming values. */
  axisLock(axis: 'x' | 'y' | 'both'): CameraBehavior {
    return behavior('constraint', (pose, { base }) => {
      if (axis !== 'y') {
        pose.x = base.x;
      }

      if (axis !== 'x') {
        pose.y = base.y;
      }
    });
  },

  /**
   * Keep the rotated visible area inside a fixed world rectangle. An axis centers when the view is too large to fit.
   * The rectangle is sampled when creating the behavior.
   */
  bounds({ x, y, width: boundsWidth, height: boundsHeight }: Pick<Rectangle, 'x' | 'y' | 'width' | 'height'>): CameraBehavior {
    requireFinite(x, 'bounds x');
    requireFinite(y, 'bounds y');
    requireFinite(boundsWidth, 'bounds width', 0);
    requireFinite(boundsHeight, 'bounds height', 0);
    const right = x + boundsWidth;
    const bottom = y + boundsHeight;

    return behavior('constraint', (pose, { width, height }) => {
      const radians = degreesToRadians(pose.rotation);
      const cos = Math.abs(Math.cos(radians));
      const sin = Math.abs(Math.sin(radians));
      const halfWidth = (width * cos + height * sin) / (2 * pose.zoom);
      const halfHeight = (width * sin + height * cos) / (2 * pose.zoom);

      pose.x = boundedCenter(pose.x, x, right, halfWidth);
      pose.y = boundedCenter(pose.y, y, bottom, halfHeight);
    });
  },

  /** Add a transient world-space offset to the rendered pose. Keep the callback stateless to share its rig safely. */
  effect(apply: CameraBehaviorApply): CameraBehavior {
    return behavior('effect', apply);
  },
} as const;
