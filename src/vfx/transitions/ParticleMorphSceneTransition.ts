import {
  SceneTransition,
  type SceneTransitionEnvironment,
  type SceneTransitionFrame,
  type SceneTransitionRequirements,
  type SceneTransitionSession,
} from '#core/scene/SceneTransition';
import type { Seconds } from '#core/units';
import { Matrix } from '#math/Matrix';
import { Geometry } from '#rendering/geometry/Geometry';
import { INSTANCE_TRANSFORM_GLSL, INSTANCE_TRANSFORM_WGSL } from '#rendering/shader/instanceContract';
import { MeshMaterial } from '#rendering/material/MeshMaterial';
import { RenderBatch } from '#rendering/RenderBatch';
import type { RenderingContext } from '#rendering/RenderingContext';
import type { RenderTexture } from '#rendering/texture/RenderTexture';
import { Shader } from '#rendering/shader/Shader';
import { Sprite } from '#rendering/sprite/Sprite';
import { UniformType } from '#rendering/uniforms/UniformType';
import { RenderBackendType } from '#rendering/RenderBackendType';

import { isVfxBackendAvailable } from '#vfx/backendAvailability';
import fragment from '#vfx/shaders/chunks/particle-morph.frag';
import vertex from '#vfx/shaders/chunks/particle-morph.vert';
import wgsl from '#vfx/shaders/chunks/particle-morph.wgsl';

import { particleCells, quadIndices } from './ParticleSceneTransition';

export const morphShader = new Shader({
  uniformSchema: { motion: UniformType.Vec4, seed: UniformType.Uint, orientation: UniformType.Float },
  glsl: { vertex: `#version 300 es\n${INSTANCE_TRANSFORM_GLSL}\n${vertex}`, fragment },
  wgsl: `${INSTANCE_TRANSFORM_WGSL}\n${wgsl}`,
});

/** Options for {@link ParticleMorphSceneTransition}. */
export interface ParticleMorphSceneTransitionOptions {
  /** Morph duration in seconds, counted from the scene switch. Default `1.2`. */
  readonly duration?: Seconds;
  /** Exact number of cells moved between the two captures, 1..65536. Default `8192`. */
  readonly particleCount?: number;
  /** Peak sideways swing of each cell in logical screen pixels. Default `120`. */
  readonly arc?: number;
  /** Stable uint32 seed for the cell pairing and trajectories. Default `1`. */
  readonly seed?: number;
}

/** Native resources of one morph; the captures stay owned by the Director. @internal */
export interface ParticleMorphState {
  readonly sprite: Sprite;
  geometry: Geometry | null;
  material: MeshMaterial<typeof morphShader.uniformSchema> | null;
  batch: RenderBatch | null;
}

/**
 * Pairs every cell of the outgoing snapshot with a cell of the incoming scene through a seeded
 * permutation, then flies each cell to its partner while its color blends between the two captures.
 *
 * Unlike the dissolve and reconstruct transitions, both captures are live in the same frame: the
 * outgoing scene is frozen at the switch and the incoming scene keeps rendering into its texture, so
 * the morph ends on the incoming scene's current pixels. Cells start exactly on their outgoing
 * pixels and land exactly on their incoming ones; motion is analytic in the vertex stage, with one
 * static mesh and one draw per frame. The pairing is a deterministic shuffle rather than a
 * content-aware correspondence.
 */
export class ParticleMorphSceneTransition extends SceneTransition {
  public readonly duration: Seconds;
  public readonly particleCount: number;
  public readonly arc: number;
  public readonly seed: number;

  public constructor(options: ParticleMorphSceneTransitionOptions = {}) {
    super();
    const duration = options.duration ?? 1.2;
    const count = options.particleCount ?? 8192;
    const arc = options.arc ?? 120;
    const seed = options.seed ?? 1;

    if (!Number.isFinite(duration) || duration < 0) {
      throw new RangeError('Particle morph duration must be finite and nonnegative.');
    }

    if (!Number.isInteger(count) || count < 1 || count > 65536) {
      throw new RangeError('Particle morph transitions require 1..65536 particles.');
    }

    if (!Number.isFinite(arc) || arc < 0 || arc > 1e6) {
      throw new RangeError('Particle morph arc must be finite and in [0, 1000000].');
    }

    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
      throw new RangeError('Particle morph seed must be a uint32.');
    }

    this.duration = duration as Seconds;
    this.particleCount = count;
    this.arc = arc;
    this.seed = seed;
  }

  public override getRequirements(): SceneTransitionRequirements {
    return { outgoingFrame: 'snapshot', currentFrame: 'texture' };
  }

  /** @internal */
  public _createState(): ParticleMorphState {
    return { sprite: new Sprite(null), geometry: null, material: null, batch: null };
  }

  /** @internal */
  public _destroyState(state: ParticleMorphState): void {
    state.sprite.texture = null;
    state.sprite.destroy();
    state.batch?.destroy();
    state.material?.destroy();
    state.geometry?.destroy();
  }

  /**
   * Draw the morph at `progress` in [0, 1]. Without both captures it draws whichever scene exists,
   * full frame. @internal
   */
  public _render(
    rendering: RenderingContext,
    outgoing: RenderTexture | null,
    incoming: RenderTexture | null,
    progress: number,
    state: ParticleMorphState,
  ): void {
    const view = rendering.screenView.getBounds();
    const width = Math.max(1, view.right - view.left);
    const height = Math.max(1, view.bottom - view.top);

    if (outgoing === null || incoming === null || !isVfxBackendAvailable(rendering.backend)) {
      const plain = incoming ?? outgoing;

      if (plain !== null) {
        state.sprite.texture = plain;
        state.sprite.width = width;
        state.sprite.height = height;
        rendering.render(state.sprite, { view: rendering.screenView });
      }

      return;
    }

    if (state.batch === null || state.material === null) {
      state.geometry = createMorphGeometry(this.particleCount, width / height, this.seed);
      state.material = new MeshMaterial({ shader: morphShader, textures: { uOutgoing: outgoing, uIncoming: incoming } });
      state.material.uniforms.seed.set(this.seed);
      state.batch = new RenderBatch(state.geometry, state.material);
      state.batch.add(Matrix.identity);
    }

    state.material.setTexture('uOutgoing', outgoing);
    state.material.setTexture('uIncoming', incoming);
    state.material.uniforms.motion.set(width, height, Math.max(0, Math.min(1, progress)), this.arc);
    state.material.uniforms.orientation.set(rendering.backend.backendType === RenderBackendType.WebGl2 ? -1 : 1);
    rendering.drawBatch(state.batch, { view: rendering.screenView });
  }

  protected override createSession(environment: SceneTransitionEnvironment): SceneTransitionSession {
    // Like a crossfade, a morph has nothing to show before both scenes exist.
    environment.commit();

    return new ParticleMorphSession(this, environment);
  }
}

class ParticleMorphSession implements SceneTransitionSession {
  public readonly placement = 'scene';
  private readonly _state: ParticleMorphState;
  private _elapsed = 0;
  private _done = false;

  public constructor(
    private readonly _transition: ParticleMorphSceneTransition,
    private readonly _environment: SceneTransitionEnvironment,
  ) {
    this._state = _transition._createState();
  }

  public get done(): boolean {
    return this._done;
  }

  public update(delta: Seconds): void {
    if (this._done || !this._environment.committed) {
      return;
    }

    this._elapsed += delta;
    this._done = this._elapsed >= this._transition.duration;
  }

  public render(context: RenderingContext, frame: SceneTransitionFrame): void {
    const duration = this._transition.duration;
    const outgoing = this._environment.committed ? frame.outgoing : null;
    this._transition._render(context, outgoing, frame.current, duration > 0 ? this._elapsed / duration : 1, this._state);
  }

  public destroy(): void {
    this._transition._destroyState(this._state);
  }
}

/** One quad per cell whose corners run from its own cell to its seeded partner cell. @internal */
export const createMorphGeometry = (count: number, aspect: number, seed: number): Geometry => {
  const cells = particleCells(count, aspect);
  const partners = Uint32Array.from({ length: count }, (_, index) => index);
  let state = seed >>> 0 || 0x9e3779b9;

  for (let index = count - 1; index > 0; index--) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    const other = (state >>> 0) % (index + 1);
    const swap = partners[index] ?? 0;
    partners[index] = partners[other] ?? 0;
    partners[other] = swap;
  }

  const vertices = new Float32Array(count * 20);
  const words = new Uint32Array(vertices.buffer, vertices.byteOffset, vertices.length);

  for (let particle = 0; particle < count; particle++) {
    const from = particle * 4;
    const to = (partners[particle] ?? 0) * 4;

    for (let corner = 0; corner < 4; corner++) {
      const x = corner === 0 || corner === 3 ? 0 : 2;
      const y = corner < 2 ? 1 : 3;
      const offset = particle * 20 + corner * 5;
      vertices.set([cells[from + x] ?? 0, cells[from + y] ?? 0, cells[to + x] ?? 0, cells[to + y] ?? 0], offset);
      // The mesh layout's color bytes carry the cell index that seeds each quad's trajectory.
      words[offset + 4] = particle;
    }
  }

  return new Geometry({
    attributes: [
      { name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 },
      { name: 'a_texcoord', size: 2, type: 'f32', normalized: false, offset: 8 },
      { name: 'a_color', size: 4, type: 'u8', normalized: true, offset: 16 },
    ],
    vertexData: vertices,
    indices: quadIndices(count),
    stride: 20,
    usage: 'static',
  });
};
