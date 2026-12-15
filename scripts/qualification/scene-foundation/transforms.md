# Specialized 2D transforms and bounds

## Source audit and selected representation

[`SceneNode`](../../../src/core/SceneNode.ts) already has separate translation, rotation, scaling and origin dirty bits, cached sine/cosine, lazy local matrices, parent-version checks for render-relative matrices, and a separately cached true-world composition across retained groups. Its mutations stamp orthogonal transform revisions rather than indiscriminately invalidating content. [`RetainedContainer`](../../../src/rendering/RetainedContainer.ts) intentionally keeps descendant render matrices group-relative and applies its own matrix during playback. These mechanisms remain authoritative.

The selected [`Transform2D`](../../../src/core/Transform2D.ts) is a stable access object created on the first `node.transform` read. Position, scale and origin are the exact existing observable vectors; scalar properties use the node's existing state and invalidation. An untouched node pays one nullable field and does not allocate a transform access object. There is no externally supplied transform constructor option, duplicated state, per-frame forwarding pass, second matrix cache, or spatial math dependency. The class constructor is private; an internal factory is used only when the owner first exposes its transform. This also preserves a private constructor in emitted declarations instead of stripping it into an accidental public zero-argument constructor.

| Alternative                              | Benefit                                                                                           | Cost or limitation                                                                               | Decision                                   |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------ |
| Existing inline state only               | Existing fast mutation and compact layout                                                         | Transform operations are mixed with lifecycle, collision and rendering concerns                  | Preserve as internal authoritative storage |
| Eager transform object owning all values | One independently understandable storage owner                                                    | Every node pays an object; moves dirty propagation and subclass hooks; invasive performance risk | Do not impose on ordinary 2D nodes         |
| Lazy stable access object                | Discoverable specialized API, explicit world-coordinate queries, unchanged fast direct properties | First access allocates one object; access through it adds an owner check                         | Implement                                  |
| Universal 2D/3D transform with mode      | One apparent API                                                                                  | Ambiguous scalar rotation and parent semantics; spatial storage or branches in ordinary 2D       | Reject                                     |
| Caller-injected mutable transform        | Apparent sharing                                                                                  | Ambiguous ownership, invalidation and teardown                                                   | Reject                                     |

`transformDimension` is a prototype getter with the literal type `'2d'`; it allocates no instance field. It identifies the current specialized family and does not imply a shipped spatial hierarchy. Hierarchy admission remains responsible for combining dimensional identity with nominal runtime validation.

## Public API

```ts
const hero = new Sprite(texture);
hero.transform.position.set(100, 200);
hero.transform.rotation = 45;
hero.transform.scale.set(2, 1);
hero.transform.origin.set(8, 12);
hero.transform.setShear(10, -5);

// Direct authoring conveniences refer to that same authoritative state.
hero.position.set(100, 200);
hero.rotation = 45;
hero.shearX = 10;
hero.shearY = -5;

const worldPoint = new Vector();
const worldMatrix = new Matrix();
hero.transform.toWorld(12, 4, worldPoint);
hero.transform.toLocal(worldPoint.x, worldPoint.y, worldPoint);
hero.transform.getWorldMatrix(worldMatrix);
```

Matrix and coordinate queries require output storage. They do not expose mutable cached matrices. `getLocalMatrix(out)` synchronizes pending native property bindings before copying the local-to-parent matrix. `getWorldMatrix(out)`, `getInverseWorldMatrix(out)`, `toWorld` and `toLocal` resolve true world coordinates through retained boundaries. Singular inverse queries, unrepresentable results and unsupported numerical ranges throw `RangeError` before changing the output. A retained transform access object releases its owner on node destruction and rejects subsequent access.

`origin` is a pivot in local units. A drawable's geometry-relative `anchor` still derives its origin from geometry; it does not move into the general transform contract. `zIndex` remains painter ordering and is unrelated to coordinate depth.

## Exact shear and rotation convention

The new names preserve the existing tangent-angle mathematics, including its basis-axis naming. Let `p` be a local point, `o` the origin, `t` the position, `sX/sY` the scales and `hX = tan(shearX * pi / 180)`, `hY = tan(shearY * pi / 180)`. The local-to-parent map is:

```math
p_parent = R(-rotation) * [[sX, hY], [hX, sY]] * (p - o) + t
```

The angles are degrees. At zero rotation, positive `shearX` tilts the local X basis toward +Y: `(x, y)` gains `tan(shearX) * x` in Y. Positive `shearY` tilts the local Y basis toward +X: `(x, y)` gains `tan(shearY) * y` in X. This is the preserved ExoJS convention, not CSS `skewX` axis naming. The old X/Y prose described the opposite axes; the implementation and regression fixtures establish the actual behavior. No coefficient or sign was changed to make the rename look more conventional.

Positive node rotation maps local +X toward -Y at unit scale and zero shear. In screen coordinates where +Y points down, that appears counterclockwise. `Matrix.rotate` retains its existing general matrix convention; this change does not reinterpret existing rotations. `Matrix.combine(parent)` computes `parent * this` with column-vector coordinates, so a child's local map is applied before its parent's. Its documentation now states the actual pre-multiplication order.

The linear determinant before rotation is `sX * sY - hX * hY`. Zero determinant prevents a unique inverse. Explicit inverse queries check each synchronized ancestor's authored linear basis as well as the final matrix: composition can round a rank-deficient transform into a matrix with a tiny nonzero determinant, but cannot restore its mathematical rank. This check is an additional allocation-free ancestor walk on `toLocal`/`getInverseWorldMatrix`; forward queries, construction, mutation and rendering do not pay for it. No epsilon-to-identity substitution is applied. When determinant arithmetic underflows, becomes subnormal or overflows, explicit inverse queries try power-of-two normalization and verify that it preserves every original coefficient. Independent `1e-200` and `1e200` diagonal cases have finite inverse coefficients and now pass through that fallback. Ordinary finite cancellation to zero is not normalized into an apparent inverse. Mixed exponents that lose coefficient information during normalization, nonfinite coefficients, a still-subnormal normalized determinant and unrepresentable inverse results raise a numerical-range error. A coordinate sum that becomes an unresolved zero through multiplication underflow also fails before output is written. This is a bounded double-precision contract, not arbitrary-magnitude arithmetic; finite input alone does not guarantee a supported inverse. Tangent angles near odd multiples of 90 degrees produce extremely large coefficients. Existing angle behavior is preserved without clamping or silently changing the transform.

`setShear(x, y)` updates both coefficients' authored angles with one dirty notification. Repeating unchanged values does no work. `skewX`, `skewY` and `setSkew` remain deprecated aliases to the same state, preserving animation bindings and existing call sites.

## Persistence and authoring compatibility

The candidate writes scene/prefab format 5 and canonical `shearX`/`shearY` fields. The version change also marks drawable parenting and inherited visual modulation, which an older reader cannot safely reconstruct. Version-4 documents remain readable: the reader accepts legacy `skewX`/`skewY`, preferring a valid finite canonical value when both spellings are present and falling back to a valid legacy value. Malformed values still follow the existing validated-reader policy. Re-exporting a version-4 document emits format 5 and canonical fields; an older runtime rejects that newer version instead of silently dropping transformed children or visual state.

The direct setters remain suitable scalar targets for tweens, animation tracks and reactive bindings. JSX maps its canonical shear props to those setters and retains the compatibility props. Core exports preserve existing class identities; there is no replacement compatibility subclass.

## Bounds contracts and allocation removal

| Query or resource               | Coordinate contract                                              | Changed behavior                                                                |
| ------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `getLocalBounds()`              | Untransformed geometry/layout extent                             | Preserved; readonly borrowed result                                             |
| `getBounds()`                   | Current render-transform space; group-relative under retention   | Leaves describe geometry; drawable parents now aggregate visible descendants    |
| `_getWorldBounds()`             | True world geometry envelope for collision/query consumers       | Preserved; leaf geometry is transformed directly to avoid double-AABB inflation |
| `RenderNode._getRenderBounds()` | Subtree rendering envelope before pass-specific effect expansion | Preserved separately from collision geometry                                    |
| `Bounds`                        | Accumulator in the caller's chosen coordinate space              | Its materialized `Rectangle` is now allocated only on first `getRect()`         |

[`Bounds`](../../../src/math/Bounds.ts) previously allocated a `Rectangle` and its owned vector/size state in every constructor, even when only accumulation or destruction occurred. The candidate removes that work for unqueried accumulators. Its `getRect()` remains stable and owned by the accumulator once requested. `isEmpty` distinguishes the reversed-infinity empty sentinel from a valid zero-area point. Empty `getRect()` output retains the previous sentinel instead of silently turning emptiness into a zero-size object at the origin.

The current baseline's [`Rectangle.transform`](../../../src/math/Rectangle.ts) already uses scalar four-corner calculations and has no temporary vector writes. That implementation remains unchanged. A transformed rectangle is an exact affine AABB; lifting an already aggregated AABB through a second rotation can be conservative rather than minimal, which is an existing deliberate retained-group tradeoff. This assignment does not claim an incremental bounds tree or a new spatial bounds representation.

## Correctness and measurement

The focused `transform-2d` suite uses a scalar point oracle: subtract origin, apply the authored basis, rotate the resulting point, then translate. Nested references apply those point operations independently at each level, without using engine matrix multiplication, inversion or bounds code. Cases cover reflection, nonuniform scaling, both shear angles, rotation, origin, parent-only changes, retained boundaries, alias identity, demand bindings, unchanged mutations and singular inverse rejection. The accumulator suite compares transformed bounds to separately enumerated corner extrema and protects zero-area/empty distinctions, stable result ownership and lazy destruction. Serialization tests protect canonical format-5 writes, legacy shear-field reads and invalid input handling.

The native Playground's **Transform & Bounds Workshop** uses the same public transform access on a textured ship that directly owns sensor equipment and a nested lamp. Four native controls expose rotation, shear, reflected/singular scale and origin offset. The ordinary/retained group switch reparents the same assembly between equivalently authored transform boundaries. A separate scalar point implementation draws reference corners and reports the maximum matrix-point and AABB discrepancies. The world geometry AABB is distinct from the subtree's render-space envelope; lifting a retained group's aggregate rectangle is visibly conservative. A pointer hit is mapped back to ship-local coordinates using `transform.toLocal`. The example's overlays are diagnostic explanations, not GPU timing evidence or a substitute for pixel fixtures.

Actual Playground inspection exposed the rounded-singularity case above. Two independent regressions first failed for ordinary and retained parents; both require inverse rejection after rotated composition and when the singular basis belongs to an ancestor. The repaired implementation passes those cases while preserving the near-singular finite case. A focused rerun of transform access, existing scene transforms and callback ownership passed three files and 61 tests. The original failed evidence remains part of qualification. A separate independent review then reproduced underflow and overflow in raw determinant arithmetic. Two exact diagonal-reference tests first failed. The review then caught nonzero subnormal determinants producing about 19% scale error and a silently underflowed point result; three further cases first failed before repair. The resulting 20-case transform suite uses relative magnitude assertions so zero cannot incorrectly pass as close to `1e-200`. The legacy `Matrix.getInverse` and all renderer/GPU matrix calculations remain unchanged.

The existing canonical `scene-graph` harness now includes translation, rotation/scale, shear, ordinary/retained parent-motion world queries, and leaf construction/destruction. Those cells use baseline-compatible calls so the same harness can compare both runtimes. The existing instance-cost runner adds `SceneNode`, materialized `Bounds`, and a capability-guarded `Sprite:transform` cell. These remain diagnostics under the established harness, not a second benchmark system.

Initial isolated residency diagnostics used Node 24.22.3, explicit GC, 100,000 accumulators and 20,000 sprites. Unqueried Bounds measured 376.38 to 136.07 retained bytes per instance; an unqueried Sprite measured 2923.37 to 2691.23 bytes. Accessing the candidate Sprite's transform added approximately 32.70 bytes. These are source-stage diagnostic observations, before the final integrated candidate is frozen. They measure retained heap, not allocation traffic, GC latency or physical GPU performance. Final qualification must re-run the same harness over both exact runtime identities and separately compare materialized bounds; an unqueried baseline is not a valid reference for a queried candidate.

The first `pnpm perf` attempts failed before executing workloads because the tsx CLI's IPC pipe was denied in the environment. The same canonical runner was subsequently launched with `node --import tsx scripts/perf.ts`; its child runtime flags and workloads were unchanged. Failed launch records are retained with the diagnostic evidence.

## Physics and skeletal animation integration

The existing [PhysicsBinding](../../../packages/exojs-physics/src/binding/PhysicsBinding.ts) and [Collider.boxFromBounds](../../../packages/exojs-physics/src/Collider.ts) now read `shearX`/`shearY`, and their diagnostics and guides use shear terminology. Their dimensional restrictions are preserved: a body-driven binding requires a rigid parent transform and positive finite node scale with zero shear. This assignment does not reinterpret a sheared visual quad as a supported rigid-body shape.

[Skeleton.placeNode](../../../packages/exojs-skeleton/src/Skeleton.ts) uses `setShear` for the same affine decomposition it previously authored through `setSkew`. Its comment now states the actual X-basis-toward-positive-Y convention. Sprite animation, scalar rotation, skeleton-space matrices, socket ownership and pose caching retain their existing algorithms.

The named physics binding, interpolation, body-component, world and scene-composition suites plus skeleton, pose-stability and pose-cache suites passed 192 tests across eight files. Both package source and test TypeScript checks passed. Core retains explicit tests of the deprecated skew aliases; package fixtures use the canonical shear contract so integration no longer depends on those aliases.

## Primary architecture references and implications

- [Godot Node](https://docs.godotengine.org/en/stable/classes/class_node.html) owns hierarchy and lifecycle; [Node2D](https://docs.godotengine.org/en/stable/classes/class_node2d.html) and [Node3D](https://docs.godotengine.org/en/stable/classes/class_node3d.html) expose specialized transform families. The useful lesson is shared structural ownership with dimensional semantics kept explicit. ExoJS additionally requires rejection of incompatible transform hierarchies at its own admission boundary; copying Godot's base name alone would not satisfy that requirement.
- [Godot Transform2D](https://docs.godotengine.org/en/stable/classes/class_transform2d.html) distinguishes general affine inversion from inversion assuming an orthonormal basis. ExoJS's facade always respects nonuniform scale and shear and reports exact singularity explicitly.
- [Godot SpriteFrames](https://docs.godotengine.org/en/stable/classes/class_spriteframes.html) shares animation-frame resources between its 2D and 3D animated sprite nodes. ExoJS can similarly share texture/frame/animation resources while specializing the eventual spatial node and renderer.
- [PixiJS scene objects](https://pixijs.com/8.x/guides/components/scene-objects) distinguish local and global bounds and expose an explicit bounds-area override. This supports precise coordinate contracts, but does not justify replacing ExoJS's separate logical/render envelopes with one ambiguous box.
- [PixiJS render groups](https://pixijs.com/8.x/guides/concepts/render-groups) group instructions and apply group transforms and modulation together. Its guide also cautions against excessive grouping. ExoJS's existing retained transform, fragment and barrier behavior therefore remains a specialized capability rather than a mandatory cost on every node.

These primary references were read on 2026-12-09. External approaches informed the comparison; none establishes a performance result for ExoJS.

## Handoff for a future spatial implementation

Reuse the ownership, invalidation, resource and facade principles, not the two-dimensional representation. A future `Transform3D` needs explicit vector/quaternion conventions, a full affine world basis that can preserve hierarchy-induced shear, an unambiguous singular inverse policy, and dimension-specific dirty/upload storage. Nonuniform parent scale followed by child rotation must not be reduced to a lossy rotation-plus-diagonal-scale decomposition. No public 3D shear properties are required to preserve that composed affine matrix.

Keep the current eight-float transform row plus four-byte tint row unchanged: 32 + 4 bytes, with separate transform/tint mutation channels. Spatial matrices, volumes and quaternions must not become reachable through ordinary 2D imports. Shared sprite animation and resource state is a resource/lifecycle concern; spatial geometry, bounds, visibility, camera projection and transform packing require qualified specialized implementations. This candidate does not ship `Transform3D`, `Bounds3D` or a production spatial node family.
