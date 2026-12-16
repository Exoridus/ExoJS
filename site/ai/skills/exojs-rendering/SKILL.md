---
name: exojs-rendering
description: Build ExoJS 2D worlds with sprites, graphics, text, views, render textures, animation, lighting, or particles.
---

# ExoJS 2D rendering and effects

Use the [version and resource map](references/resources.md) to verify imports and select a matching example. The root package supplies 2D nodes and views. Keep spatial transforms in spatial code.

- Use a `Sprite` for textured art, `Graphics` for authored geometry and `Container` for transform groups. Draw text in the world or build a HUD on the scene's screen-fixed UI. Prefer a retained scene tree for persistent objects.
- Start with the application's automatic backend selection. Pin WebGL2 or WebGPU when reproducing a defect. Confirm the capability requirements of optional features and verify the configured canvas sizing, logical coordinates and camera viewport.
- Use `RenderTexture` for an explicitly owned intermediate output. Render the source before sampling the output, keep source and destination distinct and release the target after all consumers. Follow the multi-view example for camera rectangles and clearing.
- Reuse textures and animation resources, update state before drawing, and avoid constructing resources per frame. Use the animation guide for frame and property tracks.
- Load 2D lighting from `@codexo/exojs/lighting` and 2D particle emission from `@codexo/exojs/particles`. Follow the matching example for system setup, bounds, backend requirements and cleanup. Read the effects guides before choosing blend or lighting behavior.

For a missing object, check the scene pass, camera bounds, texture readiness, and clear order. For flicker in a render target, check pass order and whether sampling and writing overlap.
