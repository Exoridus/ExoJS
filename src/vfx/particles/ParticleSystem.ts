/// <reference types="@webgpu/types" />

import type { Seconds } from '#core/units';
import type { Signal } from '#core/Signal';
import { SceneNode } from '#core/SceneNode';
import { logger } from '#core/Logger';
import type { RendererBinding } from '#core/extensions/Extension';
import type { ReadonlyRectangle } from '#math/Rectangle';
import { Matrix } from '#math/Matrix';
import { Rectangle } from '#math/Rectangle';
import type { RenderPlanBuilder } from '#rendering/plan/RenderPlanBuilder';
import type { RenderBackend } from '#rendering/RenderBackend';
import { Drawable } from '#rendering/Drawable';
import { Spritesheet } from '#rendering/sprite/Spritesheet';
import { Texture } from '#rendering/texture/Texture';

import type { ParticleEventDispatcher } from '#vfx/particles/events/ParticleEventDispatcher';
import type { ParticleEventModule } from '#vfx/particles/events/ParticleEventModule';
import { GpuParticleCheckpoint } from '#vfx/particles/gpu/GpuParticleCheckpoint';
import { ParticleGlState } from '#vfx/particles/gpu/ParticleGlState';
import type { ParticleGpuDriver } from '#vfx/particles/gpu/ParticleGpuDriver';
import type { ParticleGpuPopulation } from '#vfx/particles/gpu/ParticleGpuPopulation';
import { ParticleGpuState } from '#vfx/particles/gpu/ParticleGpuState';
import type { GpuParticleAdaptation } from './GpuParticleAdaptation';
import type { GpuParticleFieldBindings } from './GpuParticleFieldBindings';
import type { GpuParticleDiagnostics, GpuParticleEmissionOptions, GpuParticleProgram } from './GpuParticleProgram';
import type { ParticleDeathModule } from '#vfx/particles/modules/ParticleDeathModule';
import type { ParticleSpawnModule } from '#vfx/particles/modules/ParticleSpawnModule';
import type { ParticleUpdateModule } from '#vfx/particles/modules/ParticleUpdateModule';
import type { ParticleBatch, ParticleDeathContext, ParticleEmitter, ParticleWriter } from './ParticleStorage';
import { ParticleSlotWriter, ParticleStorage } from './ParticleStorage';
import { createParticleRenderer, defaultParticleBatchSize } from '#vfx/particles/renderers/createParticleRenderer';
import type { ParticleRenderMode } from '#vfx/particles/renderModes/ParticleRenderMode';
import { QuadParticles } from '#vfx/particles/renderModes/QuadParticles';
import { validateParticleOptions } from './validateParticleOptions';

const defaultCapacity = 4096;

/**
 * Lazily-initialised 1×1 opaque-white texture used as the default sprite
 * when a {@link ParticleSystem} is constructed without one. Particles
 * render as solid color quads (the per-particle `color` channel times
 * white-with-alpha-1). Shared across systems to avoid wasted texture
 * allocations.
 *
 * A color producer, not a numeric placeholder: white is drawn on an
 * `HTMLCanvasElement`, so it gets the browser's ordinary sRGB, straight-alpha
 * interpretation, matching a genuinely loaded white asset. sRGB white and
 * linear white are the same value (1.0), so this choice is invisible at this
 * specific color but keeps the classification honest for any future default
 * color that is not white.
 */
let defaultWhiteTexture: Texture | null = null;

const getDefaultWhiteTexture = (): Texture => {
  if (defaultWhiteTexture === null) {
    const canvas = document.createElement('canvas');

    canvas.width = 1;
    canvas.height = 1;

    const ctx = canvas.getContext('2d');

    if (ctx !== null) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 1, 1);
    }

    defaultWhiteTexture = new Texture(canvas);
  }

  return defaultWhiteTexture;
};

/**
 * The process-wide default render mode, created on first use.
 *
 * Every system constructed without `ParticleSystemOptions.render` draws with
 * this one instance. The backends key their GPU resources on the mode's
 * material, so sharing it means N systems cost one compiled program / pipeline
 * set, one vertex array object and one vertex buffer between them - what a
 * single system costs.
 *
 * Sharing the mode also shares its scratch buffer, which is safe because that
 * buffer is only live between a `build()` and the upload that immediately
 * follows it: the WebGL2 renderer flushes the pending system at the top of
 * every `render()` before building the next one, and the WebGPU renderer
 * copies the built bytes out through `queue.writeBuffer` before it moves on to
 * the next drawcall. That is exactly how the renderers behaved when each of
 * them owned one shared pack buffer for all systems.
 *
 * Never destroyed. It outlives every individual system (see
 * {@link ParticleSystem.destroy}), so a scene that destroys one system leaves
 * the others drawing and a system constructed afterwards reuses the already
 * compiled program instead of paying for a fresh one. The GPU resources behind
 * it are released by the backend when the renderer disconnects.
 */
let defaultRenderMode: ParticleRenderMode | null = null;

const getDefaultRenderMode = (): ParticleRenderMode => {
  defaultRenderMode ??= new QuadParticles();

  return defaultRenderMode;
};

/**
 * Options for {@link ParticleSystem}'s constructor - orthogonal config
 * that's independent of the texture source. Texture / frames / spritesheet
 * live in positional arguments to enforce mutual exclusivity at the type
 * level (you can't pass both a texture and a spritesheet by accident).
 */
export interface ParticleSystemOptions {
  /** Explicit device-owned population. Requires WebGPU and ordinary QuadParticles; host modules are not mixed into this strategy. */
  readonly gpuProgram?: GpuParticleProgram;
  /** Cost control for a device-owned system; one adaptation belongs to one system. Requires `gpuProgram`. */
  readonly gpuAdaptation?: GpuParticleAdaptation | null;
  /**
   * Coordinates of particle attributes and module parameters. Local follows the node, world stays fixed when it moves or is reparented.
   * `emit()` writes directly in this space; `emitFrom()` and AttachedSpawn convert source-local positions and velocities explicitly.
   */
  readonly simulationSpace?: 'local' | 'world';
  /** Maximum accepted event deliveries per update, including explicit events. Defaults to 256. */
  readonly eventCapacity?: number;
  /** Maximum sub-emitter event generations. Defaults to 4; ordinary emissions start at depth 0. */
  readonly maxEventDepth?: number;
  /** `auto` selects an eligible GPU path after attachment. `cpu` always runs CPU simulation. */
  readonly simulation?: 'auto' | 'cpu';
  /** Maximum particle count. Fixed at construction. Default 4096. */
  capacity?: number;
  /**
   * Direct GPU device. Lets advanced consumers wire a `GPUDevice` owned
   * outside an `Application` (or a mock device in tests). When omitted,
   * the backend reference is captured automatically on the first
   * {@link ParticleSystem.render} call - `WebGpuBackend` selects compute and eligible WebGL2 quad systems select
   * transform feedback. An explicitly supplied device is for unattached
   * simulation; do not render its state through an unrelated backend.
   */
  device?: GPUDevice;
  /**
   * How this system's particles become vertices. Fixed at construction. A mode
   * with `gpuEligible === false` forces the system onto the CPU path -
   * like an update module without the selected backend's shader implementation,
   * and observable through {@link ParticleSystem.gpuMode}.
   *
   * **Ownership.** A mode passed here belongs to the system: the system
   * destroys it in {@link ParticleSystem.destroy}, which destroys the mode's
   * material and geometry and releases the GPU resources cached against them.
   * Pass one mode instance per system. Handing the same instance to two
   * systems is not supported - destroying either one pulls the material out
   * from under the other, which then silently rebuilds a fresh material and
   * pays for a fresh shader compile mid-life. Two systems that should share
   * one program simply omit this option; the default mode is shared for
   * exactly that reason and is not owned by any system.
   *
   * @default a process-wide shared {@link QuadParticles}
   */
  readonly render?: ParticleRenderMode;
}

/**
 * The central coordinator of the particle pipeline. `ParticleSystem` is a
 * {@link Drawable} that owns:
 *
 * - **Particle storage** - one channel per attribute (position, velocity,
 *   scale, rotation, color, timing, ...), sized to a fixed capacity at
 *   construction. Modules and render modes address it by name through a
 *   {@link ParticleBatch}; user code brings particles into existence with
 *   {@link emit}.
 * - **Spawn modules** - fill freshly emitted particles.
 * - **Update modules** - mutate the live range each frame (forces, color
 *   blends, scale curves, drag, ...). Built-in modules ship CPU, WGSL and GLSL implementations; custom modules
 *   opt into each GPU backend explicitly.
 * - **Death modules** - fire once per dying particle, before its slot is
 *   recycled (sub-emitters, event hooks).
 * - **An explicitly supplied render mode** - destroyed with the system. The
 *   default mode and the texture are shared and stay the caller's.
 *
 * **Execution selection:** `simulation: 'cpu'` always uses CPU simulation.
 * Otherwise WebGPU requires `wgsl()` from every update module and an eligible
 * render mode; WebGL2 requires `glsl()` from every module and `QuadParticles`.
 * Missing shader implementations, an unavailable backend, or insufficient
 * WebGL2 texture capabilities select CPU. Invalid shader source throws and
 * the next update retries compilation. Inspect {@link simulationBackend} after
 * attachment and update. Built-in modules support all three paths.
 *
 * GPU state stays on the device and is rendered without a full readback.
 * Module changes that remain eligible preserve live particles. Switching away
 * from a GPU backend, losing its context/device, or adding an incompatible
 * module clears particles because CPU storage contains only spawn values.
 *
 * **Per-frame order in {@link update} (CPU mode):**
 * 1. Run every spawn module.
 * 2. Integrate position from velocity, rotation from rotationSpeed, advance `elapsed`.
 * 3. Run every update module on the live range.
 * 4. Compact: scan `[0, slotUpperBound)` forward, fire death modules on expired
 *    slots, copy survivors down. `slotUpperBound` shrinks to the survivor count.
 *
 * **GPU update order:** spawn and upload initial values, advance CPU expiry
 * clocks, mark terminal slots, then integrate and apply modules on the GPU.
 * Terminal snapshots include that step's module results. Death callbacks are
 * asynchronous and bounded; see {@link ParticleDeathContext}. Clearing or
 * destroying the system cancels pending callbacks.
 */
export class ParticleSystem extends Drawable implements ParticleEmitter {
  /**
   * Default WebGL2/WebGPU particle renderers, created by each application on
   * the first draw. `createParticlesExtension` overrides the configuration.
   * @advanced
   */
  public static override readonly rendererBinding: RendererBinding = {
    targets: [ParticleSystem],
    create: backend => createParticleRenderer(backend, defaultParticleBatchSize),
  };

  /** Maximum particle count this system will store. Fixed at construction. */
  public readonly capacity: number;
  public readonly simulationSpace: 'local' | 'world';
  private readonly _particleTransform = new Matrix();
  private readonly _emissionTransform = new Matrix();
  private readonly _surfaceTransform = new Matrix();

  /**
   * The simulation's channel storage. Handed to update modules and render modes
   * as a {@link ParticleBatch}; never exposed as a property of the system,
   * because outside those two callbacks its integrated values are not
   * backend-true.
   * @internal
   */
  public readonly _storage: ParticleStorage;

  private _writer: ParticleSlotWriter;

  private readonly _spawnModules: ParticleSpawnModule[] = [];
  private readonly _updateModules: ParticleUpdateModule[] = [];
  private readonly _deathModules: ParticleDeathModule[] = [];
  private _events: ParticleEventDispatcher | null = null;
  private readonly _eventCapacity: number;
  private readonly _maxEventDepth: number;

  private _backend: RenderBackend | null = null;
  private readonly _device: GPUDevice | null = null;
  private readonly _simulation: 'auto' | 'cpu';
  private _deathGeneration = 0;
  private _storageGeneration = 0;
  private _gpuState: ParticleGpuState | null = null;
  private readonly _gpu: ParticleGpuDriver | null;
  private _glState: ParticleGlState | null = null;
  private readonly _backendSignals: Signal[] = [];
  private readonly _onBackendReset = (): void => {
    if (this._gpuMode) {
      this._releaseSimulation();
    }

    this._compiled = false;
  };
  private _gpuMode = false;
  private _compiled = false;
  private _updating = false;
  private _spawnHint = 0; // round-robin pointer for first-dead lookup in GPU mode
  /**
   * In GPU mode, slots whose CPU SoA values need re-uploading to the GPU
   * (newly spawned, or just-expired with lifetime sentinel). Cleared
   * after each compute dispatch. CPU never overwrites integrated GPU
   * state - only dirty slots flow CPU → GPU.
   */
  private readonly _gpuDirtySlots = new Set<number>();
  /**
   * Spawn lifetimes, in death order per slot, of the particles that expired
   * since the last batch the device staged for readback. The device's own
   * record cannot carry them: by the time the shader sees the particle, the CPU
   * has already overwritten its lifetime with the expiry sentinel. A slot can
   * appear more than once when it is recycled and dies again before the batch
   * is staged, so the lifetimes queue up per slot.
   */
  private _pendingDeathLifetimes = new Map<number, number[]>();

  /** Total entries across `_pendingDeathLifetimes`, which is what the dispatch reports. */
  private _pendingDeathCount = 0;

  /** Whether this system has already reported that its death backlog overflowed. */
  private _deathOverflowReported = false;
  /**
   * Slots handed out by `spawn()` while a recording window is open, or `null`
   * when nothing is recording. Lets callers identify freshly spawned particles
   * without diffing `slotUpperBound`, which cannot see a recycled GPU slot.
   */
  private _spawnRecord: number[] | null = null;

  private readonly _renderMode: ParticleRenderMode;
  /** Whether {@link destroy} may destroy {@link _renderMode} - false for the shared default. */
  private readonly _ownsRenderMode: boolean;

  private _texture: Texture;
  private readonly _frames: Rectangle[] = [];
  private readonly _textureFrame: Rectangle = new Rectangle();
  private readonly _vertices: Float32Array = new Float32Array(4);
  private readonly _texCoords: Uint32Array = new Uint32Array(4);
  private _updateTexCoords = true;
  private _updateVertices = true;

  /** No texture - particles render as solid-color quads on a 1×1 white default. */
  public constructor(options?: ParticleSystemOptions);
  /** Single texture, no atlas - every particle uses the full texture as one frame. */
  public constructor(texture: Texture, options?: ParticleSystemOptions);
  /** Multi-frame atlas - each particle's `textureIndex` selects a frame. */
  public constructor(texture: Texture, frames: readonly Rectangle[], options?: ParticleSystemOptions);
  /** Spritesheet shorthand - texture + frames pulled from the sheet. */
  public constructor(spritesheet: Spritesheet, options?: ParticleSystemOptions);
  public constructor(
    sourceOrOptions?: Texture | Spritesheet | ParticleSystemOptions,
    framesOrOptions?: readonly Rectangle[] | ParticleSystemOptions,
    finalOptions?: ParticleSystemOptions,
  ) {
    super();

    // Disambiguate the four valid call shapes via instanceof checks.
    // The TS overloads above already prevent illegal combinations like
    // `(texture, sheet)` or `(sheet, frames)` at compile time; this
    // narrowing only sorts out the legal ones.
    let texture: Texture | null = null;
    let frames: readonly Rectangle[] | null = null;
    let options: ParticleSystemOptions;

    if (sourceOrOptions instanceof Texture) {
      texture = sourceOrOptions;

      if (Array.isArray(framesOrOptions)) {
        frames = framesOrOptions;
        options = finalOptions ?? {};
      } else {
        options = (framesOrOptions as ParticleSystemOptions | undefined) ?? {};
      }
    } else if (sourceOrOptions instanceof Spritesheet) {
      texture = sourceOrOptions.texture;
      frames = [...sourceOrOptions.frames.values()];
      options = (framesOrOptions as ParticleSystemOptions | undefined) ?? {};
    } else {
      options = sourceOrOptions ?? {};
    }

    const capacity = options.capacity ?? defaultCapacity;

    const eventOptions = validateParticleOptions(options, frames, capacity);

    this._gpu = options.gpuProgram?._createDriver(capacity, options.gpuAdaptation) ?? null;
    this.capacity = capacity;
    this.simulationSpace = options.simulationSpace ?? 'local';

    this._eventCapacity = eventOptions.capacity;
    this._maxEventDepth = eventOptions.depth;
    this._storage = new ParticleStorage(this._gpu === null ? capacity : 1);
    this._writer = new ParticleSlotWriter(this._storage);

    this._device = options.device ?? null;
    this._simulation = options.simulation ?? 'auto';
    // A mode the caller supplied is this system's to destroy; the default is
    // shared with every other system that did not supply one, so it is not.
    this._ownsRenderMode = options.render !== undefined;
    this._renderMode = options.render ?? getDefaultRenderMode();
    this._texture = texture ?? getDefaultWhiteTexture();

    if (frames !== null) {
      for (const frame of frames) {
        this._frames.push(frame.clone());
      }
    }

    // Particles live in the system's local space and travel arbitrarily far
    // from its origin, but the node's own bounds only ever describe one
    // texture frame there - so the viewport check would drop the whole cloud
    // the moment the emitter's origin scrolled off screen. See the class docs
    // for `cullArea`, which is how a system opts back in.
    this.cullable = false;

    this.resetTextureFrame();
    this._healTextureFrameOnLoad(this._texture);
  }

  /**
   * The render mode this system's particles are drawn with. Fixed at
   * construction via `ParticleSystemOptions.render`; the backend renderers
   * read it every draw to learn the vertex layout, shader and draw model.
   *
   * Without that option this is the shared default mode - the same instance
   * every other defaulted system draws with, so do not destroy it or mutate
   * its material.
   */
  public get renderMode(): ParticleRenderMode {
    return this._renderMode;
  }

  /** Native target of this emitting face. A bounded emitter may forward this reference without owning the system. */
  public get particleSystem(): this {
    return this;
  }

  /** Simulation-to-world transform for particle renderers, which do not consume shared transform-group records. Borrowed; do not mutate. */
  public getParticleTransform(): Matrix {
    return this.simulationSpace === 'local' ? this.getWorldTransform() : Matrix.identity;
  }

  /**
   * Emits in a node's local coordinates, converting position and velocity into this system's simulation space.
   * Scale and rotation remain authored in simulation units. The initializer must finish this writer before another emission.
   * Returns false at capacity, after destruction, or when a local target transform is singular.
   */
  public emitFrom(source: SceneNode, initialize?: (particle: ParticleWriter) => void): boolean {
    if (!this._sourceTransform(source, this._emissionTransform)) {
      return false;
    }

    const particle = this.emit();
    const generation = this._particleGeneration;

    if (particle === null) {
      return false;
    }

    initialize?.(particle);

    if (generation !== this._particleGeneration || this.destroyed) {
      return false;
    }

    const matrix = this._emissionTransform;
    const x = particle.position.x;
    const y = particle.position.y;
    const vx = particle.velocity.x;
    const vy = particle.velocity.y;

    particle.position.set(x * matrix.a + y * matrix.b + matrix.x, x * matrix.c + y * matrix.d + matrix.y);
    particle.velocity.set(vx * matrix.a + vy * matrix.b, vx * matrix.c + vy * matrix.d);

    return true;
  }

  /** Resolves source-local to simulation coordinates for package-owned spawn modules. @internal */
  public _sourceTransform(source: SceneNode, out: Matrix): boolean {
    if (this.destroyed || source.destroyed) {
      return false;
    }

    out.copy(source.getWorldTransform());

    if (this.simulationSpace === 'local') {
      const target = this.getWorldTransform();
      const determinant = target.a * target.d - target.b * target.c;

      if (determinant === 0 || !Number.isFinite(determinant)) {
        return false;
      }

      out.combine(target.getInverse(this._particleTransform));
    }

    return true;
  }

  public get texture(): Texture {
    return this._texture;
  }

  public set texture(texture: Texture) {
    this.setTexture(texture);
  }

  /**
   * The region of the texture this system renders, shared with the system.
   *
   * Read-only: the setter copies and invalidates the vertex, texcoord, bounds
   * and GPU frame-UV caches, so mutating the returned rectangle would leave
   * every one of them stale.
   */
  public get textureFrame(): ReadonlyRectangle {
    return this._textureFrame;
  }

  public set textureFrame(frame: ReadonlyRectangle) {
    this.setTextureFrame(frame);
  }

  /**
   * Atlas frames declared on this system, or empty when the texture is
   * used as a single frame. Each particle's {@link textureIndex} selects
   * an entry from this list; anything out of range shows frame 0.
   */
  public get frames(): readonly Rectangle[] {
    return this._frames;
  }

  /** `true` when the system declares more than one atlas frame. */
  public get hasAtlas(): boolean {
    return this._frames.length > 1;
  }

  public get vertices(): Float32Array {
    if (this._updateVertices) {
      const { width, height } = this._textureFrame;
      const offsetX = width / 2;
      const offsetY = height / 2;

      this._vertices[0] = 0 - offsetX;
      this._vertices[1] = 0 - offsetY;
      this._vertices[2] = width - offsetX;
      this._vertices[3] = height - offsetY;

      this._updateVertices = false;
    }

    return this._vertices;
  }

  public get texCoords(): Uint32Array {
    if (this._updateTexCoords) {
      const { width, height } = this._texture;
      const { left, top, right, bottom } = this._textureFrame;
      const minX = ((left / width) * 65535) & 65535;
      const minY = (((top / height) * 65535) & 65535) << 16;
      const maxX = ((right / width) * 65535) & 65535;
      const maxY = (((bottom / height) * 65535) & 65535) << 16;

      if (this._texture.flipY) {
        this._texCoords[0] = maxY | minX;
        this._texCoords[1] = maxY | maxX;
        this._texCoords[2] = minY | maxX;
        this._texCoords[3] = minY | minX;
      } else {
        this._texCoords[0] = minY | minX;
        this._texCoords[1] = minY | maxX;
        this._texCoords[2] = maxY | maxX;
        this._texCoords[3] = maxY | minX;
      }

      this._updateTexCoords = false;
    }

    return this._texCoords;
  }

  /** `true` for WebGPU compute or WebGL2 transform-feedback simulation. */
  public get gpuMode(): boolean {
    return this._gpuMode;
  }

  /** Actual simulation path after the most recent update; CPU until an eligible backend is attached. */
  public get simulationBackend(): 'cpu' | 'webgl2' | 'webgpu' {
    if (this._glState !== null) {
      return 'webgl2';
    }

    return this._gpuMode ? 'webgpu' : 'cpu';
  }

  /** @internal */
  public get glState(): ParticleGlState | null {
    return this._glState;
  }

  private get _simulationState(): ParticleGlState | ParticleGpuState | null {
    return this._glState ?? this._gpuState;
  }

  /** WebGPU state, or `null` for CPU and WebGL2 simulation. @internal */
  public get gpuState(): ParticleGpuState | null {
    return this._gpuState;
  }

  /** The cost-control policy passed at construction, if any. */
  public get gpuAdaptation(): GpuParticleAdaptation | null {
    return this._gpu?.adaptation ?? null;
  }

  /** The device program this system was built with, or `null` for a host-authored system. */
  public get gpuProgram(): GpuParticleProgram | null {
    return this._gpu?.program ?? null;
  }

  /** Device-owned state borrowed by native renderers and qualification tools. @internal */
  public get gpuPopulation(): ParticleGpuPopulation | null {
    return this._gpu?.population ?? null;
  }

  /** Whether live slots and lifetime are owned by the device or the existing host strategy. */
  public get populationOwnership(): 'host' | 'device' {
    return this._gpu === null ? 'host' : 'device';
  }

  /**
   * Copies the device population's complete state on the GPU, without a readback, for example as a
   * timeline checkpoint. The copy restores into this system or into a new one built from an identical
   * program, capacity and render mode on the same device. Requires a population that has stepped
   * on its device and no queued `emitGpu` commands. The caller owns the checkpoint and destroys it.
   */
  public captureGpuState(): GpuParticleCheckpoint {
    const population = this._gpu?.population ?? null;

    if (population === null || this._gpu?.pending !== false) {
      throw new Error('captureGpuState requires a stepped device population without queued emissions.');
    }

    return new GpuParticleCheckpoint(population.captureState(), this._gpu.adaptation?.emissionCarry ?? 0);
  }

  /**
   * Replaces the device population's state with a checkpoint's, creating the population on the
   * checkpoint's device when this system has none yet. Simulation continues from the restored step
   * exactly as from the captured one. Queued `emitGpu` commands are rejected.
   */
  public restoreGpuState(checkpoint: GpuParticleCheckpoint): this {
    const state = checkpoint._populationState;

    if (this._gpu === null || this._gpu.pending || this.destroyed) {
      throw new Error('restoreGpuState requires a live device-owned system without queued emissions.');
    }

    if (this._gpu.population === null) {
      this._gpu.compile(this._backend, this._device ?? state.device, this._renderMode.gpuTrail);
    }

    this._gpu.population?.restoreState(state);
    this._gpu.adaptation?.restored(checkpoint._emissionCarry);

    return this;
  }

  /** Borrow fields without transferring ownership; sample their latest published textures on each update. */
  public setGpuFields(bindings: GpuParticleFieldBindings | null): this {
    if (this._gpu === null) {
      throw new Error('GPU field bindings require a device-owned particle program.');
    }

    this._gpu.setFields(bindings);

    return this;
  }

  /** Installs one owner's bindings and restores its fallback only if they are still active. @internal */
  public _borrowGpuFields(bindings: GpuParticleFieldBindings, fallback: GpuParticleFieldBindings): () => void {
    if (this._gpu === null || this.destroyed) {
      throw new Error('GPU field bindings require a live device-owned particle system.');
    }

    return this._gpu.borrowFields(bindings, fallback);
  }

  /** Most recently requested device snapshot, or null until one completes. Never refreshed implicitly. */
  public get gpuDiagnostics(): GpuParticleDiagnostics | null {
    return this._gpu?.diagnostics ?? null;
  }

  /** Queue at most 256 bounded initialization commands per step. No particle objects or host lifetime clocks are created. */
  public emitGpu(count: number, options: GpuParticleEmissionOptions = {}): this {
    if (this._gpu === null || this.destroyed) {
      throw new Error('emitGpu requires a live ParticleSystem with a GpuParticleProgram.');
    }

    this._gpu.emit(count, options);

    return this;
  }

  /** Explicit asynchronous count/overflow inspection. Simulation and indirect drawing never wait for it. */
  public async readGpuDiagnostics(): Promise<GpuParticleDiagnostics> {
    if (this._gpu === null) {
      throw new Error('Device particle population has not been prepared. Attach to WebGPU and update first.');
    }

    return this._gpu.readDiagnostics();
  }

  /** Epoch for cancelling stale package-owned emissions after a simulation step, clear or backend replacement. @internal */
  public get _particleGeneration(): number {
    return this._storageGeneration;
  }

  /**
   * Upper bound of the slot range that can hold live particles.
   *
   * Exact on the CPU path: after each `update()` slots `[0, slotUpperBound)` are all
   * alive. On the GPU path it is a high-water mark whose range can contain dead
   * holes that future emissions fill; {@link aliveCount} counts the live ones.
   */
  public get slotUpperBound(): number {
    if (this.destroyed) {
      return 0;
    }

    return this._gpu === null ? this._storage.count : this.capacity;
  }

  /** Host live count; device-owned programs return the latest explicit diagnostic snapshot, or zero before inspection. */
  public get aliveCount(): number {
    if (this._gpu !== null) {
      return this._gpu.diagnostics?.alive ?? 0;
    }

    const { alive, count } = this._storage;
    let live = 0;

    for (let i = 0; i < count; i++) {
      if (alive[i] === 1) {
        live++;
      }
    }

    return live;
  }

  public get spawnModules(): readonly ParticleSpawnModule[] {
    return this._spawnModules;
  }

  public get updateModules(): readonly ParticleUpdateModule[] {
    return this._updateModules;
  }

  public get deathModules(): readonly ParticleDeathModule[] {
    return this._deathModules;
  }

  /** Buffer bytes uploaded by the last GPU update; excludes allocation, lookup tables and death downloads. */
  public get lastUploadBytes(): number {
    return this._gpu?.population?.lastUploadBytes ?? this._simulationState?.lastUploadBytes ?? 0;
  }

  /** Buffer upload calls made by the last GPU update. */
  public get lastUploadCount(): number {
    return this._gpu?.population?.lastUploadCount ?? this._simulationState?.lastUploadCount ?? 0;
  }

  /** Compute or transform-feedback passes submitted by the last GPU update. */
  public get lastDispatchCount(): number {
    return this._gpu?.population?.lastDispatchCount ?? this._simulationState?.lastDispatchCount ?? 0;
  }

  /** Total synchronous event deliveries dropped at the queue or recursion limit. */
  public get droppedEvents(): number {
    return this._events?.dropped ?? 0;
  }

  /** Synchronous event callbacks delivered in the most recent update. */
  public get deliveredEvents(): number {
    return this._events?.delivered ?? 0;
  }

  /**
   * Registers an owned synchronous event module. Requires CPU simulation so snapshots and ordering are authoritative.
   * Existing ParticleDeathModule callbacks retain their asynchronous GPU behavior when no event module is present.
   */
  public addEventModule(module: ParticleEventModule): this {
    this._assertHostPopulation();

    const events = this._events ?? module._createDispatcher(this, this._eventCapacity, this._maxEventDepth);

    events.add(module);
    this._events = events;
    this._storage.reportCollision = (index, normalX, normalY) => this._events?.collision(index, normalX, normalY);
    this._invalidateProgram();

    return this;
  }

  /** Queues a named visual event in simulation coordinates. Callbacks may append to the current bounded delivery batch. */
  public emitEvent(name: string, x = 0, y = 0): this {
    if (!this.destroyed) {
      this._events?.explicit(name, x, y);
    }

    return this;
  }

  public clearEventModules(): this {
    this._events?.destroy();
    this._events = null;
    delete this._storage.reportCollision;
    this._invalidateProgram();

    return this;
  }

  public setTexture(texture: Texture): this {
    if (this._texture !== texture) {
      this._texture = texture;
      this.resetTextureFrame();
      this._healTextureFrameOnLoad(texture);
    }

    return this;
  }

  /**
   * A deferred texture handle is 0x0 until its payload arrives, so the frame
   * reset that precedes this call sized every particle quad to nothing. Pick up
   * the real dimensions once the load resolves, unless the texture was swapped
   * or a frame was chosen deliberately in the meantime - an empty frame is the
   * only state this may overwrite.
   */
  private _healTextureFrameOnLoad(texture: Texture): void {
    if (texture.ready) {
      return;
    }

    void this._resetTextureFrameOnLoad(texture);
  }

  private async _resetTextureFrameOnLoad(texture: Texture): Promise<void> {
    try {
      await texture.loaded;
    } catch {
      return; // a failed load shows the missing-texture placeholder; nothing to heal
    }

    if (this._texture !== texture || this.destroyed) {
      return;
    }

    if (this._textureFrame.width === 0 && this._textureFrame.height === 0) {
      this.resetTextureFrame();
    }

    // Frame UVs are divided by the texture size and uploaded to the device
    // once, when the GPU state is built. A system that reached the GPU path
    // while the texture was still 0x0 therefore holds non-finite coordinates
    // that no frame-level invalidation reaches.
    this._refreshGpuFrames();
  }

  public setTextureFrame(frame: ReadonlyRectangle): this {
    this._textureFrame.set(frame.x, frame.y, frame.width, frame.height);
    this._updateTexCoords = true;
    this._updateVertices = true;

    this.setLocalBounds(0, 0, frame.width, frame.height);
    // Every public path that changes the texture or the frame - including
    // `setTexture`, which resets the frame - funnels through here, and the
    // device's copy of the UVs is only written when something asks for it.
    this._refreshGpuFrames();

    return this;
  }

  /**
   * Re-bakes the device-side frame UVs. The CPU path recomputes them every
   * frame from the live texture and `textureFrame`; the GPU path holds them in
   * a uniform buffer that is written only here and at construction, so the two
   * backends sample different rects until this runs.
   */
  private _refreshGpuFrames(): void {
    this._simulationState?.refreshFrames(this._frames, this._texture, this._textureFrame);
  }

  public resetTextureFrame(): this {
    return this.setTextureFrame(Rectangle.temp.set(0, 0, this._texture.width, this._texture.height));
  }

  /**
   * Registers a spawn module. The system takes ownership: {@link clearSpawnModules}
   * and {@link destroy} call `destroy()` on it, so one module instance must not
   * be shared between systems.
   */
  public addSpawnModule(mod: ParticleSpawnModule): this {
    this._assertHostPopulation();

    this._spawnModules.push(mod);

    return this;
  }

  /**
   * Registers an update module. Modules run in registration order, each seeing
   * what the previous ones did.
   *
   * Modules may be added and removed at any time, including mid-flight: the
   * next update rebuilds whatever the change invalidated. On the GPU path that
   * is the compute program alone - live particles keep the state the device has
   * been integrating. Adding a module without the selected shader implementation to a
   * running GPU system is the one change that cannot preserve them: the
   * simulation moves to the CPU, which has no copy of the integrated state, so
   * the system clears its live particles rather than continuing from stale
   * values (see {@link clearParticles}).
   *
   * The system takes ownership as for {@link addSpawnModule}: clearing the list
   * or destroying the system destroys the module instance it was given.
   */
  public addUpdateModule(mod: ParticleUpdateModule): this {
    this._assertHostPopulation();

    this._updateModules.push(mod);
    this._invalidateProgram();

    return this;
  }

  /**
   * Registers a death module. The system takes ownership: {@link clearDeathModules}
   * and {@link destroy} call `destroy()` on it, so one instance must not be
   * shared between systems.
   */
  public addDeathModule(mod: ParticleDeathModule): this {
    this._assertHostPopulation();

    const hadNone = this._deathModules.length === 0;

    this._deathModules.push(mod);

    // The GPU program only carries the death-reporting path when the system has
    // a death module, so gaining the first one rebuilds it.
    if (hadNone) {
      this._invalidateProgram();
    }

    return this;
  }

  public clearSpawnModules(): this {
    for (const mod of this._spawnModules) {
      mod.destroy();
    }

    this._spawnModules.length = 0;

    return this;
  }

  public clearUpdateModules(): this {
    for (const mod of this._updateModules) {
      mod.destroy();
    }

    this._updateModules.length = 0;
    this._invalidateProgram();

    return this;
  }

  public clearDeathModules(): this {
    this._deathGeneration++;
    this._resetPendingDeaths();
    this._simulationState?.discardDeaths();

    for (const mod of this._deathModules) {
      mod.destroy();
    }

    this._deathModules.length = 0;
    this._invalidateProgram();

    return this;
  }

  /**
   * Brings one particle into existence and returns a writer for its initial
   * values, or `null` when the system is at {@link capacity}.
   *
   * The particle starts at the spawn defaults - origin, no velocity, unit
   * scale, no rotation, opaque white, frame 0, one second of life - so a caller
   * writes only what it varies. The returned writer is a cursor that the next
   * `emit()` rebinds, so it must not be stored.
   *
   * Emission is the only per-particle write that is true on every backend:
   * spawn values originate on the CPU and are uploaded from there, while
   * everything the simulation integrates afterwards lives wherever the
   * simulation runs.
   *
   * @example
   * ```ts
   * const particle = system.emit();
   *
   * if (particle) {
   *     particle.position.set(120, 40);
   *     particle.velocity.set(0, -80);
   *     particle.lifetime = 2;
   * }
   * ```
   */
  public emit(): ParticleWriter | null {
    this._assertHostPopulation();

    if (this.destroyed) {
      return null;
    }

    const slot = this._spawnSlot();

    if (slot < 0) {
      return null;
    }

    if (__DEV__) {
      // One writer per emission in development, so a writer kept past the next
      // emit() throws on use rather than filling the wrong particle. Production
      // keeps the single cursor: the check teaches the contract, it does not
      // enforce it at runtime cost.
      this._writer.retire();
      this._writer = new ParticleSlotWriter(this._storage);
    }

    return this._writer.bind(slot);
  }

  /**
   * Allocates one slot at the spawn defaults and returns its index, or `-1` at
   * capacity. Backs {@link emit}; the simulation's own machinery addresses
   * particles by slot, the public surface does not.
   * @internal
   */
  public _spawnSlot(): number {
    this._assertHostPopulation();

    const slot = this._gpuMode ? this._spawnGpu() : this._spawnCpu();

    if (slot >= 0) {
      this._storage.reset(slot);
    }

    return slot;
  }

  /**
   * Begin recording the slots handed out by {@link spawn}.
   *
   * Callers that post-process freshly spawned particles cannot infer which
   * slots those are from {@link slotUpperBound}: in GPU mode a spawn may recycle a
   * dead slot below the high-water mark, leaving the count unchanged, and the
   * reused slots are scattered rather than contiguous. Pass the returned token
   * back to {@link _endSpawnRecording}.
   *
   * @internal
   */
  public _beginSpawnRecording(): number[] | null {
    const previous = this._spawnRecord;

    this._spawnRecord = [];

    return previous;
  }

  /**
   * End the recording started by {@link _beginSpawnRecording} and return the
   * slots allocated during it. Slots are also handed to an enclosing recording
   * so a nested spawn stays visible to the outer window.
   *
   * @internal
   */
  public _endSpawnRecording(previous: number[] | null): readonly number[] {
    const recorded = this._spawnRecord ?? [];

    this._spawnRecord = previous;

    if (previous !== null) {
      for (const slot of recorded) {
        previous.push(slot);
      }
    }

    return recorded;
  }

  /**
   * Shifts the particles a sub-emitter just produced by `(x, y)`, so a child
   * spawner's distributions read as offsets from the death position.
   * @internal
   */
  public _offsetSpawned(slots: readonly number[], x: number, y: number): void {
    const { posX, posY } = this._storage;

    for (const slot of slots) {
      posX[slot] = posX[slot]! + x;
      posY[slot] = posY[slot]! + y;
    }
  }

  /** Clears particles and pending death callbacks while retaining allocated simulation resources. */
  public clearParticles(): this {
    this._gpu?.clear();
    this._deathGeneration++;
    this._storageGeneration++;
    this._gpuDirtySlots.clear();
    this._resetPendingDeaths();
    this._simulationState?.discardDeaths();
    this._events?.clear();
    const storage = this._storage;

    storage.count = 0;
    this._spawnHint = 0;
    storage.alive.fill(0);
    storage.lifetime.fill(0);
    storage.elapsed.fill(0);

    return this;
  }

  private _releaseSimulation(): void {
    this._gpu?.release();
    this._simulationState?.destroy();
    this._gpuState = null;
    this._glState = null;
    this._gpuMode = false;
    this._compiled = false;
    this.clearParticles();
  }

  /**
   * @internal
   *
   * Collect-hook: captures the active GPU-capable backend before this node is
   * emitted so the next `update()` can compile a pipeline for it. Re-subscribes
   * to that backend's reset signals, and rebuilds when either the backend
   * reference changes (device-loss recovery) or the same backend resets.
   */
  public override collect(builder: RenderPlanBuilder, seq?: number): void {
    this.prepareParticleBackend(builder.backend);
    this._gpu?.adaptation?.observe(builder.cullRect, this, true);
    super.collect(builder, seq);
  }

  /** Bind the one native simulation backend before any primary or borrowed output is drawn. @internal */
  public prepareParticleBackend(backend: RenderBackend): void {
    if (this._gpu !== null) {
      const device = (backend as { device?: GPUDevice }).device;

      if (device === undefined || (this._device !== null && this._device !== device)) {
        throw new Error('GpuParticleProgram requires the same WebGPU device for simulation and rendering.');
      }
    }

    if (this._backend !== backend) {
      for (const signal of this._backendSignals) {
        signal.remove(this._onBackendReset);
      }

      this._backendSignals.length = 0;
      this._backend = backend;
      const events = backend as unknown as {
        onContextLost?: Signal;
        onContextRestored?: Signal;
        onDeviceLost?: Signal;
        onDeviceRestored?: Signal;
      };

      for (const signal of [events.onContextLost, events.onContextRestored, events.onDeviceLost, events.onDeviceRestored]) {
        if (signal !== undefined) {
          signal.add(this._onBackendReset);
          this._backendSignals.push(signal);
        }
      }

      const population = this._gpu?.population ?? null;

      if (population !== null && population.device === (backend as { device?: GPUDevice }).device) {
        return;
      }

      if (this._simulationState !== null || population !== null) {
        this._releaseSimulation();
      }

      this._gpuMode = false;
      this._compiled = false;
    }
  }

  /** Per-frame entry point. Reentrant calls during a module or event callback do not start a second step. */
  public update(delta: Seconds): this {
    if (this.destroyed || this._updating) {
      return this;
    }

    this._updating = true;
    this._storageGeneration++;

    try {
      if (this._glState?.destroyed === true) {
        this._releaseSimulation();
      }

      if (!this._compiled) {
        this._compile();
        this._compiled = true;
      }

      const dt = delta;

      if (this._gpu !== null) {
        const surface = this._gpu.surface;
        const surfaceTransform =
          surface instanceof SceneNode ? this._sourceTransform(surface, this._surfaceTransform) && this._surfaceTransform : null;
        this._gpu.update(dt, this._backend, this._texture, this._frames[0] ?? this._textureFrame, surfaceTransform, this.vertices);
        this._gpu.adaptation?.applyCull(this);

        return this;
      }

      // 1. Emit (CPU writes storage in both modes).
      for (let i = 0; i < this._spawnModules.length; i++) {
        this._spawnModules[i]!.apply(this, dt);
      }

      if (this._gpuMode) {
        this._updateGpu(dt);
      } else {
        this._updateCpu(dt);
      }

      return this;
    } finally {
      this._updating = false;
    }
  }

  public override destroy(): void {
    if (this.destroyed) {
      return;
    }

    this._deathGeneration++;

    for (const signal of this._backendSignals) {
      signal.remove(this._onBackendReset);
    }

    this._backendSignals.length = 0;
    super.destroy();

    this.clearSpawnModules();
    this.clearUpdateModules();
    this.clearDeathModules();
    this.clearEventModules();

    // Only a mode this system exclusively owns goes down with it. The shared
    // default is process-wide: destroying it here would tear the material,
    // geometry and compiled program out from under every other system still
    // drawing with it.
    if (this._ownsRenderMode) {
      this._renderMode.destroy();
    }

    if (this._simulationState !== null) {
      this._simulationState.destroy();
      this._gpuState = null;
      this._glState = null;
      this._resetPendingDeaths();
    }

    this._gpu?.destroy();

    for (const frame of this._frames) {
      frame.destroy();
    }

    this._frames.length = 0;

    this._gpuMode = false;
    this._compiled = false;
    this._storage.count = 0;
    this._storage.alive.fill(0);
    this._textureFrame.destroy();
    this._particleTransform.destroy();
    this._emissionTransform.destroy();
  }

  /**
   * Marks the compiled program stale. The next update decides what that costs:
   * a GPU system that stays GPU-eligible rebuilds only its program, everything
   * else follows the transition rules in {@link _compile}.
   */
  private _invalidateProgram(): void {
    this._compiled = false;
  }

  private _assertHostPopulation(): void {
    if (this._gpu !== null) {
      throw new Error(
        'Device-owned programs use emitGpu and program stages; host writers, modules and synchronous callbacks require a host-owned population.',
      );
    }
  }

  private _compile(): void {
    if (this._gpu !== null) {
      this._gpuMode = this._gpu.compile(this._backend, this._device, this._renderMode.gpuTrail);

      return;
    }

    const gl = (this._backend as unknown as { context?: WebGL2RenderingContext } | null)?.context;

    if (gl !== undefined && typeof gl.createTransformFeedback === 'function' && this._device === null) {
      this._compileGl(gl);

      return;
    }

    const eligible =
      this._simulation !== 'cpu' &&
      this._events === null &&
      this._updateModules.every(m => typeof m.wgsl === 'function') &&
      this._renderMode.gpuEligible;

    // Already running on the GPU: keep the buffers the device has been
    // integrating and swap the program, or - when the change made the system
    // CPU-only - drop the state and the particles with it, because the CPU
    // holds no copy of what the device computed.
    if (this._gpuState !== null) {
      if (eligible) {
        this._gpuState.setProgram(this._updateModules, this._deathModules.length > 0);

        return;
      }

      this._releaseSimulation();

      return;
    }

    // Duck-typed `instanceof WebGpuBackend` - avoids importing the
    // backend class (which registers a renderer for ParticleSystem
    // and would create a circular dependency). WebGl2Backend has no
    // `device` field, so this naturally falls back to CPU mode.
    const backendDevice = (this._backend as { device?: GPUDevice } | null)?.device ?? null;
    const device = this._device ?? backendDevice;

    if (device === null) {
      return;
    }

    if (!eligible) {
      return;
    }

    this._gpuState = new ParticleGpuState(
      device,
      this.capacity,
      this._updateModules,
      this._frames,
      this._texture,
      this._textureFrame,
      this._deathModules.length > 0,
    );
    this._gpuMode = true;

    // Mark every currently-alive slot dirty so the initial upload
    // matches CPU state; subsequent frames only push deltas.
    const { alive, count } = this._storage;

    for (let i = 0; i < count; i++) {
      if (alive[i] === 1) {
        this._gpuDirtySlots.add(i);
      }
    }
  }

  private _compileGl(gl: WebGL2RenderingContext): void {
    const eligible =
      this._simulation !== 'cpu' &&
      this._events === null &&
      this._renderMode instanceof QuadParticles &&
      this._updateModules.every(m => typeof m.glsl === 'function');

    if (!eligible || gl.isContextLost()) {
      if (this._glState !== null) {
        this._releaseSimulation();
      }

      return;
    }

    const textureCount = 1 + this._updateModules.reduce((count, mod) => count + (mod.glsl!().textures?.length ?? 0), 0);

    if (
      textureCount > gl.getParameter(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS) ||
      Math.max(1, this._frames.length) > gl.getParameter(gl.MAX_TEXTURE_SIZE)
    ) {
      if (this._glState !== null) {
        this._releaseSimulation();
      }

      return;
    }

    if (this._glState !== null) {
      this._glState.setProgram(this._updateModules, this._deathModules.length > 0);

      return;
    }

    this._glState = new ParticleGlState(
      gl,
      this.capacity,
      this._updateModules,
      this._frames,
      this._texture,
      this._textureFrame,
      this._deathModules.length > 0,
    );
    const renderer = this._backend?.rendererRegistry.resolve(this) as unknown as
      | { _trackSimulation?: (state: ParticleGlState) => void }
      | undefined;
    renderer?._trackSimulation?.(this._glState);
    this._gpuMode = true;

    for (let i = 0; i < this._storage.count; i++) {
      if (this._storage.alive[i] === 1) {
        this._gpuDirtySlots.add(i);
      }
    }
  }

  private _spawnCpu(): number {
    const storage = this._storage;

    if (storage.count >= this.capacity) {
      return -1;
    }

    const slot = storage.count++;

    storage.alive[slot] = 1;
    this._spawnRecord?.push(slot);

    return slot;
  }

  private _spawnGpu(): number {
    const capacity = this.capacity;
    const storage = this._storage;
    const alive = storage.alive;
    const start = this._spawnHint;

    // Search forward from hint, then wrap.
    for (let i = start; i < capacity; i++) {
      if (alive[i] === 0) {
        return this._claimGpuSlot(i, i + 1 === capacity ? 0 : i + 1);
      }
    }

    for (let i = 0; i < start; i++) {
      if (alive[i] === 0) {
        return this._claimGpuSlot(i, i + 1);
      }
    }

    return -1;
  }

  private _claimGpuSlot(slot: number, nextHint: number): number {
    const storage = this._storage;

    storage.alive[slot] = 1;
    this._spawnHint = nextHint;

    if (slot >= storage.count) {
      storage.count = slot + 1;
    }

    this._gpuDirtySlots.add(slot);
    this._spawnRecord?.push(slot);

    return slot;
  }

  private _updateCpu(dt: number): void {
    const storage = this._storage;
    const { posX, posY, velX, velY, rotations, rotationSpeeds, elapsed, lifetime, alive } = storage;
    const liveCount = storage.count;
    this._events?.before();

    for (let i = 0; i < liveCount; i++) {
      posX[i] = posX[i]! + velX[i]! * dt;
      posY[i] = posY[i]! + velY[i]! * dt;
      rotations[i] = rotations[i]! + rotationSpeeds[i]! * dt;
      elapsed[i] = elapsed[i]! + dt;
    }

    for (let i = 0; i < this._updateModules.length; i++) {
      this._updateModules[i]!.apply(storage, dt);
    }

    this._events?.after();

    // Compact: forward pass, report deaths on expired, copy survivors down.
    const deathModules = this._deathModules;
    const generation = this._storageGeneration;
    let writeIndex = 0;

    for (let readIndex = 0; readIndex < storage.count; readIndex++) {
      if (elapsed[readIndex]! >= lifetime[readIndex]!) {
        this._events?.death(readIndex);

        if (deathModules.length > 0) {
          this._reportDeath(storage.snapshot(readIndex));

          if (this.destroyed || generation !== this._storageGeneration) {
            return;
          }
        }

        alive[readIndex] = 0;
        continue;
      }

      if (writeIndex !== readIndex) {
        storage.copySlot(readIndex, writeIndex);
        this._events?.copySlot(readIndex, writeIndex);
        alive[writeIndex] = 1;
      }

      writeIndex++;
    }

    for (let i = writeIndex; i < storage.count; i++) {
      alive[i] = 0;
    }

    storage.count = writeIndex;
    this._events?.flush();
  }

  /** Hands one death snapshot to every registered death module, in registration order. */
  private _reportDeath(death: ParticleDeathContext): void {
    const deathModules = this._deathModules;
    const generation = this._deathGeneration;

    for (let m = 0; m < deathModules.length; m++) {
      deathModules[m]!.onDeath(this, death);

      if (this.destroyed || generation !== this._deathGeneration) {
        return;
      }
    }
  }

  private _updateGpu(dt: number): void {
    const state = this._simulationState!;
    // CPU advances its own copy of `elapsed` for expire detection only.
    // GPU's `timing[idx].x` is advanced independently inside the compute
    // shader; the two are never synced after spawn. They tick at the
    // same rate (both add `dt` per frame) so they stay equivalent in
    // practice (modulo numerical drift).
    const storage = this._storage;
    const { elapsed, lifetime, alive } = storage;
    const liveCount = storage.count;
    const reportsDeaths = this._deathModules.length > 0;
    let overflow = false;

    // Upload spawn time before advancing the CPU clock. Even a particle that
    // expires immediately must reach the device before its expiry marker.
    if (this._gpuDirtySlots.size > 0) {
      state.uploadDirty(this, this._gpuDirtySlots);
      this._gpuDirtySlots.clear();
    }

    for (let i = 0; i < liveCount; i++) {
      if (alive[i] === 0) {
        continue;
      }

      elapsed[i] = elapsed[i]! + dt;

      if (elapsed[i]! >= lifetime[i]!) {
        const report = reportsDeaths && this._pendingDeathCount < this.capacity;
        overflow ||= reportsDeaths && !report;

        // The lifetime is about to become the expiry sentinel, so keep the one
        // the particle was spawned with: it is the CPU's own value, and the
        // record the device appends carries only what the device integrated.
        if (report) {
          const queued = this._pendingDeathLifetimes.get(i);

          if (queued === undefined) {
            this._pendingDeathLifetimes.set(i, [lifetime[i]!]);
          } else {
            queued.push(lifetime[i]!);
          }

          this._pendingDeathCount++;
        }

        alive[i] = 0;
        lifetime[i] = -1; // sentinel - the shader captures it, then skips

        // Only the sentinel goes up. A full slot upload would overwrite the
        // position and velocity the device integrated with the CPU's spawn-time
        // copy, which is precisely the staleness the death record avoids.
        this._gpuDirtySlots.delete(i);
        state.uploadExpiry(i, report);
      }
    }

    if (__DEV__ && overflow && !this._deathOverflowReported) {
      this._deathOverflowReported = true;
      logger.warn(
        `ParticleSystem: more than the system's capacity of ${storage.capacity} deaths await readback. ` +
          'The excess is dropped: those particles expire without a death callback. Deaths queue on the device while readbacks are in flight, ' +
          'so this means either the death callbacks are outpacing the readback or the system recycles slots faster than it can report them.',
        { source: 'particles' },
      );
    }

    // Dispatch over the pre-trim range: a slot that expired at the tail still
    // has to be visited once, or its death record is never appended.
    const staged = state.dispatch(dt, liveCount, this._pendingDeathCount);

    // Trim trailing dead slots for the next frame.
    let newLiveCount = storage.count;

    while (newLiveCount > 0 && alive[newLiveCount - 1] === 0) {
      newLiveCount--;
    }

    storage.count = newLiveCount;

    // Deaths the device could not stage stay queued here: they are appended
    // behind the ones already in the death buffer and travel with the batch
    // that does get staged.
    if (staged) {
      const pending = this._pendingDeathLifetimes;

      this._pendingDeathLifetimes = new Map();
      this._pendingDeathCount = 0;

      void this._drainDeaths(pending);
    }
  }

  /**
   * Forgets deaths that were queued for a GPU state that no longer exists. The
   * records they describe lived in that state's device buffer, so a rebuilt
   * state would stage that many records out of a freshly zeroed buffer and hand
   * every death module a zero-valued context.
   */
  private _resetPendingDeaths(): void {
    this._pendingDeathLifetimes.clear();
    this._pendingDeathCount = 0;
    // Re-armed with the backlog itself: the warning reports a condition, not a
    // process-lifetime event.
    this._deathOverflowReported = false;
  }

  /**
   * Delivers a staged batch of deaths once its readback has landed. Each record
   * carries what the device integrated; the lifetime comes from the CPU, which
   * is where it was written at spawn.
   */
  private async _drainDeaths(pending: Map<number, number[]>): Promise<void> {
    const generation = this._deathGeneration;
    await this._simulationState?.readDeaths(records => {
      for (const record of records) {
        if (this.destroyed || this._deathGeneration !== generation) {
          return;
        }

        // Fire-and-forget caller: a throwing module must neither reject the drain
        // unhandled nor cost the rest of the batch its deliveries.
        try {
          this._reportDeath({
            x: record.x,
            y: record.y,
            velocityX: record.velocityX,
            velocityY: record.velocityY,
            rotation: record.rotation,
            scaleX: record.scaleX,
            scaleY: record.scaleY,
            color: record.color,
            elapsed: record.elapsed,
            // Records are slot-ordered and, within a slot, in the order the
            // device appended them - which is the order the lifetimes queued.
            lifetime: pending.get(record.slot)?.shift() ?? 0,
          });
        } catch (error: unknown) {
          logger.error('A particle death module threw.', {
            source: 'ParticleSystem',
            ...(error instanceof Error && { error }),
          });
        }
      }
    });
  }
}
