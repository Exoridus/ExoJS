# Contributing to ExoJS

Use Node.js 24 and the pnpm version pinned in [package.json](package.json). Start feature work from `next`. All engine domains live under `src/` and ship from the repository root. Adapters and tools have their own manifests.

- **New checkout** — [Set up the workspace](#one-time-clone-setup) and [choose checks](#validation).
- **Changing an API** — Check the [package map](docs/README.md#packages), [import policy](#import-policy) and [distribution rules](#distribution).
- **Writing an example** — Read the [example workflow](examples/README.md), [Guide sources](#guide-sources) and [visual evidence requirements](#visual-evidence-for-visible-changes).
- **Preparing a pull request** — Check the [branching model](#branching-model) and [commit conventions](#commit-subjects-pull-request-descriptions-and-prose).

## Branching model

`main` always reflects the last released version; `next` is the development line for the release after that. Feature and fix PRs target `next`. A PR targets `main` directly only for a patch on the current release (branch from `main`, not `next` — that keeps the patch free of unreleased `next` changes). A release cuts by merging `next` into `main` and tagging; see [the release procedure](scripts/release/RELEASING.md).

## Changelog: written by the release cut, not by pull requests

`CHANGELOG.md` is edited only for release preparation. Its `## [Unreleased]` section is assembled when preparing a release from the squash commits since the last tag: the Conventional Commits type files the entry (`feat` under Added, `fix` and `perf` under Fixed, `refactor` and any `!` under Changed, `docs` under Documentation; `ci`, `build`, `test`, `chore` and `style` stay out), a `!` marks it breaking, and the subject becomes the line, linked to its pull request. The description is not copied in: the changelog is the quick read, the pull request is where the detail lives.

## Commit subjects, pull request descriptions, and prose

A commit is its Conventional Commits subject. It carries the scope, the `!` for a breaking change and the pull request number, and that is the whole of what the changelog and the release notes ever read from it. The repository squashes with the pull request title alone, so a merged commit has no body at all and a breaking change must be marked with `!` in the subject - a `BREAKING CHANGE:` footer would have nowhere to survive. A body on a local commit is optional and short; the reasoning belongs in the pull request. Neither a commit nor a pull request description carries tooling attribution such as a `Claude-Session:` trailer or a session link; `.husky/commit-msg` rejects such a commit message.

The pull request description is the durable technical record - what changed, why, what a breaking change breaks and what to do about it, relevant measurements, concise final validation with evidence links, and actual limitations. Include representative visual evidence where applicable. It is linked from the changelog line, so nothing needs saying twice. Keep one current description, not a chronological status board. Agent reviews and coordination happen privately; do not publish their transcripts or approval receipts, progress updates, handoffs, repeated CI summaries or raw logs. GitHub Checks and Actions already report CI status. Preserve substantive technical decisions and human discussion. Follow the risk-based review and visual qualification rules in [AGENTS.md](AGENTS.md).

Prose - pull request descriptions, guides, `docs/`, READMEs, commit bodies where there is one - is written in long lines. Break a line where a paragraph ends or where a break carries meaning, never at a column. A wall of text wrapped at seventy characters reads as a wall of text everywhere it is rendered, and a diff over it shows every reflowed line as a change. Code comments follow the formatter; this rule is about text people read.

Two pull requests that both edited the top of the same section conflicted on every second merge; the `lint:changelog` gate reserves those edits for release commits. `pnpm release:changelog` previews the generated entries.

## One-time clone setup

Run this once per clone:

```sh
pnpm bootstrap:dev
git config pull.ff only
```

`bootstrap:dev` installs the dependencies, the git hooks, every build output, the benchmark competitor libraries and a Chromium for the browser lanes, then runs `pnpm doctor` - which you can run again at any time to see what a clone is missing and how to fix it. The plain `pnpm bootstrap` is the CI form: dependencies and build tooling only, with install scripts disabled - which means it does not itself install the git hooks. `pnpm exec husky` adds them, and `pnpm doctor` says whether they are there.

`main` and `next` only ever advance through a reviewed PR, so a local commit on either cannot reach the remote — it just makes the branch diverge from its remote counterpart. On a diverged branch, Git's default `pull` silently builds a merge commit, and that history has to be untangled by hand afterwards. `pull.ff only` turns the diverged pull into a loud failure instead.

The other half of that guard — refusing commits on `main` or `next` in the first place — ships with the repo as `.husky/pre-commit`, so it needs no setup. For a deliberate exception such as a release version bump:

```sh
ALLOW_MAIN_COMMIT=1 git commit ...
```

Optional, but useful in a repo with many short-lived branches — prune remote-tracking refs whose upstream is gone on every fetch:

```sh
git config fetch.prune true
```

## Validation

Use targeted checks locally and the hosted verdict before merging. See [Validation](scripts/ci/VALIDATION.md) for lane selection, browser captures and retries. The [release procedure](scripts/release/RELEASING.md) covers release qualification and publication.

## Shader tooling

The WGSL validation gate (`test/rendering/wgsl-naga-validation.test.ts`) shells out to Naga, the WGSL front end of wgpu and therefore of Firefox's WebGPU. It is the only gate that sees WGSL through anything but Tint — the Chromium WebGPU lane is Dawn, and the Firefox WebGPU lane gets no adapter in CI. Naga is not an npm dependency; install the pinned version once:

```sh
cargo install naga-cli --version 26.0.0 --locked
```

Without it every case in that spec skips, and `EXOJS_NAGA` points at an existing binary if it is not on `PATH`. CI installs the same version and sets `EXOJS_REQUIRE_NAGA=1`, which turns the absence into a failure.

For authoring, [wgsl-analyzer](https://github.com/wgsl-analyzer/wgsl-analyzer) is worth having in the editor — it gives `.wgsl` files a language server rather than syntax highlighting alone. It is a developer convenience, not a build dependency: nothing in the repository invokes it, and CI does not install it.

## Import policy

Package-internal imports use Node `package.json#imports` subpath imports — never a path alias, never a parent-relative path:

```ts
import { Bounds } from './Bounds'; // same directory only
import { Vector } from '#math/Vector'; // any other path in THIS package
import { Application } from '@codexo/exojs'; // another package (public entry)
import type { Extension } from '@codexo/exojs';
```

Forbidden: `../x`, `@/x`, bare `core/x`, `@codexo/exojs/src/x`. ESLint enforces this.

How it resolves: each package maps `#*` in its `package.json#imports` to a package-specific source condition (`./src/*.ts`) and, where the package ships its own tree, to `./dist/esm/*` for consumers. tsc uses `customConditions`, Vitest uses `resolve`/`ssr.resolve.conditions`, and Rolldown uses `resolve.conditionNames` — all pointing `#` at source in-repo. The public `@codexo/exojs` specifiers, including domain subpaths, map to their sources through `@codexo/exojs-config/typescript/workspace-paths.json` for tsc and through the Vitest aliases.

Core's shipped declarations resolve `#` specifiers through its imports map. Domain sources use the same internal imports and declaration build as the rest of Core. Use the public exports map for consuming packages and examples.

## File layout: one file, one primary symbol

A file has exactly one primary public symbol and is named after it. Further declarations may live in the same file only when they are **not exported**, or when the file deliberately bundles a family of related declarations that implement one contract - and then it is named after the family.

Two spellings are allowed under `src/`, and the choice is not cosmetic:

| Spelling        | Promise                                                                                                               | Example                                             |
| --------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `PascalCase.ts` | has one primary exported symbol and is named after it - class, interface, type alias, enum, or const namespace object | `Sprite.ts`, `RenderBackend.ts`, `Ease.ts`          |
| `camelCase.ts`  | a set of functions, constants, or a family of declarations with no single symbol worth naming the file after          | `pixelSnap.ts`, `cachePolicies.ts`, `sceneTypes.ts` |

`unicorn/filename-case` rejects a third spelling; `pnpm lint:file-symbols` checks both directions of the promise - a PascalCase file that exports no symbol of its own name, and a camelCase file whose entire public surface is one class. Test files keep the kebab-case naming of the suites they mirror.

A helper class that only the primary symbol uses stays in the primary symbol's file, unexported: `ScrollbarThumb` in `Scrollbar.ts`, `ShelfPacker` in `GlyphAtlas.ts`. Exporting it would make an implementation detail part of the package surface for no caller's benefit.

### Where a type belongs

- A **public contract** with documentation weight gets its own file, named after it: `System.ts`, `RenderBackend.ts`, `PlatformAdapter.ts`. These are types a guide links to.
- A **satellite type** - options, a callback signature, a result shape used by one owner - lives in the owner's file.
- Types shared across a directory live in that directory's `types.ts`.

Do not give a one-line type its own file merely because it is exported.

### Where an error class belongs

One error per file, named after the failure - the asset layer is the template (`AssetCacheError.ts`, `AssetNetworkError.ts`). When a subsystem has a _family_ of errors, they share one `<subsystem>Errors.ts` file: `core/sceneErrors.ts` holds the nine scene navigation and registration errors.

An error class never hides inside the file of the class that throws it. A caller that catches it has to import it, and it should be findable without knowing which class raises it.

## Per-package commands

After [bootstrap](#one-time-clone-setup), select a workspace by its manifest name. Available commands depend on the package. Run these from the root as separate examples.

```bash
pnpm --filter @codexo/exojs build
pnpm exec vitest run test/domains/particles
pnpm --filter @codexo/exojs-tiled pack
```

Choose the commands that cover the change. Each line is a separate invocation.

```sh
pnpm typecheck
pnpm lint:all
pnpm format:check
pnpm test
pnpm build
pnpm verify:exports
pnpm verify:package-policy
pnpm verify:lockstep
pnpm typecheck:examples
pnpm typecheck:guides
pnpm site:build
pnpm test:examples:smoke
```

For complete README examples, run `pnpm exec vitest run test/site/readme-examples.test.ts`. The [selection list](scripts/ci/select-lanes.ts) determines which TypeScript fences compile against workspace sources. A change to a shipped entry also needs the [package checks](#distribution) against the packed artifact.

Scripts forward their arguments, so a variant is an argument rather than a script of its own: `pnpm lint --fix`, `pnpm test --coverage`, `pnpm test:browser:webgl --reporter=verbose`. The measurement harnesses run through one runner, `pnpm perf <name>` (`pnpm perf` lists them); the cross-library benchmarks through `pnpm bench` (see `packages/exojs-bench`).

The standard `pnpm lint` invocation runs validated Oxlint rules first, then the remaining ESLint rules in the existing engine and package passes. ESLint configuration remains authoritative. Named TypeScript projects, ESLint or Oxlint directives, nested or custom parser contexts, replacement plugin rules, changed rule options and unvalidated dependency versions retain full ESLint coverage. Arguments such as `--fix` and `--cache`, editor linting, staged-file linting and the site use the original ESLint behavior. The [Oxc evaluation](scripts/ci/OXC_EVALUATION.md) records the complete rule inventory, compatibility boundaries and local timing evidence.

The root gate and lane runners share an output policy. `auto` is the default: it uses `normal` for an interactive terminal and `compact` for CI or redirected output. Override it with `--output normal|compact|silent|verbose`, or set `EXOJS_OUTPUT` for a process tree. Compact and silent runs stream complete output to `.workspace/logs/` without buffering it in memory; failures print the last diagnostic lines and the log path. Benchmark and release lanes keep at least normal output.

## Code style

One authoring style covers Core, the extension packages, the example catalog, the guide sources, tests, scripts and the site, so a file does not reveal which tree it came from. How strictly a tree is typed is a separate question: the examples keep a lighter correctness profile and still look exactly like engine source.

Oxfmt owns the mechanical layout: indentation, quotes, semicolons, commas, wrapping at 140 columns, and the formatting of JSON, Markdown, CSS, YAML, HTML and Astro. ESLint owns what needs the syntax tree, and its authoring rules live in one place, `@codexo/exojs-config/eslint/style`: control-flow bodies are always blocks and a block is never squeezed onto one line (`if (ready) return;` and `if (ready) { return; }` are both rejected), functions are expressions rather than declarations, class members are separated by blank lines (runs of plain fields may stay grouped), `return` and `throw` and multi-line blocks get a blank line around them, imports are sorted with inline `type` specifiers, and comments start with a space. Correctness rules stay in `eslint/correctness` and the per-tree factories; the style layer never changes what code means.

`pnpm lint:fix` applies every autofixable ESLint rule across the repository, `pnpm format` runs Oxfmt, and the pre-commit hook runs ESLint and then Oxfmt on each staged file in that order. The whole-repository and selective pre-push checks use the same formatter and configuration. `oxfmt.config.ts` imports the shared `formatOptions` and preserves package manifest field order; `.prettierignore` remains the shared list of generated, vendored and deliberately unformatted files. Use the [Oxfmt editor integration](https://oxc.rs/docs/guide/usage/formatter/editors) when formatting on save.

Guide pages (`*.mdx`) are formatted by hand to preserve their JSX and the aligned comments in their listings; their long listings come from `examples/guides/**` through `SourceSnippet` and follow the style above. Prettier remains pinned for the example and fixture generators, whose exact output is checked independently. Their configuration shares the authoring options with Oxfmt; generator output remains owned by those scripts.

## Shared configuration

`@codexo/exojs-config` (private, unpublished, never a runtime dependency) centralizes reusable tooling — TypeScript profiles (`extends`-able JSON), formatting options, ESLint import-boundary presets, Vitest project factories, the Rollup extension factory, and the package-policy verifier. It is consumed with no build step. Repository-specific concerns (browser WebGL2/WebGPU test projects, ESLint globs, release assembly) stay in the Root, not in the config package.

## Examples and assets

Examples load their media through the workspace content package `@codexo/exojs-assets`, imported like any other dependency:

```ts
import { assets } from '@codexo/exojs-assets';

const ship = this.loader.get(assets.textures.ship);
```

Each property is a passive descriptor; reading it fetches nothing, and the scene's loader claims and loads it. There is no injected global, and a Playground project export includes the descriptors and selected media it needs. The media under `examples/assets/` are the authoring source of that package: `packages/exojs-assets/catalog.json` lists what ships, and its generator derives the typed catalog, the manifest, the notices and the served `media/` tree. The site serves the package beside the engine (`vendor/exojs-assets/`), not the `examples/assets/` tree. `pnpm examples:generate` regenerates the `.js` sources.

JSON asset data under `examples/assets/` is committed compact, including Tiled maps/tilesets/templates (`.tmj`, `.tsj`, `.tj`, `.world`) and LDtk documents (`.ldtk`, `.ldtkl`). Run `pnpm assets:compact` after exporting or editing these files. `pnpm assets:compact:check` enforces this in the sync gates. Oxfmt ignores the asset directory; do not pretty-print large tile arrays. The example catalog `examples/examples.json` remains ordinary repository metadata.

Physics examples must fit collision geometry to the visible artwork, not to an untrimmed atlas cell. Account for transparent padding, rounded corners, anchor and scale, and preserve the asset's aspect ratio. Keep any deliberate collision approximation explicit. Verify resting contacts, rotated contacts and fast dragging against walls; debug contours must use the same presentation transform as the visible sprite. Recheck the fit when an asset or frame changes.

### The `.ts` source and its generated `.js`

The `.ts` file is the only authored and versioned source. The `.js` beside it is Git-ignored build output that the playground iframe, the smoke harness and static serving of `examples/` execute. `pnpm examples:generate` writes it; the site `dev` and `build` scripts and `typecheck:examples` run that step themselves, so a clean checkout needs no manual preparation. Generation is incremental: an up-to-date file is not rewritten.

`pnpm examples:sync:check` proves that every source generates, that two runs give identical bytes, that every `examples.json` entry has a source, that nothing is tracked under `examples/**/*.js`, and that no generated file outlives its source. Never edit a generated `.js`. The release bundle splits the catalog into `examples/src/**` and `examples/js/**` from whatever is on disk and requires a site build (which generates) beforehand.

One file is not a plain transpile: `examples/tilemap/worker-streamed-terrain.js` carries its `?worker` import inlined at generation time, so it stays in `tsconfig.examples.json` to keep that emitted code checked.

`examples/shared/` holds one more generated artifact of a different kind. `runtime.d.ts` is emitted from `runtime.ts` during the same sync, because the Playground editor resolves `@examples/runtime` through a declaration file it fetches from the served snapshot rather than through the implementation. It is formatter-ignored and pinned by a drift test rather than by `examples:sync:check`.

### Guide sources

A guide chapter narrates one running program down the page. That program lives in `examples/guides/<page>/<variant>.ts`, and the chapter embeds named regions of it:

```ts
// #region guide:spawn-orbs
const orb = new Graphics();
// #endregion guide:spawn-orbs
```

```mdx
<SourceSnippet source="examples/showcase/collect-survive.ts" region="spawn-orb" title="Spawning an orb" />
```

`<page>` is the guide page's file name, `<variant>` a stage of the chapter when one file cannot hold it (`game.ts`, `game-with-score.ts`). Splitting a chapter across variants costs the reader nothing, but every listing inside one file is checked against the same program state, so prefer one file per chapter.

These sources are part of the example catalog for tooling — `typecheck:examples`, ESLint and Oxfmt cover them — but not for the playground: they get no generated `.js` sibling, no `examples.json` entry, and are left out of the served example snapshot. The one exception is the React chapter: its listings live in `packages/exojs-react/examples/guides/*.tsx`, because React resolves through that package's own `node_modules` and the root package deliberately carries no `react` dependency. The package's `typecheck` script and its ESLint config cover them; `<SourceSnippet source>` is repo-root relative either way. A listing that is a fragment (a method body shown without its class, a value only the reader owns) stays a fenced block in the MDX; `pnpm typecheck:guides` checks those.

## Visual evidence for visible changes

A pull request that changes what the Playground or a renderer draws shows it. Tests and the blank-canvas smoke prove that nothing crashed; they do not prove that the result looks right.

Pick the medium by what changed. A static change gets one or two representative PNG screenshots. An animation, VFX, scene transition or moving UI gets one short MP4 or WebM of the interaction that matters. A GIF is an alternative to the video, not an additional format: do not publish a GIF and a video of the same recording. Add stills to a clip only when they show a distinct state a reviewer must inspect or a frame-specific finding. A bug that only shows on individual frames (rendering order, frame timing, collision) gets targeted single frames with their exact frame index or simulation time, when the example or test can step the simulation to that point deterministically; where it cannot, say so rather than substituting a screenshot. Several selectable variants are each captured on their own: one capture of the default state does not cover a change with three effects. Nothing is recorded automatically for every test or commit, and the whole gallery is never swept; the CI smoke already covers crashes and blank output.

Evidence states what it tests. Caption each capture with the scenario and the expected result. A temporary diagnostic scene keeps physical objects, debug geometry and markers of the expected behaviour visually distinct, for example by colour and a short legend, so a reviewer can tell what is simulated from what only visualizes it.

Stills come from the existing smoke harness, narrowed to the affected examples: `pnpm test:examples:smoke --only <path substring> --shots <dir> --shot-times <seconds,...>`. Choose the times so that each state that matters appears at least once, such as the closing, fully covered and opening stages of a transition. `<name>.captures.json` records when each capture was taken. When the smoke runner cannot reach the state - it opens the default example and drives no input - use a small one-off Playwright script against the built site, with one browser context and `recordVideo` for that context only; the video file exists only after the context is closed, so close it before converting or attaching anything. FFmpeg is an optional converter (crop to the preview, trim to the interaction, and for a GIF `fps=12` with a two-pass palette); keep clips to a few seconds and under about two megabytes where practical, and keep the source resolution of pixel art by scaling with nearest-neighbour.

Screenshots and clips are wall-clock observations. A screenshot taken at a time offset, and a real-time video recorded on a loaded or software-rendered machine, show what a viewer would see, but they do not identify a simulation frame, drop or repeat frames, and the capture itself changes the timing. They are evidence of how something looks, never proof of frame-exact behaviour.

Keep the captures untracked under `.workspace/visual-review/current/` and replace them when the change is revised, rather than archiving one set per commit. Do not commit screenshots or clips. The finished evidence goes into the pull request description or a linked CI artifact, so a reviewer sees it without checking anything out. Publish it with the GitHub CLI's native `--attach` option of `gh pr create` or `gh pr edit` ([Attaching files with GitHub CLI](https://docs.github.com/en/github-cli/github-cli/attaching-files-with-github-cli)); check the installed CLI's `--help` for the option before falling back to a browser upload, and never report missing browser access as a blocker without having tried the CLI. Afterwards confirm that the uploaded attachment URL appears in the published description, and cite that URL, not a local path, in reports. GitHub renders PNG and GIF inline and plays MP4 and WebM in place; verify other formats privately before relying on them. Keep the pull request in Draft until the applicable visual qualification is complete; request human acceptance for actual design or product decisions or explicit maintainer requirements, not routine regression evidence.

## Compile-time build constants

Three synthetic identifiers (denoted by the `__*__` convention) are statically replaced at build time by every Rollup/Vite/Vitest configuration in the repository:

| Constant       | Type      | Purpose                                                    |
| -------------- | --------- | ---------------------------------------------------------- |
| `__DEV__`      | `boolean` | Compile-time diagnostic mode (`true` in dev/test/source)   |
| `__VERSION__`  | `string`  | Current package version (per-package, from `package.json`) |
| `__REVISION__` | `string`  | Short source revision; `-dirty` means local changes        |

These are **not** application configuration. Normal application environments should use `import.meta.env` or their own configuration mechanism.

The canonical ambient declaration lives in `src/typings.d.ts`; a tsconfig whose program reads the constants must include that file. The build-defines helper (`@codexo/exojs-config/build-defines`) centralises resolution and serialisation.

Release metadata (full revision SHA, creation date, tarball hashes) belongs in `release-manifest.json`. Do not use `.env` as the canonical source of the package version or official revision.

See `src/core/BuildInfo.ts` for the public runtime API (`buildInfo`).

## Immutability: `readonly` first, `Object.freeze` only where it earns it

Express immutability in the type. `readonly` and `readonly T[]` cost nothing at runtime and catch the mistake at the call site, which is where it is cheapest to fix. For a descriptor whose nested levels must be read-only too, `DeepReadonly<T>` (`src/core/types.ts`) applies the modifier recursively rather than one level per annotation; it is for data, and it cannot lock down a class instance. Reach for `Object.freeze` only when the type cannot carry the guarantee.

Two cases justify it:

- **A shared cached snapshot.** `Container.children` hands the same array to every reader until the next structural change, so a stray `push` from one caller would corrupt what all the others see — including the engine's own paint-order pass. The type alone cannot stop a JavaScript caller, and the freeze happens once per structural change, not per frame.
- **Engine-owned values copied from caller input**, where a later mutation of the caller's object must not reach into engine state (see `TextureRegion`'s extrusion insets).

Everywhere else, prefer `readonly` in the type and, if a runtime check is worth having, gate the freeze on `__DEV__` — the pattern `TextureRegion` uses on its own instances, and `Color` on its shared named constants. Production then pays nothing while development still fails loudly. A class whose freeze covers lazily built caches has to warm them first: a frozen instance cannot take the write its own first read would perform.

Never freeze per-frame: `RenderPlanPlayer` deliberately skips a per-draw `Object.freeze` for exactly this reason, and that decision should stay the norm for anything on the playback path.

For a field a subclass may read but must not mutate, neither is needed — make the field private and expose a `readonly` getter, as `Container` does for its child list.

## Enums: string when the value is a name, numeric when the value is a number

A public enum member's value is part of the API — it shows up in a debugger, in serialized documents and in a log line. Pick the representation from what the value actually _is_:

- **String enum** for a closed set of names the engine chose itself: `SceneState.Active = 'active'`, `TextureFormat.Rgba8 = 'rgba8'`, `ApplicationState.Running = 'running'`. These read correctly everywhere without a lookup table, survive a round trip through JSON, and cost nothing the engine cares about — none of them sits in a per-frame comparison that a string would measurably slow down.
- **Numeric enum only when the number carries meaning of its own.** Three cases qualify, and each one is documented at the declaration:
  - the value _is_ a platform constant — `ScaleModes.Nearest = 0x2600` and `WrapModes.Repeat = 0x2901` are WebGL2 `GLenum`s passed straight to the driver;
  - the value is a bitfield member — `SpriteFlags`, `ViewFlags`, `PointerStateFlag`, `ChannelSize`/`ChannelOffset`, all of which are combined with `|` and tested with `&`;
  - the value is written into a GPU buffer — `PixelSnapMode` is packed into a `Float32Array` row and read by both shader families, so its numbering is a wire format, not a label.
- **Ordering** is a fourth, narrower case: `SystemOrder` and `LogSeverity` are numeric because callers compare and interpolate them (`order: -450`, `severity >= Warning`).

Reserve `const enum` for hot internal discriminators such as `RenderEntryKind` and `ClipKind`. Use a regular enum for public values such as `CollisionType` and `ChannelOffset` so TypeScript consumers can import them with `verbatimModuleSyntax` enabled.

Prefer a plain string union over an enum when there is no need to reference the members as values — `CanvasSizingMode` is a union, not an enum, because callers only ever write the literal.

## Free function or class member?

A public symbol's shape is an API decision, so decide it from what the symbol _is_, not from where the implementation happens to sit.

- **Class** when there is object identity, an own lifecycle, ownership, or several operations over shared state: `TileColliderStreamer`, `InputScope`, `LoaderScope`. If two calls only make sense against the same instance, that instance is the API.
- **Free function** for pure transformations, for policy and lookup callbacks, and for **factories**. A factory stays a free function whether it returns a function, a plain object or an instance - `createSampledChunkSource` returns a `ChunkSource` object and is still a function, because nothing about the call needs an object of its own.
- **Constants stay free value exports**, never `static readonly` on a class. A static ties the value to an object the tree shaker cannot take apart, so a caller who wants one number drags the whole class into the bundle.

Three carve-outs, all deliberate and not to be "unified":

- **Named constructors** stay static members of the type they construct: `Color.from`, `Color.fromHex`, `Assets.from`. The factory rule above is about standalone builders, whose only tie to a type is their return value; a named constructor belongs to its type the way its instance methods do, is discovered through it, and reads as an alternative to `new`. Pixi, Three and Excalibur all place them this way.
- **React hooks** stay free `use*` functions. That is React's convention, not a deviation from this one.
- **The package prefix in a name stays**, even where it stutters against the package name on an ESM import (`tiledObjectAnchorOffset` in `@codexo/exojs-tiled`). The full IIFE build is one flat `window.Exo` object across every package, and there the prefix is the only marker of where a symbol came from.

Name a function for what it does: a verb first (`resolveTiledObjectAlignment`, `getWebGpuBlendState`, `createSampledChunkSource`). A noun-only export reads as a value at the call site and hides that it has to be called.

Existing API is reshaped only where a change touches it anyway. This rule is not a licence for a rename campaign.

## The leading underscore: engine-internal, never a contract

A leading underscore marks a member that belongs to the engine's own machinery, and it must mean exactly that. `SceneNode._setStage`, `RenderNode._retainedRootRepresentation` and `WebGl2Backend._acquirePersistentSlotStore` are engine plumbing: another part of the engine calls them, nothing outside the repository may.

A member a renderer, backend or extension author has to implement or call is a contract instead, and carries no underscore however low-level it is. `passCoordinator`, `supportsRetainedBatches`, `canRecordRetainedDrawable`, `admitsRetainedRecording` and `consumesSharedTransform` are that kind: the tilemap and particles packages already implement or call them, so the underscore was describing the opposite of the truth. Such a member is declared on an interface that `src/renderer-sdk.ts` exports, so an author can type against it instead of guessing the shape from engine source.

The two are told apart by one question: **could code outside this repository be required to write or call this?** If yes, it has no underscore, it has caller-facing JSDoc, and it is exported from the SDK barrel — even when it also carries `@internal` to keep it out of the root barrel and the application-facing API reference. If no, the underscore stays and the member may change without notice.

`@internal` is orthogonal. It says "not ordinary application API", which is true of the entire renderer SDK; it does not say "not a contract".

A structural flag is read off the renderer instance and an absent member means the conservative answer, so an author opts in by declaring one rather than by subclassing something. Keep that shape: it is what lets a renderer support its default path without promising more.

## Failure diagnostics: `assert`, `invariant`, typed error

Every runtime failure the engine reports goes through one of three tools, and which one is right follows from a single question: **what kind of failure is this, and who can act on it?**

| Tool                       | Use it for                                               | In production                                    |
| -------------------------- | -------------------------------------------------------- | ------------------------------------------------ |
| `assert` / `assertDefined` | Diagnosing misuse the type system cannot express         | stripped — the body is dead code under `__DEV__` |
| `invariant`                | A contract breach that would corrupt state or memory     | always on, always throws                         |
| Typed error class          | The environment: fetch, decode, device, serialized input | always on                                        |

**Misuse belongs at `assert`.** Calling `play()` on a sprite name that was never defined, registering the same bus twice, reading a lazily created node before its subsystem finished initializing — all of these are programmer errors with a fix in the caller's source, and the dev build is where that fix gets found. Shipping the check into production would be a guardrail against user error, which the engine deliberately does not do; the dev build is exactly the place that rule points to. `assert` is not the weaker option here, it is the correct one.

**`invariant` is the exception, not the upgrade.** Use it only where continuing past the broken condition would corrupt engine state, hand out a dangling resource, or write outside a buffer — cases where throwing in production is strictly better than the alternative. A misuse that merely produces a wrong picture does not qualify.

**A typed error is for input the caller did not write.** A file that failed to fetch, bytes that failed to decode, a device that refused a limit, a serialized binding profile written by a newer build. The caller cannot fix these in source; they can only branch at runtime — retry, fall back, tell the user — which is why these stay on in production and carry a class.

### When a failure earns its own error class

The axis is **what the caller does**, not where the failure came from. An error gets its own class when a consumer branches on it and acts differently; an error that only ever gets logged does not need one. Do not build a taxonomy per subsystem: grouping by origin produces one base class per subsystem and answers a question no caller asks.

The asset layer is the template. `AssetCacheError`, `AssetCacheMissError` and `AssetNetworkError` exist because callers act on them differently, and `AssetNetworkError` carries `status`/`statusText` because HTTP 404 and HTTP 503 lead to different handling. `AssetDecoder` branches on them with `instanceof`.

Carry the data the branch needs on the class — a status code, an offending id, a version number — and keep it `readonly`. Name the class after the failure, not the subsystem.

### The argument-evaluation trap

JavaScript evaluates arguments before entering the function, so the arguments of a stripped `assert` still run in production:

```ts
// The template literal allocates in production, even though the body is gone.
assert(index < length, `index ${index} is out of bounds (${length})`);
```

For a trivial comparison and a short message that cost is negligible and the inline form is preferred. For anything that formats a string from several values, calls a function, or allocates an object, wrap the call so the arguments never run in production:

```ts
if (__DEV__) {
  assert(isValidLayout(layout), `layout ${describeLayout(layout)} is not renderable`);
}
```

A validation with side effects must always be wrapped this way — otherwise the production build keeps the effect and loses the check.

### Not a sweep

This policy governs new code and the sites a change already touches. The engine carries several hundred pre-existing `throw new Error` calls, `rendering` alone most of them; they are migrated subsystem by subsystem where misuse is silent today, not swept in bulk.

## Package size budgets

The bundles listed in the `size-limit` array of `package.json` have gzip budgets, enforced by `pnpm size` in the `package` lane. The gate is never disabled, skipped or loosened to make a pull request pass.

**Measurement.** For a change to shipped code, run `pnpm size` against freshly built `dist/` before the completion push, and again when later implementation changes or a dependency reconciliation invalidate the result. Compare the affected entries with the actual pull request base built the same way, and report three numbers separately: the measured compressed growth, any overshoot of the current budget, and the requested new budget. The `package` lane measures the `dist/` that the CI build job, or locally the lane preflight, produced; reuse that run rather than adding a second build or size run.

**Before raising a budget**, investigate unexpected imports, duplicated dependencies and tree-shaking regressions.

**Who may raise a budget:**

- _Within the self-authorized limits:_ the implementing contributor or agent may raise a budget by at most 1 kB **and** at most 10% of its previous value, per affected entry and per pull request. Both limits apply. Raise only the affected entries, by the smallest practical amount that covers the measured growth, and justify it in the pull request description.
- _Above those limits, typically features and epics:_ a larger justified increase needs approval by an independent qualified reviewer. Keep the review record privately and record the measured growth, justification and accepted budget in the pull request description (not a review transcript or approval comment). The review assesses the measured growth and its attribution, whether that growth is necessary for the intended functionality, package boundaries and tree-shaking, avoidable dependencies and duplication, and whether the requested limit is proportionate.
- _Maintainer decision:_ disproportionate or unexplained growth, substantial changes to the distribution architecture, and broad budget increases across unrelated entries.

Do not ratchet a budget repeatedly to circumvent these thresholds. Earlier budget decisions recorded in pull requests are supporting evidence for proportionality. Release qualification compares the cumulative size of every budgeted bundle against the previous stable release.

## Distribution

- `@codexo/exojs` ships one runtime with a small root and explicit [domain entries](docs/README.md#packages). Give each public name one canonical home. Use a separate entry when it isolates an optional dependency or represents a distinct API. Adapters such as `@codexo/exojs-tiled` ship separately.
- Each engine entry resolves to a source file in `src/`. The Core build emits one shared ESM tree. Route imports through the public entry points so consumers share one Core instance. The release roles live in [the release matrix](scripts/release/lockstep-packages.ts).
- Packages ship `.js`, `.d.ts` and source maps. The `exports` map defines the public interface. Check the packed declarations under both Bundler and NodeNext resolution.
- Keep adapter imports side-effect-free. Passing an asset class lets the loader install its type on first use. Register extensions explicitly when a descriptor has only a string ID and the type is not already registered.
- The synchronized offline snapshot (npm tarballs + versioned ESM vendor trees + examples + built site) is the GitHub Full Release archive.
