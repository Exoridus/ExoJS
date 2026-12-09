import { BlendModes, Color, Time } from '@codexo/exojs';
import { GpuParticleProgram, type GpuParticleRange, ParticleSystem } from '@codexo/exojs/particles';

import type { EffectParameterValue, EffectProperty, GpuParticleEffectLayer } from './EffectDefinition';
import { EffectFormatError } from './EffectFormatError';
import type { EffectLayerContext, EffectLayerRuntime, EffectLayerType } from './EffectLayerType';

const upper = (range: GpuParticleRange | undefined, fallback: number): number => {
  if (range === undefined) {
    return fallback;
  }

  return typeof range === 'number' ? range : range[1];
};

const stageKeys = [
  'lifetime',
  'x',
  'y',
  'velocityX',
  'velocityY',
  'scaleX',
  'scaleY',
  'rotation',
  'rotationSpeed',
  'accelerationX',
  'accelerationY',
  'drag',
  'color',
  'plane',
  'attributes',
  'events',
  'curl',
];
const nested: Readonly<Record<string, readonly string[]>> = {
  plane: ['normalX', 'normalY', 'offset', 'radius', 'restitution'],
  curl: ['strength', 'frequency', 'timeScale'],
};
const eventKeys = ['on', 'stage', 'count', 'interval', 'inheritVelocity', 'inheritColor', 'inheritScale', 'inheritAttributes'];
const emissionKeys = ['at', 'count', 'stage', 'x', 'y', 'velocityX', 'velocityY', 'seed'];

/** Rejects misspelled authoring keys, which the program would otherwise ignore. */
const known = (value: unknown, allowed: readonly string[], path: string): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new EffectFormatError(path, 'expected an object');
  }

  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      throw new EffectFormatError(`${path}.${key}`, 'unknown property');
    }
  }

  return value as Record<string, unknown>;
};

const finite = (value: unknown, path: string, min: number, max: number, whole = false): void => {
  if (value !== undefined && (typeof value !== 'number' || !(value >= min && value <= max) || (whole && !Number.isInteger(value)))) {
    throw new EffectFormatError(path, `expected a${whole ? 'n integer' : ' finite number'} in [${min}, ${max}]`);
  }
};

const mix = (seed: number, index: number): number => {
  let value = (seed ^ Math.imul(index + 1, 0x9e3779b9)) >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b);

  return (value ^ (value >>> 16)) >>> 0;
};

/** Device-owned population with scheduled emissions; simulation and drawing remain ParticleSystem's. */
class GpuParticleEffectRuntime implements EffectLayerRuntime {
  public readonly node: ParticleSystem;
  private readonly _emissions: Array<GpuParticleEffectLayer['emissions'][number]>;
  private readonly _residual: number;
  private readonly _seed: number;
  private readonly _color: Color;
  private readonly _capacity: number;
  private _opacity = 1;
  private _enabled = true;
  private _rate = 1;
  private _speed = 1;
  private _next = 0;
  private _elapsed = 0;
  private _settleAt = Infinity;

  public constructor(layer: GpuParticleEffectLayer, context: EffectLayerContext) {
    const program = new GpuParticleProgram(layer.program);
    const texture = layer.texture === undefined ? undefined : context.textures.get(layer.texture);
    this._capacity = layer.capacity ?? 4096;
    const options = { capacity: this._capacity, gpuProgram: program };

    this.node = texture === undefined ? new ParticleSystem(options) : new ParticleSystem(texture, options);
    this._color = Color.fromHex(layer.tint ?? '#ffffff');
    this.node.setTint(this._color);
    this.node.setBlendMode(layer.additive === true ? BlendModes.Additive : BlendModes.Normal);
    this._emissions = [...layer.emissions].sort((a, b) => a.at - b.at);
    this._seed = context.seed;
    // Completion cannot read the device back, so it waits for the longest possible event chain.
    this._residual = Math.max(...layer.program.stages.map(stage => upper(stage.lifetime, 1))) * ((layer.program.maxDepth ?? 4) + 1);
  }

  public get complete(): boolean {
    return this._elapsed >= this._settleAt;
  }

  public advance(delta: number, elapsed: number, emitting: boolean): void {
    this._elapsed = elapsed;

    if (emitting) {
      // emitGpu accepts at most 256 commands per step; later ones follow on the next step.
      for (let commands = 0; commands < 256 && this._next < this._emissions.length; commands++) {
        const emission = this._emissions[this._next];

        if (emission === undefined || emission.at > elapsed) {
          break;
        }

        const count = Math.min(this._capacity, Math.round(emission.count * this._rate));

        if (this._enabled && count > 0) {
          this.node.emitGpu(count, {
            ...emission,
            velocityX: (emission.velocityX ?? 0) * this._speed,
            velocityY: (emission.velocityY ?? 0) * this._speed,
            seed: emission.seed ?? mix(this._seed, this._next),
          });
        }

        this._next++;
      }
    } else if (this._settleAt === Infinity) {
      this._settleAt = elapsed + this._residual;
    }

    this.node.update(Time.seconds(delta));
  }

  public set(property: EffectProperty, value: EffectParameterValue): void {
    if (property === 'tint' && value instanceof Color) {
      this._color.copy(value);
    } else if (property === 'enabled' && typeof value === 'boolean') {
      this._enabled = value;

      return;
    } else if (property === 'opacity' && typeof value === 'number' && value >= 0 && value <= 1) {
      this._opacity = value;
    } else if ((property === 'rate' || property === 'speed') && typeof value === 'number' && value >= 0 && value <= 1000) {
      this[property === 'rate' ? '_rate' : '_speed'] = value;

      return;
    } else {
      throw new EffectFormatError(`binding.${property}`, 'unsupported device particle property');
    }

    const alpha = this._color.a;
    this._color.a = alpha * this._opacity;
    this.node.setTint(this._color);
    this._color.a = alpha;
  }

  public destroy(): void {
    this.node.destroy();
  }
}

/**
 * Runtime for the built-in `gpu-particles` layer: register it in VisualEffectOptions.layerTypes or
 * a VisualEffectAssetType to play device-owned WebGPU populations. Validation constructs the
 * GpuParticleProgram, so stage, event and attribute errors surface when the definition is built.
 */
export class GpuParticleEffectLayerType implements EffectLayerType<GpuParticleEffectLayer> {
  public readonly type = 'gpu-particles';
  public readonly analytic = false;

  public validate(data: Readonly<Record<string, unknown>>): void {
    const layer = data as unknown as GpuParticleEffectLayer;
    const program = known(layer.program, ['stages', 'attributes', 'eventCapacity', 'maxDepth', 'maxCrossings', 'exportMotion'], 'program');
    const stages = Array.isArray(program.stages) ? (program.stages as unknown[]) : [];

    for (const [index, raw] of stages.entries()) {
      const stage = known(raw, stageKeys, `program.stages[${index}]`);

      for (const [key, allowed] of Object.entries(nested)) {
        if (stage[key] !== undefined) {
          known(stage[key], allowed, `program.stages[${index}].${key}`);
        }
      }

      for (const [event, rule] of (Array.isArray(stage.events) ? (stage.events as unknown[]) : []).entries()) {
        known(rule, eventKeys, `program.stages[${index}].events[${event}]`);
      }
    }

    try {
      new GpuParticleProgram(layer.program);
    } catch (error) {
      throw new EffectFormatError('program', error instanceof Error ? error.message : String(error));
    }

    for (const [index, raw] of layer.emissions.entries()) {
      const emission = known(raw, emissionKeys, `emissions[${index}]`);
      const path = `emissions[${index}]`;

      if (emission.at === undefined || emission.count === undefined) {
        throw new EffectFormatError(path, 'at and count are required');
      }

      finite(emission.at, `${path}.at`, 0, 1e6);
      finite(emission.count, `${path}.count`, 1, layer.capacity ?? 4096, true);
      finite(emission.stage, `${path}.stage`, 0, stages.length - 1, true);
      finite(emission.seed, `${path}.seed`, 0, 0xffffffff, true);

      for (const key of ['x', 'y', 'velocityX', 'velocityY']) {
        finite(emission[key], `${path}.${key}`, -1e9, 1e9);
      }
    }
  }

  public instantiate(layer: GpuParticleEffectLayer, context: EffectLayerContext): EffectLayerRuntime {
    return new GpuParticleEffectRuntime(layer, context);
  }
}
