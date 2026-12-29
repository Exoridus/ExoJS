# Visual effects

Use `@codexo/exojs/vfx` for particles, reusable timelines and fields. Start with a [single emitter](../exojs-particles/README.md) if all you need is a burst. Use a definition to replay a sequence of layers at different positions. The [particles guide](https://exoridus.github.io/ExoJS/guide/effects/particles/) explains simulation and rendering.

## Install

The following example uses [Core 0.23](../../docs/README.md#packages) and the version 2 ring definition.

```sh
npm install --save-exact @codexo/exojs
```

## Play a ring without an asset file

Run this as `src/main.ts` in the minimal starter. The ring expands for one second. A scene system advances the effect and attaches it to the scene root.

```ts
import { Application, Scene } from '@codexo/exojs';
import { VisualEffect, VisualEffectSystem } from '@codexo/exojs/vfx';

const pulse = new VisualEffect({
  id: 'pulse',
  timeline: [
    {
      id: 'wave',
      at: 0,
      duration: 1,
      layer: { type: 'ring', thickness: 4, tint: '#ffba60' },
      tracks: [
        {
          property: 'radius',
          keys: [
            { t: 0, v: 4 },
            { t: 1, v: 100 },
          ],
        },
      ],
    },
  ],
});

class PulseScene extends Scene {
  override init(): void {
    const effects = new VisualEffectSystem();

    this.systems.add(effects);
    const instance = effects.play(pulse, { position: { x: 200, y: 150 } });

    void instance.finished.then(() => instance.destroy());
  }
}

const app = new Application({ scenes: { PulseScene }, canvas: { width: 400, height: 300, mount: 'body' } });

await app.start(PulseScene);
```

Reuse the definition across plays. Each instance has its own clock, parameters and layer nodes. Keep the handle if you plan to replay it. Use `stop()` to drain residuals or `cancel()` to end immediately. Release the handle with `destroy()` when finished. To load authored effects, pass `{ type: VisualEffect, source: 'effects/pulse.vfx.json' }` to the scene loader.

## Bundle boundaries

Use named imports from `@codexo/exojs/vfx`. The [installed consumer tests](../../test/release/unified-vfx-package.test.ts) check that a particle-only build using `ParticleSystem`, `BurstSpawn` and `ApplyForce` leaves out effect composition, distortion, fluid simulation and lighting. Core stays independent of VFX. The public entry shares the particle classes and renderer bindings with the implementation. Use the same serializers and register each binding only once.

## Choose a workflow

- [Composition, typed parameters and lifecycle](docs/composition.md)
- [Native spatial composition and assets](docs/spatial-composition.md)
- [Spatial VFX ownership and backend contracts](docs/spatial-integration.md)
- [Source-grounded spatial VFX decisions](docs/spatial-research.md)
- [Native VFX asset format and generated parameter types](docs/asset-format.md)
- [Device-owned GPU populations, events, typed attributes and trails](../exojs-particles/docs/gpu-populations.md)
- [Shared fields and bidirectional particle/fluid coupling](docs/particle-field-coupling.md)
- [Analytic energy connections and implicit surfaces](docs/procedural-primitives.md)
- [Particle and procedural scene transitions](docs/native-transitions.md)
- [Native transitions compared with PixelFX](docs/pixelfx-comparison.md)
- [Native Lighting density extinction](../exojs-lighting/docs-density-medium.md)

The [versioned format](docs/asset-format.md#canonical-timeline-entry) defines the supported layers and required resources. Import `LightEffectLayerType` separately from `@codexo/exojs/vfx/lighting`. A field contribution borrows the field supplied by its owner.

## Shared distortion

Create one field for compatible optical contributions and one capture for each meaningful painter-order boundary:

```ts
import { Container } from '@codexo/exojs/rendering';
import { DistortionField, DistortionPass, DistortionSource } from '@codexo/exojs/vfx';

const background = new Container();
const field = new DistortionField({
  width: 256,
  height: 144,
  bounds: { x: 0, y: 0, width: 1280, height: 720 },
});
const lens = field.add(
  new DistortionSource({
    kind: 'lens',
    x: 640,
    y: 360,
    radius: 150,
    strength: 60,
  }),
);
field.add(
  new DistortionSource({
    kind: 'swirl',
    x: 640,
    y: 360,
    radius: 170,
    strength: 24,
  }),
);
const refraction = new DistortionPass(background, field, { resolution: 0.5 });

// In the scene update:
lens.x = 660;
// In the scene draw(context):
// refraction.execute(context);
// context.render(foreground);
```

The field evaluates all sources in one pass. Each `DistortionPass` captures its supplied background subtree once, refracts once and composites once. A source never captures scene color. Repeated cameras can reuse an unchanged field, while each camera keeps its own capture and ordering boundary. Draw foreground objects after the pass to exclude them from refraction; do not also draw the captured background into the target unless that duplicate composition is intentional.

Sources provide `lens`, `swirl`, `wave`, `noise` and `directional` kernels. Position, radius and displacement are domain units, independent of DPR and capture resolution. Falloff, wave thickness, elliptical shape, direction and noise controls are mutable. A source is borrowed; removing it or destroying the field does not destroy that object. The field bounds are explicit and do not automatically follow a camera or a scene node.

Signed RG displacement adds inside a boundary and is limited by `maxDisplacement`. Opposing contributions can cancel. The result is a simultaneous artistic warp; sequentially refracting the already distorted result is a different operation and needs another explicit boundary. Chromatic separation is optional and bounded. These kernels are physically inspired optical effects, not general relativistic ray tracing or an index-of-refraction surface solver.

`DistortionField.setMap` accepts a live centered numeric field as signed RG vectors or as the spatial gradient of one channel. This supports temperature haze, flow maps and custom GPU field producers. The map can use a different resolution and domain. `RefractionFilter` is the lower-level camera-capture consumer; it requires the camera that produced the complete input, so it is not an arbitrary scene-node filter with an inferred coordinate system.

See [distortion and composition](docs/distortion.md) for viewport, clipping, transparent color and nesting rules.

## Smoke, fire and interactive fog

```ts
import { Scene, type Seconds } from '@codexo/exojs';
import { type RenderingContext } from '@codexo/exojs/rendering';
import { FluidField, FluidRenderer, FluidSource } from '@codexo/exojs/vfx';

export class SmokeScene extends Scene {
  private readonly fluid = this.track(
    new FluidField({
      width: 160,
      height: 90,
      bounds: { x: 0, y: 0, width: 1280, height: 720 },
      pressureIterations: 32,
      buoyancy: 80,
    }),
  );
  private readonly smoke = this.track(
    new FluidRenderer(this.fluid, {
      mode: 'smoke',
      opacity: 1.5,
      color: [0.35, 0.4, 0.45],
    }),
  );

  public override init(): void {
    this.fluid.addSource(
      new FluidSource({
        x: 640,
        y: 620,
        radius: 40,
        density: 3,
        temperature: 4,
        velocityY: -60,
        spin: 25,
      }),
    );
  }

  public override update(delta: Seconds): void {
    this.fluid.update(delta);
  }

  public override draw(context: RenderingContext): void {
    context.render(this.root);
    this.smoke.execute(context);
  }
}
```

`FluidField` advances velocity, density, temperature and dye on the GPU. Sources inject continuous rates; `impulse` queues a one-time amount, applied once even when several fixed steps execute. Circle and box `FluidObstacle` objects carry explicit positions and wall velocities. A moving character can use one coarse obstacle and a localized impulse instead of a full-resolution obstacle for every sprite.

Simulation and presentation have independent lifetimes and resolutions. `FluidRenderer.execute` advances queued simulation time and presents it. For several cameras or for temperature-driven distortion, call `fluid.execute(backend)` once before dependent passes and use `renderer.render(context)` for presentation. Repeated execution without queued time does not advance the simulation. `paused`, `reset`, `resize` and `setBounds` have explicit history semantics.

Fire rendering maps temperature to emissive linear RGB and density to opacity; smoke and fog approximate directional lighting through nearby density. Detail noise refines presentation without changing simulation. Enable the application's HDR working format and use native `BloomFilter` on the renderer's `filters` for values above display white. Tone mapping belongs to the application's output transform. This is a layered 2D gas effect, not a 3D volumetric renderer.

For heat distortion, share the live scalar field:

```ts
field.setMap(fluid.scalars, { mode: 'gradient', channel: 1, strength: 100 });
// draw order: fluid.execute(backend), refraction.execute(context), fire.render(context).
```

The [solver contract](docs/solver.md) describes the MAC grid, compatible pressure operators, obstacles, numerical bounds, precision and independent reference solution. Finite Jacobi iteration reduces divergence approximately; it does not guarantee an incompressible result. Semi-Lagrangian transport is dissipative and does not conserve mass exactly.

## Reusable resources and history

| Class                                          | Responsibility                                                                             |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `GpuField`                                     | Owned numeric texture pair, domain/layout/units, live publication and recovery epochs.     |
| `DistortionField` / `DistortionSource`         | One shared signed displacement field from analytic sources and a borrowed map.             |
| `DistortionPass` / `RefractionFilter`          | Explicit camera capture, world-aware refraction and ordinary scene composition.            |
| `FluidField` / `FluidSource` / `FluidObstacle` | Bounded gas simulation, interaction and GPU-resident outputs.                              |
| `FluidRenderer`                                | Linear premultiplied smoke, fog, fire and diagnostic presentation.                         |
| `FeedbackField`                                | Exponential numeric history with continuous source integration and optional GPU advection. |
| `OpticalGlow`                                  | Procedural accretion, portal and shield surfaces with bounded impact reactions.            |

`FeedbackField` can borrow `fluid.velocity` directly and reconstruct its staggered components. This is an implemented dynamic-field consumer without CPU readback. Its source is a continuous rate and its output is numeric history, suitable for heat accumulation, advected marks or energy fields; a display shader gives those values their visual meaning. See [feedback](docs/feedback.md).

The [field integration contract](docs/fields.md) defines live sampling and coordinate conventions. Device-owned particles can now borrow velocity and scalar fields directly; `ParticleFieldContribution` deposits density or heat into a centered field through the same GPU population. [Bidirectional coupling](docs/particle-field-coupling.md) describes the explicit order, numeric limits and one-step feedback rule, and `FluidParticleCoupling` adds a momentum- and amount-conserving exchange. `ComputePressure` is an opt-in WebGPU pressure solver that fuses Jacobi sweeps in workgroup memory. The optional Lighting `DensityMedium` can borrow the same density publication for Lightmap point/spot extinction.

## Capabilities, limits and ownership

Numeric fields require renderable and blendable RGBA16F. They use manual interpolation and do not require float32 filtering. Unsupported hardware fails explicitly; unsigned 8-bit encoding is not substituted for signed velocity or pressure. Scene-color refraction requires the inherited color target to be renderable, filterable and blendable. Both backends use the same fragment-pass algorithms; there is no separate compute implementation.

Fluid dimensions are bounded to 16-512 cells per axis, pressure iterations to 4-128, sources to 32, queued impulses to 32 and analytic obstacles to 16. The default fixed step is 1/60 second with at most four catch-up steps. Excess time is counted in `stats.droppedTime`. Six field pairs occupy 96 bytes per cell, excluding descriptor tables and backend metadata. Resolution and presentation fill cost are separate choices.

Track owned resources with `Scene.track`, or destroy them explicitly. A presentation pass borrows its field, camera, background and filters. Destroying a renderer does not destroy the simulation. Reset, resize, domain replacement and backend loss invalidate numeric history; camera movement across a fixed world domain does not. Ordinary submission pauses during backend loss and rebuilds cleared history after recovery. No render texture is allocated per ordinary simulation step.

## Native Playground examples

- `vfx/native-effect-assets`: load, edit, save and replay campfire, explosion and shockwave assets; independent map instances and attachments.
- `vfx/gpu-native-fireworks`: device-owned multistage allocation/events, GPU trails and a second quad output from one population.
- `vfx/particle-fluid-coupling`: fluid velocity sampling and direct particle density/temperature deposition.
- `vfx/analytic-energy-surfaces`: moving attachments, branching multilayer beams and GPU metaball surfaces.
- `vfx/native-transitions`: native capture particles for dissolve/reconstruction, Burn Away, Pixel Dissolve, Star Iris and Portal.
- `vfx/density-lighting`: evolving fog density with native lights, moving obstacles and colored extinction.

- `vfx/black-hole`: lensing of a visible star chart, accretion surface and HDR glow.
- `vfx/inferno`: buoyant fire, transported smoke, temperature haze and ordinary ember geometry.
- `vfx/living-fog`: a moving character, coarse obstacles, wind and density controls.
- `vfx/arcane-portal`: a spell impact opens a portal in a tiled dungeon.
- `vfx/shockwave-impact-lab`: overlapping signed waves and foreground exclusion.
- `vfx/energy-shield`: several localized impacts and refractive reaction waves.
- `vfx/fluid-playground`: pour and stir colored ink in a fluid field.

The public encounters use native rendering and input. Portal Siege uses the CC0 Kenney Tiny Dungeon atlas. The performance runner uses the shared diagnostic scene. See [Native VFX qualification](docs/qualification.md) for reproduction commands and supported measurements.

## License

MIT, Codexo.
