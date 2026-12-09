# Direct-light extinction from a live density field

`DensityMedium` lets `LightmapLighting` consume a live centered numeric field without importing the VFX runtime. `FluidField.scalars` is directly compatible. Its R channel already holds the fluid density used for smoke/fog presentation.

```ts
import { DensityMedium, LightmapLighting } from '@codexo/exojs/lighting';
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
| ForwardLighting             | No density-medium option                                      |
| RadianceLighting            | No density-medium option                                      |

This slice supplies extinction of direct light. It does not claim volumetric multiple scattering, physically complete in-scattering, radiance-cascade medium transport or a 3D participating-medium solver. Fog drawn into the native lightmapped frame receives the ordinary lighting of that frame. Its presentation shader's local shading remains an explicit artistic approximation.

## Updates, ownership and ordering

The source is a structural `DensityFieldSource`: a live texture getter, domain, centered layout, scalar units, orientation, destroyed flag and native preparation operation. Lighting has no runtime dependency on `GpuField`, particles or fluids. Other compatible numeric producers can supply the same contract.

This Lighting consumer uploads absolute world coordinates. Its domain endpoints must remain finite and distinct after float32 conversion and addition; each extent must be at least `2 ** -126`, the smallest normal float32 value, because the shader divides by it. Invalid domains fail before field preparation. A field at `x = 1e9` with width `32` remains valid for consumers that rebase on the CPU, but cannot be consumed by this absolute-coordinate Lighting path. Use a common local world origin for the lights and density, or a representable domain extent. These restrictions belong to `DensityMedium`; they do not narrow the shared field contract.

Lighting resolves `field.texture` during its accumulation draw, after the world producer has submitted and published its work. Resolving it only during `Lighting.update()` would retain a stale ping-pong surface if a fluid executes later in the scene draw. No complete density-field upload, conversion or CPU readback is performed.

`field.prepare(backend)` performs pending initialization or recovery through the producer's contract. A destroyed borrowed source fails explicitly before sampling. The producer owns domain changes, resource resize, reset and device recovery. A consumer must not write the sampled texture during the same pass. For feedback, finish a producer phase, publish its other surface, then run Lighting; use a distinct later field generation for any subsequent producer dependency.

`medium.extinction`, `medium.densityScale` and `medium.samples` are live validated settings. Extinction is per unit density per world unit; changing scene-unit scale without adapting this coefficient changes the physical interpretation. `channel` selects a fixed numeric channel, default R. Parameters require finite nonnegative values; the sample count is an integer from 4 through 64.

## Quality and cost

Each affected light fragment takes at most `samples * 4` density texture reads, after rejecting rays that do not cross the domain or receive no incident light. The four reads implement bilinear reconstruction. A lower lightmap resolution reduces affected fragments; fewer samples reduce per-fragment integration cost. A density feature thinner than the spacing between midpoint samples can be missed. Sampling is a bounded visual approximation and must be qualified at the intended domain resolution, light reach and quality budget.

RGBA16F, the default FluidField representation, is the portable native WebGPU binding. Although the shader reconstructs samples with integer texel reads, the current Mesh material contract declares color textures as filterable bindings. An RGBA32F field therefore requires the granted `float32-filterable` WebGPU feature; an incompatible field is rejected explicitly. WebGL2 uses integer texel fetches and does not require the float-linear extension for this reconstruction. No hidden field conversion is allocated.

Without a medium, the original light shader is retained: no density branch, texture binding or field preparation is added. Only constructing `DensityMedium` brings in its shader extension. The medium itself allocates no simulation or presentation textures.

`examples/vfx/density-lighting.ts` demonstrates moving lights, a moving fluid obstacle with an ordinary native occluder, wind, evolving density, fog presentation, an extinction comparison slider and actual backend/resource diagnostics. The same live scalar field drives both consumers.

Browser regressions compare real GLSL and WGSL output with independently calculated homogeneous-slab transmission, check a Y-varying density field to distinguish texture orientations, then test publication changes and reset. Contract tests cover live bindings, caller ownership, validation and the absent-medium path. Software-adapter results verify these cases; they do not establish physical GPU performance.

## Field emission

`FieldEmission` borrows the same kind of centered scalar field and adds its values to `LightmapLighting` as light, so a fire, plasma or glowing deposit lights its surroundings without per-cell `Light` objects. The default channel is G, the temperature of `FluidField.scalars`; a `ParticleFieldContribution` target works the same way with the channel it deposits into.

```ts
import { DensityMedium, FieldEmission, LightmapLighting } from '@codexo/exojs/lighting';

const fire = new FieldEmission(fluid.scalars, {
  color: [1, 0.45, 0.12], // linear RGB per unit of emitting value
  intensity: 0.8,
  threshold: 0.2, // temperature below this emits nothing
  radius: 96, // world units the light reaches beyond its source
});
scene.systems.add(new LightmapLighting({ densityMedium: new DensityMedium(fluid.scalars), fieldEmission: fire }));
```

The emission is one additive draw into the light target, covering the field's domain grown by `radius`. Each covered lightmap fragment takes `samples` taps (default 16, at most 64) on a golden-angle disc of that radius. Each tap reconstructs `max(value - threshold, 0)` bilinearly with integer texel loads; the field is zero outside its domain, so bilinear reconstruction lets an edge texel reach half a texel beyond the domain, and emitted light correspondingly up to half a texel beyond `radius`. Tap weights fall smoothly from 1 at the centre to 0 at the rim, and the fragment receives the weighted mean times `color * intensity`:

```text
L = color * intensity * sum(w_i * e(p + o_i)) / sum(w_i),   w_i = (1 - |o_i|^2 / radius^2)^2
```

A uniform value covering the whole disc therefore adds exactly `color * intensity * (value - threshold)`, and a fragment farther than `radius` from every emitting texel receives nothing. The cost per covered fragment is at most `samples * 4` texel reads, independent of field resolution and light count. Fill is the domain plus the radius on each side at the lightmap resolution, clipped to the view.

This is a bounded artistic gather, not radiance transport. Emitted light is not shadowed by occluders, not attenuated by a `DensityMedium`, and ignores surface normals. A narrow emitting feature with few taps produces visible steps as a receiver moves away from it; raise `samples` or lower `radius`. The light target clamps to `1.0` where it falls back to `rgba8`. ForwardLighting and RadianceLighting do not accept this option.

Field contract, publication timing, ownership, the absolute-coordinate domain limits and the WebGPU float32-filterable boundary are the same as for `DensityMedium`. `color`, `intensity`, `threshold`, `radius` and `samples` are live validated settings. Without `fieldEmission`, `LightmapLighting` links none of this code and draws nothing extra. Browser regressions compare GLSL and WGSL output with an independent CPU evaluation of the kernel inside, beside and beyond a uniform patch, and with a Y ramp that separates the two storage orientations.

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
