import { type Destroyable, type PointLike, type Synchronous, Vector } from '@codexo/exojs';

import type { PhysicsBody } from './PhysicsBody';

/** A borrowed producer of a segment in simulation world coordinates. */
export interface SensorSegmentSource {
  /** Overwrite both outputs synchronously. Do not retain the output vectors. */
  sample(start: Vector, end: Vector): Synchronous;
}

/** Construction options for {@link KinematicSensorBinding}. */
export interface KinematicSensorBindingOptions {
  /** Borrowed live kinematic body with at least one collider, all sensors. */
  readonly body: PhysicsBody;
  /** Borrowed source of the already evaluated pose. */
  readonly source: SensorSegmentSource;
}

const validateBody = (body: PhysicsBody): void => {
  if (body.destroyed) {
    throw new Error('KinematicSensorBinding: cannot bind a destroyed body.');
  }

  if (body.type !== 'kinematic') {
    throw new TypeError('KinematicSensorBinding: requires a kinematic body.');
  }

  if (body.colliders.length === 0 || body.colliders.some(collider => !collider.isSensor)) {
    throw new TypeError('KinematicSensorBinding: requires at least one collider, all sensors.');
  }

  if (body._movement !== null) {
    throw new Error("KinematicSensorBinding: disable the body's KinematicMovementComponent before driving its pose.");
  }

  if (body.linearVelocityX !== 0 || body.linearVelocityY !== 0 || body.angularVelocity !== 0) {
    throw new Error('KinematicSensorBinding: requires zero linear and angular velocity; the binding must be the sole pose writer.');
  }
};

const segmentAngle = (start: Readonly<PointLike>, end: Readonly<PointLike>, previousAngle: number): number => {
  if (!Number.isFinite(start.x) || !Number.isFinite(start.y) || !Number.isFinite(end.x) || !Number.isFinite(end.y)) {
    throw new RangeError('KinematicSensorBinding: source.sample must overwrite both endpoints with finite world coordinates.');
  }

  let dx = end.x - start.x;
  let dy = end.y - start.y;

  // Scaling both differences preserves direction when opposite finite
  // endpoints exceed the numeric range on subtraction.
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
    dx = end.x * 0.5 - start.x * 0.5;
    dy = end.y * 0.5 - start.y * 0.5;
  }

  const angle = dx === 0 && dy === 0 ? previousAngle : Math.atan2(dy, dx);

  if (!Number.isFinite(angle)) {
    throw new RangeError('KinematicSensorBinding: a zero-length segment requires a finite body angle.');
  }

  return angle;
};

/**
 * Places a sensor at a world-space segment's midpoint and angle, retaining
 * endpoints for game-owned sweep queries. The collider's authored shape,
 * dimensions and filters are unchanged. No velocity or rotational sweep is
 * inferred from the segment.
 *
 * The caller schedules {@link sync} after its authoritative pose is available:
 * advance history once before physics, then optionally refresh the current
 * endpoints after physics with `advanceHistory: false`. For a source under an
 * interpolated physics node, restore its simulation pose through the existing
 * `PhysicsBinding.sync()` before sampling, or read simulation coordinates
 * directly. This class never evaluates animation or writes a source node.
 *
 * Give the body one pose writer. Active native movement and nonzero velocity
 * are rejected; arbitrary external transform writes cannot be detected. Keep
 * any body-bound presentation node separate from the source attachment.
 *
 * The body and source are borrowed. A detached body is skipped until it joins
 * a world. Destroying this binding releases its borrowed references without
 * ending the body, colliders, source or nodes. Track it with their common
 * owner, for example `scene.track(new KinematicSensorBinding(options))`.
 */
export class KinematicSensorBinding implements Destroyable {
  private _body: PhysicsBody | null;
  private _source: SensorSegmentSource | null;
  private readonly _sampleStart = new Vector();
  private readonly _sampleEnd = new Vector();
  private readonly _midpoint = new Vector();
  private readonly _previousStart = new Vector();
  private readonly _previousEnd = new Vector();
  private readonly _currentStart = new Vector();
  private readonly _currentEnd = new Vector();
  private _hasSample = false;
  private _sampling = false;

  /** Accepts a live unattached body, including one awaiting component activation. */
  public constructor(options: KinematicSensorBindingOptions) {
    validateBody(options.body);

    if (typeof options.source.sample !== 'function') {
      throw new TypeError('KinematicSensorBinding: source.sample must be a synchronous function.');
    }

    this._body = options.body;
    this._source = options.source;
  }

  /** Reused readonly view, initially `(0, 0)`. Copy it to retain a snapshot. */
  public get previousStart(): Readonly<PointLike> {
    return this._previousStart;
  }

  /** Reused readonly view, initially `(0, 0)`. Copy it to retain a snapshot. */
  public get previousEnd(): Readonly<PointLike> {
    return this._previousEnd;
  }

  /** Reused readonly view, initially `(0, 0)`. Copy it to retain a snapshot. */
  public get currentStart(): Readonly<PointLike> {
    return this._currentStart;
  }

  /** Reused readonly view, initially `(0, 0)`. Copy it to retain a snapshot. */
  public get currentEnd(): Readonly<PointLike> {
    return this._currentEnd;
  }

  /**
   * Sample and place the body using its native teleport API. The first success
   * initializes both histories. Later calls with `advanceHistory: true` copy
   * current endpoints to previous; `false` refreshes current only. A zero-length
   * segment keeps the body's angle. Call only once per intended history advance.
   *
   * Returns `false` without sampling for a detached/destroyed body or an ended
   * binding, and if either ends during sampling. Invalid configuration,
   * incomplete/nonfinite samples, promises and recursive calls throw. A source
   * failure never publishes binding-owned pose or history changes; the source
   * remains responsible for its own side effects.
   */
  public sync(options: { readonly advanceHistory: boolean }): boolean {
    if (this._sampling) {
      throw new Error('KinematicSensorBinding: cannot sync recursively while sampling.');
    }

    const body = this._availableBody();
    const source = this._source;

    if (body === null || source === null) {
      return false;
    }

    const advanceHistory = options.advanceHistory;

    if (typeof advanceHistory !== 'boolean') {
      throw new TypeError('KinematicSensorBinding: sync requires an explicit advanceHistory boolean.');
    }

    validateBody(body);
    this._sampling = true;

    try {
      const start = this._sampleStart.set(NaN, NaN);
      const end = this._sampleEnd.set(NaN, NaN);
      const result: unknown = source.sample(start, end);

      if (
        result !== null &&
        (typeof result === 'object' || typeof result === 'function') &&
        typeof (result as PromiseLike<unknown>).then === 'function'
      ) {
        void Promise.resolve(result).catch(() => undefined);

        throw new TypeError('KinematicSensorBinding: source.sample must be synchronous.');
      }

      if (this._availableBody() !== body) {
        return false;
      }

      validateBody(body);

      const angle = segmentAngle(start, end, body.angle);
      const midpoint = this._midpoint.set(start.x * 0.5 + end.x * 0.5, start.y * 0.5 + end.y * 0.5);

      body.setTransform(midpoint, angle);

      if (!this._hasSample) {
        this._previousStart.copy(start);
        this._previousEnd.copy(end);
      } else if (advanceHistory) {
        this._previousStart.copy(this._currentStart);
        this._previousEnd.copy(this._currentEnd);
      }

      this._currentStart.copy(start);
      this._currentEnd.copy(end);
      this._hasSample = true;

      return true;
    } finally {
      this._sampling = false;
    }
  }

  private _availableBody(): PhysicsBody | null {
    const body = this._body;

    return body !== null && !body.destroyed && body.attached ? body : null;
  }

  /**
   * Copy current endpoints to previous after a successful teleport/resync.
   * Does not sample or move the body. No-op before first success or after
   * destruction; throws if called from the source while sampling.
   */
  public resetHistory(): void {
    if (this._sampling) {
      throw new Error('KinematicSensorBinding: cannot reset history while sampling.');
    }

    if (this._body !== null && this._hasSample) {
      this._previousStart.copy(this._currentStart);
      this._previousEnd.copy(this._currentEnd);
    }
  }

  /** End this binding without destroying its borrowed body or source. Safe to repeat. */
  public destroy(): void {
    this._body = null;
    this._source = null;
  }
}
