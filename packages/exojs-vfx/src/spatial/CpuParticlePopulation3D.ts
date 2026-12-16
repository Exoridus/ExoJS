import { Vector3, type Vector3Like } from '@codexo/exojs/spatial';

import { type ParticleColliders3D, ParticleCollisionFlag3D } from './collision/ParticleColliders3D';
import type { MorphToShape3D } from './MorphToShape3D';
import type { ParticleShape3D } from './ParticleShape3D';
import {
  finiteParticle3D,
  hashParticle3D,
  integerParticle3D,
  packParticleColor3D,
  particleCommandWords3D,
  particleWords3D,
  randomParticle3D,
} from './particleState3D';
import type { ParticleDiagnostics3D, ParticleSnapshot3D, ParticleSubEmission3D } from './particleTypes3D';
import { readSpatialNumber } from './spatialSampling';

export interface NormalizedParticleSubEmission3D {
  readonly trigger: 'death' | 'collision' | 'periodic';
  readonly count: number;
  readonly maxDepth: number;
  readonly lifetime: number;
  readonly size: number;
  readonly speed: number;
  readonly inheritVelocity: number;
  readonly inheritColor: boolean;
  readonly packedColor: number;
  readonly interval: number;
}
export interface ParticleSimulation3D {
  readonly acceleration: Vector3Like;
  readonly drag: number;
  readonly colliders: ParticleColliders3D | null;
  readonly collisionRadius: number;
  readonly shape: ParticleShape3D | null;
  readonly morph: MorphToShape3D | null;
  readonly subEmission: NormalizedParticleSubEmission3D | null;
}

/** Owned CPU checkpoint data. The effect checkpoint controls identity and disposal. */
export interface CpuParticleCheckpoint3D {
  readonly capacity: number;
  readonly eventCapacity: number;
  readonly count: number;
  readonly freeCount: number;
  readonly state: Uint32Array;
  readonly alive: Uint32Array;
  readonly free: Uint32Array;
  readonly stats: ParticleDiagnostics3D;
}

/** Normalize once per rule replacement; CPU and GPU consume exactly these values. */
export const normalizeParticleSubEmission3D = (rule: ParticleSubEmission3D | null | undefined): NormalizedParticleSubEmission3D | null => {
  if (rule === null || rule === undefined) {
    return null;
  }

  if (!['death', 'collision', 'periodic'].includes(rule.trigger)) {
    throw new RangeError('Unknown spatial particle sub-emission trigger.');
  }

  const color = integerParticle3D(rule.color ?? 0xffffff, 'Sub-emission color', 0, 0xffffff);
  const opacity = finiteParticle3D(rule.opacity ?? 1, 'Sub-emission opacity', 0, 1);

  return {
    trigger: rule.trigger,
    count: integerParticle3D(rule.count, 'Sub-emission count', 0, 64),
    maxDepth: integerParticle3D(rule.maxDepth ?? 1, 'Sub-emission depth', 0, 4),
    lifetime: Math.fround(finiteParticle3D(rule.lifetime ?? 0.5, 'Sub-emission lifetime', 0.000001)),
    size: Math.fround(finiteParticle3D(rule.size ?? 0.05, 'Sub-emission size', 0)),
    speed: Math.fround(finiteParticle3D(rule.speed ?? 1, 'Sub-emission speed', 0)),
    inheritVelocity: Math.fround(finiteParticle3D(rule.inheritVelocity ?? 0, 'Sub-emission inherited velocity', 0)),
    inheritColor: rule.inheritColor ?? true,
    packedColor: packParticleColor3D(color, opacity),
    interval: Math.fround(finiteParticle3D(rule.interval ?? 0.1, 'Sub-emission interval', 0.000001)),
  };
};

type MutableDiagnostics = {
  -readonly [Key in keyof ParticleDiagnostics3D]: ParticleDiagnostics3D[Key];
};

const populationCounters = ['born', 'died', 'collisions', 'droppedAllocations', 'events', 'droppedEvents', 'step'] as const;
const diagnosticCounters = [...populationCounters, 'lastUploadBytes', 'lastDispatchCount'] as const;

const validateSnapshotPartition = (
  state: Uint32Array,
  alive: Uint32Array,
  free: Uint32Array,
  count: number,
  freeCount: number,
  capacity: number,
): void => {
  const seen = new Uint8Array(capacity);
  const floats = new Float32Array(state.buffer, state.byteOffset, state.length);

  for (let index = 0; index < count; index++) {
    const slot = readSpatialNumber(alive, index);
    const age = readSpatialNumber(floats, 3 * capacity + slot);
    const lifetime = readSpatialNumber(floats, 7 * capacity + slot);
    const meta = readSpatialNumber(state, 15 * capacity + slot);

    if (slot >= capacity || seen[slot] !== 0 || age < 0 || !(lifetime > age) || meta >>> 16 > 4) {
      throw new RangeError('CPU particle checkpoint has an invalid live slot or particle.');
    }

    seen[slot] = 1;

    for (let member = 0; member < 12; member++) {
      if (!Number.isFinite(floats[member * capacity + slot])) {
        throw new RangeError('CPU particle checkpoint contains nonfinite live state.');
      }
    }
  }

  for (let index = 0; index < freeCount; index++) {
    const slot = readSpatialNumber(free, index);

    if (slot >= capacity || seen[slot] !== 0 || floats[7 * capacity + slot] !== 0) {
      throw new RangeError('CPU particle checkpoint has an invalid free slot.');
    }

    seen[slot] = 1;
  }
};

const direction = (seed: number, out: Vector3): Vector3 => {
  const z = 2 * randomParticle3D(seed ^ 0x9e3779b9) - 1;
  const angle = 2 * Math.PI * randomParticle3D(seed ^ 0x85ebca6b);
  const radial = Math.sqrt(Math.max(0, 1 - z * z));

  return out.set(radial * Math.cos(angle), radial * Math.sin(angle), z);
};

/**
 * Portable CPU execution over the same compact spatial wire layout as the GPU path.
 *
 * Dense alive/free lists keep sparse simulation proportional to live population.
 * Event snapshots are bounded and copied before slots are reused. Children spawn
 * after all parents have advanced, before host commands, and never recurse in the
 * same step. No CPU storage is allocated by a device-owned population using this class.
 */
export class CpuParticlePopulation3D {
  public readonly capacity: number;
  public readonly eventCapacity: number;
  public readonly state: Uint32Array;
  public readonly floats: Float32Array;
  public readonly alive: Uint32Array;
  public readonly free: Uint32Array;
  public readonly stats: MutableDiagnostics;
  private readonly _eventState: Uint32Array;
  private readonly _eventFloats: Float32Array;
  private readonly _previous = new Vector3();
  private readonly _position = new Vector3();
  private readonly _velocity = new Vector3();
  private readonly _randomDirection = new Vector3();
  private _commandWords: Uint32Array | null = null;
  private _commandFloats: Float32Array | null = null;
  private _count = 0;
  private _freeCount: number;

  public constructor(capacity: number, eventCapacity: number) {
    this.capacity = integerParticle3D(capacity, 'Spatial particle capacity', 1, 0x00ffffff);
    this.eventCapacity = integerParticle3D(eventCapacity, 'Spatial particle event capacity', 0, 0x00ffffff);
    this.state = new Uint32Array(capacity * particleWords3D);
    this.floats = new Float32Array(this.state.buffer, this.state.byteOffset, this.state.length);
    this.alive = new Uint32Array(capacity);
    this.free = new Uint32Array(capacity);
    this._eventState = new Uint32Array(eventCapacity * particleWords3D);
    this._eventFloats = new Float32Array(this._eventState.buffer, this._eventState.byteOffset, this._eventState.length);
    this._freeCount = capacity;
    this.stats = {
      execution: 'cpu',
      capacity,
      alive: 0,
      free: capacity,
      born: 0,
      died: 0,
      collisions: 0,
      droppedAllocations: 0,
      events: 0,
      droppedEvents: 0,
      step: 0,
      counterOverflowed: false,
      stateBytes: this.state.byteLength + this.alive.byteLength + this.free.byteLength + this._eventState.byteLength,
      lastUploadBytes: 0,
      lastDispatchCount: 0,
    };
    this.clear();
  }

  public get count(): number {
    return this._count;
  }

  public get freeCount(): number {
    return this._freeCount;
  }

  /** Resets state, generations, queue storage and diagnostics while retaining bounded reusable allocations. */
  public clear(): void {
    this.state.fill(0);
    this.alive.fill(0);
    this._eventState.fill(0);

    for (let index = 0; index < this.capacity; index++) {
      this.free[index] = this.capacity - index - 1;
    }

    this._count = 0;
    this._freeCount = this.capacity;
    this.stats.alive = 0;
    this.stats.free = this.capacity;
    this.stats.born = 0;
    this.stats.died = 0;
    this.stats.collisions = 0;
    this.stats.droppedAllocations = 0;
    this.stats.events = 0;
    this.stats.droppedEvents = 0;
    this.stats.step = 0;
    this.stats.counterOverflowed = false;
    this.stats.lastUploadBytes = 0;
    this.stats.lastDispatchCount = 0;
  }

  public step(dt: number, commands: Uint32Array, commandCount: number, settings: ParticleSimulation3D): void {
    finiteParticle3D(dt, 'Spatial particle step', 0);
    finiteParticle3D(settings.acceleration.x, 'Spatial acceleration X');
    finiteParticle3D(settings.acceleration.y, 'Spatial acceleration Y');
    finiteParticle3D(settings.acceleration.z, 'Spatial acceleration Z');
    finiteParticle3D(settings.drag, 'Spatial drag', 0);
    finiteParticle3D(settings.collisionRadius, 'Spatial collision radius', 0);

    if (this._commandWords !== commands || this._commandFloats === null) {
      this._commandWords = commands;
      this._commandFloats = new Float32Array(commands.buffer, commands.byteOffset, commands.length);
    }

    const commandFloats = this._commandFloats;
    const wanted = this._validateCommands(commands, commandFloats, commandCount);
    this.stats.step++;
    this.stats.events = 0;
    this._simulate(Math.fround(dt), settings);
    this._spawnEvents(settings.subEmission);
    this._spawnHost(commands, commandFloats, commandCount, wanted, settings);
    this.stats.alive = this._count;
    this.stats.free = this._freeCount;

    if (!this.stats.counterOverflowed) {
      for (const key of populationCounters) {
        if (!Number.isSafeInteger(this.stats[key])) {
          this.stats.counterOverflowed = true;
          break;
        }
      }
    }
  }

  public capture(): CpuParticleCheckpoint3D {
    return {
      capacity: this.capacity,
      eventCapacity: this.eventCapacity,
      count: this._count,
      freeCount: this._freeCount,
      state: new Uint32Array(this.state),
      alive: new Uint32Array(this.alive),
      free: new Uint32Array(this.free),
      stats: { ...this.stats },
    };
  }

  /** Validates and copies the full snapshot before publishing it; failure preserves current state. */
  public restore(snapshot: CpuParticleCheckpoint3D): void {
    const { state, alive, free, count, freeCount } = snapshot;
    integerParticle3D(count, 'CPU checkpoint live count', 0, this.capacity);
    integerParticle3D(freeCount, 'CPU checkpoint free count', 0, this.capacity);

    if (
      snapshot.capacity !== this.capacity ||
      snapshot.eventCapacity !== this.eventCapacity ||
      count + freeCount !== this.capacity ||
      !(state instanceof Uint32Array) ||
      state.length !== this.state.length ||
      !(alive instanceof Uint32Array) ||
      alive.length !== this.capacity ||
      !(free instanceof Uint32Array) ||
      free.length !== this.capacity
    ) {
      throw new RangeError('CPU particle checkpoint has incompatible capacity or storage layout.');
    }

    const copiedState = new Uint32Array(state);
    const copiedAlive = new Uint32Array(alive);
    const copiedFree = new Uint32Array(free);
    const stats = { ...snapshot.stats };
    this._validateCheckpointStats(stats, count, freeCount);
    validateSnapshotPartition(copiedState, copiedAlive, copiedFree, count, freeCount, this.capacity);
    this.state.set(copiedState);
    this.alive.set(copiedAlive);
    this.free.set(copiedFree);
    this._count = count;
    this._freeCount = freeCount;
    this._eventState.fill(0);
    Object.assign(this.stats, stats);
  }

  /** Explicit diagnostic copy; ordinary simulation and drawing do not call this method. */
  public readState(): ParticleSnapshot3D[] {
    const result: ParticleSnapshot3D[] = [];
    const capacity = this.capacity;
    const floats = this.floats;

    for (let index = 0; index < this._count; index++) {
      const slot = readSpatialNumber(this.alive, index);
      const meta = readSpatialNumber(this.state, 15 * capacity + slot);
      result.push({
        slot,
        position: [
          readSpatialNumber(floats, slot),
          readSpatialNumber(floats, capacity + slot),
          readSpatialNumber(floats, 2 * capacity + slot),
        ],
        velocity: [
          readSpatialNumber(floats, 4 * capacity + slot),
          readSpatialNumber(floats, 5 * capacity + slot),
          readSpatialNumber(floats, 6 * capacity + slot),
        ],
        age: readSpatialNumber(floats, 3 * capacity + slot),
        lifetime: readSpatialNumber(floats, 7 * capacity + slot),
        size: [readSpatialNumber(floats, 8 * capacity + slot), readSpatialNumber(floats, 9 * capacity + slot)],
        rotation: readSpatialNumber(floats, 10 * capacity + slot),
        color: readSpatialNumber(this.state, 12 * capacity + slot),
        seed: readSpatialNumber(this.state, 13 * capacity + slot),
        emitterId: readSpatialNumber(this.state, 14 * capacity + slot),
        generation: meta & 0xffff,
        depth: (meta >>> 16) & 0xff,
      });
    }

    return result;
  }

  private _simulate(dt: number, settings: ParticleSimulation3D): void {
    const capacity = this.capacity;
    const values = this.floats;
    const rule = settings.subEmission;
    const oldCount = this._count;
    let survivors = 0;

    for (let index = 0; index < oldCount; index++) {
      const slot = readSpatialNumber(this.alive, index);
      const lifetime = readSpatialNumber(values, 7 * capacity + slot);
      const oldAge = readSpatialNumber(values, 3 * capacity + slot);
      const aliveTime = Math.min(dt, Math.max(0, lifetime - oldAge));
      const damping = Math.exp(-settings.drag * aliveTime);
      this._previous.set(
        readSpatialNumber(values, slot),
        readSpatialNumber(values, capacity + slot),
        readSpatialNumber(values, 2 * capacity + slot),
      );
      this._velocity.set(
        Math.fround((readSpatialNumber(values, 4 * capacity + slot) + settings.acceleration.x * aliveTime) * damping),
        Math.fround((readSpatialNumber(values, 5 * capacity + slot) + settings.acceleration.y * aliveTime) * damping),
        Math.fround((readSpatialNumber(values, 6 * capacity + slot) + settings.acceleration.z * aliveTime) * damping),
      );
      this._position.set(
        Math.fround(this._previous.x + this._velocity.x * aliveTime),
        Math.fround(this._previous.y + this._velocity.y * aliveTime),
        Math.fround(this._previous.z + this._velocity.z * aliveTime),
      );
      const age = Math.fround(oldAge + dt);
      values[3 * capacity + slot] = age;
      values[10 * capacity + slot] =
        readSpatialNumber(values, 10 * capacity + slot) + readSpatialNumber(values, 11 * capacity + slot) * aliveTime;
      this._applyMorph(slot, age, settings.morph);
      const collision = settings.colliders?.resolve(this._previous, this._position, this._velocity, settings.collisionRadius) ?? 0;
      this._writeMotion(slot);

      if ((collision & ParticleCollisionFlag3D.Contact) !== 0) {
        this.stats.collisions++;

        if (rule?.trigger === 'collision') {
          this._appendEvent(slot, rule, 0);
        }
      }

      if (rule?.trigger === 'periodic') {
        const depth = (readSpatialNumber(this.state, 15 * capacity + slot) >>> 16) & 0xff;

        if (depth < rule.maxDepth && rule.count > 0) {
          const crossings = Math.max(0, Math.floor(Math.min(age, lifetime) / rule.interval) - Math.floor(oldAge / rule.interval));

          for (let event = 0; event < Math.min(crossings, 8); event++) {
            this._appendEvent(slot, rule, event);
          }

          this.stats.droppedEvents += Math.max(0, crossings - 8);
        }
      }

      if (age >= lifetime || (collision & ParticleCollisionFlag3D.Kill) !== 0) {
        if (rule?.trigger === 'death') {
          this._appendEvent(slot, rule, 0);
        }

        values[7 * capacity + slot] = 0;
        this.free[this._freeCount++] = slot;
        this.stats.died++;
      } else {
        this.alive[survivors++] = slot;
      }
    }

    this._count = survivors;
  }

  private _applyMorph(slot: number, age: number, morph: MorphToShape3D | null): void {
    if (morph === null || morph.correspondence.count === 0) {
      return;
    }

    const seed = readSpatialNumber(this.state, 13 * this.capacity + slot);
    const progress = morph.progressAt(seed, age);
    morph.sample(seed, progress, this._position);
    this._position.set(Math.fround(this._position.x), Math.fround(this._position.y), Math.fround(this._position.z));
    this._velocity.set(0, 0, 0);

    if (morph.blendColors) {
      this.state[12 * this.capacity + slot] = morph.sampleColor(seed, progress);
    }
  }

  private _writeMotion(slot: number): void {
    const capacity = this.capacity;
    this.floats[slot] = this._position.x;
    this.floats[capacity + slot] = this._position.y;
    this.floats[2 * capacity + slot] = this._position.z;
    this.floats[4 * capacity + slot] = this._velocity.x;
    this.floats[5 * capacity + slot] = this._velocity.y;
    this.floats[6 * capacity + slot] = this._velocity.z;
  }

  private _appendEvent(slot: number, rule: NormalizedParticleSubEmission3D, eventIndex: number): void {
    const meta = readSpatialNumber(this.state, 15 * this.capacity + slot);

    if (((meta >>> 16) & 0xff) >= rule.maxDepth || rule.count === 0) {
      return;
    }

    const index = this.stats.events++;

    if (index >= this.eventCapacity) {
      this.stats.droppedEvents++;

      return;
    }

    const offset = index * particleWords3D;

    for (let member = 0; member < particleWords3D; member++) {
      this._eventState[offset + member] = readSpatialNumber(this.state, member * this.capacity + slot);
    }

    this._eventState[offset + 15] = (meta & 0xffffff) | (eventIndex << 24);
  }

  private _spawnEvents(rule: NormalizedParticleSubEmission3D | null): void {
    if (rule === null || rule.count === 0) {
      return;
    }

    const wanted = Math.min(this.stats.events, this.eventCapacity) * rule.count;
    const count = this._reserve(wanted);
    const capacity = this.capacity;
    const eventFloats = this._eventFloats;
    const eventWords = this._eventState;

    for (let index = 0; index < count; index++) {
      const parent = Math.floor(index / rule.count) * particleWords3D;
      const slot = readSpatialNumber(this.free, this._freeCount + index);
      const parentMeta = readSpatialNumber(eventWords, parent + 15);
      const childIndex = (index % rule.count) + (parentMeta >>> 24) * rule.count;
      const seed = hashParticle3D(readSpatialNumber(eventWords, parent + 13) ^ Math.imul(childIndex + 1, 0x9e3779b9) ^ this.stats.step);
      const generation = (readSpatialNumber(this.state, 15 * capacity + slot) + 1) & 0xffff;
      const depth = ((parentMeta >>> 16) & 0xff) + 1;
      direction(seed, this._randomDirection);
      this._position.set(
        readSpatialNumber(eventFloats, parent),
        readSpatialNumber(eventFloats, parent + 1),
        readSpatialNumber(eventFloats, parent + 2),
      );
      this._velocity.set(
        readSpatialNumber(eventFloats, parent + 4) * rule.inheritVelocity + this._randomDirection.x * rule.speed,
        readSpatialNumber(eventFloats, parent + 5) * rule.inheritVelocity + this._randomDirection.y * rule.speed,
        readSpatialNumber(eventFloats, parent + 6) * rule.inheritVelocity + this._randomDirection.z * rule.speed,
      );
      this._writeMotion(slot);
      this.floats[3 * capacity + slot] = 0;
      this.floats[7 * capacity + slot] = rule.lifetime;
      this.floats[8 * capacity + slot] = rule.size;
      this.floats[9 * capacity + slot] = rule.size;
      this.floats[10 * capacity + slot] = readSpatialNumber(eventFloats, parent + 10);
      this.floats[11 * capacity + slot] = readSpatialNumber(eventFloats, parent + 11);
      this.state[12 * capacity + slot] = rule.inheritColor ? readSpatialNumber(eventWords, parent + 12) : rule.packedColor;
      this.state[13 * capacity + slot] = seed;
      this.state[14 * capacity + slot] = readSpatialNumber(eventWords, parent + 14);
      this.state[15 * capacity + slot] = generation | (depth << 16);
      this.alive[this._count++] = slot;
    }
  }

  private _spawnHost(
    commands: Uint32Array,
    commandFloats: Float32Array,
    commandCount: number,
    wanted: number,
    settings: ParticleSimulation3D,
  ): void {
    const count = this._reserve(wanted);
    const capacity = this.capacity;
    const shape = (settings.morph?.correspondence.count ?? 0) > 0 ? null : settings.shape;
    let emitted = 0;

    for (let command = 0; command < commandCount && emitted < count; command++) {
      const offset = command * particleCommandWords3D;
      const accepted = Math.min(readSpatialNumber(commands, offset + 3), count - emitted);

      for (let index = 0; index < accepted; index++) {
        const slot = readSpatialNumber(this.free, this._freeCount + emitted);
        const seed = (readSpatialNumber(commands, offset + 13) + index) >>> 0;
        const generation = (readSpatialNumber(this.state, 15 * capacity + slot) + 1) & 0xffff;
        direction(seed, this._randomDirection);
        const radius = Math.cbrt(randomParticle3D(seed ^ 0xc2b2ae35)) * readSpatialNumber(commandFloats, offset + 16);
        this._position.set(
          readSpatialNumber(commandFloats, offset) + this._randomDirection.x * radius,
          readSpatialNumber(commandFloats, offset + 1) + this._randomDirection.y * radius,
          readSpatialNumber(commandFloats, offset + 2) + this._randomDirection.z * radius,
        );
        direction(seed ^ 0x27d4eb2f, this._randomDirection);
        const spread = readSpatialNumber(commandFloats, offset + 17);
        this._velocity.set(
          readSpatialNumber(commandFloats, offset + 4) + this._randomDirection.x * spread,
          readSpatialNumber(commandFloats, offset + 5) + this._randomDirection.y * spread,
          readSpatialNumber(commandFloats, offset + 6) + this._randomDirection.z * spread,
        );
        this.floats[3 * capacity + slot] = 0;
        this.floats[7 * capacity + slot] = readSpatialNumber(commandFloats, offset + 7);
        this.floats[8 * capacity + slot] = readSpatialNumber(commandFloats, offset + 8);
        this.floats[9 * capacity + slot] = readSpatialNumber(commandFloats, offset + 9);
        this.floats[10 * capacity + slot] = readSpatialNumber(commandFloats, offset + 10);
        this.floats[11 * capacity + slot] = readSpatialNumber(commandFloats, offset + 11);
        this.state[12 * capacity + slot] = readSpatialNumber(commands, offset + 12);
        this.state[13 * capacity + slot] = seed;
        this.state[14 * capacity + slot] = readSpatialNumber(commands, offset + 14);
        this.state[15 * capacity + slot] = generation;

        if (shape !== null && shape.count > 0) {
          const sample = seed % shape.count;
          this._position.set(
            this._position.x + shape.getX(sample),
            this._position.y + shape.getY(sample),
            this._position.z + shape.getZ(sample),
          );
          this.state[12 * capacity + slot] = shape.getColor(sample);
        }

        this._applyMorph(slot, 0, settings.morph);
        this._writeMotion(slot);
        this.alive[this._count++] = slot;
        emitted++;
      }
    }
  }

  private _reserve(wanted: number): number {
    const count = Math.min(wanted, this._freeCount);
    this._freeCount -= count;
    this.stats.droppedAllocations += wanted - count;
    this.stats.born += count;

    return count;
  }

  private _validateCheckpointStats(stats: ParticleDiagnostics3D, count: number, freeCount: number): void {
    if (
      stats.execution !== 'cpu' ||
      stats.capacity !== this.capacity ||
      stats.alive !== count ||
      stats.free !== freeCount ||
      stats.stateBytes !== this.stats.stateBytes ||
      typeof stats.counterOverflowed !== 'boolean'
    ) {
      throw new RangeError('CPU particle checkpoint diagnostics do not match its layout.');
    }

    for (const key of diagnosticCounters) {
      integerParticle3D(stats[key], 'CPU checkpoint diagnostic', 0, stats.counterOverflowed ? Number.MAX_VALUE : Number.MAX_SAFE_INTEGER);
    }
  }

  private _validateCommands(commands: Uint32Array, floats: Float32Array, commandCount: number): number {
    integerParticle3D(commandCount, 'Spatial emission command count', 0, Math.floor(commands.length / particleCommandWords3D));
    let prefix = 0;

    for (let command = 0; command < commandCount; command++) {
      const offset = command * particleCommandWords3D;

      if (commands[offset + 15] !== prefix || prefix + readSpatialNumber(commands, offset + 3) > 0xffffffff) {
        throw new RangeError('Spatial emission commands require a bounded contiguous count prefix.');
      }

      prefix += readSpatialNumber(commands, offset + 3);

      for (let member = 0; member < 12; member++) {
        if (member !== 3) {
          finiteParticle3D(readSpatialNumber(floats, offset + member), 'Spatial emission attribute');
        }
      }

      if (
        readSpatialNumber(floats, offset + 7) <= 0 ||
        readSpatialNumber(floats, offset + 8) < 0 ||
        readSpatialNumber(floats, offset + 9) < 0
      ) {
        throw new RangeError('Spatial emission lifetime must be positive and size nonnegative.');
      }

      finiteParticle3D(readSpatialNumber(floats, offset + 16), 'Spatial emission radius', 0);
      finiteParticle3D(readSpatialNumber(floats, offset + 17), 'Spatial emission spread', 0);
    }

    return prefix;
  }
}
