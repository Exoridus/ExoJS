# Spatial API and package architecture alternatives

## Status

This is a design comparison grounded in ExoJS revision `cedc958828a39bbb8fcebd88dfae169e0a5e6907`. Code marked **proposed** is illustrative TypeScript, not an implemented or exported API. Names such as `SpatialScene`, `SpatialView`, `SpatialSprite` and `SpatialPass` describe roles; they do not choose a production package name or promise those class names. The executable experiments have their own isolated API and must not be confused with these sketches.

The key compatibility constraint is structural: [`SceneNode`](../../../src/core/SceneNode.ts) has affine transforms, and `Component`, `NodeSerializer`, renderer bindings and interaction all refer to the current node family. A new spatial graph cannot inherit those contracts without either paying their existing representation costs or changing their meaning. Conversely, a specialized spatial renderer need not duplicate `Application`, native assets, scene systems, output processing or UI.

## Alternatives

| Alternative                                                  | Consumer experience                                                                         | Reuse and 2D overhead                                                                    | Limits and migration risk                                                                                                                                                                                           |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Existing tile/display projection only                        | `TileProjection` and ordinary nodes remain sufficient for isometric maps                    | Already implemented; no spatial dependency                                               | Fixed display projection, painter-order limitations, no true camera pitch/yaw or depth intersections                                                                                                                |
| Optional projection helpers writing ordinary 2D nodes        | A camera/projector maps points to sprite position/scale; gameplay stays familiar            | Reuses complete 2D submission path; overhead only for projected objects                  | Correct for point billboards under stated limits. Arbitrarily tilted perspective quads cannot be represented by one affine sprite transform; CPU projection also loses clip-space w/depth unless carried separately |
| Extend every existing node with z/quaternion/mat4            | One apparent scene graph and naming surface                                                 | Reuses traversal conceptually                                                            | Imposes storage/dirty/dispatch complexity on 2D nodes, conflicts with `rotation`/skew/origin/zIndex, expands serializer/input/physics contracts; reject as the starting point                                       |
| Opt-in spatial state on selected existing nodes              | Familiar nodes gain a spatial component or transform mode                                   | Can allocate lazily; existing lifecycle can remain                                       | Every transform consumer needs mode semantics; mixed parent chains and bounds are difficult; branch costs and two-transform confusion need measurement                                                              |
| Dedicated spatial nodes and scene owned by an ExoJS scene    | Spatial transform/visibility semantics explicit; native UI and application remain unchanged | Share backend resources, assets, clock and pass orchestration; preserve compact 2D nodes | Separate graph requires explicit component/serialization/input bridging; cannot claim full existing node API compatibility                                                                                          |
| Dedicated spatial subtree presented through one 2D view node | A 2D hierarchy contains a composited spatial viewport                                       | Strong containment and ordinary 2D overlay/painter behavior                              | Offscreen color/depth allocation and resolve cost; external 2D nodes cannot intersect inside its depth buffer without becoming spatial content                                                                      |
| Independent spatial renderer/application                     | Familiar for a standalone 3D library                                                        | Easy initial isolation                                                                   | Duplicates devices, resource caches, texture lifetime, clocks and UI bridge; reject as production direction unless a concrete incompatibility makes shared native ownership impossible                              |

A progressive architecture can combine dedicated spatial data with an explicit composition boundary: projection-only objects and depth-tested sprites/meshes share spatial cameras, transforms and picking within the optional spatial domain, while existing 2D scenes retain their own graph and submission path. Whether the spatial domain renders directly into a compatible host target or through an offscreen `SpatialView` should be an explicit, measured strategy. It is not necessary to force all content into one graph to share the expensive GPU infrastructure.

## Package boundaries

The current package is already organized as optional runtime subpaths, with [`Extension`](../../../src/extensions/Extension.ts) descriptors installing renderers/assets/serializers only on an application that lists them. The extension descriptor has no device resources; factories and install closures own per-application state. That is the appropriate pattern if a supported spatial runtime emerges.

Three packaging choices remain open:

| Choice                                                          | Advantages                                                                                      | Costs                                                                                                                  |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Optional subpath within the Core distribution                   | Familiar import style; one version/lifetime model; shared native SDK                            | Published tarball includes optional files; release/build policy expands; entry must stay unreachable from root imports |
| Separate optional package depending on Core/renderer SDK        | Explicit dependency and independent byte budget; content importer can be another optional entry | Compatibility matrix and versioning across SDK changes; duplicate Core copies must be prevented by package constraints |
| Experimental repository-only directory until the API stabilizes | No public compatibility promise; source/qualification can evolve freely                         | Consumers must deliberately opt into research code; no shipping feature claim                                          |

Use the third choice for this investigation. Choose between the first two only after backend seams, actual bundle retention and ownership tests are stable. Keep glTF parsing, skinning, advanced materials and spatial lighting independently importable where they have distinct costs. An application importing only the current `Application` and `Sprite` must not retain spatial math, depth resources, shader variants or importer code.

## Transform and coordinate contracts to settle first

Existing `rotation` is a single 2D angle, `zIndex` is painter order, and the current `Matrix` is affine. Do not reinterpret any of them. Spatial transforms need a declared handedness, up axis, angle units, matrix multiplication order, quaternion component order and local/world convention. A practical glTF-facing default is right-handed with +Y up, but a ground-plane game may use XY plus elevation; the adapter must state that mapping instead of changing gameplay units. This document does not select the final convention for all APIs.

`project` should return screen coordinates plus depth and visibility/clip status. `unproject` requires a depth or surface; screen x/y alone does not determine one 3D point. `rayFromScreen` plus `intersectPlane` is clearer for ground-plane input. All methods need a target viewport/resolution contract and optional output objects for allocation-free repeated use. Near-plane crossing must produce valid clipping or an explicit unsupported result, never infinities written into native sprite transforms.

Separate `screenPixels` and `worldUnits` where behavior differs: line thickness, sprite sizing, billboard scale, snapping and interaction tolerances. An orthographic spatial camera still has 3D orientation, depth and clipping; it is not the existing 2D `View` with a different zoom value.

## Usage sketches

### 1. Existing 2D application remains unchanged

This uses current APIs. The application adds no spatial extension, depth target or spatial node storage.

```ts
import { Application, Scene, Sprite, Texture } from '@codexo/exojs';

class GameScene extends Scene {
  private hero!: Texture;

  override async load(): Promise<void> {
    this.hero = await this.assets.load({ type: Texture, source: 'hero.png' });
  }

  override init(): void {
    this.addChild(new Sprite(this.hero).setPosition(160, 120));
  }
}

const app = new Application({
  scenes: { GameScene },
  canvas: { width: 960, height: 540, mount: document.body },
});

await app.start(GameScene);
```

The relevant existing contracts are [`Scene`](../../../src/core/scene/Scene.ts), [`ApplicationAssets`/scene asset scopes](../../../src/assets/ApplicationAssets.ts) and [`Sprite`](../../../src/rendering/sprite/Sprite.ts). A future optional feature must preserve this program's source, retained module graph and execution path.

### 2. Existing isometric mapping, before any new spatial API

This uses current `TileProjection` methods. An actor can remain a sprite; the game stores its unprojected position. Elevation here is an artistic screen offset, with no depth-buffer claim.

```ts
import { TileProjection } from '@codexo/exojs/tilemap';

const projection = new TileProjection({
  orientation: 'isometric',
  tileWidth: 64,
  tileHeight: 32,
});

const actor = { groundX: 96, groundY: 64, elevationPixels: 12 };
const displayed = projection.logicalToPixel(actor.groundX, actor.groundY);
hero.setPosition(displayed.x, displayed.y - actor.elevationPixels);

// First invert the ordinary parent/View transform of the pointer.
const logical = projection.pixelToLogical(pointerInMap.x, pointerInMap.y);
const cell = projection.pixelToTile(pointerInMap.x, pointerInMap.y);
```

This is sufficient for fixed isometric presentation with deliberate painter ordering. A bridge that must visually intersect objects needs the hybrid path; assigning a different `zIndex` cannot split a sprite by geometry depth.

### 3. Perspective 2.5D game with 2D simulation

**Proposed.** The spatial presentation is scene-owned and uses the existing rendering context/backend. The simulation remains in ground coordinates. No new physics dependency is implied.

```ts
// Proposed types, intentionally no production package specifier.
import { SpatialScene, PerspectiveCamera, SpatialSprite, SpatialPass } from './proposed-spatial';

class GroundGame extends Scene {
  private readonly world = new SpatialScene();
  private readonly camera = new PerspectiveCamera({ fovYDegrees: 45, near: 0.1, far: 250 });
  private readonly pass = new SpatialPass(this.world, this.camera);
  private hero!: SpatialSprite;

  override init(): void {
    this.track(this.world);
    this.track(this.pass);
    this.hero = this.world.add(new SpatialSprite(heroTexture, { facing: 'axis-y' }));
    this.camera.position.set(12, 10, 16);
    this.camera.lookAt(0, 0, 0);
  }

  override update(): void {
    // Explicit mapping: logical (x, y) -> spatial (x, elevation, z).
    this.hero.position.set(actor.groundX, actor.elevation, actor.groundY);
  }

  override draw(context: RenderingContext): void {
    this.pass.render(context);
  }
}
```

The sketch's ownership calls express the existing tracked-resource pattern; exact constructors and registration are undecided. The spatial renderer must borrow `context.backend` and restore host pass/state contracts. It must not create another canvas/device. `SpatialPass` owns its backend realizations, while `SpatialScene` owns nodes and borrows asset data according to explicit resource claims.

### 4. Spatial sprite population and picking

**Proposed.** Projection-only and hybrid modes share the camera/placement contract but differ in their submission/depth strategy. The alpha mode is explicit because it determines depth writes and sorting.

```ts
const grove = new SpatialScene();
const camera = new OrthographicCamera({ verticalSize: 24, near: 0.1, far: 160 });
const trees = new SpatialSpriteBatch(treeAtlas, {
  capacity: 10000,
  facing: 'axis-y',
  alphaMode: 'mask',
  alphaCutoff: 0.5,
});
grove.add(trees);

trees.set(0, {
  position: [3, 0, 7],
  size: [1.5, 3],
  frame: 'pine',
});

camera.rayFromScreen(pointer, viewport, ray);
const hit = grove.pick(ray, { alpha: 'bounds' }, pickResult);
if (hit !== null) {
  selection.set(hit.object, hit.instanceIndex);
}
```

A population API is an alternative to thousands of individually authored nodes, not a mandatory second scene graph. It needs stable instance identities, dirty ranges, ownership and hit-result semantics. In `BLEND` mode, globally correct transparent ordering may require reordering/splitting batches. Atlas sharing is useful but does not remove that constraint. An alpha-aware pick requires a defined CPU alpha source or GPU picking pass; the cheap bounds policy must be clearly named.

### 5. Bounded native 3D scene

**Proposed.** This sketch illustrates a static indexed-mesh capability. It does not imply a complete glTF material ecosystem, shadows, skinning or PBR.

```ts
const world = new SpatialScene();
const camera = new PerspectiveCamera({ fovYDegrees: 55, near: 0.1, far: 100 });
const material = new SpatialMaterial({
  shading: 'unlit',
  baseColor: crateTexture,
  alphaMode: 'opaque',
  cull: 'back',
});
const crates = new MeshInstances(crateGeometry, material, { capacity: 2000 });
world.add(crates);
crates.setTransform(0, transform);

const pass = new SpatialPass(world, camera, {
  depth: { test: 'less', write: true },
});
pass.render(context);
```

For an initial public design, expose depth policy primarily through material/render phase defaults, not by requiring each game author to configure raw depth state. Low-level overrides belong in the renderer SDK or advanced material contract. The explicit state in this sketch makes the research semantics visible. Geometry identity, material identity, sampler state, shader variants and instance pose storage form the batching key; two meshes sharing only a texture are not automatically one instanced draw.

### 6. Spatial content with native UI and existing 2D overlays

**Proposed spatial portion; current UI composition principle.** `Scene.ui` stays screen-fixed and is still composed by the application after the scene draw hook. Ordinary world overlays rendered below should declare whether they are painter content or spatial geometry; the example chooses painter content.

```ts
class HybridScene extends Scene {
  private readonly spatial = new SpatialPass(world, camera);
  private readonly annotations = new Container();

  override init(): void {
    this.track(this.spatial);
    this.addChild(this.annotations);
    this.ui.addChild(nativeHud);
  }

  override draw(context: RenderingContext): void {
    this.spatial.render(context);
    context.render(this.annotations);
    // Scene.ui is composed automatically; do not draw it a second time.
  }
}
```

For arbitrary embedding inside a 2D hierarchy, a proposed `SpatialView` could render its world into an owned color/depth target and expose one native composited drawable. That creates an explicit painter boundary with predictable masking/filter behavior. A 2D sprite drawn before or after it cannot partially occlude a mesh inside the view's private depth domain. To participate in those intersections, it must be represented as spatial sprite content in the same pass. Offscreen isolation costs target memory, a resolve/composite and potential bandwidth; measure that choice against direct pass composition.

### 7. Asset definition without a parallel loader

**Proposed resource types, current asset definition pattern.** A separate factory supplies a decoder when stateful dependency work is needed.

```ts
app.assets.define(SpatialSceneAsset, {
  type: 'spatial-scene',
  extensions: ['spatial.json'],
  parser: spatialSceneParser,
  version: 1,
  decode: (document, context) => decodeSpatialScene(document, context),
  dispose: asset => asset.destroy(),
});

const source = await scene.assets.load({ type: SpatialSceneAsset, source: 'levels/courtyard.spatial.json' });
const instance = source.instantiate();
```

The decoder must obtain textures/geometry through `context.dependencies`; it should not fetch them through a second network/cache path. The asset remains a shared description, and `instantiate()` creates independent mutable scene state. Registration alone must not allocate a depth target or compile a spatial pipeline. If a separate graph is chosen, keep its document type separate from current Scene/Prefab v4 until a deliberate migration contract exists.

## Compatibility choices that are expensive to reverse

| Choice                                                     | Why it is costly                                                                                     | Recommended boundary before commitment                                                                       |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Reinterpreting `zIndex` as depth                           | Changes sorting, serialized documents, UI and existing games                                         | Preserve it as painter order; use distinct spatial position/depth policy                                     |
| Changing `SceneNode.rotation` to a quaternion              | Breaks numeric tweens, scalar animation tracks, physics bindings and authored scenes                 | Dedicated spatial orientation with explicit adapter                                                          |
| Mixed 2D/spatial parent transforms                         | Every bounds, hit-test, serializer, attachment and dirty-propagation consumer needs conversion rules | Use a clear plane/view boundary; evaluate shared lifecycle separately                                        |
| Publishing one material type for sprite and mesh semantics | PMA, normals, lighting, vertex layouts and alpha/depth policy become difficult to evolve             | Shared shader/resource foundations, specialized material contracts where necessary                           |
| One renderer order for UI and spatial transparency         | Painter order and depth-sorted transparency impose incompatible constraints                          | Explicit opaque/masked, transparent, painter and UI phases                                                   |
| Persisting prototype data as a public schema               | Later fixes require migrations and importer compatibility                                            | Keep experimental JSON unexported; use versioned native document contracts only after requirements stabilize |
| Making device ownership implicit                           | Cross-application caches and stale recovery handles become hard to diagnose                          | One backend owner per realization; immutable source data can be shared deliberately                          |

## Proposed acceptance criteria for an eventual public API

An unchanged 2D application should retain byte-identical selected runtime content after normalization of truthful build metadata, allocate no spatial transform/depth resources, and traverse the same path. A spatial-only import should not force advanced materials, glTF parsing, skinning or volumetric VFX. A mixed scene must preserve screen-space UI input and painter semantics while documenting which content shares depth. Multiple cameras, render textures, disposal and loss/recovery must be explicit ownership tests, not inferred from a single screenshot.

Projection-only content should retain a valid route into hybrid rendering through shared coordinates/cameras/assets, but it need not retain the same low-level batch implementation. A sprite projected on the CPU and a depth-tested perspective quad have different interpolation and clipping needs. API continuity is useful when it preserves meaning; performance equivalence still needs matched measurements.

The preferred design hypothesis is therefore an optional spatial domain sharing native renderer foundations and application services, with specialized submission and explicit composition. The experiments decide whether that hypothesis earns a production milestone. The current research does not justify converting ExoJS into a general-purpose 3D engine or expanding the stable public API.
