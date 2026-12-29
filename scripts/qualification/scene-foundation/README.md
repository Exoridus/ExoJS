# ExoJS v0.22 scene foundation candidate

This engineering report accompanies the implementation on `feat/v022-scene-foundation`, based on `next` revision `3f12358929f48409275fb8e584d92b2a05939bb9`. It describes a native 2D foundation candidate, with explicit boundaries for later spatial work. It is not a production 3D renderer, a released compatibility promise, or a physical GPU qualification certificate.

## Review map

| Report                                                         | Contents                                                                                                                                                |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Qualification and exact identities](qualification.md)         | Final runtime/build provenance, installed consumers, unit and CI results, package budgets, corrected defects and remaining acceptance gates             |
| [Matched performance and allocation](performance.md)           | Both complete CPU campaigns, collection-profiler correction, favorable and adverse measurements, memory limits and reproducible commands                |
| [Architecture and spatial handoff](architecture.md)            | Source audit, eight-engine primary research, selected graph, rejected alternatives, API decision matrix, migration and specialized spatial requirements |
| [Transforms and bounds](transforms.md)                         | Authoritative transform storage, lazy owned facade, exact shear conventions, singularity policy, independent scalar oracles and bounds contracts        |
| [Cameras and presentations](views.md)                          | Camera ownership, legacy View compatibility, demand rendering, retained capture identity, input mapping, source selection and VFX integration           |
| [Rendering and resources](rendering.md)                        | Material identity, depth/cull state, GPU resource lifetime, native upload/pass accounting and attachment limitations                                    |
| [VFX compatibility](vfx-compatibility.md)                      | Immutable candidate extraction, bounded field/distortion checks, existing particle dependencies and the EnergyBeam migration                            |
| [Independent transform and graph review](transform-review.md)  | Adversarial lifecycle, ownership, transform and bounds findings and their resolutions                                                                   |
| [Final independent foundation review](final-review.md)         | Effect boundaries, retained subroots, serialization, index admission and reentrant lifetime repair                                                      |
| [Independent renderer review](independent-rendering-review.md) | Backend lifetime, native queue accounting, state restoration and declaration/package checks                                                             |
| [Native examples and visual evidence](native-visuals.md)       | Practical Playground scenarios, exact-runtime capture procedure, observed failures and visual acceptance boundary                                       |
| [Physical hardware campaign](hardware-campaign.md)             | Bounded matched RTX 5070 Ti campaign using the canonical runner, provenance, raw evidence and release qualification rules                               |

The qualification record delivered with the Draft PR identifies exact tested revisions, commands, results, remaining failures and raw evidence. A successful unit test, browser diagnostic or software-renderer capture is not substituted for required CI, human visual acceptance or monitored hardware timing.

## Implemented public usage

Ordinary native drawables can own equipment, labels and effects directly. The same parenting implementation performs admission, rollback, scene/component membership, asset-scope propagation and destruction.

```ts
import { Camera2D, Container as Node2D, RetainedContainer as RetainedGroup, Sprite, View } from '@codexo/exojs/rendering';

const world = new Node2D();
const environment = new RetainedGroup();
const player = new Sprite(playerTexture);
const equipment = new Sprite(equipmentTexture);

world.addChild(environment, player);
player.addChild(equipment);
player.transform.position.set(100, 200);
player.transform.rotation = 25; // Degrees; +90 maps the local +X axis toward screen -Y.
player.transform.setShear(10, 0); // Same tangent-of-degrees basis operation as the legacy skew API.
equipment.position.set(16, 4); // The direct API shares exactly the same state.

const camera = new Camera2D({ center: { x: 320, y: 180 }, size: { width: 640, height: 360 } });
const view = new View({ camera, root: world, viewport: [0, 0, 1, 1] });
context.renderView(view);
```

`Node2D === Container` and `RetainedGroup === RetainedContainer` at runtime. These are aliases for one implementation each. Existing `SceneNode`, `RenderNode`, `Drawable`, `Container` and renderer extensions remain available. No dimension-neutral `Node` or superficial production `Node3D` is exported. A spatial family must share appropriate ownership mechanisms while specializing transforms, geometry, bounds and rendering; the handoff identifies the remaining extraction work explicitly.

The visual operations have separate contracts:

```ts
player.alpha = 0.6; // Modulate each participating drawable independently.
player.modulate = lightColor; // Inherited linear-light colour multiplication.
panel.groupOpacity = 0.6; // Fade the composed subtree once, after its internal blending.
```

Inherited modulation uses resolved mutation-time state and existing partial tint-row updates. It does not force an offscreen capture. Group opacity requires a composed surface. A retained transform boundary remains a separate optimization. Custom renderers use `getRenderTint()` to participate in inherited modulation and retain `tint` for authored local values.

Independent presentations borrow cameras and roots while owning their presentation configuration:

```ts
const left = new View({ camera: firstCamera, root: world, viewport: [0, 0, 0.5, 1] });
const right = new View({ camera: secondCamera, root: world, viewport: [0.5, 0, 0.5, 1] });

context.renderView(left);
context.renderView(right);
```

The scene simulation remains outside those draws. Camera update is deduplicated by camera identity. Offscreen demand views borrow an application-owned RenderTexture destination, retain their last image, and render again on tracked native changes or an explicit `requestRender()`. Input conversion is explicit per View; automatic multi-presentation widget capture/focus is not implemented.

## Migration decisions requiring review

The consequential graph change is that a Sprite is now also a Container. Type-based searches and extension code that treated every Container as geometry-free must account for drawable parents. Parent geometry is first within its own scope; the parent's authored `zIndex` orders the entire subtree among siblings. Reparenting preserves local coordinates.

Drawable subclasses also inherit Container's width/height accessors. The isolated VFX compatibility check identified `EnergyBeam.width`, an authored beam-thickness field, as one concrete migration: its owner must choose a distinct thickness name or an explicit accessor override. The field/distortion contracts passed their bounded checks; this does not claim that the full independent VFX candidate already compiles against the foundation.

Serialization writes version 5 and reads versions 4 and 5. Existing class tags remain unchanged. Version 5 carries drawable children, canonical shear fields and inherited visual properties. Legacy `skewX`, `skewY` and `setSkew` remain deprecated aliases with unchanged coefficients. Custom composite serializers declare when they own child serialization.

Camera pose/projection moved to Camera2D. Existing View constructors, follow/shake APIs and convenient pose properties delegate to the same camera state. Existing protected View hooks remain supported with an owned camera. View subclasses reject the newly introduced camera-borrowing option; shared custom projections use a Camera2D subclass with ordinary Views. Mutable render passes still have one pipeline owner; camera sharing does not authorize sharing pass instances.

Mesh materials retain legacy always-pass depth writes and add an optional immutable depth/cull descriptor. Renderer compatibility can use nominal symbols, while existing built-in families retain validation. Historical upload statistics remain historical: corrected counters do not retroactively repair old measurements.

## Remaining production boundaries

The candidate retains native 2D math, the compact 36-byte transform/tint record, the existing painter optimizer and optional package boundaries. It does not add spatial imports, PBR, spatial physics, a second lighting manager, a universal transform, automatic dimensional conversion or a general render-graph compiler.

Future spatial rendering still needs a truly dimension-neutral lifecycle/component host, specialized Transform3D and Bounds3D implementations, XYZ geometry/layout contracts, spatial cameras and visibility, depth-aware phase ordering, explicit shared depth/color publication, spatial material validation and presentation-aware input ownership. A texture bridge can reuse current view/target infrastructure; it cannot preserve arbitrary cross-subtree depth relationships. These are engineering requirements for the next implementation, not capabilities inferred from generic names.
