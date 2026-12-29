# Direct-light extinction from a live density field

`DensityMedium` lets `LightmapLighting` and a host-built `ForwardLighting` consume a live centered numeric field without importing the VFX runtime. `FluidField.scalars` is directly compatible. Its R channel already holds the fluid density used for smoke/fog presentation.

```ts
import { DensityMedium, LightmapLighting } from '@codexo/exojs/lighting/2d';
import { FluidField, FluidRenderer } from '@codexo/exojs/vfx';

const fluid = new FluidField({
  width: 160,
  height: 96,
  bounds: { x: 0, y: 0, width: 1000, height: 600 },
});
const medium = new DensityMedium(fluid.scalars, {
  extinction: [0.012, 0.016, 0.02],
  samples: 24,
});
scene.systems.add(new LightmapLighting({ densityMedium: medium }));
const fog = new FluidRenderer(fluid, { mode: 'fog' });

// Queue fluid.update(delta) from the scene's update or its system registry.
// During the scene draw, before Lighting's frame accumulation:
fluid.execute(context.backend);
fog.render(context);
```

The field, renderer and lights retain their normal owners. A medium borrows the field and has no GPU allocation, reset or destroy operation of its own. Destroy the lighting system before destroying a field it still consumes.

## Supported transport

Point and spot lights integrate optical depth from the light's world position to the receiving fragment. Line lights start each ray at the nearest point of their segment, the same point their falloff is measured from. Sun lights have no position, so each ray runs from the receiving fragment toward the light's planar direction until it leaves the domain; the light's height does not lengthen this planar path. The ray is clipped to the field's world-space rectangle; density outside that rectangle is zero. Centered samples are bilinearly reconstructed with integer texel loads, so this path does not require full-float filtering support. Backend render-target orientation comes from the producer.

For density `rho`, distance `s` in world units, extinction coefficient `sigma` and a density multiplier `k`, each linear RGB channel uses:

```text
T = exp(-sigma * k * integral(rho(s) ds))
```

This is the standard exponential transmittance formulation described in [PBRT, Transmittance](https://www.pbr-book.org/4ed/Volume_Scattering/Transmittance). The implementation approximates the integral with a bounded midpoint rule. It clamps density to the nonnegative finite RGBA16F range and optical depth to 80 before exponentiation. Negative density contributes no extinction.

The result multiplies the light's existing shadow, cookie, normal and thin-sheet transmission terms. Density is not converted into per-cell Light or Occluder objects. A field can emit light into the same lightmap through [`FieldEmission`](#field-emission), which gathers it directly on the GPU.

| Lighting path               | Density-medium behavior                                       |
| --------------------------- | ------------------------------------------------------------- |
| Lightmap, point/spot lights | Direct GPU sampling and bounded RGB optical-depth integration |
| Lightmap, line lights       | The same integration from the nearest point on the segment    |
| Lightmap, Sun lights        | The same integration toward the light, clipped to the domain  |
| ForwardLighting             | The same integration per lit sprite fragment and light        |
| RadianceLighting            | Transmittance along every cascade walk, see below             |

The medium does not claim volumetric multiple scattering or a 3D participating-medium solver. Fog drawn into the native lightmapped frame receives the ordinary lighting of that frame. Its presentation shader's local shading remains an explicit artistic approximation.

## In-scattering

`scattering` (default `0`) opts into single scattering: lit density glows with the light passing through it. For each receiving fragment at world position `p`, every light adds its already attenuated incident light `E` again, scaled by the medium column at `p` instead of by the surface normal:

```text
S = scattering * (1 - exp(-sigma * k * rho(p) * scatteringDepth))
out = E * (surface + S)
```

`scattering` is the linear RGB single-scattering albedo in `[0, 1]`, and `scatteringDepth` (default `32`, world units) is the thickness of the medium column the viewer looks through. The column term is the closed form for a homogeneous column that scatters isotropically and attenuates its own scattered light, so `S` saturates at `scattering` and never adds more than `E * scattering`. `E` already carries the light's falloff, cone, cookie, shadow, thin-sheet transmission and the medium's own transmittance from the emitter to `p`. Point, spot, line and sun lights scatter in LightmapLighting, and point, spot and line lights in ForwardLighting.

This is an artistic single-scattering approximation for a top-down 2D view, not physically complete in-scattering: there is no phase function, no multiple scattering, no scattering between receivers and no shadowing of the viewer column by the medium elsewhere. Scattered light goes into the light target or the lit sprite term, so it is visible where the frame has color to light, as all lightmap light is. Density outside the domain scatters nothing. `scattering` and `scatteringDepth` are live validated settings. A positive `scattering` costs one bilinear density reconstruction (four texel reads) per receiving fragment and light, on top of the extinction samples; at `0` the scattering term reads nothing.

## Radiance media

`RadianceLighting` takes the medium as `densityMedium`, fixed for the system's lifetime, and applies one model to the whole chain:

- **Transmittance.** Every walk over geometry (a cascade interval to its coarser probes, and the receiver's walk to its probes) accumulates optical depth over its visible part, ending at the first occluder, and the radiance the far end carries is multiplied by `exp(-depth)`. The factors of the successive intervals multiply, so far light is attenuated by every near interval it crosses: a point light behind a uniform slab of thickness `d` arrives scaled by `exp(-sigma * d)`.
- **Sources met on a walk** are attenuated by `exp(-rate * t)` with `t` the distance along the walk to the emitter's centre and `rate` the walk's mean extinction inside the domain; exact for a homogeneous medium, an approximation for a varying one.
- **Field emission** collected along a walk is multiplied by the walk's mean transmittance `(1 - T) / depth`, which is exact for uniform emission through a homogeneous medium: radiance `E / sigma * (1 - exp(-sigma * d))` along a ray of length `d`.
- **Bounce** that a walk ends on is attenuated by the walk's transmittance as well. The glow below also enters the next frame's history, which is clamped at one like all bounce input.
- **In-scattering** is the single-scattering order with a constant (isotropic) phase function, the same model as the lightmap: each gathered receiver multiplies its light by `1 + S` with `S = scattering * (1 - exp(-sigma * k * rho(p) * scatteringDepth))`. Ambient is not scattered. Scattered light does not travel on to other receivers, and there is no multiple scattering.
- **Sampling** takes at most `samples` midpoints per walk and no more than the field has texels along it, four texel reads each; a blocked walk integrates twice. Without `densityMedium` none of this is composed into the cascade shaders.

Radiance differs from the lightmap in two ways: with registered normal surfaces the scattered term scales with the shaded light instead of being independent of the normal, and an emitter's light is attenuated and scattered rather than gathered unfiltered. Browser regressions compare GLSL and WGSL output with the closed forms above: slab transmission, in-scattering gain, emission with absorption against a CPU chord integral, and an occluder inside the medium.

## ForwardLighting

Pass the medium to a host-built `ForwardLighting` and every `LitMaterial` composes it in:

```ts
const lighting = scene.systems.add(
  new ForwardLighting(app, { maxLights: 16, densityMedium: new DensityMedium(fluid.scalars, { scattering: 0.6 }) }),
);
crate.material = new LitMaterial({ lighting });
```

Each lit sprite fragment integrates each light that reaches it (positive falloff and cone) along the planar ray from the light's nearest emitting point, the same transmittance and scattering contract as above, so each lit fragment takes at most `(samples + 1) * 4` density reads per light. Every lit material of the system shares one composed shader. The field is validated and prepared once per frame as lit sprites are queued, and rebound whenever its producer publishes another surface, so the producer must publish before those sprites draw; a medium needs the host overload. Without `densityMedium`, `ForwardLighting` and `LitMaterial` link none of this code and keep the original shader.

## Updates, ownership and ordering

The source is a structural `DensityFieldSource`: a live texture getter, domain, centered layout, scalar units, orientation, destroyed flag and native preparation operation. Lighting has no runtime dependency on `GpuField`, particles or fluids. Other compatible numeric producers can supply the same contract.

This Lighting consumer uploads absolute world coordinates. Its domain endpoints must remain finite and distinct after float32 conversion and addition; each extent must be at least `2 ** -126`, the smallest normal float32 value, because the shader divides by it. Invalid domains fail before field preparation. A field at `x = 1e9` with width `32` remains valid for consumers that rebase on the CPU, but cannot be consumed by this absolute-coordinate Lighting path. Use a common local world origin for the lights and density, or a representable domain extent. These restrictions belong to `DensityMedium`; they do not narrow the shared field contract.

Lighting resolves `field.texture` during its accumulation draw, after the world producer has submitted and published its work. Resolving it only during `Lighting.update()` would retain a stale ping-pong surface if a fluid executes later in the scene draw. No complete density-field upload, conversion or CPU readback is performed.

`field.prepare(backend)` performs pending initialization or recovery through the producer's contract. A destroyed borrowed source fails explicitly before sampling. The producer owns domain changes, resource resize, reset and device recovery. A consumer must not write the sampled texture during the same pass. For feedback, finish a producer phase, publish its other surface, then run Lighting; use a distinct later field generation for any subsequent producer dependency.

`medium.extinction`, `medium.densityScale` and `medium.samples` are live validated settings. Extinction is per unit density per world unit; changing scene-unit scale without adapting this coefficient changes the physical interpretation. `channel` selects a fixed numeric channel, default R. Parameters require finite nonnegative values; the sample count is an integer from 4 through 64.

## Quality and cost

Each affected light fragment takes at most `samples * 4` density texture reads, plus four with in-scattering,, after rejecting rays that do not cross the domain or receive no incident light. The four reads implement bilinear reconstruction. A lower lightmap resolution reduces affected fragments; fewer samples reduce per-fragment integration cost. A density feature thinner than the spacing between midpoint samples can be missed. Sampling is a bounded visual approximation and must be qualified at the intended domain resolution, light reach and quality budget.

RGBA16F, the default FluidField representation, is the portable native WebGPU binding. Although the shader reconstructs samples with integer texel reads, the current Mesh material contract declares color textures as filterable bindings. An RGBA32F field therefore requires the granted `float32-filterable` WebGPU feature; an incompatible field is rejected explicitly. WebGL2 uses integer texel fetches and does not require the float-linear extension for this reconstruction. No hidden field conversion is allocated.

Without a medium, the original light shader is retained: no density branch, texture binding or field preparation is added. Only constructing `DensityMedium` brings in its shader extension. The medium itself allocates no simulation or presentation textures.

`examples/vfx/density-lighting.ts` demonstrates moving lights, a moving fluid obstacle with an ordinary native occluder, wind, evolving density, fog presentation, an extinction comparison slider and actual backend/resource diagnostics. The same live scalar field drives both consumers.

Browser regressions compare real GLSL and WGSL output with independently calculated homogeneous-slab transmission and in-scattering, for Lightmap point and sun lights and for ForwardLighting sprites, check a Y-varying density field to distinguish texture orientations, then test publication changes and reset. Contract tests cover live bindings, caller ownership, validation and the absent-medium path. Software-adapter results verify these cases; they do not establish physical GPU performance.

## Field emission

`FieldEmission` borrows the same kind of centered scalar field and adds its values to `LightmapLighting` as light, so a fire, plasma or glowing deposit lights its surroundings without per-cell `Light` objects. The default channel is G, the temperature of `FluidField.scalars`; a `ParticleFieldContribution` target works the same way with the channel it deposits into. With `channel: 'rgb'` the field's R, G and B channels are linear RGB emission and `color` tints them, so particles depositing different rates per channel emit their own colors through one field, at the same sampling cost as a scalar channel.

```ts
import { DensityMedium, FieldEmission, LightmapLighting } from '@codexo/exojs/lighting/2d';

const fire = new FieldEmission(fluid.scalars, {
  color: [1, 0.45, 0.12], // linear RGB per unit of emitting value
  intensity: 0.8,
  threshold: 0.2, // temperature below this emits nothing
  radius: 96, // world units the light reaches beyond its source
});
scene.systems.add(new LightmapLighting({ densityMedium: new DensityMedium(fluid.scalars), fieldEmission: fire }));
```

The emission is one additive draw into the light target, covering the field's domain grown by `radius`. Each covered lightmap fragment takes `samples` taps (default 16, at most 64) on a golden-angle disc of that radius. Each tap reconstructs `max(value - threshold, 0)`, per channel in RGB mode, bilinearly with integer texel loads; the field is zero outside its domain, so bilinear reconstruction lets an edge texel reach half a texel beyond the domain, and emitted light correspondingly up to half a texel beyond `radius`. Tap weights fall smoothly from 1 at the centre to 0 at the rim, and the fragment receives the weighted mean times `color * intensity`:

```text
L = color * intensity * sum(w_i * e(p + o_i)) / sum(w_i),   w_i = (1 - |o_i|^2 / radius^2)^2
```

A uniform value covering the whole disc therefore adds exactly `color * intensity * (value - threshold)`, and a fragment farther than `radius` from every emitting texel receives nothing. The cost per covered fragment is at most `samples * 4` texel reads, independent of field resolution and light count. Fill is the domain plus the radius on each side at the lightmap resolution, clipped to the view.

In LightmapLighting this is a bounded artistic gather, not radiance transport. Emitted light is not shadowed by occluders, not attenuated by a `DensityMedium`, and ignores surface normals. A narrow emitting feature with few taps produces visible steps as a receiver moves away from it; raise `samples` or lower `radius`. The light target clamps to `1.0` where it falls back to `rgba8`. ForwardLighting does not accept this option.

### Radiance emission

`RadianceLighting` accepts the same `fieldEmission` as an emitter in its radiance cascades, so field light propagates, fills the space it stands in and is blocked by occluders like any other source:

```ts
scene.systems.add(new RadianceLighting({ fieldEmission: new FieldEmission(fluid.scalars, { color: [1, 0.45, 0.12], radius: 96 }) }));
```

Every cascade walk that crosses the field's domain adds the emission it passes before whatever stopped it, as radiance along that ray:

```text
L = color * intensity * integral(max(e(s) - threshold, 0) ds) / radius
```

The integral is a midpoint rule over the walk's unblocked part inside the domain, with no more samples than the field has texels along it and at most `samples`, so each walk takes at most `samples * 4` texel reads. A cascade texel below the top level walks to each of its four coarser probes, so it pays up to `samples * 16` reads per level, and the top level up to `samples * 4`. A receiver inside a uniform emitting disc of radius `radius` therefore receives `color * intensity * (value - threshold)`, matching the lightmap gather, but here `radius` normalizes brightness rather than bounding reach: light continues past it and thins as cascade light does. Bounce re-emits it like any other light. The emitting field itself is not an occluder. With a `densityMedium` on the same system, emitted light is attenuated like any other (see [Radiance media](#radiance-media)). The short walk from each receiver to its four nearest probes gathers no field emission. Emission between a receiver and its probes therefore arrives only through the probes' own rays, so an emitter smaller than the probe spacing lights receivers at probe resolution; a wall on that short walk still blocks what the probe carries, emission included. Browser regressions compare GLSL and WGSL output against an independent CPU integration of the chord each direction cuts through a uniform domain, and check that an occluder wall blocks the emission completely while the unblocked side is unchanged.

Field contract, publication timing, ownership, the absolute-coordinate domain limits and the WebGPU float32-filterable boundary are the same as for `DensityMedium`; RadianceLighting resolves the field when it builds its cascades. `color`, `intensity`, `threshold`, `radius` and `samples` are live validated settings. Without `fieldEmission`, `LightmapLighting` links none of this code and draws nothing extra. Browser regressions compare GLSL and WGSL output with an independent CPU evaluation of the kernel inside, beside and beyond a uniform patch, and with a Y ramp that separates the two storage orientations.

## Reproducible source-module measurement

The dedicated diagnostic runner preserves a no-medium baseline and bounded 4/16/64-sample workloads. It records the active adapter, exact Git/source hashes, workload and runner hashes, launch settings and every measured frame. Raw files remain under the requested new output directory; an existing directory is never overwritten.

```sh
node --import tsx scripts/qualification/density-transmission.ts \
  --software --allow-dirty --software-vulkan \
  --executable-path /path/to/chromium \
  --samples 0,4,16,64 --size 128 --lights 2 --frames 24 --warmup 8 \
  --output .workspace/density-transmission/software-diagnostic
```

For isolated physical RTX 5070 Ti qualification, use a clean committed source tree, omit `--software`, `--software-vulkan` and `--allow-dirty`, and choose `--size 1024 --lights 16 --frames 120 --warmup 60 --repeats 3 --expect-adapter "RTX 5070 Ti"`. Run it separately from other hardware benchmarks, including the v0.21 release qualification. The adapter verification must pass; a software or unknown adapter cannot qualify physical GPU performance.

The results separate synchronous CPU submission, asynchronous completion waits and RAF cadence. Available native GPU timestamp observations are recorded separately and explicitly are not aligned to the same CPU sample; unsupported observations remain null. The completion wait is never labeled GPU duration. Sampling order rotates across repeats, and every arm creates independent lighting resources while using the same fixed density-domain workload. A source change during the run marks the report failed. This runner measures source modules, so release/installed-package production fingerprint and startup qualification remain additional gates.
