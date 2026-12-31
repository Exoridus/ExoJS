import { ParticleGpuDriver } from '#vfx/particles/gpu/ParticleGpuDriver';
import { type ParticleGpuExtension, ParticleGpuPopulation } from '#vfx/particles/gpu/ParticleGpuPopulation';
import type { GpuTrailSettings } from '#vfx/particles/renderModes/ParticleRenderMode';

import type { GpuParticleAdaptation } from './GpuParticleAdaptation';

/** Scalar storage types supported by a device-owned particle program. */
export type GpuParticleAttributeType = 'f32' | 'u32';

/** A finite attribute schema; storage is allocated only for declared channels. */
export type GpuParticleAttributes = Readonly<Record<string, GpuParticleAttributeType>>;

/** A scalar interval, sampled uniformly with the particle's stable uint32 seed. */
export type GpuParticleRange = number | readonly [number, number];

/** A bounded device-local event link to another stage in the same population. */
export interface GpuParticleEvent<T extends GpuParticleAttributes = GpuParticleAttributes> {
  readonly on: 'birth' | 'death' | 'collision' | 'lifetime' | 'periodic' | 'distance';
  readonly stage: number;
  /** Children per accepted event, from 1 through 32. */
  readonly count?: number;
  /** Seconds for periodic events, domain units for distance events, or normalized age for lifetime events. */
  readonly interval?: number;
  readonly inheritVelocity?: number;
  readonly inheritColor?: boolean;
  readonly inheritScale?: boolean;
  readonly inheritAttributes?: ReadonlyArray<keyof T & string>;
}

/** One supported numerical program; arbitrary host update modules are a separate execution strategy. */
export interface GpuParticleStage<T extends GpuParticleAttributes = GpuParticleAttributes> {
  readonly lifetime?: GpuParticleRange;
  readonly x?: GpuParticleRange;
  readonly y?: GpuParticleRange;
  readonly velocityX?: GpuParticleRange;
  readonly velocityY?: GpuParticleRange;
  readonly scaleX?: GpuParticleRange;
  readonly scaleY?: GpuParticleRange;
  readonly rotation?: GpuParticleRange;
  readonly rotationSpeed?: GpuParticleRange;
  readonly accelerationX?: number;
  readonly accelerationY?: number;
  readonly drag?: number;
  /** Authored RGBA bytes, with red in the least significant byte. Defaults to opaque white. */
  readonly color?: number;
  readonly plane?: {
    readonly normalX: number;
    readonly normalY: number;
    readonly offset: number;
    readonly radius?: number;
    readonly restitution?: number;
  };
  readonly attributes?: Partial<Record<keyof T, number>>;
  readonly events?: ReadonlyArray<GpuParticleEvent<T>>;
  /**
   * Divergence-free acceleration along the curl of drifting value noise, evaluated like the host
   * CurlNoise module: strength is the peak acceleration per second squared, frequency the noise
   * cells per simulation unit (default 0.01), timeScale the drift rate (default 1).
   */
  readonly curl?: { readonly strength: number; readonly frequency?: number; readonly timeScale?: number };
}

/** Immutable structural options for {@link GpuParticleProgram}. */
export interface GpuParticleProgramOptions<T extends GpuParticleAttributes = GpuParticleAttributes> {
  readonly stages: ReadonlyArray<GpuParticleStage<T>>;
  readonly attributes?: T;
  /** Accepted GPU events per step, from 1 through 65536. Defaults to 1024. */
  readonly eventCapacity?: number;
  /** Child generations, from 0 through 16. Defaults to 4. */
  readonly maxDepth?: number;
  /** Maximum crossed periodic/distance events per rule and particle per step. Defaults to 4, maximum 16. */
  readonly maxCrossings?: number;
  /**
   * Publish each live particle's velocity and stage after its draw instance, for consumers such as
   * velocity forcing or stage-filtered field deposits. Costs 16 bytes per particle. Defaults to `false`.
   */
  readonly exportMotion?: boolean;
}

const kinds = ['birth', 'death', 'collision', 'lifetime', 'periodic', 'distance'] as const;
/** 32-bit words per packed stage; the WGSL Stage struct mirrors this layout. */
const stageWords = 36;

const scalar = (value: number, name: string, minimum = -1e20, maximum = 1e20): number => {
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new RangeError(`GpuParticleProgram ${name} is outside its finite range.`);
  }

  return value;
};

const integer = (value: number, name: string, minimum: number, maximum: number): number => {
  scalar(value, name, minimum, maximum);

  if (!Number.isInteger(value)) {
    throw new RangeError(`GpuParticleProgram ${name} must be an integer.`);
  }

  return value;
};

const range = (value: GpuParticleRange | undefined, fallback: number, name: string, minimum = -1e20): readonly [number, number] => {
  const resolved = value ?? fallback;
  const pair = typeof resolved === 'number' ? [resolved, resolved] : resolved;
  const low = scalar(pair[0], name, minimum);
  const high = scalar(pair[1], name, low);

  if (pair.length !== 2) {
    throw new RangeError(`GpuParticleProgram ${name} must contain two endpoints.`);
  }

  return [low, high];
};

/**
 * A reusable, bounded device program for an ordinary ParticleSystem. Each system owns
 * independent storage. This definition owns no device, texture, scene node or live particles.
 * Numerical stages use semi-implicit Euler, exponential drag and an optional visual plane.
 * Events allocate children directly on WebGPU; host callbacks and arbitrary modules remain
 * available through the existing host-owned particle strategy.
 */
export class GpuParticleProgram<T extends GpuParticleAttributes = GpuParticleAttributes> {
  public readonly eventCapacity: number;
  public readonly maxDepth: number;
  public readonly maxCrossings: number;
  public readonly exportMotion: boolean;
  public readonly stageCount: number;
  public readonly eventCount: number;
  public readonly attributeNames: readonly string[];
  public readonly attributeTypes: readonly GpuParticleAttributeType[];
  /** The stage definitions this program was built from. Treat as immutable. */
  public readonly stages: readonly GpuParticleStage[];

  private readonly _data: ArrayBuffer;

  public constructor(options: GpuParticleProgramOptions<T>) {
    this.stages = options.stages as readonly GpuParticleStage[];
    this.stageCount = integer(options.stages.length, 'stage count', 1, 32);
    this.eventCapacity = integer(options.eventCapacity ?? 1024, 'eventCapacity', 1, 65536);
    this.maxDepth = integer(options.maxDepth ?? 4, 'maxDepth', 0, 16);
    this.maxCrossings = integer(options.maxCrossings ?? 4, 'maxCrossings', 1, 16);
    this.exportMotion = options.exportMotion === true;
    const attributes: GpuParticleAttributes = options.attributes ?? {};
    const names = Object.keys(attributes).sort();

    integer(names.length, 'attribute count', 0, 16);

    for (const name of names) {
      if (!/^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(name) || !['f32', 'u32'].includes(attributes[name] ?? '')) {
        throw new RangeError(`GpuParticleProgram invalid attribute ${name}.`);
      }
    }

    this.attributeNames = names;
    this.attributeTypes = names.map(name => attributes[name] ?? 'f32');
    this.eventCount = options.stages.reduce((count, stage) => count + (stage.events?.length ?? 0), 0);
    const eventWords = Math.max(1, this.eventCount) * 8;
    const attributeWords = Math.max(1, names.length * this.stageCount);

    this._data = new ArrayBuffer(Math.ceil((this.stageCount * stageWords + eventWords + attributeWords) / 2) * 8);
    const floats = new Float32Array(this._data);
    const words = new Uint32Array(this._data);
    let eventIndex = 0;

    for (const [index, stage] of options.stages.entries()) {
      this._writeStage(stage, index, eventIndex, floats, words);
      this._writeAttributes(stage, attributes, index, eventWords, floats, words);
      eventIndex = this._writeEvents(stage.events ?? [], eventIndex, floats, words);
    }
  }

  private _writeStage<U extends GpuParticleAttributes>(
    stage: GpuParticleStage<U>,
    index: number,
    eventIndex: number,
    floats: Float32Array,
    words: Uint32Array,
  ): void {
    const base = index * stageWords;

    const write = (offset: number, value: GpuParticleRange | undefined, fallback: number, name: string, minimum = -1e20): void => {
      floats.set(range(value, fallback, name, minimum), base + offset);
    };

    const xy = [range(stage.x, 0, 'x'), range(stage.y, 0, 'y')] as const;
    const velocity = [range(stage.velocityX, 0, 'velocityX'), range(stage.velocityY, 0, 'velocityY')] as const;
    const scales = [range(stage.scaleX, 1, 'scaleX', 0), range(stage.scaleY, 1, 'scaleY', 0)] as const;

    for (const [offset, pairs] of [
      [0, xy],
      [4, velocity],
      [8, scales],
    ] as const) {
      floats.set([pairs[0][0], pairs[1][0], pairs[0][1], pairs[1][1]], base + offset);
    }

    floats[base + 12] = scalar(stage.accelerationX ?? 0, 'accelerationX');
    floats[base + 13] = scalar(stage.accelerationY ?? 0, 'accelerationY');
    write(14, stage.lifetime, 1, 'lifetime', 1e-6);
    write(16, stage.rotation, 0, 'rotation');
    write(18, stage.rotationSpeed, 0, 'rotationSpeed');
    floats[base + 20] = scalar(stage.drag ?? 0, 'drag', 0, 1e6);
    words[base + 21] = integer(stage.color ?? 0xffffffff, 'color', 0, 0xffffffff);
    words[base + 22] = eventIndex;
    words[base + 23] = integer(stage.events?.length ?? 0, 'events per stage', 0, 8);
    this._writePlane(stage.plane, base, floats, words);

    if (stage.curl !== undefined) {
      floats[base + 30] = scalar(stage.curl.strength, 'curl strength', -1e6, 1e6);
      floats[base + 31] = scalar(stage.curl.frequency ?? 0.01, 'curl frequency', 0, 1e3);
      floats[base + 32] = scalar(stage.curl.timeScale ?? 1, 'curl timeScale', -1e3, 1e3);
    }
  }

  private _writePlane(plane: GpuParticleStage['plane'], base: number, floats: Float32Array, words: Uint32Array): void {
    if (plane === undefined) {
      return;
    }

    const length = Math.hypot(scalar(plane.normalX, 'normalX'), scalar(plane.normalY, 'normalY'));

    if (length < 1e-12) {
      throw new RangeError('GpuParticleProgram plane normal must be nonzero.');
    }

    floats[base + 24] = scalar(plane.restitution ?? 0.5, 'restitution', 0, 1);
    floats[base + 25] = scalar(plane.offset, 'plane offset') / length;
    floats[base + 26] = plane.normalX / length;
    floats[base + 27] = plane.normalY / length;
    words[base + 28] = 1;
    floats[base + 29] = scalar(plane.radius ?? 0, 'radius', 0);
  }

  private _writeAttributes<U extends GpuParticleAttributes>(
    stage: GpuParticleStage<U>,
    attributes: GpuParticleAttributes,
    index: number,
    eventWords: number,
    floats: Float32Array,
    words: Uint32Array,
  ): void {
    const names = this.attributeNames;

    for (const key of Object.keys(stage.attributes ?? {})) {
      if (!names.includes(key)) {
        throw new RangeError(`GpuParticleProgram undeclared attribute ${key}.`);
      }
    }

    for (const [attribute, name] of names.entries()) {
      const value = stage.attributes?.[name as keyof U] ?? 0;
      const offset = this.stageCount * stageWords + eventWords + index * names.length + attribute;

      if (attributes[name] === 'u32') {
        words[offset] = integer(value, name, 0, 0xffffffff);
      } else {
        floats[offset] = scalar(value, name);
      }
    }
  }

  private _writeEvents<U extends GpuParticleAttributes>(
    rules: ReadonlyArray<GpuParticleEvent<U>>,
    first: number,
    floats: Float32Array,
    words: Uint32Array,
  ): number {
    let eventIndex = first;

    for (const rule of rules) {
      const ruleBase = this.stageCount * stageWords + eventIndex++ * 8;
      const kind = kinds.indexOf(rule.on);

      if (kind === -1) {
        throw new RangeError('GpuParticleProgram unsupported event.');
      }

      const interval = rule.interval ?? (rule.on === 'lifetime' ? 0.5 : 1);

      scalar(interval, 'event interval', 1e-6, rule.on === 'lifetime' ? 1 : 1e20);
      words[ruleBase] = kind;
      words[ruleBase + 1] = integer(rule.stage, 'child stage', 0, this.stageCount - 1);
      words[ruleBase + 2] = integer(rule.count ?? 1, 'child count', 1, 32);
      words[ruleBase + 3] = (rule.inheritColor === true ? 1 : 0) | (rule.inheritScale === true ? 2 : 0);
      floats[ruleBase + 4] = interval;
      floats[ruleBase + 5] = scalar(rule.inheritVelocity ?? 0, 'inheritVelocity');
      let mask = 0;

      for (const name of rule.inheritAttributes ?? []) {
        const attribute = this.attributeNames.indexOf(name);

        if (attribute === -1) {
          throw new RangeError(`GpuParticleProgram undeclared inherited attribute ${name}.`);
        }

        mask |= 1 << attribute;
      }

      words[ruleBase + 6] = mask;
    }

    return eventIndex;
  }

  /** Creates the device execution owned by one ParticleSystem. @internal */
  public _createDriver(capacity: number, adaptation: GpuParticleAdaptation | null = null): ParticleGpuDriver {
    return new ParticleGpuDriver(this, capacity, adaptation);
  }

  /** Creates independently owned native execution resources. @internal */
  public createPopulation(
    device: GPUDevice,
    capacity: number,
    trail: GpuTrailSettings | null = null,
    extension: ParticleGpuExtension | null = null,
  ): ParticleGpuPopulation {
    return new ParticleGpuPopulation(device, capacity, this, trail, extension);
  }

  /** A copy of the validated native wire representation. @internal */
  public copyData(): ArrayBuffer {
    return this._data.slice(0, this._data.byteLength);
  }

  /** Compares the complete device program and its public attribute layout. @internal */
  public _matches(other: GpuParticleProgram): boolean {
    if (this === other) {
      return true;
    }

    const right = new Uint8Array(other._data);

    return (
      this._data.byteLength === right.length &&
      this.attributeNames.join(',') === other.attributeNames.join(',') &&
      this.attributeTypes.join(',') === other.attributeTypes.join(',') &&
      this.eventCapacity === other.eventCapacity &&
      this.maxDepth === other.maxDepth &&
      this.maxCrossings === other.maxCrossings &&
      this.exportMotion === other.exportMotion &&
      new Uint8Array(this._data).every((byte, index) => byte === right[index])
    );
  }
}

/** One bounded host command; the device chooses slots and initializes every particle. */
export interface GpuParticleEmissionOptions {
  readonly stage?: number;
  readonly x?: number;
  readonly y?: number;
  readonly velocityX?: number;
  readonly velocityY?: number;
  readonly seed?: number;
  /**
   * Place each particle at a position sampled from the bound `shape` field, weighted by its R
   * channel, offset by `x`/`y`. See {@link GpuParticleFieldBindings.shape}.
   */
  readonly fromShape?: boolean;
  /**
   * Place each particle on the bound `surface`, offset by `x`/`y` in simulation units. Exclusive
   * with `fromShape`. See {@link GpuParticleFieldBindings.surface}.
   */
  readonly fromSurface?: boolean;
}

/** An explicitly requested asynchronous snapshot; ordinary update and draw never require this readback. */
export interface GpuParticleDiagnostics {
  readonly alive: number;
  readonly free: number;
  readonly retired: number;
  readonly born: number;
  readonly died: number;
  readonly events: number;
  readonly droppedEvents: number;
  readonly droppedAllocations: number;
  readonly depthLimitedEvents: number;
  readonly truncatedCrossingRules: number;
  readonly invalidParticles: number;
  /** Shape or surface emissions of the last step that found no covered texel or no surface area; those particles expire unseen. */
  readonly uncoveredShapeSamples: number;
}
