# Native spatial VFX integration contract

Use [spatial composition](spatial-composition.md) for current authoring and the contracts below for integration.

## Historical qualification baseline

The qualified development base is
`6db6dd3ad6f3ea59c5edcd585642ba5b7c51a173` (`next`, native Spatial #1291),
including #1288, #1290, #1296 and #1297. Both the
[base CI run](https://github.com/Exoridus/ExoJS/actions/runs/49258376252) and
[base Windows run](https://github.com/Exoridus/ExoJS/actions/runs/49258376261)
completed successfully. These runs describe that base only.

## Ownership and exchange

| Owner                    | Required capability                                                                                 | VFX contract                                                                                                                                                                                                                                                                                                        |
| ------------------------ | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Spatial renderer         | Native scene traversal, one device, views, opaque depth, target ownership and weighted transparency | `SpatialRenderNode3D` is a narrow optional procedural draw node. `prepareSpatial(backend)` runs before the view pass; `drawSpatial(context)` records inside it. VFX never creates a renderer, changes the target, clears, submits or keeps a borrowed pass while drawing.                                           |
| VFX population           | Particle state, free and active lists, commands, bounded events and indirect arguments              | `ParticleSystem3D` owns its CPU or WebGPU population and renderer buffers. The 2D particle record and runtime remain unchanged. Shared emitters submit bounded commands to one population; there is no per-emitter GPU allocation.                                                                                  |
| Native depth/composition | Opaque depth and two shared weighted attachments                                                    | Additive particles use the existing depth attachment. Weighted particles and distortion reuse the native accumulation/revealage pass and sampleable depth. They explicitly reject an unavailable native weighted capability rather than silently substituting unsorted alpha.                                       |
| Native scene acquisition | Resolved view color before weighted composition                                                     | `SpatialDrawContext.sceneColor` and `sceneDepth` are borrowed only while drawing into a different target. All distortion sources share them; no source captures the scene.                                                                                                                                          |
| Assets/animation session | Geometry, textures, materials, skinning and morph deformation                                       | `ParticleShape3D.fromGeometry/fromMesh` samples the current CPU-visible geometry snapshot. Re-sample deliberately after a dynamic geometry update. VFX does not skin characters or read back a GPU-skinned mesh.                                                                                                    |
| Lighting session         | Direct/indirect illumination, shadows and participating-media consumption                           | VFX supplies native linear HDR particle/trail emission. Lit particle shading consumes the existing environment's ambient and sun values. Showcases use a bounded native point-light proxy per effect, authored from the same effect parameters. No light is created per particle and no GI implementation is added. |
| Application              | Borrowed geometry, textures, field surfaces, attachments and gameplay logic                         | Destruction of VFX frees its own buffers/history but preserves borrowed resources. Simulation events are bounded visual sub-emission, not authoritative gameplay collision.                                                                                                                                         |

The current procedural contract supports additive and weighted outputs. It does
not add another instance store, visibility accelerator, pass scheduler, shadow
cache or material runtime. It is suitable for the Advanced Spatial session to
consume without adopting VFX's particle layout. Preparation can run once per
view, so it is idempotent and never advances simulation. Camera-only redraws
update drawing uniforms, not particle state.

## Explicit dimensionality and memory

`ParticleSystem3D`, `ParticleShape3D`, `MorphToShape3D`, `SweptTrail3D`, `Ribbon3D`
and `EnergyBeam3D` use explicit spatial coordinates and native `Node3D` ownership.
The `/vfx` entry exposes both dimensions; importing ordinary 2D particles does
not initialize Spatial. Existing `VisualEffect` remains 2D; `VisualEffect3D`
reuses the dimension-independent playback and scheduling code.

The simple spatial population uses sixteen 32-bit scalar columns (64 bytes per
slot): position/age, velocity/lifetime, size XY/rotation/angular speed, packed
RGBA/seed/emitter ID/generation+recursion depth. Its arena uses 12 bytes per slot
for one bounded free list and two compact active lists, plus a 128-byte header.
The CPU arena uses 8 bytes per slot for its free and active lists.
The event snapshot is 64 bytes and separately capacity-bounded. Morph lookup
storage is optional and allocated only when sampled shapes are supplied.

This representation deliberately supports scalar particle Z rotation and XY
size; mesh particles use X size for their Z scale. It does not claim arbitrary
per-particle quaternion orientation, per-particle PBR materials or a universal
3D mesh-instance record. Those can be independent specialized outputs without
widening a million simple billboards. Native geometry and textures remain
borrowed resources.

## Population execution

WebGPU visits the compact active list with indirect compute dispatch, performs
workgroup-batched survivor/free publication, snapshots eligible parents before
slot reuse, allocates bounded children and host emissions, and writes indirect
draw counts. Active count is never read on the CPU during update/draw.
`readDiagnostics()` and `readParticles()` are explicit asynchronous observation
operations with accounted staging storage and download bytes. Ordinary frame
updates upload one 160-byte simulation uniform plus actual emission commands and
changed lookup/collider data. Drawing uploads one 384-byte view uniform.

WebGL2 uses the portable CPU simulator and uploads compact active instances for
native instanced drawing. It does not emulate the device-owned allocator with
CPU readback. Explicit `execution:'gpu'` requires WebGPU; `auto` uses CPU below
the conservative initial capacity threshold and on WebGL2. This threshold is a
policy default, not a measured universal crossover point.

Death, collision and periodic sub-emission are implemented within a population.
The current spatial program has one rule, at most 64 children/event, recursion
depth at most four, and at most eight periodic crossings/particle/step. Excess
crossings, event storage overflow and allocation exhaustion remain observable.
GPU cumulative diagnostics use unsigned 32-bit counters and retain a sticky
`counterOverflowed` flag after wrap; CPU counters flag loss of safe-integer
precision. Clear resets that flag.
New children integrate on the following step. Birth/distance event stages,
GPU trail history, user-defined particle channels and general event graphs from
the existing 2D device program are not claimed for this first spatial program.

The hash, emission commands, source-to-target correspondence and parent
inheritance are deterministic. GPU workgroup publication order is unspecified;
seed is a random/correspondence key, not a globally unique birth identifier.
The compact generation tag wraps after 65,536 reuses of a slot; it is not an
unbounded identity for external consumers.
CPU/GPU float results can differ within the shader built-in error bounds.
Checkpoints restore owned state, arena and host scheduling identity to their
original owner/device. They do not rewind borrowed controls or external
animation; exact replay requires the same later controls and time steps.
Device recovery starts an empty GPU population and invalidates old checkpoints.

## Geometry and animated-surface boundary

Surface and volume samplers are distinct. Indexed triangle sampling builds an
area CDF after the requested affine transform; this keeps world-space surface
density consistent under non-uniform and mirrored transforms. Positions and
normals are immutable sampled tables. An active nonempty morph correspondence
defines spawn positions even when a separate shape is supplied; an empty
correspondence falls back to that shape. Static/dynamic CPU mesh snapshots are
qualified; texture emission masks and live GPU skinning are not synthesized.

A future animated-surface provider should borrow, on the same native device:

- A deformation/version identity and an explicit source-to-world matrix.
- Indexed triangle topology plus the current deformed position/normal resources.
- Vertex layout/stride and a lifetime/replacement signal.
- Optional appearance resources and a prepared surface-distribution table.
- Publication ordering before VFX samples the surface, without CPU readback.

The asset/animation owner keeps these resources alive through the sampling pass.
VFX owns sampling/correspondence tables and the emitted particles. This is a
capability boundary for Session C, not an assertion that its interface or GPU
animated sampling has already shipped. CPU geometry snapshots remain useful
without it.

## Depth, optical and atmosphere semantics

Weighted blending is an approximation. It shares accumulation with native
weighted geometry and avoids sorting a million particles, but does not reproduce
sorted alpha or layered refraction exactly. Mixed sorted/weighted native scenes
retain the renderer's explicit capability restrictions. Soft particles linearize
native depth using the actual projection coefficients, supporting orthographic
and perspective cameras. Near-camera fading is independent of soft intersection
fading.

`DistortionSource3D` draws a camera-facing analytic heat, lens or shockwave
footprint at the node's depth. It checks original and displaced depth, including
the displaced bilinear footprint, before sampling shared scene color. Its bounded
screen displacement preserves HDR scene color but is not physical ray-traced
refraction or a closed refractive volume. Overlapping sources compose through
the existing weighted path; transparent layers are not independently captured.

Spatial Inferno reuses the existing 2D `FluidField` as explicitly labelled
oriented slices and combines them with actual spatial fire/smoke particles.
A planar fluid presented in a 3D scene remains a two-dimensional simulation.
No dense 3D gas grid, combustion solver or scene-wide volume is allocated.
Spatial particles do not yet exchange momentum with planar fields.

## Bounds, timing and lifecycle

Unknown bounds are conservatively visible. Authored `Box3` bounds must include
all emitted particles, velocity reach and relevant history; emitter position
alone is not a culling bound. Simulation continues independently of camera
visibility after initialization. Multiple views reuse state. No hidden GPU
bounds readback, automatic visual throttling or authoritative event timing change
is introduced.

Native trails have bounded CPU history, distance/time sampling, explicit breaks,
transported orientation and owned geometry. They may persist after the source
particle expires. Camera-dependent ribbons require preparation for each view;
the implementation does not claim one camera-dependent mesh is valid for every
simultaneous camera.

Owned buffers, checkpoint copies, geometry copies and histories are freed on
teardown. Mutable borrowed geometry is refreshed by version, including topology
changes without a particle update. Borrowed resources are never destroyed by the
particle system. The backend's existing context/device loss notifications own
recovery; VFX observes them rather than introducing a recovery runtime.

Optional native GPU timing includes spatial particle compute passes using the
existing timestamp sink while a frame is active. The resulting duration is the
sum of timed passes, excluding queue uploads, presentation and CPU work. Query
exhaustion produces missing timing rather than a truncated performance claim.
See the [qualification harness](../../../scripts/qualification/spatial-vfx/README.md)
for matched workloads, raw data and the physical RTX 5070 Ti procedure.
