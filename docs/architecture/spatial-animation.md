# Native spatial deformation and animation

Native spatial models share their authored geometry, joint definitions, inverse bind matrices, skin attributes, morph deltas, and clip keys. Each model instance owns its node hierarchy, `SkeletonPose3D` bindings, `MorphWeights3D` values, controller state, and render palettes. The implementation uses the existing `AnimationSource`, `AnimationPose`, `AnimationController`, and `AnimationSystem` contracts; it introduces no second scheduler.

## Resources and ownership

| Resource               | Shared or per instance                                                   | Lifetime                                                                                                                           |
| ---------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `SkeletonDefinition3D` | Shared source node indices and inverse bind matrices                     | Explicitly destroyed after its poses. Construction copies input. Missing inverse binds are identities.                             |
| `SkinWeights3D`        | Shared vertex joint indices, normalized weights, and cached joint bounds | Explicitly destroyed after meshes. Four and eight influences are supported; other influence counts fail.                           |
| `MorphTargets3D`       | Shared position, normal, and tangent deltas                              | Explicitly destroyed after meshes. Construction copies input; absent attributes remain absent.                                     |
| `SpatialAnimationClip` | Shared immutable keyframes and event definitions                         | Owned by normal JavaScript lifetime. Binding creates only per-controller channel indices and sampling scratch.                     |
| `SkeletonPose3D`       | Per-instance references to native joint nodes and cached joint matrices  | Destroying the pose does not destroy its definition, nodes, or attachments.                                                        |
| `MorphWeights3D`       | Per glTF node, shared by that node's primitive meshes                    | Destroyed by the model instance. Different instances have independent weights.                                                     |
| `MeshDeformation3D`    | Per-mesh palette and resource bindings                                   | Borrows geometry, skin, pose, morph targets, and weights.                                                                          |
| `DeformedMesh3D`       | Native renderable node                                                   | Owns its deformation binding and internal render-material proxy. Shared geometry and explicitly supplied material remain borrowed. |

Exposed typed arrays are read-only by contract. They are kept available for backend upload, context recovery, and explicit inspection. Edit morph weights through `set` or `setValues`; mutating the exposed array bypasses invalidation. Static deformation resources are replaced by creating new resources. Ordinary `Geometry3D.update` remains supported when vertex counts still match.

## Skinning and morph order

Matrices are column-major and multiply column vectors. For a renderer model matrix `M`, joint world matrix `J`, and inverse bind matrix `B`, the mesh-local palette is `inverse(M) * J * B`. The shader applies morph deltas first, followed by the weighted skin matrix, followed by `M`. CPU work updates joint matrices and palette values; it never rewrites deformed vertex arrays during rendering.

The glTF skinned mesh node transform is ignored. A `DeformedMesh3D` therefore selects an invertible effective render basis instead of its graph transform: identity for ordinary skinning, or an X reflection when all nondegenerate skin matrices share negative handedness. Its palette cancels that basis. This preserves native front-face handling for a reflected skeleton while allowing a mesh-only zero or negative scale without inversion failure. Nodes attached beneath the mesh still use the ordinary graph transform. Direct callers of `MeshDeformation3D.update` must provide the actual renderer model matrix; a singular matrix is rejected atomically.

Skin matrices are computed from the complete native joint world transform, including intervening non-joint ancestors. Inverse binds address the same joint order as vertex indices. The definition's node indices are resolved independently for every model instance. Joint names are conveniences for lookup; duplicate names require an explicit joint ordinal.

All four or eight influences contribute. Weights must be finite and nonnegative with a positive sum, and a joint cannot have two nonzero contributions to one vertex. Construction normalizes the entire set together. GPU normalization covers float-storage roundoff. Morph target weights may be negative or greater than one; their sum is unrestricted. Tangent deltas have three components and retain base tangent handedness.

The relevant format requirements are the Khronos glTF [skin and joint rules](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#skins) and [morph target rules](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#morph-targets).

## Animation binding

`SpatialAnimationClip` accepts channels containing a source node index, a property, times, flattened values, an item size, and `STEP`, `LINEAR`, or `CUBICSPLINE` interpolation. Translation and scale have three values, rotations four, and morph channels one value per target. Inputs are copied once. Nonnegative strictly increasing times, output sizes, finite values, duplicate node/property channels, and nonzero quaternion keys are validated before binding.

`SpatialModelAnimationTarget` binds native numeric channels using these paths:

| Property      | Path examples                                                                          |
| ------------- | -------------------------------------------------------------------------------------- |
| Translation   | `nodes/3/translation/x`, `nodes/3/translation/y`, `nodes/3/translation/z`              |
| Rotation      | `nodes/3/rotation/x`, `nodes/3/rotation/y`, `nodes/3/rotation/z`, `nodes/3/rotation/w` |
| Scale         | `nodes/3/scale/x`, `nodes/3/scale/y`, `nodes/3/scale/z`                                |
| Morph weights | `nodes/3/weights/0`, `nodes/3/weights/1`                                               |

A controller owns the union of channels its configured sources bind, following the existing native controller contract. Other properties retain their current values and can be written by physics, application code, or separate nonconflicting controllers. The target normalizes rotations and publishes complete morph weight vectors in `animationApplied`, before controller events. Events can therefore inspect the final joint and attachment world transforms. Frame/fixed clock ownership, pause, transitions, seek, looping, and teardown remain the native runtime's responsibilities.

Sampling clamps independently to each channel's first and last key. Exact timestamps use that key. Linear rotation interpolation uses shortest-arc spherical interpolation. Cubic data stores each key's in-tangent, value, and out-tangent; Hermite derivatives are multiplied by segment duration in seconds. Cubic quaternion tangents are neither normalized nor independently sign-flipped. The interpolated quaternion is normalized after the cubic calculation. A cubic curve that produces a zero quaternion is rejected when sampled. These choices follow Khronos [animation interpolation](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#appendix-c-animation-sampler-interpolation-modes).

Use `createSpatialAnimationController` for imported clips. It returns an ordinary `AnimationController` after checking rotation layer contracts. Quaternion override sources align successive contributions to the current layer's accumulated orientation. Before the native layer fold, the spatial target normalizes the quaternion sum and the orientation below, then aligns their hemispheres while preserving source coverage and layer weights. This handles full-turn quaternions, partial layers, and short crossfades across 180 degrees without depending on the previous frame's sign. These are normalized linear blends, not spherical interpolation across layers. The optional `AnimationTarget.animationLayerBlending` hook leaves ordinary scalar targets on their existing arithmetic path. Masks must assign equal weights to all four rotation components; prefixes such as `nodes/3` or `nodes/3/rotation` express this directly. Additive quaternion composition and split rotation masks are rejected. Numeric additive translation, scale, and morph layers retain the native controller's offset semantics. Mask callbacks must be pure. Directly constructing the general controller bypasses these imported-clip checks and leaves custom source/layer correctness to its author.

## Attachments, bounds, and invalidation

`SkeletonPose3D.attach` uses ordinary `Node3D.addChild`. The attachment retains its local transform, inherits the joint hierarchy, and belongs to that hierarchy's lifetime. There is no attachment updater competing with the scene graph or animation target.

At creation or geometry edits, skin resources compute each joint's box over vertices with nonzero influence. At runtime, bounds add sign-aware morph delta ranges, transform those boxes by the current world skin matrices, and union them. Nonnegative normalized skin weights make each resulting vertex a convex combination of points enclosed by the union. The outward rounding allowance uses absolute intermediate magnitudes, palette quantization and active morph operation counts, so it remains conservative when large terms cancel to a small final position. It also covers GPU subnormal flushing. Morph-only bounds use the same signed delta ranges. Morph weights may be negative or greater than one; bounds reject combinations whose conservative intermediate magnitudes can overflow GPU floats. This approach never deforms vertices on the CPU and can be broader than exact skinned bounds.

A pose whose joints share a native scene root caches that root's content epoch. Repeated preparation of another primitive or view returns without rescanning the joints until the hierarchy changes. Reparenting and teardown invalidate that epoch before callbacks; deliberately mixed roots retain full per-joint version checks. Effective basis changes also invalidate the mesh's render revision, so a joint-only reflection updates the retained instance matrix along with the palette.

Individual rendering is the default. Each primitive owns a mutable palette and weight texture. The renderer never copies or transforms the vertex array per pose, camera or shadow pass.

## Sharing pose storage and draws

Use one `PoseAtlas3D` from `@codexo/exojs/spatial/animation` per compatible primitive. For a group of instances of one glTF model in the same scene, enroll matching mesh indices before the first view. Keep the atlases alive for the lifetime of the group.

```ts
import { DeformedMesh3D, PoseAtlas3D } from '@codexo/exojs/spatial/animation';
import type { GltfInstance } from '@codexo/exojs/spatial/gltf';

function groupActors(actors: readonly GltfInstance[]) {
  const groups = new Map<number, PoseAtlas3D>();
  for (const actor of actors) {
    for (const [index, mesh] of actor.meshes.entries()) {
      if (!(mesh instanceof DeformedMesh3D) || !mesh.deformation.skin) continue;
      const group = groups.get(index) ?? new PoseAtlas3D();
      groups.set(index, group);
      group.tryAdd(mesh); // Rejected meshes keep their current rendering path.
    }
  }
  return groups;
}
```

- The first mesh selects geometry, material, skeleton definition, skin weights and optional morph targets by object identity. Four and eight influences, independent signed morph weights, native opaque and cutout materials, PBR and shadows use the existing deformation equations. Culling, reflected winding and pass boundaries can split draws. Custom shaders, blended materials and morph-only meshes stay individual.
- Change playback, events, joint transforms and physics exactly as before. Each character keeps its controller, pose and bounds. Root motion changes world-space palettes. A new deformation version rewrites only that member's row. The backend uploads the enclosing dirty rectangle, so edits at opposite ends may transfer unchanged rows too. Skipped backend versions and context restoration use the retained full image.
- Each RGBA32F row costs `16 * (4 + 4 * jointCount + morphTargetCount)` bytes on the GPU and the same on the CPU. Both dimensions are capped at 2048 texels. Reserve the expected count in the constructor to avoid growth copies. Capacity doubles up to the cap. A full or oversized group returns `false` on new admission. Create a second group if needed. No extra texture slot is used.
- Call `group.remove(mesh)` before moving a live member to another group. Mesh destruction detaches automatically. A changed incompatible material or geometry detaches on the next preparation. Hidden or detached scene nodes retain their rows until explicitly removed or destroyed. The last removal releases storage. Call `group.destroy()` to detach all members and release the binding. Perform membership edits between frames, before preparing views.

See [Moon Rush](../../examples/spatial/moon-rush.ts) ([open in Playground](https://exoridus.github.io/ExoJS/next/playground/?example=spatial/moon-rush)) for switching the same animated group between both paths.

`DeformedMesh3D.hasDeformedBounds` routes this current-pose world envelope into native culling. Joint and ancestor edits within the same scene root invalidate native preparation through its existing content epoch. For deliberately external joint roots, call `mesh.refreshDeformation()` after editing those joints so retained preparation also observes the change. The call refreshes only matrices and state; GPU uploads remain lazy. A second view consumes the same unchanged palette without regenerating it.

## Explicit limits and qualification

Mixed joint handedness does not admit one global front-face correction; the effective render basis uses identity in that case. Skinning can also fold individual triangles through each other. These are geometry properties, not a promise of per-triangle winding repair. Exact CPU triangle picking continues to use authored geometry and does not execute deformation shaders. Resource limits such as texture dimensions remain backend admission checks rather than silent truncation.

Numerical tests in `packages/exojs-spatial/test/deformation/spatial-deformation.test.ts` check analytic palettes with nonidentity mesh transforms, non-joint ancestors, inverse binds, morph-before-skin order, all eight influences, independent instances, signed morph bounds, snapshots, invalid data, and lifetime. `packages/exojs-spatial/test/animation/spatial-model-animation.test.ts` checks native scheduling and events, exact STEP keys, independent sampler ranges, cubic derivative duration, quaternion interpolation, independent playback, masks, and explicit unsupported layer failures. The CPU vertex evaluator in tests is an independent reference and is not part of rendering.
