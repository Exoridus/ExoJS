/// <reference types="@webgpu/types" />

import { Color } from '#core/Color';
import { Time } from '#core/units';
import type { RenderBackend } from '#rendering/RenderBackend';
import { BlendModes } from '#rendering/types';
import { Container } from '#rendering/Container';
import type { RenderNode } from '#rendering/RenderNode';
import { GpuParticleAdaptation } from '#vfx/particles/GpuParticleAdaptation';
import type { GpuParticleCheckpoint } from '#vfx/particles/gpu/GpuParticleCheckpoint';
import { GpuParticleProgram, type GpuParticleRange } from '#vfx/particles/GpuParticleProgram';
import { GpuTrailParticles } from '#vfx/particles/renderModes/GpuTrailParticles';
import { ParticleRenderOutput } from '#vfx/particles/ParticleRenderOutput';
import { ParticleSystem } from '#vfx/particles/ParticleSystem';
import { QuadParticles } from '#vfx/particles/renderModes/QuadParticles';

import { GpuField } from '#vfx/GpuField';
import { ParticleFieldContribution } from '#vfx/ParticleFieldContribution';
import type { EffectParameterValue, EffectProperty, GpuParticleEffectLayer } from './EffectDefinition';
import { EffectFormatError } from './EffectFormatError';
import type { EffectLayerCheckpoint, EffectLayerContext, EffectLayerRuntime, EffectLayerType } from './EffectLayerType';

interface GpuLayerCheckpoint extends EffectLayerCheckpoint {
  readonly population: GpuParticleCheckpoint;
  readonly next: number;
  readonly elapsed: number;
  readonly settleAt: number;
}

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
const outputKeys: Readonly<Record<string, readonly string[]>> = {
  render: ['type', 'mode', 'texture', 'tint', 'additive', 'renderOrder'],
  field: ['type', 'field', 'mode', 'radius', 'rates', 'accumulate', 'stage'],
};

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

/** Checks adaptation options against their keys and the population's own range checks. */
const validateAdaptation = (layer: GpuParticleEffectLayer): void => {
  if (layer.adaptation !== undefined) {
    const { bounds, hidden } = known(layer.adaptation, ['bounds', 'cull', 'hidden', 'quality'], 'adaptation');

    if (bounds !== undefined) {
      known(bounds, ['x', 'y', 'width', 'height'], 'adaptation.bounds');
    }

    if (hidden !== undefined) {
      known(hidden, ['interval', 'maxCatchUp', 'emission'], 'adaptation.hidden');
    }

    try {
      new GpuParticleAdaptation(layer.adaptation);
    } catch (error) {
      throw new EffectFormatError('adaptation', error instanceof Error ? error.message : String(error));
    }
  }
};

const validateFieldOutput = (output: Record<string, unknown>, path: string, stageCount: number, exportMotion: boolean): void => {
  const rates = output.rates as unknown[] | undefined;

  if (rates !== undefined && (!Array.isArray(rates) || rates.length !== 4)) {
    throw new EffectFormatError(`${path}.rates`, 'expected four channel rates');
  }

  for (const [channel, rate] of (rates ?? []).entries()) {
    finite(rate, `${path}.rates[${channel}]`, -4096, 4096);
  }

  finite(output.radius, `${path}.radius`, 0.0001, 1e6);
  finite(output.stage, `${path}.stage`, 0, stageCount - 1, true);

  if ((output.mode === 'velocity' || output.stage !== undefined) && !exportMotion) {
    throw new EffectFormatError(path, 'velocity and stage-filtered field outputs require program.exportMotion');
  }
};

/** Checks trail, adaptation and output options, which the program constructor never sees. */
const validateOutputs = (layer: GpuParticleEffectLayer, stageCount: number): void => {
  validateAdaptation(layer);

  if (layer.trail !== undefined) {
    known(layer.trail, ['points', 'width', 'interval', 'detach'], 'trail');

    try {
      new GpuTrailParticles(layer.trail);
    } catch (error) {
      throw new EffectFormatError('trail', error instanceof Error ? error.message : String(error));
    }
  }

  for (const [index, raw] of (layer.outputs ?? []).entries()) {
    const path = `outputs[${index}]`;
    const output = known(raw, outputKeys[(raw as { type?: string }).type ?? ''] ?? ['type'], path);

    if (
      output.mode !== undefined &&
      !(output.type === 'render' ? ['quads', 'trail'] : ['scalar', 'velocity']).includes(output.mode as string)
    ) {
      throw new EffectFormatError(`${path}.mode`, 'unknown output mode');
    }

    if (output.mode === 'trail' && layer.trail === undefined) {
      throw new EffectFormatError(`${path}.mode`, 'a trail output needs the layer trail history');
    }

    if (output.type === 'field') {
      validateFieldOutput(output, path, stageCount, layer.program.exportMotion === true);
    } else {
      finite(output.renderOrder, `${path}.renderOrder`, -1e9, 1e9);
    }
  }
};

const mix = (seed: number, index: number): number => {
  let value = (seed ^ Math.imul(index + 1, 0x9e3779b9)) >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b);

  return (value ^ (value >>> 16)) >>> 0;
};

/** Options for {@link GpuParticleEffectLayerType}. */
export interface GpuParticleEffectLayerTypeOptions {
  /**
   * World-space device populations that layer instances emit into instead of creating their own.
   * A layer uses the first pool built from an identical program and keeps a private population when
   * none matches. Hundreds of concurrent effects then share one population, its passes and its draw.
   * The caller owns each pool, adds it to the scene and updates it once per frame. Pooled layers
   * place emissions through the instance's world transform; their particles outlive the instance,
   * and their tint, opacity, texture and blend mode are the pool's.
   */
  readonly pools?: readonly ParticleSystem[];
}

/** Device-owned population with scheduled emissions; simulation and drawing remain ParticleSystem's. */
class GpuParticleEffectRuntime implements EffectLayerRuntime {
  public readonly node: RenderNode;
  private readonly _target: ParticleSystem;
  private readonly _pooled: boolean;
  private readonly _emissions: Array<GpuParticleEffectLayer['emissions'][number]>;
  private readonly _residual: number;
  private readonly _seed: number;
  private readonly _color: Color;
  private readonly _capacity: number;
  private readonly _deposits: ParticleFieldContribution[] = [];
  private _pending = 0;
  private _enabled = true;
  private _rate = 1;
  private _speed = 1;
  private _next = 0;
  private _elapsed = 0;
  private _settleAt = Infinity;

  public constructor(layer: GpuParticleEffectLayer, context: EffectLayerContext, pool: ParticleSystem | undefined) {
    const program = new GpuParticleProgram(layer.program);
    this._color = Color.fromHex(layer.tint ?? '#ffffff');
    this._pooled = pool !== undefined;

    if (pool === undefined) {
      const texture = layer.texture === undefined ? undefined : context.textures.get(layer.texture);
      this._capacity = layer.capacity ?? 4096;
      const options = {
        capacity: this._capacity,
        gpuProgram: program,
        ...(layer.trail === undefined ? {} : { render: new GpuTrailParticles(layer.trail) }),
        ...(layer.adaptation === undefined ? {} : { gpuAdaptation: new GpuParticleAdaptation(layer.adaptation) }),
        ...(context.device === undefined ? {} : { device: context.device }),
      };
      const system = texture === undefined ? new ParticleSystem(options) : new ParticleSystem(texture, options);

      system.setTint(this._color);
      system.setBlendMode(layer.additive === true ? BlendModes.Additive : BlendModes.Normal);

      this._target = system;
      this.node = layer.outputs === undefined ? system : this._outputs(layer, context, system);
    } else {
      if (layer.outputs !== undefined || layer.adaptation !== undefined) {
        throw new EffectFormatError('outputs', 'a pooled device particle layer draws, deposits and adapts with its pool');
      }

      const poolProgram = pool.gpuProgram;

      if (pool.destroyed || pool.simulationSpace !== 'world' || poolProgram === null) {
        throw new EffectFormatError('program', 'a gpu-particles pool must be a live world-space device system');
      }

      this._capacity = pool.capacity;
      this.node = new Container();
      this._target = pool;
    }

    this._emissions = [...layer.emissions].sort((a, b) => a.at - b.at);
    this._seed = context.seed;
    // Completion cannot read the device back, so it waits for the longest possible event chain.
    this._residual = Math.max(...layer.program.stages.map(stage => upper(stage.lifetime, 1))) * ((layer.program.maxDepth ?? 4) + 1);
  }

  public get complete(): boolean {
    return this._elapsed >= this._settleAt;
  }

  private _outputs(layer: GpuParticleEffectLayer, context: EffectLayerContext, system: ParticleSystem): Container {
    const node = new Container();

    node.addChild(system);

    try {
      for (const output of layer.outputs ?? []) {
        if (output.type === 'field') {
          const field = context.resources.get(output.field);

          if (!(field instanceof GpuField)) {
            throw new EffectFormatError(`outputs.${output.field}`, 'expected a GpuField resource');
          }

          const { type: _type, field: _field, ...options } = output;
          this._deposits.push(new ParticleFieldContribution(system, field, options));
          continue;
        }

        const trail = output.mode === 'trail';
        const texture = output.texture === undefined ? undefined : context.textures.get(output.texture);
        const draw = new ParticleRenderOutput(system, {
          ...(trail === (layer.trail !== undefined) ? {} : { render: trail ? new GpuTrailParticles(layer.trail) : new QuadParticles() }),
          ...(texture === undefined ? {} : { texture }),
        });

        draw.setTint(Color.fromHex(output.tint ?? layer.tint ?? '#ffffff'));
        draw.setBlendMode((output.additive ?? layer.additive) === true ? BlendModes.Additive : BlendModes.Normal);
        draw.zIndex = output.renderOrder ?? 0;
        node.addChild(draw);
      }
    } catch (error) {
      for (const deposit of this._deposits) {
        deposit.destroy();
      }

      node.destroy();

      throw error;
    }

    return node;
  }

  /** Deposits the population into its field outputs once per frame. */
  public execute(backend: RenderBackend): void {
    for (const deposit of this._deposits) {
      deposit.deposit(backend, Math.min(this._pending, 1));
    }

    this._pending = 0;
  }

  public get device(): GPUDevice | null {
    return this._pooled ? null : (this._target.gpuPopulation?.device ?? null);
  }

  /** The device population plus the schedule position; pooled layers share state and cannot be captured. */
  public capture(): EffectLayerCheckpoint | undefined {
    if (this._pooled || this._target.gpuPopulation === null) {
      return undefined;
    }

    const population = this._target.captureGpuState();

    const checkpoint: GpuLayerCheckpoint = {
      population,
      next: this._next,
      elapsed: this._elapsed,
      settleAt: this._settleAt,
      destroy: () => population.destroy(),
    };

    return checkpoint;
  }

  public restore(checkpoint: EffectLayerCheckpoint): void {
    const state = checkpoint as GpuLayerCheckpoint;

    this._target.restoreGpuState(state.population);
    this._next = state.next;
    this._elapsed = state.elapsed;
    this._settleAt = state.settleAt;
  }

  public advance(delta: number, elapsed: number, emitting: boolean): void {
    this._elapsed = elapsed;
    this._pending += delta;

    if (emitting) {
      // emitGpu accepts at most 256 commands per step; later ones follow on the next step.
      for (let commands = 0; commands < 256 && this._next < this._emissions.length; commands++) {
        const emission = this._emissions[this._next];

        if (emission === undefined || emission.at > elapsed) {
          break;
        }

        const count = Math.min(this._capacity, Math.round(emission.count * this._rate));

        if (this._enabled && count > 0) {
          this._emit(emission, count);
        }

        this._next++;
      }
    } else if (this._settleAt === Infinity) {
      this._settleAt = elapsed + this._residual;
    }

    if (!this._pooled) {
      this._target.update(Time.seconds(delta));
    }
  }

  private _emit(emission: GpuParticleEffectLayer['emissions'][number], count: number): void {
    let x = emission.x ?? 0;
    let y = emission.y ?? 0;
    let velocityX = (emission.velocityX ?? 0) * this._speed;
    let velocityY = (emission.velocityY ?? 0) * this._speed;

    if (this._pooled) {
      const m = this.node.getWorldTransform();

      [x, y] = [m.a * x + m.b * y + m.x, m.c * x + m.d * y + m.y];
      [velocityX, velocityY] = [m.a * velocityX + m.b * velocityY, m.c * velocityX + m.d * velocityY];
    }

    this._target.emitGpu(count, { ...emission, x, y, velocityX, velocityY, seed: emission.seed ?? mix(this._seed, this._next) });
  }

  public set(property: EffectProperty, value: EffectParameterValue): void {
    if (this._pooled && (property === 'tint' || property === 'opacity')) {
      throw new EffectFormatError(`binding.${property}`, 'a pooled device particle layer draws with its pool');
    }

    if (property === 'tint' && value instanceof Color) {
      this._target.setTint(this._color.copy(value));
    } else if (property === 'enabled' && typeof value === 'boolean') {
      this._enabled = value;
    } else if (property === 'opacity' && typeof value === 'number' && value >= 0 && value <= 1) {
      // Group opacity fades the population and every render output alike.
      this.node.alpha = value;
    } else if ((property === 'rate' || property === 'speed') && typeof value === 'number' && value >= 0 && value <= 1000) {
      this[property === 'rate' ? '_rate' : '_speed'] = value;
    } else {
      throw new EffectFormatError(`binding.${property}`, 'unsupported device particle property');
    }
  }

  public destroy(): void {
    for (const deposit of this._deposits) {
      deposit.destroy();
    }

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
  private readonly _pools: readonly ParticleSystem[];

  public constructor(options: GpuParticleEffectLayerTypeOptions = {}) {
    this._pools = options.pools ?? [];
  }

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

    validateOutputs(layer, stages.length);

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
    return new GpuParticleEffectRuntime(layer, context, this._pool(layer));
  }

  /** A layer with a private population replays; one emitting into a shared pool cannot. */
  public replayable(layer: GpuParticleEffectLayer): boolean {
    return this._pool(layer) === undefined;
  }

  private _pool(layer: GpuParticleEffectLayer): ParticleSystem | undefined {
    if (this._pools.length === 0) {
      return undefined;
    }

    const program = new GpuParticleProgram(layer.program);

    return this._pools.find(candidate => candidate.gpuProgram?._matches(program) === true);
  }
}
