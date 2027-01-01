# ExoJS Examples

[Run an example](https://exoridus.github.io/ExoJS/playground/) or open a TypeScript source here. The catalog belongs to the engine. The [site](../site/README.md) supplies the editor, preview and export.

## Change an example

1. Read the [Playground design standard](DESIGN.md) and [set up the workspace](../CONTRIBUTING.md#one-time-clone-setup).
2. Edit the chapter's `.ts` source. Update [the catalog](examples.json) for public examples or [direct examples](../site/src/lib/preserved-examples.ts) for a Guide or regression fixture.
3. Run `pnpm typecheck:examples` from the root to regenerate and check examples. Run `pnpm --dir site dev` to try the result in the Playground. Check a compact screen and a desktop before submitting.
4. For new media, follow the [asset library workflow](../packages/exojs-assets/README.md) and keep the original license with the content.

## Layout

- `examples.json` — public selection for the explorer, search and gallery. The site also resolves [direct examples](../site/src/lib/preserved-examples.ts) for guides and existing URLs
- `assets/` — shared runtime assets (`audio/`, `font/`, `image/`, `json/`, `svg/`, `video/`)
- `<chapter>/` - chapter-scoped TypeScript sources; the `.js` runtime file beside each is generated and Git-ignored
- `shared/` — shared runtime helper and editor typings for playground preview execution

## Catalog ordering & levels

- **Array order in `examples.json` is the curated display order** — the playground sidebar and every other consumer render categories in `CHAPTERS` order and the examples of a category exactly in array order. Order each category didactically (simple → complex), never alphabetically; new examples are inserted where they fit the learning arc, not appended.
- **Every example carries a `level`** (`intro` | `intermediate` | `advanced`). The playground badges `intro` and `advanced` in the sidebar; `intermediate` is the unbadged default.

## Complete guide workflows

`guide-fixtures/` contains runnable Guide scenes. Each scene has a direct Playground route and a project download. The Guide uses named regions from those files for excerpts.

`guides/` contains additional programs and modules for specific lessons. The examples typecheck covers them without generating JavaScript siblings. Programs that import demo media use the workspace's `@codexo/exojs-assets` library alongside Core.

| Workflow                              | Authored source                                                          |
| ------------------------------------- | ------------------------------------------------------------------------ |
| Sprite, named animation, and pause    | [sprite-animation.ts](guides/animation/sprite-animation.ts)              |
| Sprite, collider, and movement        | [sprite-movement.ts](guides/physics-basics/sprite-movement.ts)           |
| Character with Idle/Walk/Jump         | [animated-character.ts](guides/character-movement/animated-character.ts) |
| Button, text field, and shared submit | [name-form.ts](guide-fixtures/name-form.ts)                              |
| Preload, transition, and scene audio  | [scene-navigation.ts](guides/model-b-plus/scene-navigation.ts)           |
| Enemies, filters, and sensor cleanup  | [enemy-sensors.ts](guide-fixtures/enemy-sensors.ts)                      |
| Camera, parallax, and world picking   | [parallax-scene.ts](guide-fixtures/parallax-scene.ts)                    |
| System, web, and bitmap fonts         | [font-types.ts](guides/text/font-types.ts)                               |

Use the corresponding guide's ownership/readiness and input instructions when copying a program. Keep one application entry point per page, mount its canvas, and give it keyboard focus for keyboard recipes.
