---
name: exojs-core
description: Start or debug an ExoJS application, scene lifecycle, timing, input actions, scene transitions, or reactive canvas UI.
---

# ExoJS application and scene workflow

Read the project lockfile and the [version and resource map](references/resources.md) before choosing imports. Resolve the real installed version of `@codexo/exojs` and any adapters. For a development snapshot, match the revision as well. Confirm names in the installed declarations or the matching symbol index.

- For a new TypeScript project, use a matching `create-exo-app` release and the `minimal` template. Register scene classes in `Application` and await `app.start(SceneClass)`. Mount the canvas into a real element.
- Create local objects in the constructor, await prerequisites in `load`, and wire attached services in `init`. Use `fixedUpdate` for simulation and tick-scoped input, and `update` for presentation. Frame deltas are seconds. Await work in `load` or `unload`; keep frame hooks synchronous.
- Add world nodes to `scene.root` or through `scene.addChild`. A `draw` override takes over that pass. Attach screen-fixed widgets to `scene.ui`, which draws automatically. Use `Observable` and `live` for reactive state; ordinary DOM controls are useful when the task needs browser-native semantics.
- Bind actions to the scene and release external subscriptions with their owner. Stop and destroy the application when its mounting host is removed.

Use the minimal template in the resource map as a runnable starting point. For input edge handling, read the keyboard and actions guide before mixing variable updates and fixed ticks. For a blank canvas, check mount, awaited startup and node attachment first.
