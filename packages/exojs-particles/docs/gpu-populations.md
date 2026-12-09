# Device-owned particle populations

`GpuParticleProgram` selects an explicit WebGPU execution strategy inside the existing `ParticleSystem`. Core and ordinary host-authored particles do not import its shader/runtime. The definition contains validated numeric stages and bounded event links; independent systems share the definition while owning independent GPU resources.

```ts
import { GpuParticleProgram, GpuTrailParticles, ParticleRenderOutput, ParticleSystem, QuadParticles } from '@codexo/exojs/vfx';

const program = new GpuParticleProgram({
  attributes: { temperature: 'f32', material: 'u32' },
  eventCapacity: 1024,
  maxDepth: 3,
  stages: [
    {
      lifetime: 0.75,
      velocityY: [-300, -250],
      attributes: { temperature: 1200, material: 2 },
      events: [{ on: 'death', stage: 1, count: 24, inheritAttributes: ['temperature', 'material'] }],
    },
    { lifetime: [0.5, 1.5], velocityX: [-180, 180], velocityY: [-150, 150], accelerationY: 100 },
  ],
});
const particles = new ParticleSystem({
  capacity: 8192,
  gpuProgram: program,
  render: new GpuTrailParticles({ points: 8, width: 2, interval: 1 / 30 }),
});
const points = new ParticleRenderOutput(particles, { render: new QuadParticles() });
scene.root.addChild(particles, points);
particles.emitGpu(1, { x: 400, y: 500, seed: 42 });
// Advance particles once from the scene update. Drawing points does not advance it.
```

A device program supports one texture frame, native quad presentation, and native GPU ribbons. It cannot be combined with host spawn/update/death modules or synchronous event subscribers. Unsupported combinations fail explicitly. The existing CPU and WebGL2 transform-feedback strategies remain available without this option; WebGL2 is not presented as a compute allocator fallback.

## Allocation, identity and ordering

The device owns all particle initialization, clocks, stable slots, free lists, active index lists and compact instance output. Host commands contain a count, stage, origin, inherited initial velocity and uint32 seed. No CPU particle arrays are allocated for the device population; the existing host storage is a one-slot compatibility shell.

A step uses ordered GPU passes:

1. Reset per-step diagnostics and prepare indirect simulation work.
2. Simulate the compact active list. Survivors append to the next active list; dead slots enter the free list. Event records copy parent attributes before reuse.
3. Reserve a bounded range of free slots for accepted GPU child events, then initialize children in a separate indirect dispatch.
4. Reserve the remaining free slots for host emission commands and initialize their particles on the device.
5. Publish the compact population and indirect draw arguments; generate optional ribbons from device history.

Steps 3 and 4 are skipped for programs without event rules or without pending host commands, and their pipelines are compiled on first use. A population selects its execution strategy once, from the device, without readback. On hardware adapters, particle members live in separate arrays (one contiguous transaction per member and workgroup), simulation writes back only integrated members, and list appends claim one global range per workgroup instead of one atomic per particle. Software adapters (`GPUAdapterInfo.isFallbackAdapter`) emulate workgroup memory and barriers per invocation, so they keep interleaved 80-byte records and per-particle claims. Both strategies produce the same population contract; `readState()` always returns interleaved records.

Populations on one device share compiled shader modules, layouts and pipelines for each exact specialization (program shape, trail settings and adapter strategy), so repeated effects allocate only their own buffers. Steps of every population on a device are recorded into one shared command encoder and submitted together: before a renderer or field contribution reads population buffers, before an inspection readback, before destruction, or at the next microtask. A population that borrows fields submits its step immediately, because a borrowed texture may be destroyed or resized before a deferred submission. Populations on software adapters also submit per step: SwiftShader executes one large command buffer serially, which made a shared submission slower than separate ones for hundreds of small systems. Code that reads population buffers through its own submission must call `publish()` first.

GPU child requests have priority over host requests in the same step. Simultaneous events from different invocations have no promised order. Per-parent rule traversal and child ordinal are stable, but workgroup ordering can change slot assignment and alpha-compositing order. This strategy does not promise deterministic slot placement or byte-identical cross-device particle sequences. The persistent identity is slot plus uint32 generation; compaction changes draw order only. Generation overflow retires a slot rather than reusing an old identity.

Producer and consumer passes are separate. An atomic append counter never acts as a device-wide publication fence. Dispatch arguments are copied device-to-device into a distinct indirect buffer because one buffer cannot be writable storage and an indirect dispatch argument in the same synchronization scope. Rendering reads indirect draw arguments after compute publication.

Host commands are bounded to 256 per step, so hundreds of emitters can share one population and its passes, and at most population capacity total requested particles. The command queue rejects over-budget calls before mutation. GPU events are bounded to the configured event capacity, eight links per stage, at most 32 children per event, and a maximum child depth of 16. The population capacity is at most 1,048,576, additionally constrained by the active device's buffer and dispatch limits. Exhausted capacity drops child or host requests without an unbounded retry queue.

## Numerical and event semantics

Stages support uniform scalar intervals for positions, velocities, scales, rotations and lifetimes; constant acceleration; exponential velocity drag; and a visual plane collision. The step uses semi-implicit Euler. A terminal step is clipped to the particle's remaining lifetime. This differs deliberately from the existing host module pipeline's terminal overshoot contract.

New host particles and GPU children are initialized at the end of the step and begin integration in the next step. Birth links are evaluated at that next observation. Death, inward plane collision, normalized-lifetime threshold, periodic-time and traveled-distance links run on the device. Periodic/distance crossings are bounded per rule per step. Event positions use the observed end-of-step snapshot; they do not reconstruct an unobserved trajectory or continuous time of impact. Recursion never simulates newly allocated children again within the current step.

Accepted events carry copied parent position, velocity, color, scale, seed, stage, slot, generation and selected typed attributes. Reusing the parent's slot cannot change those snapshots. Event links may inherit scaled velocity, color, scale and a declared subset of custom attributes. A program allocates only its declared f32/u32 scalar channels, at most 16. Schema names are normalized lexically; f32 and exact uint32 values use distinct wire representations. These bounded channels are not a second ECS or arbitrary runtime shader language.

Steps must be finite and between zero and 60 seconds. Practical fixed/subdivided simulation steps remain preferable for quality. A particle that exceeds the finite numerical envelope is hidden and recycled, with `invalidParticles` diagnostics, rather than producing invalid geometry or contaminating child events. This is a visual numerical safeguard, not gameplay collision or authoritative simulation.

## Diagnostics and cancellation

`readGpuDiagnostics()` explicitly reads a small asynchronous counter snapshot. Playback, child allocation, rendering and field contributions do not call it or wait for it. Diagnostics include alive/free/retired counts, births/deaths, accepted events, dropped event/allocation requests, depth-limited events, truncated crossing rules and invalid particle states. Counts describe the copied step, not an instantaneous CPU view of a moving GPU queue. `aliveCount` exposes the most recent requested snapshot, or zero before one completes; `liveCount` is the conservative capacity bound for this strategy. Ordinary host-path count semantics are unchanged.

`clearParticles()` cancels pending host commands and diagnostic snapshots, clears the device population and retains allocations. It preserves per-slot generations for future reuse. Destroying a system releases its device buffers. Device replacement or loss invalidates the device population; restoration creates a fresh empty population rather than claiming to preserve numerical trajectories. First attachment to the same explicitly selected device preserves an already simulated population. A source must use the same device as its renderer and sampled fields. Invalid step durations or unavailable field bindings reject the step before consuming queued host commands, allowing correction and retry.

## Fields and shared outputs

`setGpuFields()` borrows the structural native field contract without importing the VFX field runtime. It prepares the producer, resolves the current texture after every publication, and closes pending native rendering before compute samples it. Supported velocity input has domain-per-second units, with centered RG vectors or fluid R-right-face/G-bottom-face staggering. Scalar input is centered R density/G temperature. World/domain coordinates, sample offsets and texture orientation are explicit; out-of-domain samples return zero. This particle consumer uploads absolute Float32 origins: domain extents must stay finite, positive and normal (at least `2**-126`) for shader division, and each pair of endpoints must stay finite and distinguishable. Rebase narrow domains and particle simulation coordinates at large world translations. This local consumer restriction does not prohibit camera-relative consumers from using the same generic field contract with domains that they rebase before upload.

Velocity coupling relaxes the particle velocity toward the sampled fluid velocity with `1 - exp(-influence * dt)`. Density and temperature can be written into declared f32 channels without readback. The application must express field domains in the particle simulation space and establish producer order. For cyclic coupling, step the fluid, update particles using its published fields, then publish particle contributions for the next fluid step. No same-pass read/write alias is permitted.

`ParticleRenderOutput` is an ordinary Drawable borrowing the same population. All outputs resolve to the existing native particle renderer instance. An output owns only an explicitly supplied render mode; omitted or explicitly identical source modes remain borrowed. Textures and the source stay borrowed. A texture override must use the source's normalized atlas layout and flip orientation; source frame dimensions and packed UVs remain shared. Scene order and blend mode are independent. The default transform follows the source simulation transform; `transform: 'node'` uses the output's own native world transform. Destroying a source suppresses its outputs. Destroying an output leaves source simulation active.

A GPU trail source can feed quad and ribbon outputs simultaneously. Histories are allocated once, addressed by stable slot/generation, and observed during update even when rendering is culled. At most one history point is recorded per step after the configured interval; long steps retain a chord, not imaginary curvature. Ribbon geometry is device-generated, with butt-ended segment quads and a linear tail fade. Geometry work is bounded by alive population times configured points. Reused slots start a new history. Trails expire with their particle unless `GpuTrailParticles({ detach: true })` keeps them: a dying particle fires its death events once, stops, disappears from quad outputs and lingers for `(points + 1) * interval` seconds while new history samples at its death position retract the ribbon into it. The slot is freed afterwards, so lingering particles count as alive and occupy capacity until their ribbon is gone. Additional trail outputs must share the source's history/geometry configuration.

### Collision fields

`exchange` couples the population with a staggered fluid velocity bound as `velocity`: an extra compute dispatch before the particle step drags particles toward the fluid and records the opposite impulse, and finite carried `f32` attributes, into a caller-owned int32 accumulator. The VFX `FluidParticleCoupling` creates the accumulator and applies it to the fluid; its contract (ordering, solid faces, conservation) is described in the VFX particle/field coupling document.

`collision` binds a centered occupancy field: texels with R above 0.5 are solid. A tilemap or obstacle layout rasterized into a `GpuField` once, or a field that a fluid obstacle pass updates every frame, both work. A particle whose step ends in a solid cell returns to its previous coordinate on each blocked axis, that velocity component reflects scaled by `collisionRestitution` (default 0.5), and the stage's `collision` event rules fire, exactly as for the analytic plane. `collisionFriction` damps the velocity along the one unblocked axis, and `collisionResponse: 'kill'` also ends the particle on contact.

```ts
sparks.setGpuFields({ collision: tileOccupancy, collisionRestitution: 0.3 });
```

The test is one texel lookup at the end position per step. A particle that crosses a whole cell in one step can pass through it; keep `speed * dt` below the cell size or use a finer field.

### Shape emission

`shape` binds a centered weight field (R in [0, 1]) for commands emitted with `fromShape: true`. Render a sprite, text or mask into a `GpuField` (or step it from a fluid density) and particles spawn where it is covered, following animated content without a readback. Each particle draws up to 32 random positions and keeps one with probability equal to the weight there, so dense regions receive proportionally more particles. A particle that finds no covered position expires unseen and is counted in `uncoveredShapeSamples`; for sparse masks above about 10% coverage that is under 4%.

```ts
sparks.setGpuFields({ shape: logoMask });
sparks.emitGpu(512, { fromShape: true, velocityY: -20 });
```

### Signed-distance collision

`distance` binds a centered signed-distance field in domain units: negative inside obstacles, positive outside. `SignedDistanceField` generates one on the GPU from any mask field (an occupancy raster, a sprite or a tilemap drawn into a `GpuField`) by jump flooding, on WebGL2 and WebGPU, without a readback. Each step traces the segment from the particle's previous position to its integrated position, advancing by the sampled distance minus `collisionRadius` (at least a quarter texel, at most `collisionIterations` samples, default 16). At the first contact the particle moves onto the surface, its inward velocity reflects about the normalized gradient with `collisionRestitution`, `collisionFriction` removes that share of the tangential velocity, and `collision` rules fire. `collisionResponse: 'kill'` additionally ends the particle, so its death rules fire in the same step.

```ts
const walls = new SignedDistanceField({ width: 256, height: 256, bounds: level });
walls.generate(backend, occupancy);
sparks.setGpuFields({ distance: walls.field, collisionRestitution: 0.4, collisionFriction: 0.2 });
```

Unlike the occupancy test, a fast particle cannot pass through an obstacle thicker than a quarter texel within one step. What remains: features thinner than that or lost in the mask's rasterization; obstacles that move farther than their thickness in one step (a particle found inside is pushed out along the gradient, which can be the far side); and a particle that uses up its iterations stops at its last free sample for that step instead of colliding. Host particles use `CollideWithDistanceField` with a distance function or a host grid and the same response semantics; it keeps such a system on the CPU path, because functions and host arrays cannot run in shaders.

### Surface emission

`surface` binds a triangle surface for commands emitted with `fromSurface: true`: a core `Mesh`, the skinned mesh a skeleton draws for a slot (`skeleton.getSlotMesh('cape')`), or any object with `vertices` and `indices`. Each particle picks a triangle in proportion to its area and a uniform barycentric point from its emission seed, so the same seed gives the same positions. Corners and the area table are uploaded only after the vertex or index values change, which the population checks once per step with one comparison per element; a scene node's world transform is applied on the device every step, so moving, animated and skinned surfaces are followed without per-particle CPU work. Surfaces hold at most 65,536 triangles; a surface without area, or a node whose transform is singular, counts its particles in `uncoveredShapeSamples`. Host particles wrap any spawner in `SurfaceSpawn`, which samples the same distribution with a seeded stream on every backend.

```ts
embers.setGpuFields({ surface: skeleton.getSlotMesh('cape')! });
embers.emitGpu(64, { fromSurface: true, velocityY: -12 });
```

## Live draw tint and opacity

Every built-in particle presentation (quads, meshes, ribbons and trails) multiplies the particle's authored color by the drawing node's `tint`. RGB is decoded from sRGB once, multiplied in linear light and associated with the combined alpha once. `setTint(new Color(r, g, b, opacity))` changes a draw-wide uniform; it does not rewrite the population's color attributes or advance simulation. A `ParticleRenderOutput` has its own tint and opacity, independently of its source and other outputs. The ordinary texture alpha-association policy still applies.

The GLSL renderer offers optional `u_systemTint`, a linear RGB/straight-alpha vec4. The WGSL draw block appends the equivalent `tint: vec4<f32>` at byte 176, making the block 192 bytes. Its existing 176-byte projection/transform/flags/bounds prefix is unchanged, so custom shaders using that prefix remain valid. Custom shaders opt into the new field explicitly. These uniforms describe presentation, not shared material or particle storage.

Native pixel regressions use colored translucent textures, nonwhite per-particle colors, fractional node alpha and independent borrowed outputs. They cover CPU rendering on both backends, WebGL2 transform feedback, host-authored WebGPU, device-owned WebGPU and all four built-in presentation shader families. The device paths verify that tint-only redraws neither dispatch simulation nor write their population instance buffers.

## Many emitters, one population

Every population pays its own compute passes and frame upload each step, so a thousand small systems cost a thousand pass sequences even when each holds a few dozen particles. When the instances share a program, texture and blend mode, emit them into one world-space population instead: each emitter is an `emitGpu` command with its own position, velocity and seed, and a step accepts up to 256 commands. Only the header and the queued commands are uploaded.

```ts
const sparks = new ParticleSystem({ capacity: 262144, simulationSpace: 'world', gpuProgram: program });

for (const torch of torches) {
  sparks.emitGpu(2, { x: torch.x, y: torch.y, seed: torch.id });
}
```

A diagnostic run of `gpu-particle-instances-benchmark.ts` (RTX 5070 Ti, one process, five samples) put 1,024 systems of capacity 256 at 5.0 ms CPU submission and 43.6 ms queue wait per step, and the same particles as 1,024 emitters of one population at under 0.1 ms submission and 3.0 ms wait. Particles of a shared population outlive the emitter that spawned them, and per-instance parameters are limited to what an emission carries (position, velocity, stage and seed); instances that need their own tint, texture or program keep their own systems.

## Bounds, culling and adaptive execution

`GpuParticleAdaptation` is an opt-in cost policy for one device-owned system, passed as `ParticleSystemOptions.gpuAdaptation`. Systems without it pay nothing beyond a null check, and the code is only part of a bundle that imports the class.

```ts
const particles = new ParticleSystem({
  capacity: 65536,
  gpuProgram: program,
  gpuAdaptation: new GpuParticleAdaptation({ cull: true, hidden: { interval: 0.25, emission: 0.5 } }),
});
particles.gpuAdaptation!.quality = 0.5; // under frame pressure: keep half of the emitted particles
```

### Bounds

After each step a compute pass reduces every live position, grown by the quad radius of its scale, into one box in the arena header. A 16-byte copy of that box is mapped asynchronously (at most one in flight; the step never waits for it) and reaches the CPU one or more frames late. `adaptation.bounds` is that measurement made current: it grows by the largest speed a particle can reach times the simulated seconds since the measurement, by the stage position offsets of every event generation, by the box of `emitGpu` origins issued since (grown by the largest spawnable scale), and by the reach of the ribbon history. The speed bound is derived from the program: stage velocity intervals, constant and curl acceleration over the longest lifetime, velocity inherited through event links, and the largest `emitGpu` velocity seen. Drag, restitution of at most 1 and occupancy collision cannot raise it.

The bound is unknown (`null`), and the population is treated as visible everywhere, when:

- no measurement has completed yet, or the device or population was replaced;
- a stage has a `plane`;
- `velocity`, `exchange`, `shape`, `surface` or `distance` bindings were set since the last `clearParticles()`, or an emission used `fromShape`/`fromSurface`, because those can move or place particles arbitrarily far;
- a checkpoint was restored, until `clearParticles()`.

The `bounds` option declares a box in simulation space instead and replaces all of the above; the caller guarantees that every particle, glyph and ribbon stays inside it, which is the way to use culling with fields or plane collision. Bounds are in simulation space; the system's draw transform converts them to world space.

### Draw culling

With `cull: true` the system publishes its world-space bound as the scene node's `cullArea` and sets `cullable`, so the ordinary view test drops the draw. This is a CPU decision from a conservative box, not a readback of live counts, so it can keep a draw that shows nothing but never drops one that shows a particle. `cullArea` is replaced (not edited) whenever the box changes, which invalidates retained plans; it changes every simulated frame while particles move. An unknown bound restores unconditional drawing. `ParticleRenderOutput` nodes are never culled but count as views.

### Hidden populations

With `hidden` set, a population whose last collected frames showed it outside every view (bound known and not intersecting any plan's cull rectangle) runs at a reduced rate. This implies `cull`, because the cull area is how the scene reports views.

- `interval`: seconds between steps while hidden (default 0.25); `Infinity` freezes it. Skipped updates only accumulate time.
- A step after a hidden stretch covers the accumulated time, at most `maxCatchUp` seconds (default 0.5); older time is dropped, so a long-frozen population resumes slightly behind real time. One large Euler step is exact for constant velocity and approximate otherwise; event crossings are bounded per step as usual.
- `emission` (default 1) keeps that fraction of emitted particles while hidden, and `quality` keeps that fraction at all times. Thinning carries the fraction over between commands, so one particle per call at 0.25 yields one in four. `quality` is the lever for a frame budget: the engine does not measure GPU time itself.
- Visibility is learned from the previous collected frame. After a camera jump onto a hidden population the first frame is drawn from the reduced-rate state and the next update catches up. A system that is not collected at all (an invisible parent, for instance) keeps its last verdict.
- Emission commands wait for the next executed step and count towards its 256-command budget. While hidden, a command that does not fit is dropped (`stats.droppedCommands`) instead of throwing. Shared populations keep their command order; thinning applies per command.
- Trail sampling is not reduced: the history interval is part of the compiled program.
- `clearParticles()` resets the bound to empty and discards pending commands; `destroy()` discards an in-flight measurement. Pausing the caller's update loop pauses everything, including the measurement.

### Diagnostic measurement

`scripts/perf/gpu-particle-adaptive-benchmark.ts` renders 32 systems of 131,072 live particles each with the policies off, with `cull`, and with `hidden`, half of the systems far outside the 800x600 view. It reports the CPU time of a frame (updates plus render submission) and the wall time per frame including queue drain. Engineering diagnostic only: medians of five repetitions of 60 frames, three separate runs, headless Chromium, not reportable qualification and not rendered frame pacing.

| Adapter                          | Scene                                    | off                  | cull                | hidden              |
| -------------------------------- | ---------------------------------------- | -------------------- | ------------------- | ------------------- |
| RTX 5070 Ti (hardware)           | half outside the view, wall ms per frame | 5.8 (5.6, 5.8, 10.5) | 4.4 (4.4, 4.4, 4.9) | 3.4 (3.4, 3.4, 3.4) |
| RTX 5070 Ti (hardware)           | all in view, wall ms per frame           | 9.8                  | 10.0                | 9.9                 |
| SwiftShader, 16 systems of 2,048 | half outside, wall ms per frame          | 372                  | 227                 | 231                 |
| SwiftShader, 16 systems of 2,048 | all in view, wall ms per frame           | 460                  | 458                 | 456                 |

When nothing is culled the policy costs about 0.1 ms of CPU per frame for 32 systems (the reduction pass, the 16-byte copy and its submission) and no measurable GPU time against the run-to-run spread of about 5 percent. Hidden simulation saves compute on top of the draw; on SwiftShader the draw dominates, so the two arms are equal there.

## Qualification

Named regression commands:

```sh
pnpm --filter @codexo/exojs-module-particles typecheck
pnpm exec vitest run --project=exojs-particles packages/exojs-particles/test/gpu-particle-program.test.ts packages/exojs-particles/test/particle-gpu.test.ts packages/exojs-particles/test/particle-system-lifecycle.test.ts packages/exojs-particles/test/renderer-conformance.test.ts packages/exojs-particles/test/render-mode-sharing.test.ts
pnpm exec vitest run --project=browser-webgpu test/rendering/browser/webgpu-particle-population.test.ts
```

The native browser suite checks independent free/alive partition expectations, full and sparse populations, stable generations, capacity/queue overflow, parent snapshots after reuse, typed uint32/f32 inheritance, bounded event depth, cancellation, independent instances, direct fluid field publications, indirect rendering, history reset and shared renderer/population identity. Shader inventories use the exact runtime `composeParticlePopulationSource` specialization, including attribute and trail variants.

Build a frozen baseline and candidate using the same production pipeline, then run:

```sh
node --import tsx scripts/perf/gpu-particle-population-benchmark.ts --baseline /path/to/baseline/dist --candidate ./dist --counts 128,4096,32768,131072 --repetitions 5 --output /path/to/particle-populations.json
```

The harness compares baseline host-authored WebGPU population submission with the candidate's device-owned strategy. Constant-velocity workloads keep the numerical comparison straightforward. Dense initialization, sparse survivors in high baseline slots, and mass expiry are separate cells. Source revision, dirty state, complete production ESM fingerprints, adapter identity, raw samples, startup allocation and failed attempts belong in the retained report. CPU emission/submission and asynchronous queue-completion waits are reported separately. Queue waits are not GPU duration measurements, and this harness does not measure rendered frame pacing.

When the adapter advertises `timestamp-query`, both arms request it and the benchmark instruments each measured update's native compute passes. `gpuDurationMs` is the median sum of those pass durations; per-pass uint64 nanosecond pairs are retained as decimal strings. The [WebGPU timestamp contract](https://www.w3.org/TR/webgpu/#timestamp) permits coarse timestamps and occasional counter resets: equal timestamps contribute zero, while negative or non-representable deltas retain their raw values and invalidate that sample's GPU duration. Valid and invalid sample counts accompany the median. An unsupported adapter reports null GPU durations and an explicit capability reason.

The timer measures compute-pass execution only. It excludes `queue.writeBuffer` uploads, copies between passes, rendering, timestamp resolution and readback. CPU update measurements include timer wrappers and per-pass record creation when supported; this overhead scales with each arm's pass count and is not subtracted. Installing and restoring the hooks happens outside that interval. Query resolution is submitted after the independently measured workload-completion wait, and its CPU submission time and asynchronous mapping wait have separate raw columns. Timer resources (one 128-entry query set and two 1,024-byte buffers) are reported separately from population startup allocation. `startupMs` includes population construction, its initial zero-time update and the initial queue-completion wait; it excludes timer resources. Each cell retains one untimed warmup, including the timer path. Caller-owned timestamp queries, more than 64 compute passes per update, missing or repeated submissions, and GPU validation errors fail the run rather than producing a partial duration. These measurements do not establish rendered FPS or physical hardware performance on a software adapter.

Physical qualification uses `--require-hardware --expected-adapter "5070 Ti"` and records the real adapter. An alternate local browser may be supplied with `--browser`; additional flags use `--browser-args` as an explicit JSON array and are retained in the report. Software/Vulkan/SwiftShader runs establish executable correctness and comparative submission diagnostics only. They are not physical NVIDIA throughput evidence.

## Remaining boundaries

This implementation does not supply unrestricted GPU update modules, a general curl-noise library, independent per-output simulation, automatic analytic execution selection, automatic GPU-time-driven quality control or device-side visibility decisions (culling uses the late bound described above). Existing low-level host modules and shape APIs remain available with their established fallback rules. A shared multi-stage GPU population is a useful pool within one system; it is not claimed to batch unrelated systems or materials automatically.

The native showcase `vfx/gpu-native-fireworks` exercises three device-local event stages, retained GPU ribbons, independent quad output, native controls and bounded asynchronous diagnostics. The broader integrated VFX examples exercise composition, asset playback and bidirectional fields separately. Qualification of those integrations and physical/visual acceptance remain separate from this particle contract.
