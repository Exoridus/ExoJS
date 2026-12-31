import type { Matrix } from '#math/Matrix';
import { Container } from '#rendering/Container';
import type { RenderNode } from '#rendering/RenderNode';

import { FluidField, validateSource } from '#vfx/FluidField';
import { FluidSource, type FluidSourceOptions } from '#vfx/FluidSource';
import type { EffectParameterValue, EffectProperty, FluidEffectLayer } from './effectDefinition';
import { EffectFormatError } from './EffectFormatError';
import type { EffectLayerContext, EffectLayerRuntime, EffectLayerType } from './EffectLayerType';
import { effectRecord } from './effectValidation';

const sourceKeys = ['radius', 'density', 'temperature', 'velocityX', 'velocityY', 'radialVelocity', 'spin', 'color'];
const impulseKeys = ['at', 'x', 'y', ...sourceKeys];

const checkInjection = (value: unknown, allowed: readonly string[], path: string): Record<string, unknown> => {
  const record = effectRecord(value, path);

  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      throw new EffectFormatError(`${path}.${key}`, 'unknown property');
    }
  }

  try {
    validateSource(new FluidSource(record));
  } catch (error) {
    throw new EffectFormatError(path, error instanceof Error ? error.message : String(error));
  }

  return record;
};

/** Field-domain values for a base injection at local (x, y), scaled by the live rate and speed. */
const place = (base: FluidSource, m: Matrix, x: number, y: number, rate: number, speed: number): FluidSourceOptions => ({
  x: m.a * x + m.b * y + m.x,
  y: m.c * x + m.d * y + m.y,
  radius: base.radius,
  density: base.density * rate,
  temperature: base.temperature * rate,
  velocityX: (m.a * base.velocityX + m.b * base.velocityY) * speed,
  velocityY: (m.c * base.velocityX + m.d * base.velocityY) * speed,
  radialVelocity: base.radialVelocity * speed,
  spin: base.spin * speed,
  color: base.color,
});

class FluidEffectRuntime implements EffectLayerRuntime {
  public readonly node: RenderNode = new Container();
  private readonly _base: FluidSource | null;
  private readonly _source: FluidSource | null;
  private readonly _impulses: ReadonlyArray<readonly [at: number, x: number, y: number, base: FluidSource]>;
  private _field: FluidField | null;
  private _next = 0;
  private _enabled = true;
  private _radius: number | undefined;
  private _rate = 1;
  private _speed = 1;

  public constructor(layer: FluidEffectLayer, field: FluidField) {
    this._impulses = (layer.impulses ?? [])
      .map(impulse => [impulse.at, impulse.x ?? 0, impulse.y ?? 0, new FluidSource(impulse)] as const)
      .sort((a, b) => a[0] - b[0]);
    this._base = layer.source === undefined ? null : new FluidSource(layer.source);
    // Disabled until advance has placed it; the field may step before the first update.
    this._source = layer.source === undefined ? null : new FluidSource({ enabled: false });
    this._field = field;

    if (this._source !== null) {
      try {
        field.addSource(this._source);
      } catch (error) {
        this.node.destroy();

        throw error;
      }
    }
  }

  public get complete(): boolean {
    return this._field === null;
  }

  public advance(_delta: number, elapsed: number, emitting: boolean): void {
    const field = this._field;

    if (field === null) {
      return;
    }

    const m = this.node.getWorldTransform();

    if (!emitting) {
      // The closing step gets one more attempt at impulses that are due; a full queue drops them.
      this._inject(field, m, elapsed, false);
      this._release();

      return;
    }

    if (this._source !== null && this._base !== null) {
      Object.assign(this._source, place(this._base, m, 0, 0, this._rate, this._speed), { enabled: this._enabled });
      this._source.radius = this._radius ?? this._base.radius;
      // Fails this instance now rather than the field's next simulation step.
      validateSource(this._source);
    }

    this._inject(field, m, elapsed, true);
  }

  /** Disabled layers skip due impulses for good; a full pending queue retries them next step unless `retry` is off. */
  private _inject(field: FluidField, m: ReturnType<RenderNode['getWorldTransform']>, elapsed: number, retry: boolean): void {
    let impulse = this._impulses[this._next];

    while (impulse !== undefined && impulse[0] <= elapsed) {
      if (this._enabled && !field.impulse(place(impulse[3], m, impulse[1], impulse[2], this._rate, this._speed)) && retry) {
        break;
      }

      impulse = this._impulses[++this._next];
    }
  }

  public set(property: EffectProperty, value: EffectParameterValue): void {
    if (property === 'enabled' && typeof value === 'boolean') {
      this._enabled = value;
    } else if (property === 'radius' && typeof value === 'number') {
      this._radius = value;
    } else if ((property === 'rate' || property === 'speed') && typeof value === 'number' && value >= 0 && value <= 1000) {
      this[property === 'rate' ? '_rate' : '_speed'] = value;
    } else {
      throw new EffectFormatError(`binding.${property}`, 'unsupported fluid property');
    }
  }

  public destroy(): void {
    this._release();
    this.node.destroy();
  }

  private _release(): void {
    if (this._source !== null) {
      this._field?.removeSource(this._source);
    }

    this._field = null;
  }
}

/** Options for {@link FluidEffectLayerType}. */
export interface FluidEffectLayerTypeOptions {
  /**
   * Receives the source and impulses of every layer that names no `field` resource. The caller owns
   * the field, updates and renders it, and destroys it after the instances that use it; its domain
   * must be world coordinates, since injections follow the layer's world transform.
   */
  readonly field?: FluidField;
}

/**
 * Runtime for the built-in `fluid` layer: register it in VisualEffectOptions.layerTypes or a
 * VisualEffectAssetType. A layer completes when its window closes; injected density stays in the
 * caller's field. Each persistent source uses one of the field's 32 source slots. `rate` scales
 * injected density and temperature, `speed` injected velocities, and `radius` overrides the
 * persistent source radius. Fluid layers are stateful and reject seek.
 */
export class FluidEffectLayerType implements EffectLayerType<FluidEffectLayer> {
  public readonly type = 'fluid';
  public readonly analytic = false;
  private readonly _field: FluidField | undefined;

  public constructor(options: FluidEffectLayerTypeOptions = {}) {
    this._field = options.field;
  }

  public validate(data: Readonly<Record<string, unknown>>): void {
    const impulses = data.impulses ?? [];

    if (!Array.isArray(impulses) || impulses.length > 256) {
      throw new EffectFormatError('impulses', 'expected an array with at most 256 entries');
    }

    if (data.source === undefined && impulses.length === 0) {
      throw new EffectFormatError('fluid', 'expected a source or impulses');
    }

    if (data.source !== undefined) {
      checkInjection(data.source, sourceKeys, 'source');
    }

    for (const [index, impulse] of impulses.entries()) {
      const at = checkInjection(impulse, impulseKeys, `impulses[${index}]`).at;

      if (typeof at !== 'number' || !(at >= 0 && at <= 86400)) {
        throw new EffectFormatError(`impulses[${index}].at`, 'expected seconds in [0, 86400]');
      }
    }
  }

  public instantiate(layer: FluidEffectLayer, context: EffectLayerContext): EffectLayerRuntime {
    const field = layer.field === undefined ? this._field : context.resources.get(layer.field);

    if (!(field instanceof FluidField)) {
      throw new EffectFormatError('field', 'expected a FluidField resource or a registered field');
    }

    return new FluidEffectRuntime(layer, field);
  }
}
