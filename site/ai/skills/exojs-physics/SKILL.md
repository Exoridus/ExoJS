---
name: exojs-physics
description: Implement native ExoJS 2D collision, rigid bodies, joints, or character and tilemap interactions.
---

# ExoJS native 2D physics

Start from the [version and resource map](references/resources.md). Import `PhysicsWorld` and shape or body types from `@codexo/exojs/physics/2d`. The world uses 2D simulation units; choose a visual-to-world scale at the integration boundary.

- Create the world and register its scene system once. Run gameplay commands on the fixed clock and let the existing system step the world. Check the chapter on character movement before choosing dynamic force, a kinematic target, or the character controller.
- Keep physics bodies authoritative for simulated poses. Synchronize visual nodes from the result, using interpolation for presentation where appropriate. Separate visual size in pixels from collision shape size in world units.
- Use collision filters and sensors intentionally. Confirm contact behavior with the debug draw and a reproducible case before changing solver settings. Destroy owned joints, bodies and world resources when their scene or owner ends.
- Use the separate tilemap collision integration only for tilemap geometry. Check the matching Spatial documentation for 3D capabilities; a spatial node requires compatible spatial bindings.

The sprite-follows-body example shows a body, shape, input interaction and debug draw together. Use that sequence to diagnose a stationary body or a visible sprite that diverges from its collision shape.

For a soft sheet, register `Cloth2D` after the rigid world or step it manually on the same clock. Supply moving circle centers for one-way contact and call `sync` with the mesh and frame alpha. Use `Fracture2D` with a convex polygon and local line cuts. Activate between ticks and release the returned bodies on cleanup. See Silk & Glass for a movable brush and runtime cuts.
