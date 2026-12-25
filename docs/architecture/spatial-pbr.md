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

### Texture coordinates and samplers

Each `PbrTextureBinding` contains a borrowed `Texture`, a `texCoord` selection (`0` or `1`), optional `offset`, `rotation`, `scale`, and an optional independent sampler. Metadata is copied when assigned; change a binding through its material property to publish an edit.

```ts
import { ScaleModes, WrapModes } from '@codexo/exojs';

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

Both shader languages use the same isotropic GGX normal distribution, height-correlated Smith visibility, and Schlick Fresnel. Perceptual roughness is squared for the GGX alpha parameter. The response clamps perceptual roughness to `0.045` during evaluation to keep the smooth limit finite. Dielectric normal-incidence reflectance is `0.04`; metal reflectance comes from base color. Metals have no diffuse lobe.

Direct diffuse reflection uses separable incident and view Fresnel transmission factors. This conservative choice retains reciprocity and avoids the grazing-angle energy gain of weighting Lambertian diffuse only by the half-vector Fresnel term. Single-scattering GGX loses up to about 70% of a rough conductor's energy. A reciprocal multiple-scattering lobe (Kulla and Conty) restores it for direct light: `(1 - E(NdotV)) (1 - E(NdotL)) / (pi M)`, weighted by the Fresnel average `F_avg^2 (1 - M) / (1 - F_avg M)` with `F_avg = F0 + (1 - F0) / 21`. `E` is the single-scattering albedo `scale + bias` of the split-sum lookup and `M` its cosine-weighted missing energy, stored in the lookup's third channel and integrated over the same interpolation the shaders sample, so the lobe returns exactly the energy the lookup says is missing. Materials without an environment borrow the shared default lookup (64 x 64, 256 samples) for this term. Image-based lighting applies the equivalent multiple-scattering split-sum term (Fdez-Aguera) from the same lookup, lit by the irradiance map, and reduces the diffuse weight by the same specular energy. A white conductor stays within 2% of unit albedo for every tested roughness and angle; a polynomial albedo fit was rejected because its small denominators near smooth roughness overcompensated by up to 24%. The equations and environment integration are informed by [Physically Based Rendering in Filament](https://google.github.io/filament/main/filament.html), while the exact diffuse policy is an engine implementation decision verified by numerical integration.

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

Authored textures and environments are caller-owned. A material owns its 384-byte parameter texture and its share of a lazily created native shader. Destroy materials before their borrowed textures and environment. The final material releases the shared shader's native cache entries. The final environment using a lookup releases that lookup. Replacing a binding releases only the material's observation of the previous texture.

The default diffuse and specular maps retain 268,288 bytes of Float32 data per environment. The default 64 by 64 lookup contributes 65,536 bytes, shared for matching configurations. Materials also share a four-byte numeric identity texel for absent bindings; construction needs no browser canvas. Core owns the backend texture copies and their accounting; the spatial renderer owns its normal programs, pipelines and draw records. Importing the PBR entry does not eagerly bake an environment or allocate textures.

A consumer that imports only `PbrMaterial3D` can omit the CPU environment constructor and convolution code. Internal nominal validation still rejects lookalike environment objects; it does not require the material module to import the environment implementation at runtime.

## Qualification scope

The numerical suite checks reciprocal and finite BRDF evaluation, hemisphere energy integration including restored rough-conductor energy, the lookup's albedo and missing-energy channel against the numerical integral, the smooth and rough split-sum limits, color-transfer values, constant-environment normalization, directional-feature convolution, resource reuse and lifetime. Native browser tests render through the production WebGL2 and WebGPU spatial renderers and read back pixels. They cover raw and minified shader assembly, packed channels, pre-filter color conversion, alpha modes, cutout shadow casting and reception, weighted transparency, UV1 and transforms, independent sampler axes, normal mapping, authored tangents under nonuniform scale, mirrored winding and environment/AO separation.

Software-adapter browser results establish execution and numerical contracts for the exercised paths. They do not establish RTX or other discrete-GPU throughput, cross-vendor shader precision, or visual equivalence to a path tracer. Rendering evidence and performance measurements should name the adapter, browser, resolution, material/geometry counts and exact tested revision.

`scripts/spatial-content/bundles.ts` measures identical Core 2D and native spatial consumers in independent baseline and candidate checkouts, then reports candidate glTF, PBR, environment, skinning and complete-content increments. It retains actual bundles, consumers, esbuild metafiles and source hashes. Emitted-module assertions check that Core 2D and basic spatial consumers exclude the new capabilities and that PBR excludes glTF and deformation. The default requires fresh distributions; `--source` explicitly records a source diagnostic. Its CLI help gives the reproducible command and output-directory rules.

## Material and Environment Studio

The `material-environment` Playground example uses public Core, spatial and optional PBR imports. It compares two spheres with the same linear copper color and different metallic factors. Roughness changes both spheres, while the metallic control changes the left sphere. Separate controls adjust shared environment intensity, rotation and the native directional light. The four smaller samples show a normal map, HDR emission, alpha masking with cutout shadows and alpha blending.

The studio builds its deterministic linear HDR softboxes and two surface textures once during scene creation. All materials borrow the same environment. Its spatial target is `Rgba16F`, followed by the existing HDR composition and Reinhard output transform; the example requires renderable and filterable RGBA16F support. Right-drag orbits the camera, the wheel changes distance, and the Camera button changes projection. Turn light animates environment rotation without rebaking its maps; Pause stops that motion.
