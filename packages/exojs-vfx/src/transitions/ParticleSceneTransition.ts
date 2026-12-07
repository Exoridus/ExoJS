import {
  Color,
  Geometry,
  Graphics,
  Matrix,
  MeshMaterial,
  PhasedSceneTransition,
  type PhasedSceneTransitionOptions,
  RenderBatch,
  type SceneTransitionPhaseContext,
  type SceneTransitionPhaseRequirements,
  Sprite,
} from '@codexo/exojs';
import { RenderBackendType } from '@codexo/exojs/renderer-sdk';

import { isVfxBackendAvailable } from '#backendAvailability';

import { particleTransitionShader } from './particleTransitionShader';

/** Native scene-capture particle settings. No CPU sampling or simulation is required. */
export interface ParticleSceneTransitionOptions extends PhasedSceneTransitionOptions {
  /** Exact number of source cells/particles, 1..65536. Default `8192`. */
  readonly particleCount?: number;
  /** Travel scale in logical screen pixels, independent of DPR. Default `200`. */
  readonly dispersion?: number;
  /** Stable uint32 trajectory seed. Default `1`. */
  readonly seed?: number;
  /** Authored sRGB loading cover, copied and forced opaque. Default black. */
  readonly coverColor?: Color;
}

interface ParticlePhaseResources {
  readonly cover: Graphics;
  readonly sprite: Sprite;
  geometry: Geometry | null;
  material: MeshMaterial<typeof particleTransitionShader.uniforms> | null;
  batch: RenderBatch | null;
}

/**
 * Shared native Mesh execution for the two particle scene transition directions.
 *
 * A static indexed mesh contains one quad per source cell, all in one RenderBatch.
 * Vertex shaders evaluate independent seeded motion, spin, shrinking and fading.
 * This is analytic particle execution, not numerical simulation or a fullscreen
 * dissolve mask. The geometry is uploaded once per native renderer generation;
 * per-frame changes are a uniform block and the borrowed capture binding.
 *
 * PhasedSceneTransition retains Director commit/hold/cancellation semantics.
 * Each phase owns geometry/materials but never owns either scene capture.
 * Duration follows the native phased contract: duration per phase plus any hold.
 * This implementation base is not re-exported by the public VFX entry. Its
 * declaration must remain available to the two public transition subclasses.
 */
export abstract class ParticleSceneTransition extends PhasedSceneTransition<ParticlePhaseResources> {
  public readonly particleCount: number;
  public readonly dispersion: number;
  public readonly seed: number;
  private readonly _coverColor: Color;

  protected constructor(
    private readonly _particlePhase: 'enter' | 'exit',
    options: ParticleSceneTransitionOptions = {},
  ) {
    const count = options.particleCount ?? 8192;
    const dispersion = options.dispersion ?? 200;
    const seed = options.seed ?? 1;

    if (!Number.isInteger(count) || count < 1 || count > 65536) {
      throw new RangeError('Particle scene transitions require 1..65536 particles.');
    }

    if (!Number.isFinite(dispersion) || dispersion < 0 || dispersion > 1e6) {
      throw new RangeError('Particle transition dispersion must be finite and in [0, 1000000].');
    }

    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
      throw new RangeError('Particle transition seed must be a uint32.');
    }

    if (options.duration !== undefined && (!Number.isFinite(options.duration) || options.duration < 0)) {
      throw new RangeError('Particle transition duration must be finite and nonnegative.');
    }

    super(options);
    this.particleCount = count;
    this.dispersion = dispersion;
    this.seed = seed;
    this._coverColor = (options.coverColor ?? Color.black).clone();
    this._coverColor.a = 1;
  }

  protected override getPhaseRequirements(phase: 'enter' | 'exit'): SceneTransitionPhaseRequirements {
    // Both phases consume the capture contract so the generic phase compositor
    // does not sample a pre-commit current surface underneath our opaque cover.
    return { outgoingFrame: phase === 'exit' ? 'snapshot' : 'none', currentFrame: 'texture' };
  }

  protected override createPhaseState(): ParticlePhaseResources {
    const cover = new Graphics();
    cover.fillColor = this._coverColor;
    cover.drawRectangle(0, 0, 1, 1);

    return { cover, sprite: new Sprite(null), geometry: null, material: null, batch: null };
  }

  protected override enter(context: SceneTransitionPhaseContext, state: ParticlePhaseResources): void {
    this._draw(context, state);
  }

  protected override exit(context: SceneTransitionPhaseContext, state: ParticlePhaseResources): void {
    this._draw(context, state);
  }

  protected override destroyPhaseState(state: ParticlePhaseResources): void {
    state.sprite.texture = null;
    state.sprite.destroy();
    state.cover.destroy();
    state.batch?.destroy();
    state.material?.destroy();
    state.geometry?.destroy();
  }

  private _draw(context: SceneTransitionPhaseContext, state: ParticlePhaseResources): void {
    const rendering = context.rendering;

    if (!isVfxBackendAvailable(rendering.backend)) {
      return;
    }

    const view = rendering.screenView.getBounds();
    const width = Math.max(1, view.right - view.left);
    const height = Math.max(1, view.bottom - view.top);
    state.cover.setScale(width, height);
    rendering.render(state.cover, { view: rendering.screenView });
    const incoming = context.frame.committed ? context.frame.current : null;
    const capture = context.phase === 'exit' ? context.frame.outgoing : incoming;
    const presence = Math.max(0, Math.min(1, context.presence));

    if (capture === null || presence === 0) {
      return;
    }

    if (context.phase !== this._particlePhase) {
      state.sprite.texture = capture;
      state.sprite.width = width;
      state.sprite.height = height;
      state.sprite.tint.a = presence;
      rendering.render(state.sprite, { view: rendering.screenView });

      return;
    }

    if (state.batch === null || state.material === null) {
      state.geometry = createParticleGeometry(this.particleCount, width / height);
      state.material = new MeshMaterial({ shader: particleTransitionShader, textures: { uCapture: capture } });
      state.material.uniforms.seed.set(this.seed);
      state.batch = new RenderBatch(state.geometry, state.material);
      state.batch.add(Matrix.identity);
    }

    state.material.setTexture('uCapture', capture);
    state.material.uniforms.motion.set(width, height, 1 - presence, this.dispersion);
    state.material.uniforms.orientation.set(rendering.backend.backendType === RenderBackendType.WebGl2 ? -1 : 1);
    rendering.drawBatch(state.batch, { view: rendering.screenView });
  }
}

/** Exact cell count with full coverage, including prime counts and incomplete final grid rows. @internal */
export const createParticleGeometry = (count: number, aspect: number): Geometry => {
  const rows = Math.max(1, Math.min(count, Math.round(Math.sqrt(count / aspect))));
  const columns = Math.floor(count / rows);
  const remainder = count % rows;
  const vertices = new Float32Array(count * 16);
  const indices = count * 4 <= 65536 ? new Uint16Array(count * 6) : new Uint32Array(count * 6);
  let particle = 0;

  for (let row = 0; row < rows; row++) {
    const cells = columns + (row < remainder ? 1 : 0);
    const top = row / rows;
    const bottom = (row + 1) / rows;

    for (let column = 0; column < cells; column++) {
      const left = column / cells;
      const right = (column + 1) / cells;
      const x = (left + right) / 2;
      const y = (top + bottom) / 2;

      for (let corner = 0; corner < 4; corner++) {
        const offset = particle * 16 + corner * 4;
        vertices[offset] = corner === 0 || corner === 3 ? left : right;
        vertices[offset + 1] = corner < 2 ? top : bottom;
        vertices[offset + 2] = x;
        vertices[offset + 3] = y;
      }

      const base = particle * 4;
      const index = particle * 6;
      indices[index] = base;
      indices[index + 1] = base + 1;
      indices[index + 2] = base + 2;
      indices[index + 3] = base;
      indices[index + 4] = base + 2;
      indices[index + 5] = base + 3;
      particle++;
    }
  }

  return new Geometry({
    attributes: [
      { name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 },
      { name: 'a_texcoord', size: 2, type: 'f32', normalized: false, offset: 8 },
    ],
    vertexData: vertices,
    indices,
    stride: 16,
    usage: 'static',
  });
};
