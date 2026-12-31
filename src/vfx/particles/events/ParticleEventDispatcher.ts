import type { ParticleStorage } from '#vfx/particles/ParticleStorage';
import type { ParticleSystem } from '#vfx/particles/ParticleSystem';

import type { ParticleEvent, ParticleEventTrigger } from './ParticleEvent';
import type { ParticleEventModule } from './ParticleEventModule';

interface Observation {
  readonly module: ParticleEventModule;
  readonly ids: Float64Array;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly elapsed: Float32Array;
  readonly speed: Float32Array;
  readonly distance: Float64Array;
  readonly fresh: Uint8Array;
}

/** Package-owned bounded queue; never retains a view of a recycled slot. @internal */
export class ParticleEventDispatcher {
  public dropped = 0;
  public delivered = 0;

  private readonly _system: ParticleSystem;
  private readonly _capacity: number;
  private readonly _maxDepth: number;
  private readonly _observers: Observation[] = [];
  private readonly _queue: Array<{ module: ParticleEventModule; event: ParticleEvent }> = [];
  private _epoch = 0;
  private _accepted = 0;

  public constructor(system: ParticleSystem, capacity: number, maxDepth: number) {
    this._system = system;
    this._capacity = capacity;
    this._maxDepth = maxDepth;
  }

  public get modules(): readonly ParticleEventModule[] {
    return this._observers.map(observer => observer.module);
  }

  public add(module: ParticleEventModule): void {
    const capacity = this._system.capacity;
    const trigger = module.trigger;
    let positive = 1;

    if (trigger.type === 'distance') {
      positive = trigger.spacing;
    } else if (trigger.type === 'periodic') {
      positive = trigger.interval;
    }

    if (!Number.isFinite(positive) || positive <= 0) {
      throw new RangeError('Particle event spacing and interval must be finite and positive.');
    }

    if (trigger.type === 'lifetime' && (!Number.isFinite(trigger.at) || trigger.at < 0 || trigger.at > 1)) {
      throw new RangeError('Particle lifetime event threshold must be in 0..1.');
    }

    this._observers.push({
      module,
      ids: new Float64Array(capacity),
      x: new Float32Array(capacity),
      y: new Float32Array(capacity),
      elapsed: new Float32Array(capacity),
      speed: new Float32Array(capacity),
      distance: new Float64Array(capacity),
      fresh: new Uint8Array(capacity),
    });
  }

  public before(): void {
    this.delivered = 0;
    this._accepted = this._queue.length;
    const storage = this._system._storage;

    for (const observer of this._observers) {
      for (let i = 0; i < storage.count; i++) {
        if (!storage.isAlive(i)) {
          continue;
        }

        const fresh = observer.ids[i] !== storage.spawnIds[i];
        observer.fresh[i] = fresh ? 1 : 0;

        if (fresh) {
          observer.ids[i] = storage.spawnIds[i] ?? 0;
          observer.distance[i] = 0;

          if (observer.module.trigger.type === 'birth') {
            this._push(observer.module, i);
          }
        }

        observer.x[i] = storage.posX[i] ?? 0;
        observer.y[i] = storage.posY[i] ?? 0;
        observer.elapsed[i] = storage.elapsed[i] ?? 0;
        observer.speed[i] = Math.hypot(storage.velX[i] ?? 0, storage.velY[i] ?? 0);
      }
    }
  }

  public after(): void {
    const storage = this._system._storage;

    for (const observer of this._observers) {
      for (let i = 0; i < storage.count; i++) {
        if (storage.isAlive(i) && observer.ids[i] === storage.spawnIds[i]) {
          this._observe(observer, i);
        }
      }
    }
  }

  private _observe(observer: Observation, index: number): void {
    const trigger = observer.module.trigger;
    const storage = this._system._storage;

    switch (trigger.type) {
      case 'birth':
      case 'death':
      case 'collision':
      case 'explicit':
        break;
      case 'lifetime':
        this._lifetime(observer, index, trigger.at);
        break;
      case 'periodic': {
        const start = observer.elapsed[index] ?? 0;
        const fraction = this._aliveFraction(observer, index);

        this._crossings(observer, index, start, start + ((storage.elapsed[index] ?? 0) - start) * fraction, trigger.interval, fraction);
        break;
      }
      case 'distance': {
        const fraction = this._aliveFraction(observer, index);
        const distance =
          fraction *
          Math.hypot((storage.posX[index] ?? 0) - (observer.x[index] ?? 0), (storage.posY[index] ?? 0) - (observer.y[index] ?? 0));
        const start = observer.distance[index] ?? 0;

        if (Number.isFinite(distance)) {
          observer.distance[index] = (start + (distance % trigger.spacing)) % trigger.spacing;
          this._crossings(observer, index, start, start + distance, trigger.spacing, fraction);
        } else {
          observer.distance[index] = 0;
        }

        break;
      }
      case 'velocity':
        this._velocity(observer, index, trigger);
        break;
      case 'region':
        this._region(observer, index, trigger);
        break;
    }
  }

  private _lifetime(observer: Observation, index: number, at: number): void {
    const storage = this._system._storage;
    const threshold = (storage.lifetime[index] ?? 0) * at;
    const before = observer.elapsed[index] ?? 0;
    const after = storage.elapsed[index] ?? 0;

    if ((before < threshold || (threshold === 0 && observer.fresh[index] === 1)) && after >= threshold) {
      const fraction = after > before ? Math.min(1, Math.max(0, (threshold - before) / (after - before))) : 0;

      this._push(observer.module, index, fraction, observer);
    }
  }

  private _aliveFraction(observer: Observation, index: number): number {
    const storage = this._system._storage;
    const before = observer.elapsed[index] ?? 0;
    const remaining = (storage.lifetime[index] ?? 0) - before;
    const step = (storage.elapsed[index] ?? 0) - before;

    if (remaining <= 0) {
      return 0;
    }

    return step > 0 ? Math.min(1, remaining / step) : 1;
  }

  private _velocity(observer: Observation, index: number, trigger: Extract<ParticleEventTrigger, { type: 'velocity' }>): void {
    const storage = this._system._storage;
    const before = (observer.speed[index] ?? 0) >= trigger.speed;
    const after = Math.hypot(storage.velX[index] ?? 0, storage.velY[index] ?? 0) >= trigger.speed;

    if (before !== after && (trigger.direction === 'below' ? !after : after)) {
      this._push(observer.module, index);
    }
  }

  private _region(observer: Observation, index: number, trigger: Extract<ParticleEventTrigger, { type: 'region' }>): void {
    const storage = this._system._storage;
    const before = this._inside(trigger, observer.x[index] ?? 0, observer.y[index] ?? 0);
    const after = this._inside(trigger, storage.posX[index] ?? 0, storage.posY[index] ?? 0);

    if (before !== after && (trigger.direction === 'exit' ? !after : after)) {
      this._push(observer.module, index);
    }
  }

  public death(index: number): void {
    for (const observer of this._observers) {
      if (observer.module.trigger.type === 'death') {
        this._push(observer.module, index);
      }
    }
  }

  public collision(index: number, normalX: number, normalY: number): void {
    for (const observer of this._observers) {
      if (observer.module.trigger.type === 'collision') {
        this._push(observer.module, index, 1, undefined, normalX, normalY);
      }
    }
  }

  public explicit(name: string, x: number, y: number): void {
    for (const observer of this._observers) {
      if (observer.module.trigger.type !== 'explicit' || observer.module.trigger.name !== name) {
        continue;
      }

      this._enqueue(observer.module, {
        type: 'explicit',
        name,
        id: 0,
        seed: 0,
        depth: 0,
        x,
        y,
        velocityX: 0,
        velocityY: 0,
        rotation: 0,
        scaleX: 1,
        scaleY: 1,
        color: 0xffffffff,
        elapsed: 0,
        lifetime: 1,
        normalX: 0,
        normalY: 0,
      });
    }
  }

  public copySlot(from: number, to: number): void {
    for (const observer of this._observers) {
      observer.ids[to] = observer.ids[from] ?? 0;
      observer.distance[to] = observer.distance[from] ?? 0;
    }
  }

  public flush(): void {
    const epoch = this._epoch;

    try {
      for (let i = 0; i < this._queue.length; i++) {
        const queued = this._queue[i];

        if (queued === undefined) {
          continue;
        }

        if (this._system.destroyed || epoch !== this._epoch) {
          break;
        }

        queued.module.onEvent(this._system, queued.event);
        this.delivered++;
      }
    } finally {
      if (epoch === this._epoch) {
        this._queue.length = 0;
      }

      this._accepted = this._queue.length;
    }
  }

  public clear(): void {
    this._epoch++;
    this._queue.length = 0;
    this._accepted = 0;

    for (const observer of this._observers) {
      observer.ids.fill(0);
    }
  }

  public destroy(): void {
    this.clear();

    for (const observer of this._observers) {
      observer.module.destroy();
    }

    this._observers.length = 0;
  }

  private _inside(region: Extract<ParticleEventTrigger, { type: 'region' }>, x: number, y: number): boolean {
    return x >= region.x && y >= region.y && x <= region.x + region.width && y <= region.y + region.height;
  }

  private _crossings(observer: Observation, index: number, start: number, end: number, interval: number, aliveFraction = 1): void {
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      return;
    }

    const span = end - start;
    const first = interval - (start % interval);
    const count = span < first ? 0 : Math.floor((span - first) / interval) + 1;
    const accepted = Math.min(count, Math.max(0, this._capacity - this._accepted));

    this.dropped = Math.min(Number.MAX_SAFE_INTEGER, this.dropped + count - accepted);

    for (let i = 0; i < accepted; i++) {
      const fraction = Math.min(1, Math.max(0, (first + i * interval) / span)) * aliveFraction;

      this._push(observer.module, index, fraction, observer);
    }
  }

  private _push(module: ParticleEventModule, index: number, fraction = 1, observation?: Observation, normalX = 0, normalY = 0): void {
    const storage: ParticleStorage = this._system._storage;

    if ((storage.eventDepth[index] ?? 0) >= this._maxDepth || this._accepted >= this._capacity) {
      this.dropped = Math.min(Number.MAX_SAFE_INTEGER, this.dropped + 1);

      return;
    }

    const snapshot = storage.snapshot(index);
    const event: ParticleEvent = {
      ...snapshot,
      type: module.trigger.type,
      id: storage.spawnIds[index] ?? 0,
      seed: storage.seed[index] ?? 0,
      depth: storage.eventDepth[index] ?? 0,
      name: '',
      normalX,
      normalY,
      x: observation === undefined ? snapshot.x : (observation.x[index] ?? 0) + (snapshot.x - (observation.x[index] ?? 0)) * fraction,
      y: observation === undefined ? snapshot.y : (observation.y[index] ?? 0) + (snapshot.y - (observation.y[index] ?? 0)) * fraction,
      elapsed:
        observation === undefined
          ? snapshot.elapsed
          : (observation.elapsed[index] ?? 0) + (snapshot.elapsed - (observation.elapsed[index] ?? 0)) * fraction,
    };

    this._enqueue(module, event);
  }

  private _enqueue(module: ParticleEventModule, event: ParticleEvent): void {
    if (this._accepted >= this._capacity) {
      this.dropped = Math.min(Number.MAX_SAFE_INTEGER, this.dropped + 1);

      return;
    }

    this._queue.push({ module, event });
    this._accepted++;
  }
}
