# ExoJS Site

Astro + React docs/playground app for ExoJS. This package is private and is not published to npm.

## Relationship to `../examples`

- `../examples` is the canonical source for example scripts, manifest, and shared assets.
- `examples:sync` mirrors `../examples` (without the guide sources and the `assets/` authoring media) into `site/public/examples` for playground runtime serving; `vendor:sync` serves `@codexo/exojs-assets` and its catalog media under `site/public/vendor/exojs-assets`.
- `site/public/examples` and `site/public/vendor` are generated artifacts (gitignored).

This keeps source ownership outside the site framework while preserving the existing runtime contract (`preview.html` + static `examples/*.js` + `assets/*` URLs).

## Local development

Install the workspace and build the library once from the repository root so the site can sync `../dist` into its private vendor directory:

```bash
pnpm bootstrap
pnpm build:all
pnpm --filter @codexo/exojs-examples dev
```

Do not run a separate install inside `site/`; it is already a workspace package and uses the root lockfile.

## Build

```bash
pnpm site:build
pnpm --filter @codexo/exojs-examples preview
```

## Structure

- `src/` — Astro pages and React playground shell
- `public/` — static site assets (`preview.html`, favicons, manifest, vendor bundles)
- `scripts/` — sync scripts for vendor artifacts and generated static mirrors
- `tests/` — smoke tests for built output

## Playground workspace

The localized Playground index is an example-first gallery. Whole cards open examples directly; genuine motion captures play on fine-pointer hover or keyboard focus, restore their posters on exit, and respect visibility and reduced motion. Existing site search includes example metadata and direct links. Categories and capability filters remain in the Gallery. Inside a workspace, a compact category navigation opens other examples without returning to the Gallery; narrow screens use the collapsible navigation sheet.

The Playground uses the Engine, declarations, extensions, support code and examples shipped with its deployment. Stable belongs to its release and Next belongs to its development build. Existing `#/<version>/<example>` links and legacy query parameters remain recognized. A destination that belongs to another build is explained explicitly with a matching release-artifact link; it never acquires a different runtime inside this deployment. Guide launches using `version=current` remain local to their deployed snapshot. A `?project=<id>` link resumes a project in the browser that owns it; use ZIP export to move its source to another browser or computer.

Desktop defaults to the editor on the left, preview on the right and compact developer tools beneath the preview. The split is resizable and stacked presentation remains optional. File Explorer and horizontally scrollable tabs belong to the editor card; project and file actions use contextual menus. Mobile uses ordinary page scrolling through a full-width preview, developer-tools access row and content-sized editor. Sticky, floating, inline and expanded presentations change the same iframe's CSS box without reparenting it. The integrated Canvas sizing policy owns display, backing-store and logical-coordinate decisions; the host does not transform a rendered iframe.

### Local persistence and recovery

`project-store.ts` stores validated projects in IndexedDB, scoped to the site
channel and base path. Stable and Next do not share workspaces. A save succeeds
only after its transaction commits. Revisions are compared inside the write
transaction; BroadcastChannel notifications are advisory, and an old tab cannot
silently replace a newer revision. Conflict recovery offers reload, a copy of
the local edits, and a source recovery archive. A failed save remains visible
and its working session survives navigation inside the Playground.

Legacy session drafts are migrated additively. Their exact contents identify a
migration, and their original records remain available. Corrupt records and
records with an unsupported schema are reported and preserved. Projects are
never evicted to make room. Browser storage is still subject to the browser's
site-data controls and storage quota; the save indicator reports failures, and
ZIP export provides a portable copy.

Each project supports up to 512 files, 256 explicit folders, 32 MiB per file,
100 MiB of total source and assets, and paths up to 240 characters long. These
limits apply to imported projects and locally added files as well as saved
workspaces.

Projects contain source files, folders, local Blob assets, an entry point, Engine identity, example provenance, file tabs, active file, editor view states and workspace preferences. Reset is an explicit contextual file action with confirmation where needed. Original example files restore from this deployment's entry and companion graph; other files restore their opening contents. Files created after opening reset to an empty file only after explicit confirmation. Incompatible originals are read-only and cannot be reset or executed against a different build. The user can export source recovery or explicitly make a separate copy for this build; the original is preserved.

### Source and execution

`ProjectCode` extends the existing Monaco language service and deployment-matched declaration loader. It materializes editable source models together, maintains
view state by project file, and disposes retired models and providers. The
compiler resolves relative modules and index files, native automatic JSX
runtime imports, literal dynamic imports, static local asset URLs, raw shader
imports and the existing worker/worklet string convention. Unresolved modules
report a file and location. A failed compile retains the last valid preview.

Dedicated `.worker.ts` and `.worker.js` files receive syntax and semantic
diagnostics from an independent WebWorker program with the deployed Engine declarations. Window files keep DOM typing. Monaco's built-in global completion
and hover providers still use the Window context for Worker files; those global
suggestions are not a Worker-specific API reference.

The TSX template uses native ExoJS nodes and widgets, emits `@codexo/exojs/jsx-runtime` and uses the deployment's declarations. The starter binds counter text with `Observable` and `live`, and derives Reset visibility from the same value. Ordinary TypeScript templates use the same project workflow. Every editable model uses two-space indentation; imported source text is preserved. Word wrapping is optional and initially off. On compact screens Monaco's public content-size events grow and shrink the editor with its source. Only files above 5,000 lines use a bounded 900 px editor with internal vertical scrolling to avoid exceptionally large layout surfaces.

Trusted examples and newly authored projects use debounced Auto-run by default. Imported, migrated or resumed projects require a deliberate first Run before Auto-run can execute code. Auto-run can be disabled, and explicit Run belongs to the preview. Changing the entry preserves the selected model, cursor and running snapshot until execution succeeds. Compilation failures retain the last valid preview; failures do not open panels, change presentation, scroll the page or take editor focus.

The preview keeps the existing iframe, generation isolation and teardown
contract. Project asset URLs are staged only for that run and copied into URLs
owned by the preview. A detached preview has its own copy. Arbitrary npm
installation and remote code execution are outside the workspace model.

One unified Console presents chronological runtime logs and exceptions alongside current, deduplicated compilation and TypeScript diagnostics. Persistent diagnostics update in place. Reliable source locations open the appropriate file and position. Severity, copy and clear controls are contextual; Assets is a secondary view. Contents are bounded and independently scrollable. On mobile the closed access row follows the preview naturally and docks at the visible bottom edge only after its original position has scrolled past. Its expanded non-modal drawer does not steal focus or change the source's scroll position. Floating preview bounds account for the visual viewport, safe areas and the drawer; short visible viewports temporarily release sticky presentation to leave room for editing.

Asset assistance uses Monaco's public completion and hover providers, including Markdown images and metadata. The keyboard-accessible asset picker is available from the editor menu and owns its rich preview without reading Monaco's private suggestion DOM. Images load on inspection, and picker audio/video playback requires an explicit action. Project-local assets remain ordinary Explorer items.

### Standalone exports

The ZIP includes the editable files, local assets, a Playground import manifest,
and a Vite/TypeScript scaffold matching the create-exo-app structure. Current
projects include exact built package tarballs because the Next runtime can have
APIs that are not yet published to npm. `vendor:sync` generates these archives
and a source/hash manifest through `sync-project-packages.ts`. The export checks
the manifest and downloaded package hashes before creating the ZIP. Released
Core dependencies retain the project's recorded release provenance; independently versioned content and
build packages use compatible exact archives. An incompatible or unavailable
dependency produces a clear error and a source recovery option.

Install and run an extracted project with Node.js 24 or newer:

```bash
npm install
npm run dev
npm run build
npm run preview
```

Existing user files are never overwritten by generated configuration. A project
that already owns a reserved scaffold path must rename it or use the source
recovery export. Both export modes reserve `exo-playground.json` and
`PLAYGROUND-README.md`; files that collide with either path must be renamed even
for recovery, including case-insensitive collisions. Archives are limited to
512 MiB, with a 256 MiB limit per bundled package. ZIP import validates paths,
file counts, inflated byte limits, file sizes and the manifest, then assigns a
new project identity.

### Gallery capture and refresh

Shipped gallery media lives in `public/playground-media`; it is product content,
separate from untracked review evidence. Posters and short WebM clips are
captured from actual examples. The capture recipes record deliberate pointer,
drag and keyboard input where an idle scene would not demonstrate the feature.

Capture requires Chromium; motion recipes also require FFmpeg on `PATH`.
Install Playwright's Chromium from the repository root, then build and sync the
current runtime before capturing a bounded curated set:

```bash
pnpm exec playwright install chromium
EXOJS_SITE_CHANNEL=next pnpm --filter @codexo/exojs-examples gallery:capture \
  --serve --base-url http://127.0.0.1:4321/ExoJS/next/ --recipe featured
```

Use `--only <example-path>` for a focused refresh and `--stills-only` when motion
is not part of the example. Use `--executable-path /path/to/chromium` for an
existing browser installation and `--ffmpeg /path/to/ffmpeg` when FFmpeg is not
on `PATH`. Extra Chromium flags can be supplied through repeated
`--browser-arg=<flag>` options or `--browser-args-file /path/to/args.json`, whose
contents must be a JSON array of argument strings.

The pipeline verifies source equivalence, runtime identity and nonblank output,
and atomically updates the manifest. Inspect the poster and motion before
shipping them. Media identity includes the version, package version and
runtime/source fingerprint. A current capture cannot stand in for a historical
release, and stale media fails closed after runtime changes.

Cards initially render posters. Only one visible card may play a lazy-loaded,
muted clip. Hover/focus, an explicit touch control, reduced-motion preference,
visibility changes and pointer exit control playback. The gallery does not
instantiate an Engine for each card and initially renders a bounded page.

### Regression coverage

The existing Playground shell suite includes gallery and workspace checks from
`gallery-e2e.ts` and `workspace-e2e.ts`. These drive real controls, keyboard input,
Monaco models and preview frames. Focused unit tests cover persistence/file
invariants, archive boundaries, module graphs, asset references and media
provenance. The browser asset suite also exercises real IndexedDB transactions,
including reopen, abort, migration and competing writers. Keep temporary review
PNGs, clips and measurement reports under the repository's untracked review
directory, and follow the repository PR attachment and visual-acceptance policy.

## AI developer resources

Maintain public instructions in `ai/skills/` and their Guide, Playground and import references in `ai/skills.json`. The site build validates those references against built routes and the package manifests and declarations from the same checkout. It writes the resource manifest, compact API index, entry-point signatures, text Guide and deterministic Skill ZIPs before hashing the site. The release consumes the verified site artifact and includes it in the Full ZIP. Older releases retain their original bytes; consumers can use their official archive when an AI resource is absent. Next identity includes a SHA even if its package version matches Stable. Run `node --import tsx site/scripts/build-ai.ts --check` from the root to compare a built resource set byte-for-byte. The numbered site projection is a separate publishing path. Use the original release ZIP for the matching AI resources until the projection supports these files. Keep evaluation results and research notes in the PR and local diagnostics outside tracked content.

Schema 1 uses paths relative to the site root and symbol IDs of the form `<import-path>#<name>`. Clients can read the resource manifest, find an exact import and symbol in the compact API index and fetch just that entry point's detail file. The detail file includes public declaration signatures where they are portable. A reference link is present when the website documents the symbol directly or lists it on an aggregate page. Public types that describe implementation-specific imports should be read in the installed declaration. The index distinguishes type-only imports from runtime values.

The [Agent Skills format](https://agentskills.io/specification) supports portable folders and progressive disclosure. Providers use their own discovery rules, such as [Codex project guidance](https://learn.chatgpt.com/docs/agent-configuration/agents-md), [Claude Code Skills](https://code.claude.com/docs/en/skills) and [Gemini CLI project context](https://geminicli.com/docs/cli/gemini-md/). [llms.txt](https://llmstxt.org/) is a publishing convention; the full-text variant is an optional context download. Installed [TypeScript declarations](https://www.typescriptlang.org/docs/handbook/declaration-files/introduction.html) remain the authority for code. Exact version selection follows the same principle as [versioned documentation](https://docs.readthedocs.com/platform/stable/versions.html).

Browser and IDE clients can already fetch these resources, Node scripts can filter the JSON, and a CLI would wrap the same operations. A dedicated [MCP](https://modelcontextprotocol.io/specification/latest) service would add a process and configuration for read-only file retrieval. [WebMCP](https://webmachinelearning.github.io/webmcp/) is a draft browser interface whose tool availability depends on the client and page. Neither is required for these workflows. Keep the data directly accessible so a client can add its own wrapper without introducing runtime dependencies or credentials.
