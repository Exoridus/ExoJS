/// <reference types="@webgpu/types" />

import type { RenderBackend } from '#rendering/RenderBackend';
import type { RenderTexture } from '#rendering/texture/RenderTexture';

import type { ParticleSurfaceSource } from '#vfx/particles/sampling/particleSurface';

/** A borrowed numeric field. Its live texture getter is resolved after preparation on every particle step. */
export interface GpuParticleFieldSource {
  readonly texture: RenderTexture;
  readonly bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly layout: 'center' | 'staggered';
  readonly units: 'scalar' | 'domain' | 'domain-per-second';
  readonly orientation: number;
  readonly destroyed: boolean;
  prepare(backend: RenderBackend): void;
}

/**
 * Momentum and scalar exchange between a population and a staggered fluid, resolved from the same
 * inputs on both sides: each step every coupled particle reads the published fluid velocity once,
 * adds integer face increments to {@link accumulator}, and derives its own change from exactly those
 * integers. The fluid owner applies the accumulator after the step (see `FluidParticleCoupling`).
 *
 * Per axis the drag is renormalized over exchangeable faces (both adjacent cells fluid), so nothing is
 * exchanged with solid or domain-wall faces; a particle whose whole stencil is solid keeps its velocity.
 * Requires {@link GpuParticleFieldBindings.velocity} to be a staggered fluid velocity and replaces its
 * velocity relaxation. Quantities are fixed point with 2^-14 resolution per face or cell and step.
 */
export interface GpuParticleFluidExchange {
  /**
   * Caller-owned STORAGE buffer of four int32 planes in domain row order, each `width * height` of the
   * velocity field: x-face and y-face velocity change, density and temperature concentration change,
   * all times 2^14.
   */
  readonly accumulator: GPUBuffer;
  /** Centered occupancy with the same extent as the velocity field; R above 0.5 is solid. */
  readonly solids: GpuParticleFieldSource;
  /** Mass of one coupled particle, in the unit of `fluidDensity * cellArea`. */
  readonly mass: number;
  /** Fluid mass per unit area. Defaults to 1. */
  readonly fluidDensity?: number;
  /** Relative-velocity decay rate in inverse seconds; the update is exponential and timestep stable. */
  readonly dragRate: number;
  /** Bit mask of program stages that exchange. Defaults to every stage. */
  readonly stages?: number;
  /** f32 attributes holding the finite amount a particle still carries, released into the fluid. */
  readonly carriedDensity?: string;
  readonly carriedTemperature?: string;
  /** Release rates in inverse seconds for the carried amounts. Default 1. */
  readonly densityRelease?: number;
  readonly temperatureRelease?: number;
}

/**
 * Device-local sampling in the particle population's simulation coordinates. All field resources remain borrowed.
 * This strategy uploads absolute Float32 origins: domain endpoints must remain finite and distinguishable,
 * and extents must be normal positive Float32 values (at least 2**-126) for shader division.
 * Rebase a narrow domain and its particle coordinates before sampling at very large world translations.
 * Camera-relative consumers of the same generic field may have a different precision contract.
 */
export interface GpuParticleFieldBindings {
  /** Centered RG velocity or fluid face layout: R at right face, G at bottom face. */
  readonly velocity?: GpuParticleFieldSource;
  /** Relaxation toward the field velocity in inverse seconds. Defaults to 1. */
  readonly velocityInfluence?: number;
  /** Centered R density and G temperature. */
  readonly scalars?: GpuParticleFieldSource;
  /** Declared f32 channels receiving the current samples. */
  readonly densityAttribute?: string;
  readonly temperatureAttribute?: string;
  /**
   * Centered occupancy: R above 0.5 is solid, for example a tilemap or obstacle raster. A particle
   * whose step ends inside a solid cell returns to its previous position on each blocked axis, that
   * velocity component reflects with {@link collisionRestitution}, and `collision` event rules fire.
   * Collision is per step and per cell: a particle fast enough to cross a whole cell in one step can
   * tunnel through it.
   */
  readonly collision?: GpuParticleFieldSource;
  /** Kept fraction of the reflected velocity component, in [0, 1]. Defaults to 0.5. Applies to `collision` and `distance`. */
  readonly collisionRestitution?: number;
  /**
   * Fraction of the tangential velocity removed per contact, in [0, 1]. Defaults to 0. For `collision`
   * the tangent is the unblocked axis; when both axes are blocked, no tangent remains.
   */
  readonly collisionFriction?: number;
  /** `'bounce'` (default) reflects; `'kill'` also ends the particle, firing its death rules. Applies to `collision` and `distance`. */
  readonly collisionResponse?: 'bounce' | 'kill';
  /**
   * Centered signed distance in domain units (R, negative inside, units `'domain'`), for example a
   * `SignedDistanceField` generated on the GPU from an occupancy mask, or any field drawn by a shader.
   * Each step sphere-traces the segment from the previous to the integrated position, advancing by
   * the bilinearly sampled distance minus {@link collisionRadius}, at least a quarter texel. At the
   * first contact the particle moves onto the surface, inward velocity reflects about the normalized
   * central-difference gradient (where it vanishes: the reversed motion direction, or `(0, -1)` at
   * rest) with restitution and friction, `collision` rules fire, and the rest of the step is dropped.
   * Outside the field bounds the distance to the bounds is used, so obstacles exist only inside.
   *
   * Remaining tunneling: features thinner than a quarter texel or lost in the field's rasterization;
   * obstacles that move farther than their thickness in one step (a particle found inside is pushed
   * out along the gradient, which can be the far side); and a particle that uses up
   * {@link collisionIterations} stops at the last free sample for that step instead of colliding.
   */
  readonly distance?: GpuParticleFieldSource;
  /** Contact radius against `distance`, in domain units. Defaults to 0. */
  readonly collisionRadius?: number;
  /** Sphere-tracing samples per particle and step against `distance`, an integer from 1 through 64. Defaults to 16. */
  readonly collisionIterations?: number;
  /**
   * Centered emission weights in [0, 1] (R), for `emitGpu` commands with `fromShape`. The field can
   * be redrawn every frame, for example a sprite, text or mask rendered into a `GpuField`, so
   * emission follows animated content without a readback. Each particle tries up to 32 random
   * positions and keeps one with probability equal to its weight; a particle that finds none expires
   * unseen and is counted in `uncoveredShapeSamples`.
   */
  readonly shape?: GpuParticleFieldSource;
  /**
   * Triangle surface for `emitGpu` commands with `fromSurface`, such as a core `Mesh` or a skeleton's
   * skinned slot mesh. Corners and an area table are uploaded only when vertex or index values change
   * (checked once per step, one comparison per element), and a scene node's world transform is
   * applied on the device each step. Each particle picks a triangle in proportion to its area and a
   * uniform barycentric point, from its emission seed. At most 65,536 triangles; an area-less
   * surface counts its particles in `uncoveredShapeSamples`.
   */
  readonly surface?: ParticleSurfaceSource;
  /** Conservative two-way coupling with the fluid bound as `velocity`. */
  readonly exchange?: GpuParticleFluidExchange;
}
