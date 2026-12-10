# Native effect composition and playback

The v0.22 composition API is an optional layer over native scene nodes and particle systems. `VisualEffect` is reusable, immutable author data. Each `VisualEffectInstance` is a native `Container` with independent playback state, random streams, parameters, layer nodes and completion. `VisualEffectSystem` is an optional scene system that schedules those instances. It does not replace Rendering, Lighting, Physics, Animation, Audio or SceneDirector.

The asset implementation has working `particles`, analytic `ring`, device-owned `gpu-particles`, `distortion` and `fluid` field contributions, and explicitly registered `custom:*` layers. Particle layers compose the existing `ParticleSystem`, spawn modules, lifetime modules and native renderers. They do not use a duplicate particle implementation. A `gpu-particles` layer stores a native `GpuParticleProgram` definition with scheduled emissions. Its runtime is the separately imported `GpuParticleEffectLayerType`, registered like a custom type, so effects without device populations never bundle it. `distortion` and `fluid` layers likewise need their separately imported runtimes, `DistortionEffectLayerType` and `FluidEffectLayerType`, each constructed with the caller-owned field it contributes to; see [the asset format](asset-format.md#distortion-layer). Lighting and procedural transitions remain independently usable; lighting composes through a custom layer type.

```ts
const sparks = new VisualEffect({
  id: 'device-sparks',
  layerTypes: [new GpuParticleEffectLayerType()],
  timeline: [
    {
      id: 'sparks',
      at: 0,
      duration: 0.5,
      layer: {
        type: 'gpu-particles',
        capacity: 4096,
        program: { stages: [{ lifetime: [0.4, 0.9], velocityY: [-160, -60], curl: { strength: 40 } }] },
        emissions: [
          { at: 0, count: 512 },
          { at: 0.25, count: 256 },
        ],
      },
    },
  ],
});
```

A device population cannot be read back without stalling, so a `gpu-particles` layer completes after its emission window plus the longest stage lifetime times `maxDepth + 1`, the longest possible event chain. Bindable properties are `tint`, `opacity`, `enabled`, `rate` and `speed`. `rate` multiplies the particle count of each scheduled emission when it fires (rounded, at most the capacity), and `speed` multiplies the emission velocity; stage velocities are part of the program and stay unchanged. Both accept values in `[0, 1000]`.

Many concurrent effects can share one population. `new GpuParticleEffectLayerType({ pools })` takes world-space device `ParticleSystem`s; a layer whose program is identical to a pool's emits into that pool through its instance's world transform instead of creating a population, a pass sequence and a draw per instance. Layers that match no pool keep private populations. The caller owns each pool, adds it to the scene and updates it once per frame. Pooled particles outlive the instance that spawned them, and tint, opacity, texture and blend mode belong to the pool, so `tint` and `opacity` bindings fail on a pooled layer.

```ts
const sparks = new ParticleSystem(spark, { capacity: 65536, simulationSpace: 'world', gpuProgram: new GpuParticleProgram(impact.program) });
const layerType = new GpuParticleEffectLayerType({ pools: [sparks] });
```

## Author and play

```ts
import { Color } from '@codexo/exojs';
import { VisualEffect, VisualEffectSystem } from '@codexo/exojs/vfx';

const impact = new VisualEffect({
  id: 'impact',
  parameters: {
    intensity: { type: 'number', default: 1, min: 0, max: 3 },
    color: { type: 'color', default: '#ffac44' },
  },
  timeline: [
    {
      id: 'sparks',
      at: 0,
      duration: 0.12,
      renderOrder: 2,
      layer: {
        type: 'particles',
        capacity: 256,
        burst: 64,
        lifetime: [0.2, 0.7],
        speed: [60, 180],
        size: [1, 3],
        modules: [{ type: 'force', x: 0, y: 120 }],
      },
      bindings: [
        { parameter: 'intensity', property: 'rate', scale: 50 },
        { parameter: 'color', property: 'tint' },
      ],
    },
    {
      id: 'shockwave',
      at: 0,
      duration: 0.4,
      renderOrder: 1,
      layer: { type: 'ring', width: 3, additive: true },
      bindings: [{ parameter: 'color', property: 'tint' }],
      tracks: [
        {
          property: 'radius',
          keys: [
            { t: 0, v: 4 },
            { t: 1, v: 110 },
          ],
        },
        {
          property: 'opacity',
          keys: [
            { t: 0, v: 1 },
            { t: 1, v: 0 },
          ],
        },
      ],
    },
  ],
});

const effects = new VisualEffectSystem();
scene.systems.add(effects);
const instance = effects.play(impact, {
  position: { x: 200, y: 400 },
  scale: 1.5,
  seed: 42,
  parameters: { intensity: 1.2 },
});
instance.parameters.intensity = 2;
instance.parameters.color = Color.blue;
instance.setParameters({ intensity: 1.5, color: Color.red });
const result = await instance.finished;
if (result.status === 'failed') console.error(result.error);
instance.destroy(); // Release this retained handle when replay is no longer needed.
```

The authored parameter keys and value types flow through `play`, direct properties and `setParameters`. Wrong names and wrong value types are compile errors. Runtime validation also applies to data from JavaScript and loaded assets. Color parameters accept native `Color` instances and copy their values; mutating the caller's color later cannot mutate another instance.

`EffectTimeline` is an alternative authoring syntax for the same entries:

```ts
import { EffectTimeline, VisualEffect } from '@codexo/exojs/vfx';

const pulse = new VisualEffect({
  id: 'pulse',
  timeline: new EffectTimeline()
    .at(0, { type: 'ring', radius: 24 }, { id: 'inner', duration: 0.3 })
    .at(0.1, { type: 'ring', radius: 48 }, { id: 'outer', duration: 0.3 }),
});
```

There is no second `layers` registration. Both forms are copied, validated and normalized to one timeline. With parameter bindings, `new EffectTimeline<'intensity' | 'color'>()` can retain the same closed parameter names as declarative authoring.

## Timing, render order and dependencies

`at` is the start time in effect seconds. `duration` is the emission or presentation window. A particle layer remains alive after its window until existing particles expire. `duration: 'continuous'` emits until stopped; this is used by the campfire asset. An analytic ring disappears when its window ends.

`renderOrder` sets native `zIndex` independently of start time. A later layer does not automatically draw above an earlier layer. Existing native hierarchy sorting and draw contracts remain authoritative.

`dependencies` contains earlier or simultaneous layer IDs. Validation rejects unknown IDs, future dependencies and cycles. Dependencies are instantiated first and exposed as a borrowed, per-activation map to custom layers. Only explicitly declared dependencies appear in that map. Completed layers remain allocated until the whole instance settles, so a later consumer can still inspect an earlier dependency. This is a CPU scheduling and ownership contract; it does not automatically insert GPU barriers or authorize texture read/write aliasing. A custom field consumer must obey its native field/pass ordering contracts.

Playback divides incoming elapsed time into steps of at most 1/60 second, including exact fractional overlap at layer boundaries. `maxStepsPerUpdate` defaults to 240 and bounds catch-up work. Remaining time is reported by `pendingTime`, retained for the next update, and limited to 86400 seconds. This is bounded integration, not a promise of bit-identical numerical trajectories for arbitrary frame partitions. `playbackRate` is finite in `[0,64]`; zero freezes time while still allowing parameter/attachment synchronization.

The system reuses a snapshot array for dispatch. Newly played and replayed instances can prepare their time-zero output immediately, but receive no elapsed-time step from a dispatch already in progress. Recursive system or instance updates are ignored. Synchronous cancellation or replay from a custom `instantiate`, `set` or `advance` hook cannot continue using an old runtime. Native component scene-membership callbacks may replay a settled instance; the previous run's resources are retired independently before invoking those callbacks. Each run has an independent completion promise.

### Cues

Named cues mark gameplay moments without giving the effect authority over them. Declare them in the document or in `VisualEffectOptions.cues` and listen on the instance:

```ts
const slash = new VisualEffect({ id: 'slash', timeline, cues: [{ id: 'impact', at: 0.18 }] });
const instance = system.play(slash);
instance.onCue.add((id, cycle) => {
  if (id === 'impact') {
    combat.applyHit(target);
  }
});
```

A cue fires once per cycle in the update that reaches it, only while playing, and never on `seek`. See [the asset format](asset-format.md#cues) for validation rules.

## Lifecycle and ownership

| Operation                           | Result                                                                                                                         |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `effects.play(definition, options)` | Creates independent native resources, attaches the instance and evaluates time zero.                                           |
| `pause()` / `resume()`              | Suspends/resumes effect time and the current playing/draining state.                                                           |
| `stop()`                            | Cancels future scheduled layers and new emission; live particle output continues to expire.                                    |
| `cancel()`                          | Immediately destroys owned layer resources and resolves as `cancelled`.                                                        |
| Natural completion                  | Resolves as `completed` after every scheduled layer and residual has finished.                                                 |
| Layer failure                       | Destroys owned resources and resolves as `failed` with the error.                                                              |
| `replay()`                          | Cancels an unfinished run, creates fresh native resources, preserves current parameters, and creates a new `finished` promise. |
| `destroy()`                         | Cancels, releases the retained node/attachment/scheduler handle and makes further reuse invalid.                               |
| `execute(backend)`                  | Runs GPU work outside the scene draw, such as device particle field outputs; call once per frame from `Scene.draw`.            |

External resources a document declares are borrowed per playback (`resources` play option) or from `VisualEffectSystemOptions.resources`; the instance never updates, renders or destroys them. `VisualEffectSystem.execute(backend)` executes every active instance; the [asset format](asset-format.md#trails-outputs-and-adaptation) describes when deposits land.

`finished` uses the existing native `CompletionOutcome` contract. Cancellation and failure resolve to explicit outcomes; they do not produce unhandled promise rejections. Save the current `finished` value when waiting for a particular run, because replay replaces it.

`loop: true` repeats finite timelines only. A cycle drains all residuals before starting its successor, bounding live layer resources and making the cycle period include the residual tail. It does not overlap arbitrary generations. An empty or continuous looping timeline is rejected. One-shot replay and every loop cycle derive the same per-layer random seed from the instance's uint32 `seed` and the stable layer ID. To obtain a different random realization, play a new instance with a different seed. Deterministic random initialization does not imply identical stateful integration under different update histories.

Instances own their layer nodes and custom runtime resources. They borrow textures, attachments and dependency runtimes. They never destroy the shared definition, an externally supplied texture or an attachment target. Keep the loader scope that supplied a textured definition alive for all its active instances. Destroy instances before releasing that scope.

The system bounds concurrent active instances (`capacity`, default 1024). Settled instances are removed from its active set and scene tree; a caller may retain and replay the handle. Call `destroy()` on retained handles when they are no longer useful. Registry suspension stops system phases without cancelling effects. Registry detach cancels active resources and rejects new playback or replay until all teardown callbacks have returned. An explicit-root system becomes available for manual playback again after detach completes. A destroyed system rejects replay through its old handles. System destruction attempts every owned instance before rethrowing native node/component teardown errors. A custom explicit `root` is borrowed and never destroyed by the system.

Low-level usage stays valid. Create an ordinary `ParticleSystem`, `FluidField`, `EnergyBeam` or other native object without a `VisualEffect`. For manual composition use `new VisualEffectInstance(definition)`, add it to a native container and call `update(deltaSeconds)` yourself, or configure `new VisualEffectSystem({ root })`. Do not schedule one instance from two systems.

## Parameters and animation precedence

Declarations support finite numbers with optional min/max, booleans and hex-authored colors. A batch validates every entry before applying any write, so an invalid batch leaves all parameters unchanged. Repeated changes coalesce before the next binding application. In-place changes to an instance's own `Color` are observed through exact RGB and continuous alpha values; alpha updates smaller than one texture-byte step still reach native layer bindings. Each color keeps one reusable scalar snapshot for change detection.

The precedence is explicit:

1. Layer properties provide native defaults.
2. Declaration defaults provide parameter values.
3. Per-instance overrides and later direct/`setParameters` writes replace those parameter values.
4. A binding writes its target from the current parameter (`value * scale + offset` for numbers).
5. A numeric timeline track overrides a binding on the same property while its layer runs.

Tracks use the existing particle `Curve` piecewise-linear evaluator and normalized `[0,1]` layer time. They are rejected for continuous layers. One parameter can bind several layers. Duplicate bindings or tracks for the same property within one layer are rejected. There is no implicit external reactive subscription; an application can assign values from its existing reactive owner without creating another binding manager.

`rate`, `size`, `speed` and emitter `radius` change future particle births. `tint` and `opacity` update the shared native drawable state, avoiding per-particle uploads. `enabled` suppresses new emission, including the initial burst if disabled before time zero; existing particles remain. Capacity, texture, module sequence, simulation space, backend selection and timeline structure are definition data. To change them, edit `toJSON()`, construct/load a new definition and replay it. They are not hidden mutable live parameters.

## Attachments, world residuals and seeking

`attachment` and `attachTo(node, options)` accept ordinary native `SceneNode`s, including existing skeleton `BoneSocket`s. No skeletal visual Slot is repurposed. The instance follows the target's full world transform while remaining in the system's root, so destroying the target does not recursively destroy residual output. Local `position` is an offset in the attachment's coordinate basis. `inheritRotation` and `inheritScale` control the output basis; the attachment position/offset still use its world transform. Reparenting and nonuniform ancestor transforms are supported; a singular system-parent transform fails explicitly.

A destroyed target defaults to `stop()` at its last sampled transform. Use `{ onDestroyed: 'cancel' }` for immediate removal. `detachAttachment()` keeps the last sampled transform and lets output continue independently. Local-space particles follow the instance. World-space particles use native `AttachedSpawn`; already emitted particles keep their world positions while the source moves. Native particle bounds and culling remain the particle system's responsibility; composition never reads all GPU particle positions for culling.

`VisualEffectComponent` can also attach to a persistent object instead of a node path: `attachment: { object: id }` is resolved by the playing system's `resolveObject`, for example `new VisualEffectSystem({ resolveObject: id => session.get(id) })` with a `MapObjectSpawner` session, so a placement saved in a scene or prefab finds the spawned map object again after a level reload. Resolution happens each time the component enables; an unknown or destroyed object fails enabling, and destroying the target later follows the ordinary attachment policy.

`seek(time)` recreates the native layers at `time`, including while paused, and never dispatches cues. Analytic layers (`ring` or an explicitly analytic custom type) evaluate that time directly. A custom type may declare analytic only if it can evaluate any requested nonnegative local time directly. Version-1 `particles` layers replay from time zero in fixed 1/60-second updates with the instance's seed and current parameters, so the result equals playback in 1/60-second updates at rate 1; other update histories can integrate differently. `maxSeekSteps` (default 3600, one minute of effect time) bounds the replay of one seek; a longer seek throws a `RangeError` before changing the instance.

```ts
const preview = effects.play(impact, { seed: 42, checkpointInterval: 0.1 });
preview.pause().seek(0.35); // replays 21 updates, capturing checkpoints at 0.1, 0.2 and 0.3
preview.seek(0.25); // restores the 0.2 checkpoint and replays 3 updates
```

The opt-in `checkpointInterval` keeps a host copy of every particle layer each time a seek's replay reaches another interval. A later seek restores the nearest earlier checkpoint and replays only from there. At most `maxCheckpoints` (default 8) are retained; beyond that the one closest in time to its predecessor is dropped, so the kept ones stay spread over the effect. Each holds about 70 bytes per live particle. A draining (stopped) instance rejects seek; replay it first. Changing a parameter or the instance's world transform discards them. Live playback never captures checkpoints, so their cost stays out of the frame loop. Replay runs before the recreated populations are drawn, so it simulates on the CPU; a GPU-eligible population continues from that state once it compiles for its backend.

A `gpu-particles` layer with a private population seeks the same way on the device it already ran on: the recreated population replays every 1/60-second step on the GPU, and a checkpoint is a copy of its complete device state made on the GPU (`ParticleSystem.captureGpuState`, about the population's `byteLength`, no readback), so a backward seek restores the simulated particles, ribbons and attributes rather than moving a clock. Device randomness depends only on emission seeds and each parent's own state, never on the order in which the device reserves slots, so a replay reproduces straight playback exactly; populations that run out of capacity drop whichever spawns lose the allocation race, which can differ between runs. A layer emitting into a shared pool cannot seek, because its state belongs to every instance using the pool. Custom layer types join seeking by implementing `replayable(layer)` and, for checkpoints, `capture()` and `restore()` on their runtime; other stateful custom types and `fluid` layers reject seek. No reverse fluid or particle simulation is claimed. Scene transitions continue to use the native Director lifecycle rather than the composition system.

### Scene and prefab placement

`VisualEffectComponent` places an effect on scene content. While the component is active it plays its definition through the scene's `VisualEffectSystem` (or `options.system`), attached to its node. Disabling or removing the component, the node leaving the scene, or destroying the node stops emission; residual output drains at the node's last sampled transform, then the run is destroyed. Re-enabling plays a fresh run. `loop: true` replays after each natural completion while the component stays active.

```ts
app.serializers.components.register(VisualEffectComponent, visualEffectComponentType);
const campfire = await app.loader.load({ type: VisualEffect, source: 'vfx/campfire.vfx.json' });
torch.addComponent(new VisualEffectComponent(campfire, { seed: 3, inheritScale: false, parameters: { intensity: 0.6 } }));
const prefab = Prefab.from(torch, app.loader, app.serializers);
```

`attachment` attaches to a named node instead: `'arm/socket'` selects the first descendant named `arm` (in `Container.find` order) and, below it, the first named `socket`; a leading `/` starts at the scene root. The path resolves each time the component enables, and an unresolved path fails that activation through the scene's error reporting.

Registration is explicit per serialization registry; importing the component registers nothing. The persisted body (type id `exojs.vfx.effect`, version 1) holds the definition's asset reference, parameter overrides (colors as hex strings), `seed`, `inheritRotation`, `inheritScale`, `loop` and `attachment`. Only a definition loaded through the loader can be written. Reading resolves the reference through the loader, so preload the effect asset first, and validates parameter names, types and ranges against the loaded definition before the component is created. The tilemap, Tiled and LDtk loaders do not create components; attach the component to the nodes an application builds from map objects, or instantiate saved prefabs.

## Examples, evidence and remaining work

The Playground `native-effect-assets` example loads the three actual assets in `examples/assets/vfx`: campfire, explosion and shockwave. It places independent persistent campfires on native map geometry, shows a moving attachment, exposes typed intensity/color controls, and supports replay, drain, pause, edit, JSON download and loading/replaying the exact saved bytes through the ordinary loader. Its diagnostics distinguish the selected render backend from each population's actual simulation backend.

Regression files cover timeline equivalence and overlap accounting, independent particles, parameter validation, color mutation, completion, replay, continuous emission, attachment matrices/lifecycle, bounded catch-up, dispatch reentrancy, custom callback cancellation, loader dependencies, strict assets, actual generated TypeScript and negative parameter typing. These tests are correctness evidence, not physical hardware or visual acceptance.

Current explicit limits: there is no built-in light/beam composition layer schema, no seek for pooled device particle layers, no checkpoint capture during live playback, no instance resource pool, no timeline event track or GPU-event asset graph, and no integration of `GpuParticleProgram` into the version-1 particle layer. Applications can compose these through explicit custom layer types, but that is not equivalent to qualification of a built-in schema. Native low-level capabilities remain independently available. See [asset-format.md](asset-format.md) for the exact serializable contract and [migration-v022.md](migration-v022.md) for the unified import migration.
