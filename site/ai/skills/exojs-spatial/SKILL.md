---
name: exojs-spatial
description: Build native ExoJS 3D scenes, HD-2D worlds, glTF and PBR workflows, spatial VFX, or 2D and 3D render-texture composition.
---

# ExoJS native spatial workflow

Verify exact snapshot availability in the [version and resource map](references/resources.md). Use `@codexo/exojs/rendering/3d` for `Node3D`, `Camera3D`, `Mesh3D` and `SpatialView` inside an ordinary ExoJS scene. Spatial coordinates are right-handed with +Y up, camera forward is local -Z, and Euler or orbit angles use radians.

- Give the view a spatial root and camera. Add geometry and material to a mesh, then attach that mesh to the spatial root. Track resources your scene owns; meshes borrow explicitly supplied geometry and materials. Reuse shared geometry and materials until the last consumer detaches.
- Use the view's 2D display to place a spatial render in a 2D scene. Render the view before rendering its display. To place 2D content in 3D, draw it to a render texture and sample it from a spatial material or sprite. Each hierarchy keeps its own coordinates and transforms. Avoid reading from a target in the same pass that writes it.
- Check the matching `gltf`, `rendering/3d`, `animation`, `skeleton/3d` and `lighting/3d` entry points before selecting an importer, material, animation or light. Use the imported character or HD-2D example to validate the corresponding workflow.
- Use `SpatialEnvironment` from `@codexo/exojs/lighting/3d`. Leave `lightingMode` at `'auto'` for adaptive list or cluster assignment. Use `'fixed'` for a full list or `'clustered'` to force the grid. Set `maxPointLights` (8 to 4096, default 256) for the combined point, punctual and effect budget. Use `enableClusteredLights` from `@codexo/exojs/rendering/3d` to select auto.
- Discover spatial effects through the matching `@codexo/exojs/vfx/3d` example. Confirm actual backend capabilities before using GPU-specific features. Inspect camera clipping, render order and borrowed-resource lifetime when the view is blank.

Check the symbol index before attempting 3D rigid-body integration. The 2D physics entry point has 2D body and shape semantics. Keep any supported physics bindings in their own dimension.

Use `Cloth3D` and `Fracture3D` from `@codexo/exojs/physics/3d`. Update attachments after animation and rigid motion. Sync cloth to mutable, unskinned geometry before drawing. For destruction, cook convex cuts in centered collider coordinates and activate between ticks. Wind Shrine shows the geometry updates, rigid bindings and recast lifecycle.

For character traversal, see Sunbreak Pass. Step physics, sample the native animation layers, then move the capsule once. Use `CharacterTraversal3D` from `@codexo/exojs/physics/3d` instead of ordinary walking during an action. Use `RootMotion3D` and `TwoBoneIk3D` from `@codexo/exojs/animation` for translation extraction and world-space contacts. Discard root displacement while traversal owns movement. Align the visual root to the resolved body before solving each limb.

Use one `PoseModifierStack3D` for corrected joints. Pass native clip seconds and fixed delta to evaluate. Use `LimbAnchor3D` for named windows with fixed world points or a moving visual frame. Use `MotionWarp3D` with a dedicated translation track and `CharacterTraversal3D.startWarped` for collision-checked target matching. Strip the sampled root once and release contacts on cancellation. See Sunbreak Pass for a complete fixed-step example.

Use `MultiLimbIk3D` from `@codexo/exojs/animation` when independent two-bone goals share a visual pelvis. Register its `joints` with the pose stack and add the solver once at the pose stage before interruption blending. A transition eases the solved pose and can briefly slide contacts. Update world points and optional world rotations in place before each sample. Keep the movement owner outside the corrected joints. Use positive uniform ancestor scales. Signal Step masks the unsupported chest scale track on both sides of the comparison and shows bounded pelvis travel, moving feet and a hand target. Conflicting goals can retain error.
