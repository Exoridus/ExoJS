# Native spatial VFX composition

Import spatial effects from `@codexo/exojs/vfx`. See the [integration contract](spatial-integration.md) for renderer ownership and the [qualification runner](../../../scripts/qualification/spatial-vfx/README.md) for evidence. Existing `VisualEffect`, 2D particle records and version-1/version-2 asset migration keep their dimensional meaning. A 2D application does not initialize Spatial to use them.

## Public authoring and playback

`VisualEffect3D` is an immutable definition, `VisualEffectInstance3D` is a native `Node3D`, and `VisualEffectSystem3D` is an optional bounded scheduler attached to a borrowed spatial root. Their timeline, parameters, cues, completion, replay, checkpoint management and resource validation use the same internal playback implementation as the 2D classes. The wrappers own their dimension-specific hierarchy and attachment operations.

```ts
import { Time } from '@codexo/exojs';
import { ParticleEffectLayerType3D, VisualEffect3D, VisualEffectSystem3D } from '@codexo/exojs/vfx/3d';

// spatialRoot is the root of the application's existing SpatialView.
const effects = new VisualEffectSystem3D({ root: spatialRoot });
const impact = new VisualEffect3D({
  id: 'arcane-impact',
  parameters: {
    color: { type: 'color', default: '#46c8ff' },
    intensity: { type: 'number', default: 60, min: 0, max: 300 },
  },
  layerTypes: [new ParticleEffectLayerType3D()],
  timeline: [
    {
      id: 'sparks',
      at: 0,
      duration: 0.25,
      layer: {
        type: 'particles3d',
        capacity: 4096,
        execution: 'auto',
        burst: 160,
        lifetime: 0.8,
        size: 0.06,
        velocity: { x: 0, y: 2, z: 0 },
        acceleration: { x: 0, y: -3, z: 0 },
        spread: 2.5,
        drag: 0.2,
        transparency: 'additive',
        billboard: 'stretched',
        emissive: 2,
        events: { impact: 80 },
      },
      bindings: [
        { parameter: 'color', property: 'tint' },
        { parameter: 'intensity', property: 'rate' },
      ],
    },
  ],
});
const instance = effects.play(impact, {
  position: { x: 4, y: 1, z: -2 },
  seed: 42,
  parameters: { intensity: 120 },
});
// In the scene update, independently of camera rendering:
effects.update(Time.seconds(deltaSeconds));
instance.trigger('impact');
instance.stop(); // Stops new emission; existing particles drain.
// instance.cancel() ends immediately. instance.destroy() releases the owned run.
```

A low-level `ParticleSystem3D` needs no effect definition or scheduler. Conversely, custom spatial effect layers need not import particle simulation. Explicitly register `ParticleEffectLayerType3D` only when a definition or configured asset loader uses native particles.

The supported particle bindings are `rate`, `size`, `speed`, `opacity`, `radius`, `tint` and `enabled`. `speed` multiplies the authored emission velocity. Size/color/opacity changes affect subsequent births; they do not rewrite existing particles. Event names route to the currently active, enabled layers. Event bursts, authored scheduled bursts and continuous rates share the population's bounded command and slot allocation limits. A GPU-capable population does not read particle counts to decide completion.

### Effect lights

Register `LightEffectLayerType3D` to let an effect carry an explicit light. A `light3d` layer owns one `PointLight3D` and adds it to a borrowed `SpatialEnvironment` while its window is open and it is enabled, at the layer's world position from the last update. It removes the light when the window closes, when `enabled` turns false and when the instance is destroyed; lights the application added stay untouched. The environment is an external resource, so the application keeps owning it and the environment's point-light rules apply unchanged:

```ts
const flash = new VisualEffect3D({
  id: 'muzzle-flash',
  resources: { lights: { type: 'external' } },
  layerTypes: [new LightEffectLayerType3D()],
  timeline: [
    { id: 'light', at: 0, duration: 0.08, layer: { type: 'light3d', environment: 'lights', tint: '#ffb060', intensity: 6, radius: 4 } },
  ],
});
// muzzle is a world position; view is the application's SpatialView.
effects.play(flash, { position: muzzle, resources: { lights: view.environment } });
```

The supported light bindings are `radius`, `opacity` (scales the authored intensity), `tint` (sRGB, converted to the light's linear color) and `enabled`. Particles never emit light through this layer: a light layer is an explicit, separately authored light, not aggregated particle emission.

## Versioned asset data and migration

Spatial effects use the existing `*.vfx.json` format with `format: "exojs.vfx"`, `version: 3` and mandatory `dimension: "3d"`. The familiar parameters, resources, timeline, cues, tracks, dependencies and metadata remain plain validated data. Code execution, unknown keys, missing spatial coordinates, undeclared external resources and invalid capability limits are rejected before a native population is created.

```json
{
  "format": "exojs.vfx",
  "version": 3,
  "dimension": "3d",
  "id": "surface-transport",
  "parameters": {},
  "resources": {
    "surface": { "type": "external" },
    "transition": { "type": "external" }
  },
  "timeline": [
    {
      "id": "fragments",
      "at": 0,
      "duration": 2,
      "position": { "x": 0, "y": 0, "z": 0 },
      "layer": {
        "type": "particles3d",
        "capacity": 65536,
        "execution": "auto",
        "space": "local",
        "shape": "surface",
        "morph": "transition",
        "burst": 65536,
        "lifetime": 3,
        "transparency": "additive"
      }
    }
  ]
}
```

Install `new VisualEffectAssetType3D([new ParticleEffectLayerType3D()])` in the application's Extension `assets` array. Load with the explicit native token:

```ts
const definition = await scene.loader.load({
  type: VisualEffect3D,
  source: 'effects/surface-transport.vfx.json',
});
const instance = effects.play(definition, {
  resources: { surface: sampledShape, transition: reversibleMorph },
});
```

The spatial asset type deliberately does not claim a suffix. Both configured 2D and 3D types can coexist; `type: VisualEffect3D` selects the dimensional loader. The 2D loader rejects a version-3 spatial document, and the spatial loader rejects a 2D document. Upgrading an existing 2D asset to 3D requires explicit spatial positions, layer choices and resources; no optional Z coordinate or automatic promotion is introduced.

Build-time `spatialVisualEffectImport` from `@codexo/exojs/assets/formats` generates descriptors using `VisualEffect3D` and preserves closed parameter names. Select it for the spatial input set instead of `visualEffectImport`. The current native build contract assigns one runtime token per extension; hybrid projects generate their 2D and spatial input sets separately, or use explicitly typed asset references. Two formats must not claim `.vfx.json` in the same generation invocation.

The bounded document defaults match native particle defaults. Asset capacity is limited to 1,048,576; runtime populations can request larger supported capacities. `eventCapacity` is in `[0, capacity]`, sub-emission depth in `[0, 4]`, commands per step in `[1, 4096]`, and fade-in/fade-out are normalized lifetime fractions in `[0, 1]`. Maximum emission counts and rates are bounded independently of available slots; saturation is an observed allocation drop, not a schema error. A sampled shape supplies sampled appearance, and morph appearance follows its explicit color blending contract.

## Ownership, transform and attachment contract

| Capability                                    | Owner                                    | Data exchanged with VFX                                                        |
| --------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------ |
| Native scene, cameras, preparation and passes | Spatial renderer                         | `SpatialRenderNode3D`, native draw context, native depth/color resources       |
| Population state, commands and event queues   | `ParticleSystem3D`                       | Compact spatial state and bounded GPU allocation; no additional device         |
| Timeline and layer lifetime                   | Effect instance                          | Common dimension-neutral playback engine, native node mount/unmount            |
| Geometry and sampled distribution             | Asset owner / VFX sampler                | Borrowed `Geometry3D`; immutable `ParticleShape3D` and `ShapeCorrespondence3D` |
| Morph controls                                | Caller                                   | Borrowed `MorphToShape3D`; live progress, offsets and dispersion               |
| Visual collision inputs                       | Caller                                   | Borrowed bounded `ParticleColliders3D`; no gameplay rigid-body ownership       |
| Textures                                      | Native loader dependency scope or caller | Borrowed native texture objects; instance teardown does not destroy them       |
| Animated bones and sockets                    | Animation Session C                      | Borrowed `Node3D` or `{ getNode(): Node3D                                      | null }`; no separate skeleton runtime |
| Illumination                                  | Lighting Session A                       | Native particle emission and lit presentation; no dynamic light per particle   |

Instances accept `attachment` and `attachmentOptions` at play time, or `attachTo(target, options)` later. A provider is resolved on each update and may replace its node. It does not transfer ownership. A missing or destroyed target invokes the selected `drain` or `cancel` policy. Position offsets are in the attachment's local coordinates. Rotation and scale inheritance can be enabled independently.

Attachment matrices preserve mirrored and nonuniform scale when the resulting local transform is representable by native TRS. A singular transform or a composed shear is explicitly rejected. Parent directly within the native hierarchy, or use position-only following, when that relationship requires shear. This keeps the native Transform3D representation and avoids an incompatible universal transform.

World-space point emission snapshots the current world transform into command position, velocity and billboard size. Radius and velocity spread are already in simulation coordinates. Sampled shape offsets and morph coordinates are qualified for **local simulation** under transformed native nodes. In world simulation they require an identity world transform; changing a parent to a nonidentity transform is rejected before emission/update. A complete per-command transformed-surface representation is not advertised by this implementation. Particle motion, colliders and forces always use the explicitly selected simulation space.

## Simulation, completion and restoration

Call `ParticleSystem3D.update(seconds)` independently of visibility. Rendering several views does not advance the simulation again. Small `auto` populations (capacity below 4096) use CPU simulation; larger `auto` populations defer selection until a native backend prepares them. WebGL2 uses CPU simulation with native GPU presentation. WebGPU uses device-owned simulation when the requested storage and compute limits fit the native device. A population that exceeds WebGPU presentation storage limits is rejected before allocating execution resources; CPU simulation cannot remove a presentation storage limit.

Call `particles.initialize(backend)` before long offscreen GPU simulation. A population queues at most 64 pre-initialization updates. Each step captures acceleration, drag, immutable shape references, a value snapshot of all morph controls and an independent collider copy. Later mutation of the caller's controls cannot rewrite past updates. If an `auto` population exceeds that queue, it replays it into the portable CPU population and remains CPU-owned. Explicit `gpu` execution reports the initialization requirement without dropping a step. Uninitialized empty or completely expired queues do not keep an otherwise completed effect alive.

Host emission accepts unsigned 32-bit counts; the aggregate requested count per step is also bounded to uint32. The allocator admits available slots and reports the remainder through diagnostics. Commands are never expanded into one CPU object per requested particle. `hasParticles` uses actual CPU state or a conservative, bounded five-generation lifetime estimate for device state. That estimate preserves children born at the end of a large simulation step and can drain later than the final real particle. It does not require synchronous readback. Diagnostics expose a sticky `counterOverflowed` flag: GPU cumulative counters use uint32 storage, while CPU cumulative counters lose exactness beyond the safe JavaScript integer range. Once the flag is set, reset before treating subsequent raw counter differences as exact totals.

Direct `captureCheckpoint()` snapshots population buffers, slot allocation, diagnostic counters, the seed sequence, elapsed time and conservative drain state. Advance pending commands first. A snapshot belongs to its exact originating population and execution resources. Restore rejects a destroyed snapshot, another population or replaced device resources before applying data. A retained snapshot is explicitly owned; `destroy()` is idempotent and removes callbacks and owner references so CPU arrays and device buffers can be released. Destroying the population releases its remaining snapshots.

A direct population snapshot does **not** rewind borrowed forces, morph controls, collider contents, textures or renderer settings. Restore keeps those live controls current. Repeated execution is deterministic for identical subsequent controls and steps on the same execution path; floating-point results and parallel slot allocation are not promised identical across adapters.

The common effect scheduler can replay explicit CPU particle layers without mutable shape, morph or collision resources. Custom layers declare whether they are analytic or replayable. A stateful custom layer without a checkpoint method forces replay instead of creating an incomplete snapshot. Device-owned composed layers do not currently promise arbitrary seek: direct same-owner population snapshots cannot be transplanted into newly created layer owners. External `trigger(name)` inputs are not stored in authored timelines; after a handled input, seeking requires replay to begin a new run. Pause/resume and normal forward playback remain available.

GPU device loss releases the device population and its checkpoints and emits `onReset('device-loss')`; recreation starts a fresh population. CPU state survives renderer/context replacement. Clear emits `onReset('clear')`, discards pending commands and simulation time, and retains the configured controls and advancing spawn seed sequence. Destruction releases owned renderer, population, checkpoints and pending snapshots, even if an individual cleanup callback fails. Borrowed geometry, textures, collision inputs and attachment nodes remain caller-owned.

## Qualification references

- `test/spatial-effect-composition.test.ts`: dimensional parsing, native dependency scope, parameter types, mirrored transforms, attachment replacement, shared lifecycle/reentrancy, native particle adapter, drain and replay.
- `test/spatial-particle-system.test.ts`: bounded admission/drop diagnostics, failed-command atomicity, delayed settings replay against immediate CPU execution, world-space contracts, checkpoint ownership and reentrant destruction.
- Existing `composition`, `composition-reentrancy`, `effect-seek`, `effect-cues`, `effect-assets`, `effect-schema`, field and GPU effect suites remain regression gates.
- Native GPU/WebGL2 browser qualification and physical-adapter throughput evidence are separate from these host-side tests. These tests establish no physical GPU performance claim.
