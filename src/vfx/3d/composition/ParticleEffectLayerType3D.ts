import { Color } from '#core/Color';
import { Vector3 } from '#math/Vector3';
import { Geometry3D } from '#rendering/3d/Geometry3D';

import { ParticleColliders3D } from '#vfx/3d/collision/ParticleColliders3D';
import { MorphToShape3D } from '#vfx/3d/MorphToShape3D';
import { ParticleShape3D } from '#vfx/3d/ParticleShape3D';
import { ParticleSystem3D } from '#vfx/3d/ParticleSystem3D';
import type { ParticleEmission3D, ParticleSystemOptions3D } from '#vfx/3d/particleTypes3D';

import type { EffectParameterValue, EffectProperty } from '#vfx/composition/effectDefinition';
import type { ParticleEffectEmission3D, ParticleEffectLayer3D } from './effectDefinition3D';
import { EffectFormatError } from '#vfx/composition/EffectFormatError';
import type { EffectLayerContext3D, EffectLayerRuntime3D, EffectLayerType3D } from './EffectLayerType3D';
import { normalizeParticleLayer3D } from './effectValidation3D';

const mix = (seed: number, index: number): number => {
  let value = (seed ^ Math.imul(index + 1, 0x9e3779b9)) >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b);

  return (value ^ (value >>> 16)) >>> 0;
};

const borrowed = <T>(
  name: string | undefined,
  resources: ReadonlyMap<string, object>,
  type: abstract new (...args: never[]) => T,
): T | undefined => {
  if (name === undefined) {
    return undefined;
  }

  const resource = resources.get(name);

  if (!(resource instanceof type)) {
    throw new EffectFormatError(`resources.${name}`, `expected a borrowed ${type.name}`);
  }

  return resource;
};

class ParticleEffectRuntime3D implements EffectLayerRuntime3D {
  public readonly node: ParticleSystem3D;
  private readonly _seed: number;
  private readonly _layer: ParticleEffectLayer3D;
  private readonly _color: Color;
  private readonly _velocity = new Vector3();
  private _rate: number;
  private _size: number;
  private _speed = 1;
  private _radius: number;
  private _opacity: number;
  private _enabled = true;
  private _stopped = false;
  private _burst = true;
  private _accumulator = 0;
  private _command = 0;
  private _next = 0;

  public constructor(layer: ParticleEffectLayer3D, context: EffectLayerContext3D) {
    this._layer = layer;
    this._seed = context.seed;
    this._rate = layer.rate ?? 0;
    this._size = layer.size ?? 0.1;
    this._radius = layer.radius ?? 0;
    this._color = Color.fromHex(layer.tint ?? '#ffffff');
    this._opacity = layer.opacity ?? 1;
    const texture = layer.texture === undefined ? undefined : context.textures.get(layer.texture);

    if (layer.texture !== undefined && texture === undefined) {
      throw new EffectFormatError(`resources.${layer.texture}`, 'prepare the borrowed texture before playback');
    }

    const shape = borrowed(layer.shape, context.resources, ParticleShape3D);
    const morph = borrowed(layer.morph, context.resources, MorphToShape3D);
    const geometry = borrowed(layer.geometry, context.resources, Geometry3D);
    const colliders = borrowed(layer.colliders, context.resources, ParticleColliders3D);
    const {
      type: _type,
      space,
      tint: _tint,
      rate: _rate,
      burst: _burst,
      emissions: _emissions,
      events: _events,
      shape: _shape,
      morph: _morph,
      geometry: _geometry,
      colliders: _colliders,
      texture: _texture,
      radius: _radius,
      spread: _spread,
      ...options
    } = layer;
    const config: ParticleSystemOptions3D = {
      ...options,
      capacity: layer.capacity ?? 4096,
      ...(space === undefined ? {} : { simulationSpace: space }),
      color: this._color.toRgb(),
      opacity: this._opacity * this._color.a,
      seed: context.seed,
      ...(texture === undefined ? {} : { texture }),
      ...(shape === undefined ? {} : { shape }),
      ...(morph === undefined ? {} : { morph }),
      ...(geometry === undefined ? {} : { geometry }),
      ...(colliders === undefined ? {} : { colliders }),
    };
    this.node = new ParticleSystem3D(config);
  }

  public get complete(): boolean {
    return this._stopped && !this.node.hasParticles;
  }

  public advance(delta: number, elapsed: number, emitting: boolean): void {
    if (!emitting) {
      this._stopped = true;
    }

    if (this._burst) {
      this._burst = false;

      if (emitting && this._enabled) {
        this._emit(this._layer.burst ?? 0);
      }
    }

    let cursor = elapsed - delta;
    const emissions = this._layer.emissions ?? [];

    while (!this._stopped && this._next < emissions.length) {
      const command = emissions[this._next];

      if (command === undefined || command.at > elapsed + 1e-12) {
        break;
      }

      this._next++;
      const boundary = Math.max(cursor, Math.min(elapsed, command.at));
      this._advance(boundary - cursor, emitting);
      cursor = boundary;

      if (this._enabled) {
        this._emit(command.count, command);
      }
    }

    this._advance(Math.max(0, elapsed - cursor), emitting);
  }

  public set(property: EffectProperty, value: EffectParameterValue): void {
    if (property === 'tint' && value instanceof Color) {
      this._color.copy(value);

      return;
    }

    if (property === 'enabled' && typeof value === 'boolean') {
      this._enabled = value;

      return;
    }

    const maximum = property === 'opacity' ? 1 : 1e6;

    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > maximum) {
      throw new EffectFormatError(`binding.${property}`, `expected a finite number in [0, ${maximum}]`);
    }

    if (property === 'rate') {
      this._rate = value;
    } else if (property === 'size') {
      this._size = value;
    } else if (property === 'speed') {
      this._speed = value;
    } else if (property === 'radius') {
      this._radius = value;
    } else if (property === 'opacity') {
      this._opacity = value;
    } else {
      throw new EffectFormatError(`binding.${property}`, 'unsupported spatial particle property');
    }
  }

  public trigger(event: string): boolean {
    const count = this._layer.events?.[event];

    if (this._stopped || !this._enabled || count === undefined || !Object.hasOwn(this._layer.events ?? {}, event)) {
      return false;
    }

    this._emit(count);

    return true;
  }

  public destroy(): void {
    this.node.destroy();
  }

  private _advance(delta: number, emitting: boolean): void {
    if (delta > 0) {
      if (emitting && this._enabled && this._rate > 0) {
        this._accumulator += this._rate * delta;
        const count = Math.floor(this._accumulator + 1e-9);
        this._accumulator = Math.max(0, this._accumulator - count);
        this._emit(count);
      }

      this.node.update(delta);
    }
  }

  private _emissionColor(tint: string | undefined): Color {
    return tint === undefined ? this._color : Color.fromHex(tint);
  }

  private _emit(count: number, command?: ParticleEffectEmission3D): void {
    if (count === 0) {
      return;
    }

    const velocity = command?.velocity ?? this._layer.velocity ?? { x: 0, y: 0, z: 0 };
    this._velocity.copy(velocity).multiplyScalar(this._speed);
    const color = this._emissionColor(command?.tint);
    const emission: ParticleEmission3D = {
      ...(command?.position === undefined ? {} : { position: command.position }),
      velocity: this._velocity,
      lifetime: command?.lifetime ?? this._layer.lifetime ?? 2,
      size: command?.size ?? this._size,
      color: color.toRgb(),
      opacity: (command?.opacity ?? this._opacity) * color.a,
      seed: command?.seed ?? mix(this._seed, this._command++),
      ...(command?.emitterId === undefined ? {} : { emitterId: command.emitterId }),
      radius: this._radius,
      spread: this._layer.spread ?? 0,
    };
    this.node.emit(count, emission);
  }
}

/** Optional native spatial particle layer for VisualEffect3D definitions and .vfx.json assets. */
export class ParticleEffectLayerType3D implements EffectLayerType3D<ParticleEffectLayer3D> {
  public readonly type = 'particles3d' as const;
  public readonly analytic = false;

  public validate(data: Readonly<Record<string, unknown>>): void {
    normalizeParticleLayer3D(data, 'particles3d');
  }

  public instantiate(layer: ParticleEffectLayer3D, context: EffectLayerContext3D): EffectLayerRuntime3D {
    return new ParticleEffectRuntime3D(layer, context);
  }

  /** Replay is explicit: device state and mutable external simulation resources are not checkpointed here. */
  public replayable(layer: ParticleEffectLayer3D): boolean {
    return layer.execution === 'cpu' && layer.shape === undefined && layer.morph === undefined && layer.colliders === undefined;
  }
}
