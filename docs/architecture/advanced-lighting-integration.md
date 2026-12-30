# Native spatial illumination integration

For application code, start with [native spatial rendering](https://exoridus.github.io/ExoJS/guide/rendering/native-spatial/). This document defines lighting integration. The [design research](advanced-lighting-research.md) and [qualification record](../qualification/advanced-lighting.md) describe the choices and evidence separately.

## Scope and ownership

`ScreenSpaceLighting` is an optional capability imported from `@codexo/exojs/lighting/3d`. A `SpatialView` borrows it through `illumination`. The capability owns its capture, gather and composition resources; it does not own the view, camera, world, geometry, material, shadow map, graphics device or VFX simulation. Callers must destroy their illumination owner. Scene tracking can own the view and illumination independently.

One illumination instance retains one capture/gather pair. Use a separate owner for views with different output dimensions so rendering them does not repeatedly resize the same resources. Sequential same-size views can reuse an owner because this implementation has no temporal history.

Ordinary spatial views have no illumination capture, gather texture or illumination shader. Pure 2D applications do not import spatial code. Existing `RadianceLighting`, `ForwardLighting` and `LightmapLighting` retain their dimensional contracts. There are no optional Z coordinates in existing lights or occluders.

```ts
import { TextureFormat } from '@codexo/exojs/rendering';
import { SpatialView } from '@codexo/exojs/spatial';
import { ScreenSpaceLighting } from '@codexo/exojs/lighting/3d';

const illumination = scene.track(
  new ScreenSpaceLighting({
    quality: 'high',
    resolutionScale: 0.5,
    radius: 4,
    thickness: 0.18,
    ambientOcclusion: 0.5,
  }),
);
const view = scene.track(
  new SpatialView(world, camera, {
    width: 1920,
    height: 1080,
    format: TextureFormat.Rgba16F,
    environment,
    illumination,
  }),
);
```

This selects a candidate quality configuration, not a certified 2 ms preset. The hardware and motion acceptance procedure is separate. The default technique is projected screen-space hemisphere traversal. `visibility-bitmask` remains an explicitly experimental comparison. It walks each azimuth-uniform slice one capture texel per step up to the quality's step budget, reconstructs samples on the exact slice line from the texel's depth, and joins consecutive samples of one surface into a continuous angular interval. In the independent numerical scenes its high profile stays within about 20% of the one-bounce reference at 1280 x 720 and contributes nothing through a captured closed blocker, but it does not meet the 5% acceptance gate.

## Native pass sequence

The existing spatial renderer prepares its own visibility, instances and shadows. It renders opaque/cutout geometry normally, captures the same selected opaque runs into lighting-owned MRT attachments, runs low-resolution gathering and full-resolution reconstruction/composition, then resumes native sorted and weighted transparent rendering. Composition preserves the native destination depth.

The extra surface pass repeats material evaluation and counts toward GI cost. The built-in effect uses direct lighting when a view loads existing color and depth (`clear: null`). The separate capture cannot recover the earlier draws that contributed that depth. Future fusion into the main opaque pass requires coordination with native pass scheduling and material ownership. The capture callback and `SpatialIlluminationCapture` keep that integration narrow.

| Capture attachment | Format                  | Meaning                                                                                                         |
| ------------------ | ----------------------- | --------------------------------------------------------------------------------------------------------------- |
| 0                  | RGBA16F                 | World normal XYZ and positive camera-forward linear depth; zero depth denotes background                        |
| 1                  | RGBA16F                 | Linear diffuse response in RGB and hemisphere-ambient participation in alpha                                    |
| 2                  | RGBA16F                 | Outgoing direct diffuse plus explicit emission, before ambient, specular, fog and indirect lighting             |
| 3                  | RGBA16F                 | The native shaded opaque result, used to preserve direct/specular/emissive/fog contributions during composition |
| Depth              | Native depth attachment | Capture visibility; lighting does not take ownership of the main view depth                                     |

Linear color, HDR, premultiplied native output, normal transforms, billboard orientation, alpha testing, point-light attenuation and the existing shared shadow map retain their native definitions. The implementation uses native resource and shader infrastructure on WebGL2 and WebGPU. It requires four renderable RGBA16F attachments and a single-sample spatial target. Camera far distance is limited to 60,000 world units by half-float linear-depth storage. Unsupported custom spatial shaders are rejected rather than silently interpreted as native materials.

## Material and effect contracts

Native LitMaterial3D, UnlitMaterial3D and PbrMaterial3D can participate in opaque capture, including their native skinning and morph variants. Capture reuses the material's vertex deformation, texture sampling, normal calculation and alpha cutoff. The PBR receiver scales base color by its nonmetallic diffuse and Fresnel fractions. Material-owned roughness and normal textures still affect native shading. Composition preserves the PBR environment contribution.

Direct diffuse and emission provide GI source radiance. Capture excludes hemisphere ambient, environment radiance and previously gathered indirect light to avoid feedback. Unlit geometry can emit explicitly without contributing a diffuse receiver.

The VFX session owns spatial particle simulation and geometry, ribbons, trails, transparent effects and spatial fields. Lighting consumes visible native material emission. A planar `FluidField` displayed through a cutout `Sprite3D` already follows that contract and can illuminate captured nearby surfaces. This is neither a 3D fluid simulation nor a volumetric density input. Transparent smoke, hidden fire, offscreen particles and particle populations do not acquire an implicit per-particle light.

### Emission ownership

Emission crosses system boundaries through resources the owners already publish, never through a shared light or particle runtime:

- **VFX** owns emitters, particles, trails and their parameters. It turns a population into emission by depositing it into a camera-independent `GpuField` (`ParticleFieldContribution`, or a device particle layer's field output). A `light` effect layer owns an analytic `PointLight` or `SpotLight` for one effect.
- **Spatial** owns placement, visibility and scene integration: which drawables render, which opaque runs the capture repeats and which lights the view publishes.
- **Lighting** owns emission evaluation and transport. In 2D it borrows the field through `FieldEmission`: Lightmap gathers it within a radius, Radiance integrates it along every cascade walk so occluders block it and media attenuate it. `channel: 'rgb'` carries per-particle color without additional fields. In 3D it reads material emission from the opaque capture.
- **The renderer** owns pass execution, GPU resources and composition. The field deposit, the lighting passes and the final composition are ordinary passes of the existing frame; no pass reads pixels back.

The boundary resource is the field: VFX writes it, Lighting reads it, and its `prepare` and publication order are the only coupling. The deposit trails the particle simulation by one frame when the field is consumed in the same frame it is written; that is the existing field contract. Aggregated particle emission for spatial views is not implemented: a screen-space capture cannot place emission that has no opaque depth, so it needs a world-space emission field with matching visibility before particles can light spatial surfaces.

The advanced spatial session owns shared shadow caches, acceleration, light assignment and instance storage. This change borrows the existing shadow map and opaque runs. A future tiled/clustered implementation should publish its direct-light result to the same radiance contract. No duplicate visibility tree, shadow cache or many-light manager is added.

## Reconstruction, atmosphere and temporal behavior

A deterministic cosine-weighted hemisphere is traversed in projected screen space. Homogeneous clipping and perspective-correct interpolation bound the ray to the current view. Captured local surface planes and reprojection checks distinguish grazing intersections from depth discontinuities. The high quality budget has 64 rays and at most 128 projected steps per ray; balanced has 24 by 64 and low has 12 by 32. The step budget is a ceiling, not a claim that every scene consumes it. The raw reference records expose actual query counts.

The gather texture stores incident diffuse RGB and ambient visibility in alpha. Full-resolution composition uses depth- and normal-aware reconstruction. AO subtracts only the captured hemisphere-ambient component. Direct diffuse, direct specular and emission are not multiplied by AO. Added indirect light and ambient correction use the same existing distance-fog transmittance; the fog's own color is not darkened again.

Spatial GI has no temporal history. Camera cuts, light changes and disocclusion therefore do not wait for history convergence. Deterministic sampling can still change with camera visibility, and no-history operation does not prove flicker-free motion. Native recordings remain an acceptance requirement. Existing 2D Radiance bounce history is unchanged.

No new contact-shadow pass, height-fog model, light-shaft system or general volumetric renderer is included. These remain separate measured choices; their absence is explicit rather than counted as implemented functionality.

## Storage and failure boundaries

The additional logical texture storage is `width * height * 36 + lightingWidth * lightingHeight * 8` bytes, including capture depth but excluding native driver metadata. At half-resolution gathering:

| Actual output | Additional logical texture storage |
| ------------- | ---------------------------------: |
| 1280 x 720    |       35,020,800 bytes (33.40 MiB) |
| 1920 x 1080   |       78,796,800 bytes (75.15 MiB) |
| 2560 x 1440   |     140,083,200 bytes (133.59 MiB) |

These resources are meaningful memory costs even though the implementation is optional. They are reused and resized in place; ordinary direct views allocate none of them. `metrics.textureBytes` is logical texture storage, while backend accounting includes native allocations. Query/readback instrumentation is separately reported and does not exist in ordinary rendering.

A single-layer capture cannot represent hidden geometry, offscreen sources or a wall that is exactly edge-on and absent from the capture. The independent edge-on thin-wall scene intentionally demonstrates illumination leaking into a truly dark receiver. Increasing ray counts cannot reconstruct absent geometry. A bounded world-space complement could address that limitation only after a shared visibility source is available. The feature must not be described as general scene-space GI or guaranteed light-tight occlusion.

Context/device loss releases private native composition resources through existing backend signals. CPU texture owners follow native reconstruction on recovery. Browser regressions cover partial texture uploads, fresh backend reuse, shared views, composition depth, HDR source separation and context restoration; authored tests alone do not count as executed acceptance.
