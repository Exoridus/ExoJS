# ExoJS Site

The private Astro and React workspace builds the Guides, API reference and Playground. After [repository setup](../CONTRIBUTING.md#one-time-clone-setup), run `pnpm --dir site dev` from the root. Edit [Guide sources](src/content/guide/), [example sources](../examples/README.md) or [brand inputs](public/brand/README.md) in place. The [site authoring rules](AGENTS.md) cover accessibility and validation.

## Relationship to `../examples`

- `../examples` is the canonical source for example scripts, manifest, and shared assets.
- `examples:sync` mirrors `../examples` (without the guide sources and the `assets/` authoring media) into `site/public/examples` for playground runtime serving; `vendor:sync` serves `@codexo/exojs-assets` and its catalog media under `site/public/vendor/exojs-assets`.
- `site/public/examples` and `site/public/vendor` are generated artifacts (gitignored).

This keeps source ownership outside the site framework while preserving the existing runtime contract (`preview.html` + static `examples/*.js` + `assets/*` URLs).

## Versioned site composition

Website history starts with v0.23.0. Earlier releases remain available on [GitHub Releases](https://github.com/Exoridus/ExoJS/releases). Before a release leaves Stable, pin its official Full ZIP digest and artifact source in the release inventory below.

Stable uses `/ExoJS/`, Next uses `/ExoJS/next/`, and numbered releases use `/ExoJS/vX.Y.Z/`. New builds serve English pages directly, including guides, API records, benchmarks and Playground example routes. The channel determines the runtime and the default search scope.

`scripts/pages/versioned/source-snapshot.ts` creates complete content inventories from Git objects and the corresponding verified site builds. Older revisions supply API records directly from Git. New builds include a single compressed `api-records.json.gz` in the channel manifest and Full ZIP. The publisher checks its digest, source commit, version, channel and rendered routes before indexing it. It never runs code from a historical checkout. An explicit `TAG=ARTIFACT_SHA` identifies an official site built at a different source commit from the tag and records both identities. `static-platform.ts` consumes verified Stable and Next trees and optional verified historical trees. It adds static release routes, a content registry, isolated guide snippet records, and exact runner dependencies. It enforces the existing Pages size budget. Original published ZIPs remain available at their release locations.

```sh
node scripts/pages/versioned/source-snapshot.ts STORE STABLE_TAG NEXT_SHA HISTORICAL_TAG --site=next=VERIFIED_NEXT_SITE
node scripts/pages/versioned/static-platform.ts VERIFIED_CHANNELS STORE OUTPUT HISTORICAL_TAG=VERIFIED_HISTORICAL_SITE
node --import tsx site/scripts/version-platform-e2e.ts OUTPUT EVIDENCE chromium
```

For each release without API data in Git, also pass `--site=vX.Y.Z=VERIFIED_RELEASE_SITE`. The deployment composer supplies the selected sites automatically. A missing build is an error. Retain the original Full ZIP and record its digest and source revision when adding a release to the archive inventory.

The release publisher can supply the verified `site-stable-<source-sha>` and Next candidates alongside the independently retained release inventory. Canonical `packages/exojs-bench/results/release.json` belongs to the source revision of its corresponding release. The reader preserves the release's benchmark pages and result files, and media displays require matching capture provenance. The historical Playground runs the verified original JavaScript for a selected example and lets users edit and download its compiled source. Releases without a verified runner expose authoring sources. The SDK package pipeline owns its separate runtime and example artifacts.

After maintainers enable `VERSIONED_PAGES_ENABLED=true`, the existing **Deploy Pages** workflow composes the archive from the selected verified channel artifacts and the pinned official Full ZIPs. Its final size report covers the complete upload. The publisher verifies the original manifests and can reconstruct both candidates byte for byte. It moves only reviewed, digest-matched inline scripts on API and guide pages to shared files with subresource integrity. The reader verifies both compressed and decoded text. Search indexes remain plain JSON for earlier channel bundles. Canonical builds redirect old locale bookmarks, and a retained older Stable channel receives canonical links that redirect to its original English pages. The release inventory in `scripts/pages/versioned/compose-deployment.ts` holds the official Full ZIP digest and artifact source for each retained numbered release.

The archive projection publishes verified standalone media from the original demo catalog and the categorized asset library once by content digest and extension. A byte-identical file in a verified live catalog takes precedence over a new archive copy. When both channels contain identical self-contained Meridian models, compatible Next builds use the Stable files through the same URL resolver for previews, asset suggestions and project downloads. The archived asset module points to those ordinary static URLs. Distinct catalog paths keep distinct loader keys even when they share one file. Files whose loaders use relative references, such as bitmap-font pages and external model resources, stay in the release's runner tree. The runtime record identifies the original site artifact and the files served by the resulting runner. The publisher can recover the original Stable and Next trees from a retained versioned deployment using their build manifests.

## PR preview publication

The preview origin serves `/ExoJS/pr/<number>/` through the read-only Worker in `scripts/pages/versioned/preview-worker.ts`. Use a private, preview-only R2 bucket and a dedicated HTTPS origin. The configuration template binds the bucket as `PREVIEW_BUCKET`. Install the Worker separately before enabling GitHub publication.

The `preview-publish` GitHub environment holds the bucket-scoped `PREVIEW_R2_KEY_ID` and `PREVIEW_R2_KEY_SECRET` credentials. Its trusted workflows use `PREVIEW_ORIGIN`, `PREVIEW_R2_ENDPOINT` and `PREVIEW_R2_BUCKET` as environment variables configured in GitHub. `PREVIEW_PUBLICATION_ENABLED=true` enables publication. `PREVIEW_MODE` defaults to `manual` and also accepts `disabled` and `maintainers`. Maintainers can run `/preview`, `/preview refresh`, `/preview status`, or `/preview delete` on a PR, or select the equivalent operation under **PR previews** in Actions.

Preview updates require a same-repository head and the successful CI verdict for that exact SHA. A read-only job can reuse a compatible `dist` artifact and builds the site at the PR's stable URL. The trusted publisher verifies the archive before uploading content-addressed objects, then rechecks the head and commits a conditional ledger update. Failed builds leave the deployed revision available. Preview writers and cleanup share a bucket lease. Keep the bucket dedicated to that workflow.

The publisher stores common HTML as a template and records the deployment identity, asset names and Astro island IDs needed to recover the original bytes. It checks every transformed page against its verified input before upload. The Worker restores those bytes under the PR's stable path and serves live update status without a site build.

Merged previews expire after three days by default. Set `PREVIEW_POST_MERGE_DAYS` to `0`, `1`, `3`, or `7`. Unmerged closed PRs are removed, and idle open previews expire after `PREVIEW_INACTIVITY_DAYS` (default 14). Scheduled and manual cleanup remove objects unreachable from the preview ledger. The existing **Preview deployment dry run** workflow verifies an artifact without contacting or changing the preview host.

## Local development

Install the workspace and build the library once from the repository root so the site can sync `../dist` into its private vendor directory:

```bash
pnpm bootstrap
pnpm build:all
pnpm --filter @codexo/exojs-examples dev
```

Do not run a separate install inside `site/`; it is already a workspace package and uses the root lockfile.

## Generated API reference

Edit the TypeScript declarations and JSDoc. Astro generates the API collection before development, sync, typechecking and builds. The dev server watches the source inputs. Run `pnpm docs:api:generate` from the repository root for a standalone refresh. Guide tests and the consumer check prepare their own input.

The ignored `site/.api-cache/` directory holds one slug-keyed collection and intermediate TypeDoc results per TypeScript project. Content hashes cover source files, configuration, the generator, the schema, Node and the locked dependencies. Existing source edits invalidate the programs that read those files. File additions, deletions and configuration changes invalidate every program. A failed conversion leaves the last complete collection in place.

The sync gate runs `pnpm docs:api:check`. Two independent clean conversions must agree byte for byte. It checks the entry points, declaration and aggregate member inventories, schema, signatures and slugs, and rejects tracked output. Astro, Pagefind and the AI resources use the same build's records.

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

The Playground index is an example-first gallery. Whole cards open examples directly. Genuine motion captures play on fine-pointer hover or keyboard focus, restore their posters on exit, and respect visibility and reduced motion. Every example is in one list: `PLAYGROUND_LEADING_PATHS` in `src/lib/curation-catalog.ts` decides what it opens with, the rest follows in catalog order. `src/lib/playground-topics.ts` maps catalog sections and tags to the few topics a visitor can choose, and the search beside them covers titles, descriptions and tags. Site search includes the same examples with direct links. Inside a workspace, a compact category navigation opens other examples. Narrow screens use the collapsible navigation sheet.

CI and the release site job capture every public example against the verified built site using software Chromium and the deterministic frame clock. The completed gallery replaces the previous gallery directory and its files enter the build manifest. To prepare a Pages-only gallery repair for an existing Stable release, make a copy of its verified site artifact and use the exact source checkout recorded in the manifest:

```bash
node --import tsx site/scripts/capture-gallery.ts --built-site <verified-stable-copy> --source-root <exact-release-checkout> --recipe gallery
```

Qualify the repaired site in the composed Pages tree before requesting publication. The command keeps the original build identity and replaces only the gallery and its hashed inventory.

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

An opened example stays in memory until its content changes: its name, entry,
folders or files, but not its tabs, cursors or layout. The first change stores
it with a digest of the shipped original. "Pick up where you left off" lists
`listSavedWork()`: created, imported and duplicated projects, and examples that
differ from their original. Earlier builds stored every opened example without
a digest; those copies are compared with the shipped sources and stay listed
when that proves nothing. Nothing is deleted.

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
Every public catalog entry has a recipe in `scripts/gallery-capture-recipes.ts`;
a unit test fails for an entry without one.

Capture requires Chromium; motion recipes also require FFmpeg on `PATH`.
Install Playwright's Chromium from the repository root, then build and sync the
current runtime before capturing the gallery:

```bash
pnpm exec playwright install chromium
EXOJS_SITE_CHANNEL=next pnpm --filter @codexo/exojs-examples gallery:capture \
  --serve --base-url http://127.0.0.1:4321/ExoJS/next/ --recipe gallery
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
instantiate an Engine for each card and initially renders a bounded page. Further
pages are added as the visitor approaches the end of the list, or through **Show
more examples**. The filters, the page count and the position belong to the
browser history entry, so returning from an example restores them.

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
