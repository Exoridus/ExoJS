# Native VFX asset format, version 2

A `<name>.vfx.json` file contains inert author data for `VisualEffect`. It does not contain executable JavaScript, shader source strings or serialized live GPU objects. The production validator is `src/composition/effectValidation.ts`; the Node-safe build integration is `@codexo/exojs/vfx/formats`. Runtime load, `VisualEffect.fromJSON`, class construction, `toJSON` and asset type generation use the same normalization rules.

Version 2 implements native particle layers, analytic Graphics rings, device-owned particle programs with multiple render and field outputs, distortion and fluid field contributions, point and spot light layers, borrowed external resources, and explicit custom registered layer data. Placement on scene content, including a named attachment target or a persistent map object, persists outside the effect asset, as a `VisualEffectComponent` document in scenes and prefabs that references the asset; see [composition](composition.md#scene-and-prefab-placement).

## Minimal asset

```json
{
  "format": "exojs.vfx",
  "version": 2,
  "id": "impact-pulse",
  "parameters": {
    "intensity": { "type": "number", "default": 1, "min": 0, "max": 3 },
    "color": { "type": "color", "default": "#ffa744" }
  },
  "timeline": [
    {
      "id": "shockwave",
      "at": 0,
      "duration": 0.4,
      "renderOrder": 0,
      "layer": { "type": "ring", "radius": 4, "thickness": 3, "additive": true },
      "bindings": [
        { "parameter": "intensity", "property": "thickness", "scale": 3 },
        { "parameter": "color", "property": "tint" }
      ],
      "tracks": [
        {
          "property": "radius",
          "keys": [
            { "t": 0, "v": 4 },
            { "t": 1, "v": 120 }
          ]
        },
        {
          "property": "opacity",
          "keys": [
            { "t": 0, "v": 1 },
            { "t": 1, "v": 0 }
          ]
        }
      ]
    }
  ],
  "loop": false,
  "resources": {},
  "metadata": { "author": "example", "description": "Native analytic impact pulse" }
}
```

The actual campfire, explosion and shockwave assets are checked in at `examples/assets/vfx`. Their single canonical copies feed the demo asset catalog, native loader example and generated TypeScript fixture; the example does not maintain a second embedded effect definition.

## Root and identifiers

| Property     | Contract                                                                                     |
| ------------ | -------------------------------------------------------------------------------------------- |
| `format`     | Required exact string `exojs.vfx`.                                                           |
| `version`    | Required integer `2`; `1` migrates on load. Other versions need a loader migration.          |
| `id`         | Stable effect identifier.                                                                    |
| `parameters` | Optional declaration record, normalized to `{}`; at most 128 parameters.                     |
| `timeline`   | Required canonical array, at most 1024 entries. Empty one-shot effects complete immediately. |
| `cues`       | Optional array of at most 256 `{ id, at }` markers, ordered by time on normalization.        |
| `loop`       | Optional boolean, default false. Requires a nonempty finite timeline.                        |
| `resources`  | Optional named textures and external resources, default `{}`.                                |
| `metadata`   | Optional bounded string record for editor provenance, never evaluated.                       |

Effect, layer, parameter, resource and metadata names use `[A-Za-z][A-Za-z0-9_.-]{0,127}`. Reserved prototype names are rejected. All structural objects must be plain JSON objects. Unknown properties are rejected instead of silently ignored. All numbers must be finite. Errors are `EffectFormatError` values with a path to the invalid field.

Normalization adds supported defaults, lowercases hex colors, sorts record keys, sorts curve keys, and orders timeline entries by start time with stable author order for ties and dependency-first ordering. It does not erase stable layer IDs or merge separate layers. A normalized document round-trips deterministically; `toJSON()` returns a fresh editable copy and the reusable definition retains a deeply frozen copy.

## Versions and migration

Version 2 renamed the ring stroke from `width` to `thickness`, because scene nodes use `width` for their size. Every reader upgrades a version 1 document before validation: the ring layer property and every binding or track that targets it are renamed, nothing else changes, and `metadata.migratedFrom` records `"1"`. A saved document is always version 2, so a load, save and reload cycle of a version 1 file yields canonical version 2 data that reloads unchanged.

Other versions never load silently. A loader converts them only through an explicit hook: `new VisualEffectAssetType(layerTypes, { migrate })` calls `migrate` with the parsed document whenever its `version` is missing or neither `1` nor `2`, validates the returned data like any other document (a hook may return version 1 data, which then migrates as well), and records the original version as `metadata.migratedFrom` (for example `"0"`). A migration that returns invalid data fails the load with the usual `EffectFormatError`; without a migration, other versions fail explicitly. `VisualEffect.fromJSON` accepts versions 1 and 2.

```ts
const vfx = new VisualEffectAssetType([], {
  migrate: ({ layers, ...document }) => ({ ...document, version: 2, timeline: layers }),
});
```

## Parameters, bindings and tracks

| Parameter | Declaration                                              | Runtime value                                                                          |
| --------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Number    | `{ "type": "number", "default": 1, "min": 0, "max": 3 }` | Finite `number` within the declared range. Missing bounds default to `-1e9` and `1e9`. |
| Boolean   | `{ "type": "boolean", "default": true }`                 | `boolean`.                                                                             |
| Color     | `{ "type": "color", "default": "#ffaa44" }`              | Native `Color`; serialized default is hex sRGB. Supports 3, 4, 6 or 8 hex digits.      |

A binding has `parameter`, `property`, and optional numeric `scale`/`offset`. Colors bind to `tint`; booleans bind to `enabled`; numbers bind to the supported numeric properties. Numeric binding output is `parameter * scale + offset`, with defaults 1 and 0. Non-numeric bindings reject scale/offset. A layer accepts at most 128 bindings and may bind each property once. Runtime native property ranges still apply after the transform; an out-of-range transformed value fails that instance explicitly.

A track has `property` and `keys: [{t,v}, ...]`. Keys use normalized layer time `t` in `[0,1]`, are sorted, and reject duplicate times. Each curve has 1-128 keys. Tracks are numeric, at most 32 per layer, and may animate each property once. They use the existing native `Curve` evaluator and override a binding targeting the same property. Continuous-duration layers reject normalized-time tracks. Colors and booleans are not curve tracks in version 1.

Parameter changes are live instance data. Structural changes, including capacity, resource names, module lists, space or timeline structure, require a new definition. A saved document stores authored defaults, not a running simulation or pending completion promise. The example deliberately writes edited parameter defaults before saving.

## Cues

A cue names a moment on the timeline, such as the frame a projectile should deal damage or a camera should shake. Cue IDs are unique within the document. `at` is seconds from the start of each cycle; for a looping effect it must not exceed the cycle length, so every cue fires on every cycle. Cues carry no behavior: `VisualEffectInstance.onCue` dispatches the cue ID and the zero-based cycle when playback reaches the cue, so gameplay stays authoritative for whatever the moment means.

A cue fires once per cycle, during the update that reaches its time, and only while the instance is playing: a stopped, draining or paused instance dispatches no cues. `seek` dispatches nothing and resumes with the first cue after the seek time; `replay` starts again from the first cue.

```json
"cues": [{ "id": "impact", "at": 0.35 }]
```

## Device particle layer

`{ "type": "gpu-particles", "capacity", "texture", "tint", "additive", "program", "emissions" }`. `capacity` is an integer in `[1,1048576]`, default 4096; `texture` names a resource; `tint` and `additive` behave as on `particles`. `program` is a `GpuParticleProgram` options object (`stages`, `attributes`, `eventCapacity`, `maxDepth`, `maxCrossings`), with packed colors as uint32 numbers. `emissions` holds at most 256 `{ at, count, stage?, x?, y?, velocityX?, velocityY?, seed? }` commands at layer-local seconds; `count` is at most `capacity`. Without a seed, each emission derives one from the playback seed. At most 256 emissions start per step; later ones follow on the next step. Bindings may target `tint`, `opacity`, `enabled`, `rate` and `speed`, and tracks `opacity`, `rate` and `speed`; `rate` scales emission counts and `speed` emission velocities when each emission fires.

The document stores a bounded JSON copy. `GpuParticleEffectLayerType` must be registered to construct or load the definition; it rejects unknown stage, event, plane, curl and emission keys, and constructs the program, so its range and reference errors surface at load time rather than at playback.

### Trails, outputs and adaptation

`trail` takes `GpuTrailParticles` options (`points`, `width`, `interval`, `detach`); the population then keeps device ribbon history and draws ribbons. `outputs` holds at most 8 more uses of the same population, without duplicating its simulation:

- `{ "type": "render", "mode"?, "texture"?, "tint"?, "additive"?, "renderOrder"? }` adds a `ParticleRenderOutput`. `mode` is `quads` (default) or `trail`; `trail` needs the layer's `trail` history, and quads over a trail layer draw the particle heads. Texture, tint and blending default to the layer's own; `renderOrder` orders the draws inside the layer.
- `{ "type": "field", "field", "mode"?, "radius"?, "rates"?, "accumulate"?, "stage"? }` deposits the population into the `GpuField` named by an `external` resource with a `ParticleFieldContribution`, whose options the remaining keys are. Deposits run in `VisualEffectSystem.execute(backend)` (or `VisualEffectInstance.execute`), called once per frame from `Scene.draw` before the field's consumers render; each deposit covers the effect time simulated since the previous one, one frame behind the particle step. A field that feeds `FieldEmission` or `DensityMedium` turns the deposit into a lighting contribution.

`adaptation` takes `GpuParticleAdaptation` options (`bounds`, `cull`, `hidden`, `quality`) for the layer's private population; see [device populations](../../exojs-particles/docs/gpu-populations.md). Pooled layers draw, deposit and adapt with their pool and reject `outputs` and `adaptation`. With outputs, the layer node is a `Container` of the population and its draws; an `opacity` binding fades all of them through group opacity, a `tint` binding tints the population.

```json
{
  "type": "gpu-particles",
  "program": { "exportMotion": true, "stages": [{ "lifetime": 0.8, "velocityY": [-60, -20] }] },
  "emissions": [{ "at": 0, "count": 400 }],
  "trail": { "points": 8, "width": 2 },
  "outputs": [
    { "type": "render", "mode": "quads", "additive": true, "renderOrder": 1 },
    { "type": "field", "field": "heat", "radius": 10, "rates": [0, 2, 0, 0] }
  ],
  "adaptation": { "cull": true, "quality": 1 }
}
```

## Distortion layer

`{ "type": "distortion", "field"?, "kind", "radius", "strength", "falloff", "thickness", "frequency", "speed", "phase", "directionX", "directionY", "chromatic", "aspect", "rotation" }` contributes one `DistortionSource` to a caller-owned `DistortionField` while the layer's window is open. Every property is optional, uses the `DistortionSource` default and range, and is stored as authored; `kind` is `lens`, `swirl`, `wave`, `noise` or `directional`. The source sits at the layer's world position, so the field's domain must be world coordinates; radius and displacement are field-domain units. An impact shockwave is a `wave` with a `radius` track:

```json
{
  "id": "shockwave",
  "at": 0,
  "duration": 0.5,
  "layer": { "type": "distortion", "kind": "wave", "strength": 18, "thickness": 0.25 },
  "tracks": [
    {
      "property": "radius",
      "keys": [
        { "t": 0, "v": 8 },
        { "t": 1, "v": 220 }
      ]
    }
  ]
}
```

Bindings may target `radius`, `strength`, `thickness` and `enabled`, and tracks `radius`, `strength` and `thickness`; values outside the source ranges fail the instance. Register `new DistortionEffectLayerType({ field })`, or name an `external` resource in the layer's `field`; the caller owns, renders and destroys the field. Each playing layer borrows one of the field's `maxSources` slots and releases it when its window closes, so the layer completes without residuals. Distortion layers are analytic and seek directly.

## Fluid layer

`{ "type": "fluid", "field"?, "source"?, "impulses"? }` injects into a caller-owned `FluidField`; it needs a source, at least one impulse, or both. `source` is a persistent `FluidSource` at the layer's world position while the window is open, with optional `radius`, `density`, `temperature`, `velocityX`, `velocityY`, `radialVelocity`, `spin` and linear RGB `color`. `impulses` holds at most 256 one-shot injections with the same properties plus a required `at` in layer-local seconds and an optional local `x`/`y` offset, scheduled like device particle emissions. Omitted values use the `FluidSource` defaults and every value its range. Positions and velocities pass through the layer's world transform, so the field's domain must be world coordinates.

```json
{
  "type": "fluid",
  "source": { "radius": 6, "density": 2, "temperature": 1, "velocityY": -30 },
  "impulses": [{ "at": 0, "radius": 14, "density": 8, "radialVelocity": 90 }]
}
```

Bindings and tracks may target `rate` (scales injected density and temperature), `speed` (scales injected velocities), both in `[0,1000]`, and `radius` (the persistent source radius); bindings may also target `enabled`, which suppresses injection and drops impulses that come due while disabled. An impulse that finds the field's 32-entry queue full is retried on the next step; on the step that closes the window it gets one last attempt and is dropped if the queue is still full. Register `new FluidEffectLayerType({ field })`, or name an `external` resource in the layer's `field`; the caller owns, updates, renders and destroys the field. A persistent source uses one of the field's 32 source slots. The layer completes when its window closes; injected density stays in the field. Fluid layers are stateful and reject seek.

## Light layer

`{ "type": "light", "kind"?, "tint"?, "intensity"?, "radius"?, "height"?, "softness"?, "angle"?, "coneSoftness"? }` owns a native `PointLight` (`kind` `point`, default) or `SpotLight` (`spot`) at the layer's position. It shines while the layer's window is open and, like any light in an active scene, joins that scene's `Lighting`. Values use the light defaults; `intensity` is in `[0,10000]`, `radius` and `height` in `[0,1000000]`, `softness` and `coneSoftness` in `[0,1]`, and the spot half-angle `angle` in degrees `[0,90]`. Bindings may target `opacity` (scales the authored intensity), `radius`, `tint` and `enabled`, and tracks `opacity` and `radius`. Light layers are analytic and seek directly.

The runtime lives in a separate entry, so `/vfx` never pulls in the lighting subpath: register `new LightEffectLayerType()` from `@codexo/exojs/vfx/lighting`. A lighting contribution of a field, rather than of a light, needs no layer: a fluid layer or a device particle field output writes the borrowed field that a `FieldEmission` or `DensityMedium` reads.

```json
{
  "id": "flash",
  "at": 0,
  "duration": 0.3,
  "layer": { "type": "light", "tint": "#ffb066", "intensity": 2, "radius": 180 },
  "tracks": [
    {
      "property": "opacity",
      "keys": [
        { "t": 0, "v": 1 },
        { "t": 1, "v": 0 }
      ]
    }
  ]
}
```

## Canonical timeline entry

| Property       | Meaning                                                                                                 |
| -------------- | ------------------------------------------------------------------------------------------------------- |
| `id`           | Required unique stable layer ID, also used to derive its seeded random stream.                          |
| `at`           | Required start time in seconds, `[0,86400]`.                                                            |
| `duration`     | Required finite emission/presentation window `[0.000001,86400]`, or exact string `continuous`.          |
| `layer`        | Required `particles`, `ring`, `gpu-particles`, `distortion`, `fluid`, `light` or `custom:*` definition. |
| `renderOrder`  | Optional native `zIndex`, default 0, independent of start time.                                         |
| `bindings`     | Optional typed parameter bindings, default empty.                                                       |
| `tracks`       | Optional numeric curves, default empty.                                                                 |
| `dependencies` | Optional layer ID array, at most 128; each target must exist and start no later. Cycles fail.           |
| `position`     | Optional local `{x,y}`, default `{x:0,y:0}`.                                                            |

Particle residual lifetime can extend beyond `at + duration`. Effect completion waits for those residuals. Loops drain the whole cycle before recreating resources. Continuous effects end only through stop/cancel or runtime failure. One-shot replay and loop cycles reuse the instance seed and stable layer IDs; changing the seed requires a new instance.

## Native particle layer

`type` is `particles`. Its properties are:

| Property     | Default / accepted range                                                                                |
| ------------ | ------------------------------------------------------------------------------------------------------- |
| `capacity`   | 4096; integer `[1,1048576]`.                                                                            |
| `simulation` | `auto` or `cpu`, default `auto`; selects the existing host-authored ParticleSystem execution strategy.  |
| `space`      | `local` or `world`, default `local`. World emission uses the existing native `AttachedSpawn`.           |
| `texture`    | Optional name in root `resources`. No texture creates the ordinary ParticleSystem default presentation. |
| `rate`       | 0; particles/second `[0,1000000]`.                                                                      |
| `burst`      | 0; integer `[0,1048576]` emitted once at layer start, subject to native capacity.                       |
| `lifetime`   | 1; seconds `[0.0001,3600]`, scalar or `[min,max]`.                                                      |
| `speed`      | 0; simulation units/second `[0,1000000]`, scalar or `[min,max]`.                                        |
| `direction`  | 0 radians toward +X; finite bounded number.                                                             |
| `spread`     | `2 * PI`; radians `[0,2 * PI]`.                                                                         |
| `radius`     | 0; uniform disk spawn radius `[0,1000000]`.                                                             |
| `size`       | 2; longest texture edge in simulation units `[0,100000]`, scalar or `[min,max]`.                        |
| `tint`       | `#ffffff`; hex sRGB.                                                                                    |
| `additive`   | false; native normal/additive blending.                                                                 |
| `modules`    | Empty; at most 16, unique module types.                                                                 |

Modules map directly to existing native classes:

- `{ "type": "force", "x": 0, "y": -40 }` uses `ApplyForce`.
- `{ "type": "drag", "value": 0.4 }` uses `Drag`, accepted `[0,60]`.
- `{ "type": "alpha", "keys": [...] }` uses `AlphaFadeOverLifetime`, values `[0,1]`.
- `{ "type": "scale", "keys": [...] }` uses `ScaleOverLifetime`, values `[0,100000]` in the native module's **absolute particle scale**, not texture-independent size units.

Range distributions and uniform disk/direction sampling use the native seeded `Random`. The common drawable tint/opacity are independent of per-particle lifetime alpha. Supported bindings are `rate`, `size`, `speed`, `radius`, `opacity`, `tint`, `enabled`. Particle `size`, speed, radius and rate changes affect future births. `enabled: false` suppresses future emission, not existing particle visibility.

`auto` is not a promise of GPU-owned spawning. The native system can select a compatible simulation backend and retains its real diagnostics. This format does not serialize the device-owned population/event program or arbitrary particle modules. Those can be authored with their direct native APIs without changing this asset contract.

## Analytic ring layer

`type` is `ring`; defaults are radius 50, thickness 3, tint `#ffffff`, opacity 1 and additive false. Radius is bounded to `[0,1000000]`, authored thickness `[0,100000]`, opacity `[0,1]`. It creates an ordinary native `Graphics` ring and updates geometry only when presentation values change. Supported bindings are `radius`, `thickness`, `opacity`, `tint`, `enabled`. Numeric tracks can directly evaluate the ring at a requested local time. Rings seek by direct evaluation; particle layers seek by deterministic replay, see [composition](composition.md#attachments-world-residuals-and-seeking).

## Resources and native loading

```ts
import { VisualEffect } from '@codexo/exojs/vfx';

const campfire = await scene.loader.load({
  type: VisualEffect,
  source: 'effects/campfire.vfx.json',
});
const instance = effects.play(campfire, {
  seed: 42,
  position: { x: 200, y: 400 },
});
```

`VisualEffect.assetType` supplies the existing native AssetType token, JSON codec and loader-local factory. No parallel VFX loader or process-global registry is introduced. Root resources have the form:

```json
{
  "resources": {
    "flame": { "type": "texture", "source": "../images/particle-flame.png" }
  }
}
```

The factory resolves relative sources against the VFX source and acquires them through `context.dependencies.load({ type: 'texture', source })`. It inherits native caching, source identity, dependency claims and failure handling. `javascript:` and `data:` texture references are rejected; normal relative/absolute/URL texture sources use the native loader's policy. Instances borrow these resources and never destroy them. Keep the owning loader scope alive for active instances. Asset JSON is not a texture-embedded archive.

### External resources and ownership

A resource `{ "type": "external" }` names a live object the document cannot contain, such as the level's `FluidField`, a `DistortionField` or a `GpuField`. Layers refer to it by name (`fluid` and `distortion` `field`, device particle field outputs), and validation rejects a name that is not declared as an external resource. Each playback supplies the objects for exactly the declared names, either per instance (`effects.play(definition, { resources: { smoke: fluid } })`) or once for every effect through `new VisualEffectSystem({ resources })`, which also serves placed `VisualEffectComponent`s; per-play objects win. A layer type checks the kind of object when the layer starts and fails the instance on a mismatch.

| Resource                         | Owner                | Lifetime                                                      |
| -------------------------------- | -------------------- | ------------------------------------------------------------- |
| Texture resource                 | Native loader scope  | Borrowed by every instance; keep the scope alive.             |
| External resource                | Caller               | Borrowed; never updated, rendered or destroyed by the effect. |
| Layer nodes, populations, lights | The playing instance | Created when the layer starts, destroyed with the layer.      |
| Pool populations                 | Caller               | Shared by pooled layers; particles outlive the instance.      |
| Seek checkpoints                 | The playing instance | Bounded by `maxCheckpoints`, released on change and destroy.  |

For editing, `const document = definition.toJSON()` yields an independent normalized copy. Construct a new definition with `VisualEffect.fromJSON(document, { textures, layerTypes })`, or serialize JSON and reload through the ordinary loader. A changed document at the same source uses the existing loader's reload/invalidation policy. The native example uses a new Blob URL for the exact saved bytes, rebases texture sources to the original absolute locations, loads through an owned LoaderScope, then replays. A downloaded effect still references those texture resources; it is not automatically portable to an unrelated server.

## Generated TypeScript

The normal `exo assets types` pipeline discovers `.vfx.json` through `visualEffectImport`. The format analyzer is safe to load in Node and imports no renderer or runtime barrel. It emits a typed native `TypedAssetDescriptor` with `VisualEffect` as its real runtime token and named number/boolean/color declarations derived from the actual file.

```ts
import { Color } from '@codexo/exojs';
import { vfxCampfire } from './effects.generated';

const definition = await scene.loader.load(vfxCampfire);
const instance = effects.play(definition);
instance.parameters.intensity = 1.5;
instance.parameters.color = Color.blue;
// instance.parameters.intensitty = 1;       // Type error: unknown name.
// instance.setParameters({ intensity: 'high' }); // Type error: wrong value.
```

The checked-in regression fixture is produced by `generateAssetModule` from all three real assets. A test requires byte-identical regeneration, while compile-only positive and `@ts-expect-error` negative consumers verify the actual emitted declarations. Loading an arbitrary URL without a generated descriptor still performs strict runtime validation, but cannot infer parameter names from bytes at TypeScript compile time.

## Custom registered types

A custom entry is `{ "type": "custom:my-surface", "data": { ... } }`. Application code supplies an `EffectLayerType` with `validate`, `instantiate` and an honest `analytic` flag. Pass registrations as `layerTypes` when constructing/fromJSON, or install a configured `new VisualEffectAssetType([customType])` in an application Extension's `assets` array before loading. Definitions snapshot the registration lookup; no data file selects arbitrary imported code.

`instantiate` returns an owned native `RenderNode`, a completion flag/getter, `advance`, `set` and `destroy`. Its context provides the derived seed, borrowed texture map, and only its explicit earlier dependency runtimes. `advance` receives bounded delta, nonnegative layer-local elapsed time and whether emission/presentation is still permitted. On stop it must stop producing new work and eventually report complete after its residuals expire. It must release its owned resources exactly once on destroy and must not destroy borrowed dependencies. Partial allocations made before an `instantiate` throw remain the custom implementation's responsibility.

Custom JSON has depth limit 32, a 65536-node budget, arrays of at most 4096 elements and strings of at most 16384 characters. It rejects functions, undefined values, nonfinite numbers, nonplain objects and reserved prototype keys. This limits accidental pathological documents; it does not sandbox trusted application code registered as a custom type.

## Compatibility and remaining format work

Use `@codexo/exojs/vfx` for both particle emitters and composed effects. Direct authoring uses `thickness` for a ring or `EnergyBeam` stroke. The [version upgrade](#versions-and-migration) applies to serialized ring layers. It does not rewrite constructor calls or `beam.width` in application code.

Version 2 changes only the ring stroke name; every other version 1 document is also a valid version 2 document. The schema does not include arbitrary particle module serialization, shader uniform graphs, effect-owned field simulations or a full editor: fields stay caller-owned external resources, and unknown forms fail instead of creating no-op placeholder layers. The native example qualifies load, edit, save, reload and replay, and the device output test reloads a saved document and checks its field deposit on the GPU.
