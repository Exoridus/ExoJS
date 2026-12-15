# Unified VFX imports in v0.22

The supported public entry for native particles and visual effects is `@codexo/exojs/vfx`:

```ts
import { ParticleSystem, BurstSpawn, MorphToShape, FluidField, DistortionField } from '@codexo/exojs/vfx';
```

Replace the import specifier `@codexo/exojs/particles` with `@codexo/exojs/vfx`. Existing particle classes, module contracts, renderer bindings and serializer bindings retain their identity. A program may use both paths while migrating. Do not register an additional renderer or create a second particle extension for the new path.

The particle subpath remains available as a deprecated compatibility entry throughout v0.22. Its removal is scheduled for v0.23; it is not removed in v0.22. The older separately published forwarding package continues to resolve to the same implementation during this compatibility period.

Named imports are tree-shakeable. A particle-only production bundle does not retain fluid simulation, distortion, effect composition or Lighting integrations. Core imports remain independent of all optional VFX modules. Source package boundaries are implementation details: preserving the particle source tree keeps one canonical implementation and avoids circular runtime dependencies.

Low-level `ParticleSystem`, fields, render passes and native scene nodes remain usable directly. Reusable `VisualEffect` definitions and `VisualEffectSystem` scheduling are optional. A shared definition never implies a shared simulation, playback clock or owned scene object between instances.

## Renamed stroke properties

`EnergyBeam` and the effect asset `ring` layer name their stroke `thickness`, because scene nodes use `width` for their size. Rename `new EnergyBeam({ width })` and `beam.width` to `thickness`. Effect documents need no edit: a version 1 `.vfx.json` with a ring `width`, or bindings and tracks that target it, migrates to version 2 `thickness` on load; see [asset format](asset-format.md#versions-and-migration). Code that builds definitions directly writes `{ type: 'ring', thickness }`.
