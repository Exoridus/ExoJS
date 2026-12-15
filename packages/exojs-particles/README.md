# @codexo/exojs/vfx

> In v0.22, native particles are part of `@codexo/exojs/vfx`. The deprecated `/particles` subpath remains an identity-preserving compatibility entry until v0.23.

Particle emitters, modular simulation, and instanced rendering for ExoJS. Use the package for bounded visual effects rather than treating every particle as an independent gameplay object.

## Install

```sh
npm install --save-exact @codexo/exojs
```

This module ships inside Core. `ParticleSystem` brings its own renderer, so a plain `new Application()` renders particles without an `extensions` entry.

## Minimal working example

```ts
import { Application, Color, type RenderingContext, Scene } from '@codexo/exojs';
import { ConeDirection, Constant, ParticleSystem, RateSpawn } from '@codexo/exojs/vfx';

class ParticleScene extends Scene {
  private particles!: ParticleSystem;

  override init(): void {
    this.particles = new ParticleSystem({ capacity: 512 });
    this.particles.setPosition(400, 300);
    this.particles.setScale(4);
    this.particles.addSpawnModule(
      new RateSpawn({
        rate: new Constant(40),
        lifetime: new Constant(2),
        velocity: new ConeDirection(-Math.PI / 2, Math.PI / 4, 10, 30),
      }),
    );
    this.systems.add(this.particles);
  }

  override draw(context: RenderingContext): void {
    context.render(this.particles);
  }
}

const app = new Application({
  scenes: { ParticleScene },
  canvas: { width: 800, height: 600, mount: 'body' },
  clearColor: Color.black,
});

await app.start(ParticleScene);
```

The no-texture constructor uses a white pixel. Particle positions and velocities are local to the system by default; scaling the system scales that local effect as well. Choose `simulationSpace: 'world'` for particles that must remain detached when their emitter moves or is reparented.

## Before choosing an execution path

WebGL2 quad particles use transform feedback; WebGPU uses compute for eligible modes. Every update module must provide the attached backend's shader implementation (`glsl()` or `wgsl()`). Otherwise the whole system uses CPU simulation. Adding a synchronous `ParticleEventModule` also requires CPU simulation, even when rendering uses WebGL2 or WebGPU. Inspect `simulationBackend` (`cpu`, `webgl2`, `webgpu`) after attachment and update; `gpuMode` is true for either GPU path. Use `{ simulation: 'cpu' }` to require CPU execution, including synchronous death callbacks.

The WebGL2 GPU path supports `QuadParticles`. Mesh remains CPU-simulated on WebGL2 and retains its existing WebGPU support. Ribbon and trail modes remain CPU-simulated. Insufficient WebGL2 vertex texture capacity selects CPU; shader compilation errors are reported rather than silently changing behavior.

Update modules may change while running. A change from GPU to CPU execution clears live particles because CPU storage does not contain the device's latest integrated state. Backend replacement or context/device loss also clears device-integrated particles. `clearParticles()` cancels pending death callbacks while retaining simulation allocations. Capacity is fixed at construction; choose it from rate, lifetime, bursts, and expected peak occupancy.

Particle colours are authored sRGB `Color` values. Gradient keyframes and the colour modules interpolate the authored components, identically on the CPU and both GPU paths, and each particle's colour is converted to linear light and premultiplied once in the render vertex stage. The particle texture is ordinary sRGB colour, and additive blending sums linear light; the sum is carried above display white only when the application uses `rendering.color.workingFormat: 'hdr'`.

A scene system registry advances and destroys a registered system. A system outside such an owner needs explicit cleanup. The texture has its own ownership, and a custom render mode passed to a system is owned by that system; do not share the same owned mode between independent systems.

Use `createParticlesExtension({ batchSize })` only when you need a deliberate renderer-batch configuration. Choose that descriptor instead of installing a second particle descriptor beside the default one.

## Migrating from extension registration

```diff
- import { particlesExtension } from '@codexo/exojs/vfx';
- const app = new Application({ extensions: [particlesExtension] });
+ const app = new Application();
```

`particlesExtension` remains available as an optional eager installation.

## Custom modules and numerical parity

Implement `apply(particles, dt)` for CPU execution and explicit `wgsl()` / `glsl()` contributions for the GPU paths you support. Contributions share uniform fields and lookup texture declarations; `writeUniforms()` writes the same aligned little-endian bytes for both backends, and `textureData()` supplies backend-neutral lookup bytes. Module bodies run after integration, in registration order, including the final step before death. GPU contributions must treat elapsed and lifetime as read-only: the host owns expiry and slot reuse.

The stable `ParticleWriter.seed` is a full unsigned 32-bit channel, copied through CPU compaction and preserved on both GPU paths. Custom shaders read the immutable `seed` local; the existing WGSL `timing[idx]` remains a `vec2<f32>`. A deterministic seed does not make an otherwise unseeded custom or random distribution deterministic.

Custom lookup bindings may declare `width`, `height` and `rgba32float` numeric data. Omitting dimensions preserves the existing 256-sample layout; specifying `height` selects a 2D WGSL texture. Data type and dimensions must match, tables must fit the device limits, and every declared table needs data.

Built-in curve modules interpolate a shared 256-sample Float32 table; gradients interpolate a shared 256-sample RGBA8 table and round to the nearest byte. Narrow curve features can therefore be approximated. Tables are captured when the module program is compiled; clear and re-register modules after replacing lookup configuration. Uniform parameters can change each update. Turbulence and CurlNoise use an integer lattice hash shared by all implementations. CurlNoise is the divergence-free alternative to Turbulence: it accelerates along the analytic curl of a drifting noise potential, so clouds swirl without bunching or spreading. Floating-point arithmetic still permits small backend differences; parity does not mean bit-identical trajectories.

Death records contain position, velocity, rotation, scale, color, elapsed and original lifetime after the terminal integration and module step. GPU delivery is asynchronous, ordered by submission and then slot, with three readback slots and a capacity-sized backlog. Overflow drops excess death callbacks and emits a development warning. Clear/destroy cancels pending delivery. Use CPU simulation for effects whose callbacks must run in the same update.

## Colored shapes, dissolution and reassembly

`ParticleShape` owns sampled points and authored straight-alpha colors. Construct it from explicit points, CPU-owned RGBA pixels, an arc-length path or an area-weighted triangle surface. `ShapeCorrespondence` pairs sources and destinations using deterministic spatial Morton order, existing index order or seeded shuffling. It handles different point counts without a global assignment matrix.

```ts
import { MorphToShape, ParticleShape, ParticleSystem, ShapeCorrespondence, ShapeSpawn } from '@codexo/exojs/vfx';

const source = ParticleShape.fromPath([-80, -80, 80, -80, 80, 80, -80, 80], { count: 1024, closed: true });
const target = ParticleShape.fromTriangles([-100, 80, 0, -100, 100, 80], { count: 1024, seed: 29 });
const pairing = new ShapeCorrespondence(source, target);
const particles = new ParticleSystem({ capacity: pairing.count });
particles.addSpawnModule(new ShapeSpawn(pairing.source, { lifetime: 6, scale: 2 }));
const morph = new MorphToShape(pairing, { duration: 2, dispersion: 90, stagger: 0.3 });
morph.targetOffset.set(300, 0);
particles.addUpdateModule(morph);
```

Register and render the system as in the minimal example. `MorphToShape` supports CPU, transform feedback and compute. Its position is evaluated from stable sample identity and age or an explicit `progress`, so it can disperse and reconstruct exactly at the endpoints. It owns position and zeroes velocity; forces applied before it do not change the prescribed path. Lookup tables upload once per compiled module program, while motion controls remain live uniforms. `ShapeSpawn.progress` and `order: 'x' | 'y'` support bounded progressive emission boundaries.

Pixel input is an existing `ImageData` or equivalent CPU RGBA source. Sampling does not read GPU textures back or automatically capture arbitrary drawables. Source snapshots and correspondences are shareable; stateful spawners belong to their system. See [sampled shape and morphing details](docs/morphing.md) for formulas, memory costs, color rules and supported inputs.

## Simulation spaces and moving attachments

`simulationSpace` is fixed at construction. `local` follows the particle system's transforms; `world` retains particle positions when the system moves, rotates, scales or is reparented. Ordinary `emit()` writes directly in the chosen simulation space. `emitFrom(sourceNode, initialize)` converts a borrowed source node's local position and velocity into that space. `AttachedSpawn` applies the same conversion to an owned spawn module, including a source that is a `BoneSocket`. Particle scale and rotation remain authored in the target simulation units.

`DistanceSpawn` observes a source point expressed in simulation coordinates and emits along the line segments between observations. It carries fractional distance across frames, bounds attempts with `maxPerUpdate`, records skipped emission in `dropped`, and breaks continuity beyond `teleportDistance`. `reset()` deliberately breaks a trail. Neither transform sampling nor distance interpolation reconstructs an unobserved curved trajectory: update moving sources at the simulation cadence.

## Bounded events and inherited sub-emitters

`ParticleEventModule` supports birth, death, collision, normalized-lifetime thresholds, traveled distance, periodic intervals, velocity-threshold crossings, rectangular region entry/exit and named explicit events. Register with `addEventModule`; queue an explicit event with `emitEvent(name, x, y)`. These are synchronous CPU observations with copied snapshots. A system with event modules deliberately uses CPU simulation, and adding one to a live GPU system clears the device-integrated population as with any other GPU-to-CPU transition.

`SpawnOnEvent` owns its child spawner and borrows its target system. It can inherit position, scaled velocity, additive rotation, multiplicative scale, replaced/multiplied color, original/remaining lifetime and seed. Source and target must use the same simulation coordinates. Child simulation starts on the target's next update, so a self-target does not recursively integrate new children in the current step. Custom child spawners must use their supplied emitter to preserve its emission budget and cancellation guards.

`eventCapacity` bounds accepted deliveries per update, `maxEventDepth` bounds inherited generations, and the target's capacity plus `SpawnOnEvent.maxParticles` bound child populations. Clear and destruction invalidate pending delivery. Periodic/distance crossings are clipped to the alive part of a terminal step; lifetime-threshold snapshots interpolate the crossing. Inspect `deliveredEvents` and `droppedEvents` (saturated at `Number.MAX_SAFE_INTEGER`); bounded visual overflow is observable and is not an authoritative guarantee that no gameplay event can be lost. Existing `DeathModule` and `SpawnOnDeath` retain their synchronous CPU and asynchronous GPU contracts.

`CollideWithPlane` resolves a visual half-plane collision using radius, restitution and tangential friction without creating physics bodies. It has CPU/GLSL/WGSL implementations. Collision subscribers select the synchronous CPU path. It is not a general continuous collision detector, tilemap physics integration, SDF solver or GPU-to-GPU event queue.

## Trails and swept geometry

`TrailParticles` adds distance sampling, time retention, width curves, color gradients, bounded miter joins and texture repetition/scrolling. It still builds histories and geometry on the CPU and retains its previous interval-sampling mode. Histories follow stable emission identity through compaction and restart after slot reuse. Sampling occurs when the render mode builds; it does not reconstruct a culled trajectory.

`SweptTrail` is an independent native `Mesh` drawable for the ribbon between two moving points, such as a weapon's base and tip. Call `update(dt)` then `sample(base, tip)` in its local coordinate space. It keeps bounded history, interpolates distance samples, expires a stationary wake and supports width/color/UV controls. Keep it under an unmoving world parent for a detached weapon wake, and call `clear()` at teleports or cuts. Geometry generation remains CPU work on both rendering backends. Supplied textures, materials and attachment nodes remain caller-owned. See [trail details](docs/trails.md).

## Transfer diagnostics and capability boundaries

Adjacent GPU spawn slots now share bounded upload batches, while gaps retain their existing device-integrated values. WebGPU batches larger expiry-marker updates into a small command buffer and a compute pass; WebGL2 uses its transform-feedback-compatible marker writes. This reduces API-call overhead without changing who owns particle lifetime or promising a hardware throughput target.

`lastUploadBytes`, `lastUploadCount` and `lastDispatchCount` describe the latest GPU simulation update. They exclude program/lookup creation and death-download bytes, and return zero on CPU simulation. Use them with measured frame intervals and the actual `simulationBackend`; they are not GPU timing queries. GPU-owned initialization/free lists, indirect population counts, direct GPU sub-emitter propagation, arbitrary custom channels and multiple simultaneous render outputs are not implied by these additions.

## Documentation

[Particles guide](https://exoridus.github.io/ExoJS/en/guide/effects/particles/) · [ParticleSystem API](https://exoridus.github.io/ExoJS/en/api/particle-system/) · [Emitter playground](https://exoridus.github.io/ExoJS/en/playground/?example=particles/emitter-basics)

Native example sources: [Dissolve & Reassemble](../../examples/particles/dissolve-reassemble.ts), [Particle Morphing Lab](../../examples/particles/particle-morphing-lab.ts), [Arcane Blade](../../examples/particles/arcane-blade.ts). The [engineering scope and qualification report](docs/evolution.md) separates implemented capabilities from further GPU lifecycle research.

## License

MIT
