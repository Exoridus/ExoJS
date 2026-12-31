import { Color } from '#core/Color';
import { Time } from '#core/units';
import { Random, type RandomState } from '#math/Random';
import { Vector } from '#math/Vector';
import { BlendModes } from '#rendering/types';
import { AlphaFadeOverLifetime } from '#vfx/particles/modules/AlphaFadeOverLifetime';
import { ApplyForce } from '#vfx/particles/modules/ApplyForce';
import { AttachedSpawn } from '#vfx/particles/modules/AttachedSpawn';
import { BurstSpawn } from '#vfx/particles/modules/BurstSpawn';
import { Constant } from '#vfx/particles/distributions/Constant';
import { Curve } from '#vfx/particles/distributions/Curve';
import { Drag } from '#vfx/particles/modules/Drag';
import type { ParticleSpawnFields } from '#vfx/particles/modules/spawnFields';
import { ParticleSystem } from '#vfx/particles/ParticleSystem';
import { RateSpawn } from '#vfx/particles/modules/RateSpawn';
import { ScaleOverLifetime } from '#vfx/particles/modules/ScaleOverLifetime';

import type { EffectParameterValue, EffectProperty, ParticleEffectLayer } from './effectDefinition';
import { EffectFormatError } from './EffectFormatError';
import type { EffectLayerCheckpoint, EffectLayerContext, EffectLayerRuntime } from './EffectLayerType';

/** Host channels a checkpoint copies. CPU steps compact live particles into `[0, count)`. */
const channels = [
  'posX',
  'posY',
  'velX',
  'velY',
  'scaleX',
  'scaleY',
  'rotations',
  'rotationSpeeds',
  'color',
  'seed',
  'elapsed',
  'lifetime',
  'frame',
  'alive',
  'spawnIds',
  'eventDepth',
] as const;

/** A host copy of one particle layer's simulation and spawn state. */
export interface ParticleLayerCheckpoint extends EffectLayerCheckpoint {
  readonly random: RandomState;
  readonly accumulator: number;
  readonly burst: readonly number[];
  readonly stopped: boolean;
  readonly spawnId: number;
  readonly count: number;
  readonly channels: ReadonlyArray<Float32Array | Float64Array | Uint32Array | Uint16Array | Uint8Array>;
}

const sample = (value: number | readonly [number, number], random: Random): number =>
  typeof value === 'number' ? value : random.next(value[0], value[1]);

/** Composition of existing native modules; simulation and rendering remain ParticleSystem's. */
export class ParticleEffectRuntime implements EffectLayerRuntime {
  public readonly node: ParticleSystem;
  private readonly _rate: Constant<number>;
  private readonly _rateSpawn: RateSpawn;
  private readonly _burst: BurstSpawn;
  private readonly _burstCount: number;
  private readonly _color: Color;
  private readonly _random: Random;
  private _size: number | readonly [number, number];
  private _speed: number | readonly [number, number];
  private _radius: number;
  private _opacity = 1;
  private _enabled = true;
  private _stopped = false;

  public constructor(layer: ParticleEffectLayer, context: EffectLayerContext) {
    this._random = new Random(context.seed);
    this._size = layer.size ?? 2;
    this._speed = layer.speed ?? 0;
    this._radius = layer.radius ?? 0;
    this._rate = new Constant(layer.rate ?? 0);
    this._color = Color.fromHex(layer.tint ?? '#ffffff');
    const texture = layer.texture === undefined ? undefined : context.textures.get(layer.texture);
    const options = { capacity: layer.capacity ?? 4096, simulation: layer.simulation ?? 'auto', simulationSpace: layer.space ?? 'local' };
    this.node = texture === undefined ? new ParticleSystem(options) : new ParticleSystem(texture, options);
    this.node.setTint(this._color);
    this.node.setBlendMode(layer.additive === true ? BlendModes.Additive : BlendModes.Normal);
    const lifetime = layer.lifetime ?? 1;
    const direction = layer.direction ?? 0;
    const spread = layer.spread ?? Math.PI * 2;
    const fields: ParticleSpawnFields = {
      lifetime: { sample: () => sample(lifetime, this._random) },
      position: {
        sample: (out = new Vector()) => {
          const angle = this._random.next(0, Math.PI * 2);
          const radius = Math.sqrt(this._random.next()) * this._radius;

          return out.set(Math.cos(angle) * radius, Math.sin(angle) * radius);
        },
      },
      velocity: {
        sample: (out = new Vector()) => {
          const angle = direction + this._random.next(-spread / 2, spread / 2);
          const speed = sample(this._speed, this._random);

          return out.set(Math.cos(angle) * speed, Math.sin(angle) * speed);
        },
      },
      scale: {
        sample: (out = new Vector()) => {
          const size = sample(this._size, this._random) / Math.max(1, this.node.textureFrame.width, this.node.textureFrame.height);

          return out.set(size, size);
        },
      },
    };
    const rate = (this._rateSpawn = new RateSpawn({ ...fields, rate: { sample: () => (this._enabled ? this._rate.value : 0) } }));
    this._burstCount = layer.burst ?? 0;
    const burst = (this._burst = new BurstSpawn({ ...fields, schedule: [{ time: 0, count: this._burstCount }] }));

    if (layer.space === 'world') {
      this.node.addSpawnModule(new AttachedSpawn(this.node, rate));
      this.node.addSpawnModule(new AttachedSpawn(this.node, burst));
    } else {
      this.node.addSpawnModule(rate);
      this.node.addSpawnModule(burst);
    }

    this._addModules(layer);
  }

  public get complete(): boolean {
    return this._stopped && this.node.aliveCount === 0;
  }

  public advance(delta: number, _elapsed: number, emitting: boolean): void {
    if (!emitting && !this._stopped) {
      this._stopped = true;
      this.node.clearSpawnModules();
    }

    this.node.update(Time.seconds(delta));
  }

  public set(property: EffectProperty, value: EffectParameterValue): void {
    if (property === 'tint' && value instanceof Color) {
      this._color.copy(value);
      this._publishTint();

      return;
    }

    if (property === 'enabled' && typeof value === 'boolean') {
      this._enabled = value;
      this._burst.config.schedule = [{ time: 0, count: value ? this._burstCount : 0 }];

      return;
    }

    const maximum = property === 'opacity' ? 1 : 1e6;

    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > maximum) {
      throw new EffectFormatError(`binding.${property}`, `expected a finite number in [0, ${maximum}]`);
    }

    if (property === 'rate') {
      this._rate.value = value;
    } else if (property === 'size') {
      this._size = value;
    } else if (property === 'speed') {
      this._speed = value;
    } else if (property === 'radius') {
      this._radius = value;
    } else if (property === 'opacity') {
      this._opacity = value;
      this._publishTint();
    } else {
      throw new EffectFormatError(`binding.${property}`, 'unsupported particle property');
    }
  }

  public destroy(): void {
    this.node.destroy();
  }

  /** @internal - undefined while the population is simulated on a device, which has no host copy. */
  public capture(): ParticleLayerCheckpoint | undefined {
    if (this.node.simulationBackend !== 'cpu') {
      return undefined;
    }

    const storage = this.node._storage;
    const copies = channels.map(name => storage[name].slice(0, storage.count));

    return {
      random: this._random.captureState(),
      accumulator: this._rateSpawn._accumulator,
      burst: [...this._burst._elapsed],
      stopped: this._stopped,
      spawnId: storage._nextSpawnId,
      count: storage.count,
      channels: copies,
      destroy: () => {
        copies.length = 0;
      },
    };
  }

  /** @internal - expects a fresh runtime of the same layer, activated at the checkpoint time. */
  public restore(state: ParticleLayerCheckpoint): void {
    if (state.channels.length !== channels.length) {
      throw new Error('The particle layer checkpoint has been released.');
    }

    if (state.stopped && !this._stopped) {
      this._stopped = true;
      this.node.clearSpawnModules();
    }

    const storage = this.node._storage;
    this._random.restoreState(state.random);
    this._rateSpawn._accumulator = state.accumulator;
    this._burst._elapsed.splice(0, Infinity, ...state.burst);

    for (const [index, name] of channels.entries()) {
      storage[name].set(state.channels[index] as never);
    }

    storage.alive.fill(0, state.count);
    storage.count = state.count;
    storage._nextSpawnId = state.spawnId;
  }

  private _addModules(layer: ParticleEffectLayer): void {
    for (const module of layer.modules ?? []) {
      if (module.type === 'force') {
        this.node.addUpdateModule(new ApplyForce(module.x, module.y));
      } else if (module.type === 'drag') {
        this.node.addUpdateModule(new Drag(module.value));
      } else if (module.type === 'alpha') {
        this.node.addUpdateModule(new AlphaFadeOverLifetime(new Curve(module.keys)));
      } else {
        this.node.addUpdateModule(new ScaleOverLifetime(new Curve(module.keys)));
      }
    }
  }

  private _publishTint(): void {
    const alpha = this._color.a;
    this._color.a = alpha * this._opacity;
    this.node.setTint(this._color);
    this._color.a = alpha;
  }
}
