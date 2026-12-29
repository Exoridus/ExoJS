# Native spatial PBR

`@codexo/exojs/spatial/pbr` adds `PbrMaterial3D` and `PbrEnvironment` to the native spatial renderer. The entry is optional. `LitMaterial3D` and `UnlitMaterial3D` retain their existing lightweight response, defaults and texture interface.

```ts
import { Mesh3D, createSphere3D } from '@codexo/exojs/spatial';
import { PbrMaterial3D } from '@codexo/exojs/spatial/pbr';

const material = new PbrMaterial3D({
  baseColorFactor: [0.8, 0.18, 0.06, 1],
  metallicFactor: 0.9,
  roughnessFactor: 0.3,
});
const mesh = new Mesh3D(createSphere3D(), material);
```

Materials use the existing scene preparation, instancing, visibility, shadow, transparency and output passes. A PBR draw borrows a fixed texture table from its material. It does not create another renderer or update loop. `SpatialEnvironment` continues to provide the native directional and point lights. An optional `PbrEnvironment` supplies image based lighting to any number of borrowing materials.

## Material data

Factors are linear values. A factor and a texture multiply after the texture's color transfer is decoded. The inherited material color and instance/vertex colors remain additional linear multipliers. The input base color is straight RGBA; the fragment output is linear premultiplied RGBA for native composition.

| Property            | Default        | Meaning                                                                    |
| ------------------- | -------------- | -------------------------------------------------------------------------- |
| `baseColorFactor`   | `[1, 1, 1, 1]` | Linear RGB reflectance and linear alpha coverage, each in `[0, 1]`         |
| `metallicFactor`    | `1`            | Metal weight in `[0, 1]`                                                   |
| `roughnessFactor`   | `1`            | Perceptual roughness in `[0, 1]`                                           |
| `emissiveFactor`    | `[0, 0, 0]`    | Nonnegative linear emission; HDR values are supported                      |
| `normalScale`       | `1`            | Multiplier for tangent-space normal X and Y, followed by normalization     |
| `occlusionStrength` | `1`            | Blend from unoccluded indirect light to the occlusion texture, in `[0, 1]` |
| `alphaMode`         | `'OPAQUE'`     | `'OPAQUE'`, `'MASK'` or `'BLEND'`                                          |
| `alphaCutoff`       | `0.5`          | Mask fragments with alpha below this value                                 |
| `doubleSided`       | `false`        | Disable face culling and reverse back-face shading normals                 |
| `unlit`             | `false`        | Use base color and coverage without light or emissive evaluation           |
| `environment`       | `null`         | Borrowed image based lighting resource                                     |

These channel assignments follow the [glTF 2.0 material specification](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#materials):

| Binding                    | RGB interpretation                                 | Channels used                                          |
| -------------------------- | -------------------------------------------------- | ------------------------------------------------------ |
| `baseColorTexture`         | sRGB color, or explicitly predecoded `linear-srgb` | RGB reflectance; A remains linear coverage             |
| `metallicRoughnessTexture` | `none`, numeric linear data                        | G roughness, B metalness; R and A do not affect either |
| `normalTexture`            | `none`, numeric linear data                        | RGB mapped from `[0, 1]` to `[-1, 1]`                  |
| `occlusionTexture`         | `none`, numeric linear data                        | R affects indirect lighting only                       |
| `emissiveTexture`          | sRGB color, or explicitly predecoded `linear-srgb` | RGB emission; alpha is ignored                         |

Create color textures with `premultiplyAlpha: false` and `alphaMode: 'straight'`. Numeric textures use `colorSpace: 'none'` and no premultiplication. PBR rejects incompatible texture metadata instead of changing a borrowed texture. When the same image supplies both color and numeric roles, the loader must create separate semantic texture resources. A sampler can still be shared.

Core performs the sRGB decode before color interpolation. PBR does not apply a second gamma conversion in its fragment shader. This matters for gray gradients as well as alpha edges: decoding an interpolated sRGB value gives a different result from interpolating linear samples.

An absent texture contributes the role's neutral value. `OPAQUE` ignores coverage, including zero coverage with nonzero stored RGB. `MASK` uses the full texture/factor/vertex coverage product and writes opaque depth for accepted fragments. `BLEND` uses native sorted premultiplied composition. The inherited `transparency = 'wboit'` remains an explicit approximate transparency option.

Use `material.clone({ roughnessFactor: 0.2 })` to create an independently editable override. The clone copies factors, texture metadata, shadow settings, inherited tint/opacity and raster state. It borrows the same authored textures and environment and owns a separate parameter texture. Assign it to the selected instance's mesh and destroy it after that mesh's final use. Editing the shared original changes every mesh that still borrows it. An explicit `environment: null` or texture binding set to `null` removes that resource from the clone.

### Material layers

```ts
const paint = new PbrMaterial3D({ baseColorFactor: [0.42, 0.012, 0.006, 1], metallicFactor: 0.35, roughnessFactor: 0.4 });
const lacquer = paint.clone({ clearcoatFactor: 1, clearcoatRoughnessFactor: 0.12 });
const resin = new PbrMaterial3D({ metallicFactor: 0, ior: 1.65, specularFactor: 0.8 });
const sign = new PbrMaterial3D({ emissiveFactor: [0.1, 0.55, 0.82], emissiveStrength: 8 });
```

Open [Surface Response](https://exoridus.github.io/ExoJS/next/playground/?example=spatial/material-layers) to change a single factor on the right while keeping the left reference fixed. It uses floating-point HDR views and a shared Reinhard display transform. A normalized target clips values above one.

| Control                    | Default | Optional texture and channel                                                                  |
| -------------------------- | ------- | --------------------------------------------------------------------------------------------- |
| `emissiveStrength`         | 1       | Multiplies linear emission after the existing emissive map                                    |
| `ior`                      | 1.5     | Dielectric index, at least 1 or the glTF special value 0 for full normal-incidence reflection |
| `specularFactor`           | 1       | `specularTexture` numeric alpha                                                               |
| `specularColorFactor`      | white   | `specularColorTexture` sRGB RGB, decoded once                                                 |
| `clearcoatFactor`          | 0       | `clearcoatTexture` numeric red                                                                |
| `clearcoatRoughnessFactor` | 0       | `clearcoatRoughnessTexture` numeric green                                                     |
| `clearcoatNormalScale`     | 1       | `clearcoatNormalTexture` numeric tangent-space RGB, scale applies to XY                       |

Edit factors in place. Supply layer maps at construction or via `paint.clone({ clearcoatFactor: 1, clearcoatTexture: { texture: mask, texCoord: 1 } })`. Each has its own sampler and UV transform. Map layout and the transmission option select a shared program on demand. Removing a map with a null clone override also removes its sample. Factor edits reuse the program.

The dielectric term uses `weight * min(1, tint * ((ior - 1) / (ior + 1))²)` per channel. The strongest dielectric channel sets the energy left for diffuse reflection. Weight also scales grazing reflection. The specular weight reads linear alpha, so it can share an sRGB texture with the specular tint. Metals retain base-color reflectance. The coat uses an independent GGX lobe over the geometric or coat-map normal. Its coverage times Schlick Fresnel (fixed F0 of 0.04) partitions direct and environment light between layers and attenuates underlying emission. Coverage alpha is unchanged.

### Texture coordinates and samplers

Each `PbrTextureBinding` contains a borrowed `Texture`, a `texCoord` selection (`0` or `1`), optional `offset`, `rotation`, `scale`, and an optional independent sampler. Metadata is copied when assigned. The five core bindings also support direct reassignment.

```ts
import { ScaleModes, WrapModes } from '@codexo/exojs/rendering';

material.baseColorTexture = {
  texture: baseColor,
  texCoord: 1,
  offset: [0.25, 0],
  rotation: Math.PI / 2,
  scale: [0.5, 0.5],
  sampler: {
    minFilter: ScaleModes.LinearMipmapLinear,
    magFilter: ScaleModes.Linear,
    wrapS: WrapModes.Repeat,
    wrapT: WrapModes.ClampToEdge,
  },
};
```

The transform applies scale, then rotation, then offset. It is the `T * R * S` order from [KHR_texture_transform](https://github.com/KhronosGroup/glTF/blob/main/extensions/2.0/Khronos/KHR_texture_transform/README.md). The origin is the upper-left image corner. The loader resolves an extension's `texCoord` override before constructing the binding. Additional UV sets are rejected explicitly by the glTF path.

The native table permits independent minification, magnification, S wrap and T wrap without mutating Core's texture sampler. A mipmap minification filter needs supplied or generated mip levels; the glTF loader requests generation. Manual callers should do the same through `Texture.generateMipMap`.

## Shading response

Both shader languages use the same isotropic GGX normal distribution, height-correlated Smith visibility, and Schlick Fresnel. Perceptual roughness is squared for the GGX alpha parameter. The response clamps perceptual roughness to `0.045` during evaluation to keep the smooth limit finite. Default dielectric normal-incidence reflectance is `0.04`. Metal reflectance comes from base color. Metals have no diffuse lobe.

Direct diffuse reflection uses separable incident and view Fresnel transmission factors. This conservative choice retains reciprocity and avoids the grazing-angle energy gain of weighting Lambertian diffuse only by the half-vector Fresnel term. Single-scattering GGX loses up to about 70% of a rough conductor's energy. A reciprocal multiple-scattering lobe (Kulla and Conty) restores it for direct light: `(1 - E(NdotV)) (1 - E(NdotL)) / (pi M)`, weighted by the Fresnel average `F_avg^2 (1 - M) / (1 - F_avg M)` with `F_avg = F0 + (F90 - F0) / 21`. `E` is the single-scattering albedo `scale + bias` of the split-sum lookup and `M` its cosine-weighted missing energy, stored in the lookup's third channel and integrated over the same interpolation the shaders sample, so the lobe returns exactly the energy the lookup says is missing. Materials without an environment borrow the shared default lookup (64 x 64, 256 samples) for this term. Image-based lighting applies the equivalent multiple-scattering split-sum term (Fdez-Aguera) from the same lookup, lit by the irradiance map, and reduces the diffuse weight by the same specular energy. A white conductor stays within 2% of unit albedo for every tested roughness and angle; a polynomial albedo fit was rejected because its small denominators near smooth roughness overcompensated by up to 24%. The equations and environment integration are informed by [Physically Based Rendering in Filament](https://google.github.io/filament/main/filament.html), while the exact diffuse policy is an engine implementation decision verified by numerical integration.

Energy checks assume reflectance textures and vertex/instance color multipliers in `[0, 1]`. Put HDR brightness into emission, environment radiance or light intensity. The inherited native tint interface can express values outside that physical reflectance range.

Directional and point illumination consume the existing native light records and finite-radius attenuation. Those records retain their existing artistic units. This material does not reinterpret them as a newly calibrated photometric light API. Occlusion affects indirect light, and neither direct light nor emission is attenuated by the occlusion texture. Fog and output conversion stay in their existing native stages.

### Normal frames and transforms

World normals use the native inverse-transpose/cofactor transform. Tangents use the model's linear transform, are orthogonalized against the world normal, and carry the source tangent sign multiplied by the model determinant sign. Native draw runs choose the corresponding front-face winding for reflected transforms.

The PBR shader accepts tangent `vec4` at vertex location 5 and UV1 `vec2` at location 6. Native geometry can omit these attributes: the shader contract provides tangent `[1, 0, 0, 0]` and UV1 `[0, 0]`. A zero tangent W selects a derivative frame from the actual mapped normal-texture UVs. UV1 normal maps and transformed normal-map coordinates also select this frame. Degenerate UV derivatives use the geometric normal instead of producing non-finite values. Back faces reverse the complete mapped normal.

The derivative fallback is not a MikkTSpace tangent generator. Assets requiring a particular baked tangent basis should provide their tangents. The shared vertex deformation seam updates local position, normal and tangent before this material applies world transforms; main and shadow passes use the same vertex calculation.

## Reusable environments

```ts
import { PbrEnvironment } from '@codexo/exojs/spatial/pbr';

// Radiance is an already decoded linear RGB Float32Array, in top-left equirectangular order.
const environment = new PbrEnvironment(
  { width, height, data: radiance, channels: 3 },
  { specularSize: 64, irradianceSize: 16, brdfSize: 64, sampleCount: 256 },
);
material.environment = environment;
environment.intensity = 1.5;
environment.rotation = Math.PI / 4;
```

Construction synchronously performs deterministic importance sampling once. Perform it during asset preparation. It produces:

1. A diffuse irradiance map, containing the cosine-weighted radiance integral. The shader applies the Lambertian `1 / pi` factor.
2. GGX-prefiltered radiance at increasing perceptual roughness. The levels have progressively smaller dimensions and occupy explicit rows of one atlas; they are convolved lobes, not ordinary box-filtered mipmaps.
3. A split-sum BRDF lookup for the matching correlated Smith/GGX response, with the cosine-weighted missing single-scattering energy per roughness in its third channel. Environments with the same lookup size and sample count share this resource through reference counting.

All three are native `DataTexture` resources with retained CPU data for device/context reconstruction. Bilinear loads and interpolation between roughness levels are explicit, so float environment sampling does not depend on optional float32 filtering. Constant input radiance remains constant in every specular level; diffuse irradiance is `pi` times the constant input. The indirect diffuse/specular weights conserve the constant-environment energy budget.

World +Y points upward. At the equator, +X is the horizontal midpoint and +Z is three-quarters across the image. `rotation` rotates the environment around world +Y in radians. Changing rotation or intensity only republishes material parameters; it does not reconvolve or reupload environment pixels.

The defaults use a 128 by 64 sharpest specular map and 256 importance samples per convolved texel. Increase `specularSize` and `sampleCount` for sharp or high-contrast environments. Finite sample counts and the split-sum approximation can lose narrow lighting features, especially at grazing angles. This resource is a distant environment light: it does not capture scene geometry, local reflections, parallax, contact occlusion, or dynamic global illumination. No separate lighting scheduler or unqualified GI integration is introduced.

### Ownership and cost

Authored textures and environments are caller-owned. A material owns its parameter texture (384 bytes plus 48 per supplied layer map) and its share of a lazily created native shader. Destroy materials before their borrowed textures and environment. The final material releases the shared shader's native cache entries. The final environment using a lookup releases that lookup. Replacing a binding releases only the material's observation of the previous texture.

The default diffuse and specular maps retain 268,288 bytes of Float32 data per environment. The default 64 by 64 lookup contributes 65,536 bytes, shared for matching configurations. Materials also share a four-byte numeric identity texel for absent bindings; construction needs no browser canvas. Core owns the backend texture copies and their accounting; the spatial renderer owns its normal programs, pipelines and draw records. Importing the PBR entry does not eagerly bake an environment or allocate textures.

A consumer that imports only `PbrMaterial3D` can omit the CPU environment constructor and convolution code. Internal nominal validation still rejects lookalike environment objects; it does not require the material module to import the environment implementation at runtime.

## Qualification scope

The numerical suite checks reciprocal and finite BRDF evaluation, hemisphere energy integration including restored rough-conductor energy, the lookup's albedo and missing-energy channel against the numerical integral, the smooth and rough split-sum limits, color-transfer values, constant-environment normalization, directional-feature convolution, resource reuse and lifetime. Native browser tests render through the production WebGL2 and WebGPU spatial renderers and read back pixels. They cover raw and minified shader assembly, packed channels, pre-filter color conversion, alpha modes, cutout shadow casting and reception, weighted transparency, UV1 and transforms, independent sampler axes, normal mapping, authored tangents under nonuniform scale, mirrored winding and environment/AO separation.

Software-adapter browser results establish execution and numerical contracts for the exercised paths. They do not establish RTX or other discrete-GPU throughput, cross-vendor shader precision, or visual equivalence to a path tracer. Rendering evidence and performance measurements should name the adapter, browser, resolution, material/geometry counts and exact tested revision.

`scripts/spatial-content/bundles.ts` measures identical Core 2D and native spatial consumers in independent baseline and candidate checkouts, then reports candidate glTF, PBR, environment, skinning and complete-content increments. It retains actual bundles, consumers, esbuild metafiles and source hashes. Emitted-module assertions check that Core 2D and basic spatial consumers exclude the new capabilities and that PBR excludes glTF and deformation. The default requires fresh distributions; `--source` explicitly records a source diagnostic. Its CLI help gives the reproducible command and output-directory rules.

## Material and Environment Studio

The `material-environment` Playground example uses public Core, spatial and optional PBR imports. It compares two spheres with the same linear copper color and different metallic factors. Roughness changes both spheres, while the metallic control changes the left sphere. Separate controls adjust shared environment intensity, rotation and the native directional light. The four smaller samples show a normal map, HDR emission, alpha masking with cutout shadows and alpha blending.

The studio builds its deterministic linear HDR softboxes and two surface textures once during scene creation. All materials borrow the same environment. Its spatial target is `Rgba16F`, followed by the existing HDR composition and Reinhard output transform; the example requires renderable and filterable RGBA16F support. Right-drag orbits the camera, the wheel changes distance, and the Camera button changes projection. Turn light animates environment rotation without rebaking its maps; Pause stops that motion.

## Binding budget

PBR keeps five core maps, three lighting tables and the parameter texture in slots 0–8. Additional maps take 9–11 first. With four or five maps, slot 7 holds a vertical stack of the specular, irradiance and BRDF tables, freeing slots 5 and 6. The environment retains this extra float copy from first use through destruction (423,936 bytes at default sizes). The original tables remain available to ordinary materials. Without an environment only the shared BRDF lookup is needed.

Deformation normally uses slots 9–11. When the material occupies those slots, the vertex stage fetches its three data textures separately. WebGPU uses group 2 bindings 24–26 without additional samplers, for up to 15 vertex and 16 fragment textures including scene inputs. WebGL2 uses units 18–20, leaving unit 17 for Core render-target work. Both main and shadow passes use the same deformation layout.

A sixth or seventh layer map can share an earlier layer binding with identical texture and sampler, or take an unused core slot. UV transforms remain independent. Change a displaced core slot through `clone`. Layouts exceeding the twelve slots throw during construction. Pack transmission and thickness together and remove unused maps to reduce pressure.

## Transmission and volume

Open [Glass Studies](https://exoridus.github.io/ExoJS/next/playground/?example=spatial/transmission) in the Playground. Follow a stripe through the clear sphere, then adjust the blue sphere's thickness. Set thickness to zero to see the same surface without absorption or displacement.

```ts
const glass = new PbrMaterial3D({
  metallicFactor: 0,
  roughnessFactor: 0.06,
  transmissionFactor: 1,
  ior: 1.5,
  thicknessFactor: 0.4,
  attenuationColor: [0.1, 0.5, 0.9],
  attenuationDistance: 1,
});
const sheet = glass.clone({ thicknessFactor: 0 });
const frost = glass.clone({ roughnessFactor: 0.78 });
```

Set `transmissionFactor` at construction or in a clone to opt in. An explicit zero prepares the shader for live editing while skipping capture. The default opaque shader has no refraction code, extra samples or inverse matrix varyings. Optical variants add two RGBA parameter texels plus the usual three texels per map. A fully metallic surface blocks transmission. A metalness map can still reveal dielectric regions when the scalar is one.

| Input                 | Default  | Interpretation                                                                                                                                      |
| --------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `transmissionFactor`  | 0        | Fraction in [0, 1] multiplied by linear `transmissionTexture.r`. Replaces dielectric diffuse energy while preserving reflection, emission and coat. |
| `thicknessFactor`     | 0        | Nonnegative mesh-space path length multiplied by linear `thicknessTexture.g`. Zero models a thin sheet.                                             |
| `attenuationColor`    | White    | Linear RGB transmittance in [0, 1] at the specified distance.                                                                                       |
| `attenuationDistance` | Infinity | Positive world-space distance. Omit in glTF for no absorption.                                                                                      |

For a closed volume the shader refracts the incoming ray using the surface normal and IOR, estimates a single exit position, and projects that position into the current viewport. A world-space unit ray transformed through the inverse instance basis gives mesh units per world unit. Dividing the authored thickness by that magnitude accounts for directional scale, rotation and reflection. The transmitted base tint is multiplied by `attenuationColor ** (worldPath / attenuationDistance)` channel by channel. Skinning and morphing deform the surface, while thickness uses the effective drawing basis and authored map. Stretch inside the skin is not measured. The model assumes an external viewer.

### View order and cost

Visible runs request one snapshot after opaque and cutout lighting, including optional illumination composition. GPU-driven visibility conservatively requests it for active transmissive populations without a readback. A fullscreen triangle copies linear color and logarithmically encoded opaque depth into a private, viewport-sized array layer. This reuses the native array binding. WebGPU and float-capable WebGL2 use RGBA16F (eight bytes per pixel). WebGL2 without renderable half floats uses RGBA8 and clips HDR. The renderer reuses one snapshot, replaces it on size changes and releases it on reset, loss or destruction. Alternating unequal viewports can reallocate. Give the view an opaque background. Transparent clear pixels carry premultiplied color and cannot reveal later 2D composition.

Opaque and masked glass depth-test and write depth in the resumed main pass. Coverage stays independent. Sorted BLEND and weighted draws use the same frozen background with their existing coverage policies. Smooth glass reads the projected sample. Rough surfaces add up to 24 depth-tested disk taps with an IOR-dependent radius. Offscreen rays fade to the original sample, and rejected foreground hits fall back to the original coordinate. This single-layer approximation cannot recover hidden surfaces, recursive glass, transparent objects behind glass, internal reflections, dispersion, caustics or colored shadows. Optical materials skip shadow casting by default. Explicit `castShadow: true` casts the ordinary silhouette.

Check `view.metrics?.sceneColorPasses` and `sceneColorWithoutDepth`. MSAA and attachment-only depth retain hardware depth testing and resolved color but lack sampled foreground rejection. Use a single-sample view with sampleable depth for best edges. Use RGBA16F for bright backgrounds and tone-map once at presentation.
