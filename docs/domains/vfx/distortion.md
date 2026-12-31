# Distortion and refraction composition

## Reuse the renderer's existing boundaries

`DisplacementFilter` already handles an isolated displacement texture. A new copy of that filter would not solve shared scene acquisition, domain coordinates, ownership or ordering. The VFX module therefore separates numeric field production from color refraction. `DistortionField` produces one signed field using `ShaderFilter`; `DistortionPass` uses existing `RenderingContext.renderTo` to capture a caller-selected subtree and reuses an owned capture/output pair. Existing `RenderPipeline` ordering and native scene draw order remain authoritative.

The pass never reads the current canvas implicitly. Its background subtree is the complete content to refract at that boundary, including any transparent layers the application deliberately places there. Other content already on the destination remains outside the capture. Later foreground objects and UI remain outside it as well. This gives painter order a visible API boundary rather than a heuristic inferred from effect position.

| Technique                                     | Useful behavior                                 | Decision                                                                                    |
| --------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------- |
| One background filter/copy per source         | Independently ordered refraction                | Available through explicit separate passes; unnecessary for compatible simultaneous fields. |
| One signed accumulation field and one resolve | Shared acquisition, cancellation and overlap    | Implemented as the ordinary composition path.                                               |
| A single global field for every scene layer   | Few captures                                    | Rejected: it cannot preserve arbitrary painter order or sequential refractive nesting.      |
| A depth-aware 3D refraction buffer            | Depth tests, thick surfaces, rough transmission | Outside a 2D painter-ordered engine's required contract.                                    |

Professional real-time systems likewise expose the tradeoffs of screen-space scene-color refraction. Epic documents nonphysical pixel offsets and the missing off-screen information of index-based offsets; Unity documents explicit before-refraction injection points. The ExoJS boundary is a 2D adaptation of the useful capture/resolve distinction, without introducing a 3D depth pipeline. See [Epic's refraction modes](https://dev.epicgames.com/documentation/en-us/unreal-engine/refraction-using-pixel-normal-offset-in-unreal-engine) and [Unity's custom pass injection points](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@7.4/api/UnityEngine.Rendering.HighDefinition.CustomPassInjectionPoint.html).

## Encoding and overlap

The shared field is numeric RGBA16F. R/G are signed domain-unit offsets; B is relative chromatic separation, clamped to 0.5; A is reserved coverage and currently one. The field uses no sRGB transform or alpha premultiplication. Ordinary color blend equations are not used to combine descriptor contributions: one shader sums all active analytic records, adds an optional live map and clamps the final vector length. It therefore neither saturates negative offsets into unsigned color nor depends on float blending to accumulate separate sources.

The source table contains four RGBA32F texels per bounded source. It changes only when source parameters change; it is not a copy of the field. Up to 128 records are supported, 64 by default. Rendering cost grows with field texels and active source count even though the number of capture passes does not. The implementation uses one full-domain shader rather than rasterizing per-source bounds; sparse large domains can waste work, and no automatic local-region optimization is claimed.

Lens, swirl, wave, animated noise and directional kernels share position, radius, strength, falloff and ellipse controls. A wave's radius identifies its ring center and thickness is a radius fraction. A lens or swirl fades at the center to avoid a direction singularity. Their motion and appearance are procedural. The shader does not solve light geodesics, surface normals through volume thickness, caustics or Fresnel transmission.

`setMap` accepts a different centered `GpuField`. Vector mode reads signed RG. Gradient mode central-differences a selected scalar channel and divides by its physical domain spacing, so changing simulation resolution does not multiply the apparent heat distortion. Sampling is manually bilinear; outside the map's domain the contribution is zero. A staggered velocity field must be reconstructed before becoming a displacement map. The map is borrowed, resolved live after its producer and never destroyed by distortion.

Source positions and map origins are converted relative to the distortion domain in JavaScript double precision. Refraction subtracts the same origin from camera inverse translation before uploading float uniforms. This avoids destructive subtraction of large absolute float32 world coordinates for local effects; it does not make arbitrarily large field extents or sub-ULP JavaScript coordinates precise.

## Cameras, DPR and target boundaries

`RefractionFilter.view` is the camera that produced the entire input texture. Each output pixel is mapped through the camera's inverse transform into the field domain. The sampled domain displacement is then projected back through the same camera. Camera rotation, zoom, translation and viewport therefore affect the warp coherently. Capture texel density and DPR never change the meaning of source strength.

The input's actual texel-rounded viewport is used. A fractional viewport on an odd-sized capture can round differently from its nominal normalized rectangle; using the nominal value would introduce a resolution-dependent shift. A viewport that rounds to zero pixels and a nonfinite camera transform are rejected before shader submission.

The ordinary pass inherits the active target's color format. At the root, `rootResolution` converts logical target dimensions to capture texels; an off-screen `RenderTexture` already has physical texel dimensions and is not multiplied by DPR again. `resolution` from 0.125 through 1 independently reduces capture size. Targets reuse their resource objects and reset the sprite's texture frame on resize. The pass fails if the inherited format cannot render and filter or the requested capture exceeds the backend texture limit.

Multiple cameras use separate `DistortionPass` instances and may share one field. An unchanged field renders once, while each camera needs its own scene capture and resolve. Camera motion does not reset world-domain field history. Local effects can choose their own domain, but callers must supply positions and cameras in a consistent space; the module does not implicitly infer a node's local transform.

## Color, transparency, clipping and nesting

Scene samples remain in the renderer's linear-light premultiplied color convention, including HDR values. Displacement samples remain numeric. Chromatic separation samples RGB at different offsets, converts each channel from its sample's coverage to straight color, then repremultiplies with the central sample's coverage. Transparent pixels do not retain arbitrary straight-color fringe data. Tone mapping and output color encoding stay in the native output stage.

`edge: 'transparent'` returns transparent black when a displaced coordinate leaves the captured viewport. `edge: 'clamp'` samples its nearest covered texel. Neither mode invents off-screen content. Outside the viewport, the original input is preserved. Large displacements near a capture edge may therefore reveal empty areas or stretch edge colors as selected.

Native masks and clipping inside the background subtree are applied during the capture. Their resulting image is then refracted, including their visible edges. A mask intended to clip the final refractive surface is a separate compositing boundary; it is not the same operation as masking the background first. The ordinary pass does not infer a refractive object's mask from nearby scene geometry. Custom field producers can rasterize their own geometry/mask into a centered numeric field, but there is no new automatic geometry-to-distortion adapter in this module.

Nested effects require explicit ordering and separate color surfaces. The `DistortionPass.texture` getter lends the latest complete resolved capture for another composition stage. A caller can use that texture as a native sprite in the next boundary's background, execute the next pass afterwards and keep the producer alive. This gives sequential warps their actual sequential semantics. Reading a field or input from the same texture being written is rejected; repeated consumers do not acquire ownership.

## Recovery and evidence

Destroying a pass releases its capture/output, presentation sprite, internal filter and owned default view. It leaves the background subtree, supplied camera and field alive. A field owns its texture pair and optional source table; its map and descriptor objects remain borrowed. Ordinary render entry points pause while the backend is unavailable, and field epochs force fresh zero initialization and field recomputation after recovery.

Browser regression cases cover signed overlap and caching, live scalar gradients, far-translated domains, HDR and premultiplied transparency, both capture densities, camera rotation, fractional viewport rounding and foreground exclusion. Contract tests independently exercise two cameras, target reuse, DPR on nested HDR targets, invalid-input retry and lifecycle ownership. Visual captures and timing records are separate qualification evidence; a passing contract stub does not establish pixel output or GPU performance.
