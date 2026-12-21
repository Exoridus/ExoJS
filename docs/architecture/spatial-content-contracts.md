# Native spatial content contracts

## Ownership

Imported models use the existing Loader, asset registry, dependency claims and residency. A model owns geometry, authored materials, skeleton definitions, morph targets and clips; its loader claim owns external dependencies. Instances own nodes, animation state, poses and morph weights. They borrow the model and do not create an implicit Loader claim. Keep the model scope alive until every instance is destroyed. Destroying an instance does not destroy shared content. Explicit material clones remain caller-owned.

Spatial owns scene preparation, instance records, visibility, draw scheduling, depth, shadows and native devices. Materials own BRDF semantics, texture roles and reusable environment response. Deformation owns joint palettes, morph deltas and their GPU representation. Animation remains scheduled through the existing AnimationController contract. No system acquires a second graphics device.

## Optional public entries

| Entry                                | Responsibility                                                         |
| ------------------------------------ | ---------------------------------------------------------------------- |
| `@codexo/exojs/spatial`              | Existing lightweight spatial graph and renderer                        |
| `@codexo/exojs/spatial/gltf`         | Validated glTF/GLB import and reusable model instances                 |
| `@codexo/exojs/spatial/gltf/formats` | Node-safe typed import analysis and stable format identity             |
| `@codexo/exojs/spatial/pbr`          | Metallic-roughness materials and prepared image-based lighting         |
| `@codexo/exojs/spatial/animation`    | Shared spatial skeleton/morph resources and imported animation sources |

The ordinary Spatial entry does not import these optional implementations. Runtime imports across these entries resolve to the same installed Core and Spatial modules.

## Geometry and native bindings

The established first 48 vertex bytes remain position XYZ, normal XYZ, UV0 and linear RGBA. Imported tangent XYZW uses location 5 at byte 48; UV1 uses location 6 at byte 64. Imported content uses a 72-byte vertex stride. A zero tangent W records the need for derivative tangent reconstruction. No 2D transform or instance layout changes.

Native materials may expose an explicit borrowed texture table. The usual material path retains automatic texture-table grouping. Explicit tables group by material identity and retain their original material resource, including parameter invalidation and sampler identity. Optional shader attributes declare constant defaults so ordinary primitive geometry can use a PBR shader without duplicating buffers.

| Table slot | Content                                                                 |
| ---------- | ----------------------------------------------------------------------- |
| 0-4        | Base color, metallic-roughness, normal, occlusion, emissive             |
| 5-7        | Diffuse irradiance, prefiltered radiance atlas, BRDF integration lookup |
| 8          | Material parameter data                                                 |
| 9          | Shared skin indices and weights                                         |
| 10         | Shared morph deltas                                                     |
| 11         | Per-instance palette, morph weights and deformation dimensions          |

Data tables use native numeric textures and exact texel loads, without color transforms or filtering. Static skin/morph resources are shared. Ordinary pose updates upload joint matrices and weights, not deformed vertex arrays. Shader deformation is applied before the ordinary model transform in both main and shadow passes. glTF uses right-handed coordinates, +Y up, XYZW quaternions and column-major matrices, matching native Spatial conventions.

For the renderer's effective model matrix `M`, the local skin palette is `inverse(M) * jointWorld * inverseBind`. glTF skinning ignores the mesh node transform; `DeformedMesh3D` uses identity or a coherent reflection basis as `M`, rather than inverting a potentially singular mesh node transform. The palette cancels that basis. Morph position, normal and tangent deltas are applied before skinning. Four and eight influences are interpreted completely; higher influence sets fail explicitly. All active morph weights participate within validated limits.

## Illumination and effects

PBR computes direct diffuse/specular response and reusable environment diffuse/specular response. Occlusion scales indirect response only. Emission is independent of reflected light. Dynamic GI remains owned by the optional lighting implementation; its integration must receive base diffuse reflectance, emissive radiance and current deformed normals/positions, without feeding existing indirect radiance back into the source. Environment intensity must not be added again as another ambient contribution when an environment supplies that term.

Deformation resources expose current joint transforms, palette identity/version, shared target data and current weights. A surface sampler can bind these same resources and evaluate the same deformation functions on the GPU. Declaring this contract does not establish an executed GI or VFX integration. Triangle picking remains explicitly based on undeformed geometry unless a caller requests an independently qualified exact query.

## Resource and validation boundaries

Buffer lengths, accessor ranges/stride/alignment, sparse indices, graph references/cycles, joint ranges, nonnegative normalized weights, animation times/output counts and finite values are validated before runtime resource creation. Allocation limits bound declarations and expanded data. Required unsupported extensions fail before dependent resource work. Images are loaded through existing native texture codecs with color or linear-data roles; each texture binding carries its explicit sampler state.

Conservative deformed bounds are provided to the existing visibility system. They do not require synchronous readback or a full CPU-deformed mesh. Context/device recovery recreates resources from retained immutable geometry/deltas and current pose data. Partial failure and cancellation unwind acquired ownership using existing Loader contracts.

## Correctness references

- [Khronos glTF 2.0 specification](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html): containers, accessors, transforms, material channels, skins, morph targets and animation interpolation.
- [Khronos maintained sample assets](https://github.com/KhronosGroup/glTF-Sample-Assets): independently authored interoperability fixtures; each redistributed fixture retains its source and license.
- [Khronos glTF Validator](https://github.com/KhronosGroup/glTF-Validator): authored export validation.
- [Filament material and image-based lighting reference](https://google.github.io/filament/main/filament.html): GGX/Smith/Fresnel and environment integration basis.

Numerical references, native browser output, package boundaries and actual adapter measurements are separate gates. Software-adapter results do not establish RTX throughput or visual acceptance.
