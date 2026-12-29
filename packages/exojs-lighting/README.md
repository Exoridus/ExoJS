# @codexo/exojs/lighting/2d

Three 2D lighting models for ExoJS: per-sprite forward lighting, shadowed frame lightmaps, and radiance-cascade light propagation. Lights are scene nodes; occluders describe the geometry that blocks them.

Start with [2D lighting](https://exoridus.github.io/ExoJS/guide/effects/lighting/). For spatial lights, use `@codexo/exojs/lighting/3d` and the [spatial lighting contract](../../docs/architecture/advanced-lighting-integration.md).

[Runtime modules and adapters](../../docs/README.md#packages)

## Install

```sh
npm install --save-exact @codexo/exojs
```

This module ships inside Core and exposes directly constructed systems, not a `lightingExtension` descriptor.

## Start with a scene-owned lightmap

```ts
import { Color, Scene } from '@codexo/exojs';
import { Graphics } from '@codexo/exojs/rendering';
import { LightmapLighting, PointLight } from '@codexo/exojs/lighting/2d';

export class LitScene extends Scene {
  override init(): void {
    const floor = new Graphics();
    const lamp = new PointLight({ radius: 300, color: new Color(255, 190, 100) });

    // Takes its application and scene from the registry; the lamp joins it on its own.
    this.systems.add(new LightmapLighting({ ambient: new Color(25, 25, 35) }));
    floor.fillColor = Color.white;
    floor.drawRectangle(0, 0, this.app.width, this.app.height);
    lamp.setPosition(this.app.width / 2, this.app.height / 2);
    this.root.addChild(floor, lamp);
  }
}
```

Register and start `LitScene` in an `Application`. Construct host-bound lighting in `init`, not in a field initializer that accesses `this.app` before attachment. Pass `scene: this`: the application's frame slot is shared by every scene, and a bound system installs its passes there only while its scene is active, so a scene that is preloaded, retained, or being torn down never lights the frame of the scene on screen. Lighting built without `scene` is application-wide and stays in the frame slot until it is destroyed. The [Lighting guide](https://exoridus.github.io/ExoJS/guide/effects/lighting/) includes the complete application and the shadow and normal-map workflows.

## Choose deliberately

| Model              | Main use                                                              | Constraint                                                                                                     |
| ------------------ | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `ForwardLighting`  | A `LitMaterial` shades individual sprites.                            | Capacity-bounded lights; no lightmap shadows or cookies.                                                       |
| `LightmapLighting` | Lights, shadows, and optional normal prepass over the composed frame. | Additional targets and passes; normal surfaces must be registered.                                             |
| `RadianceLighting` | Sampled propagation and source-sized penumbrae.                       | Requires a renderable float target; different image and sampling costs, not a drop-in higher-quality lightmap. |

Authored `NormalMap` sources default to the OpenGL tangent-space convention. Set `{ convention: 'directx' }` for the opposite green-channel convention. A normal map changes shading, not the shadow silhouette.

Colour and data stay separate. Albedo textures are sRGB colour, and light and ambient `Color` values are authored sRGB, converted to linear light once, with the light term accumulated and multiplied against albedo there. Normal maps, lightmap accumulation buffers and radiance records are numeric and never colour-transformed: declare a loaded normal image `colorSpace: 'none'`, or the map is rejected. Lighting can accumulate above display white internally (`lighting.hdr`), but the frame carries that headroom to the output transform only when the application sets `rendering.color.workingFormat: 'hdr'`; on the default SDR working target it clips when the lit frame is written. Exposure and tone mapping belong to the application's output transform, not to a post filter.

Occluder sources can read physics, tilemap, alpha, mesh, or explicit polygon geometry. Rendering an object does not automatically register an occluder. An `AlphaOccluder` thresholds the source texture's alpha before tint or material shading. CPU extraction cannot synchronously trace a GPU-only render texture, and cached outlines do not follow arbitrary pixel deformation. GPU masks sample the current drawable texture directly, including live render textures, and apply each caster's threshold before combining silhouettes.

`SunLight` casts parallel shadows in its travel direction. Its shadow strips cover the visible view; `fieldMargin` extends collection beyond that view so upstream walls can shadow visible receivers before entering the picture. The default margin is `0.25` of the view size on each side. Choose enough margin to include the upstream casters the scene needs as the camera moves or zooms.

## Filter light through a thin sheet

An experimental Lightmap filter attenuates a ray where it crosses a world-space segment. The three coefficients are linear RGB multipliers in the range [0, 1]. For example, `[1, 0.2, 0.1]` preserves red and attenuates green and blue. Crossing several sheets multiplies their coefficients. Only sheets strictly between the light and the receiver contribute, so the result is exact for any number of layers and independent of registration or depth order; a sheet behind the receiver never tints it. A closed transmissive outline is crossed twice. More than 64 active sheets fail with a `RangeError` instead of silently dropping filters. The contribution from a ray blocked by an opaque caster still goes to zero.

```ts
import { Container } from '@codexo/exojs/rendering';
import { OccluderComponent, PolygonOccluder } from '@codexo/exojs/lighting/2d';

const pane = new Container().setPosition(120, 80);
const filter = new PolygonOccluder(
  [
    { x: 0, y: -65 },
    { x: 0, y: 65 },
  ],
  { node: pane, transmission: [1, 0.2, 0.1] },
);
pane.addComponent(new OccluderComponent(filter));
```

Add the pane to an active lightmap scene. The node transform places the sheet and component registration controls its lifetime. Draw the pane separately as normal scene art. This path models hard transmission for point and spot lights on WebGL2 and WebGPU, with at most 64 active sheets. The sheet has no thickness. Line emitters, directional lighting, cascade propagation, refraction and caustics are outside the experiment.

## Light an obstacle's visible faces

Register the wall outline with `occludeFrom`, and draw the visible faces as ordinary sprites. The outline determines where a planar ray stops. Place a front-facing receiver on the light-facing side of that outline so it can receive direct light and still be shadowed by another obstacle. Register overlapping receivers with `normalsFrom` in the same back-to-front order as they are drawn.

The normal source is optional. Leave a face as an ordinary sprite for planar illumination, register a `NormalMap` for an authored face direction, or use `AlphaNormals` for edge response from a textured silhouette. Choose the authored source when one is available. Registering a new source for a drawable replaces its existing source.

The lighting system owns its renderer resources. Registered lights remain owned by their scene tree; supplied occluder sources, post filters, normal sources, and textures remain caller-owned. Uncapped light counts do not mean zero per-light or per-scene cost.

`clearOccluders()` removes every explicit and component registration without destroying the sources. Active components stay unregistered until they next reconcile, for example when their scene activates or a lighting system is added or removed. A component configured with an explicit `{ lighting }` option rejoins when it is re-enabled. Removing a cleared component is safe and does not affect later registrations of the same source.

## Documentation

[Lighting guide](https://exoridus.github.io/ExoJS/guide/effects/lighting/) · [Lighting API](https://exoridus.github.io/ExoJS/api/lighting/) · [Shadow Casters playground](https://exoridus.github.io/ExoJS/playground/examples/lighting/shadow-casters/)

## License

MIT © Codexo
