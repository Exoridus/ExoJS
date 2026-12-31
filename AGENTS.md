# ExoJS agent instructions

ExoJS is a TypeScript-first browser runtime. Core lives at the root and optional extensions, integrations and tools live in `packages/`. Read the affected code, tests and package guidance first. Use [CONTRIBUTING.md](CONTRIBUTING.md) for repository conventions.

## Engineering

- Breaking changes are welcome before v1.0 when they improve the architecture. Delete superseded code, tests and configuration. Git history is the archive. Keep a compatibility layer only when its supported callers justify it.
- Fix root causes and affected callers within scope. Treat exports, types, serialization, defaults and runtime behavior as public contracts. Keep Core independent of extensions, use public package entry points and preserve opt-in behavior.
- Preserve WebGL2 and WebGPU parity where supported. Respect allocations, lifetimes and ownership on hot paths. Measure material performance changes.
- Keep source comments focused on durable constraints. Follow `.agents/skills/exojs-docs/SKILL.md` for concise English API documentation and prose with ASCII punctuation. Preserve file line endings and follow `.gitattributes`.

## Playground

- Follow [the Playground design standard](examples/DESIGN.md) for all example, discovery, preview and export work. Start with a visible subject and a direct action. Ordinary demos must not ship persistent control panels or bars. Preserve direct routes for useful fixtures. Require desktop and compact interaction evidence before approval.

## Validation and release

- Use targeted local formatting, lint, typechecks and named tests. The push hook runs static checks. Hosted CI qualifies the proposed change. Use full CI when the change affects shared inputs or when the release warrants it.
- Reuse authoritative checks while their inputs and artifact hashes hold. Use failed-job reruns on the same workflow run. Explain what changed before repeating an expensive success.
- Keep correctness assertions and required checks intact. Use deterministic frames for visual assertions where practical. Run physical benchmark acquisitions only with explicit access to the relevant hardware window.
- Keep PRs in Draft until the required verdict, independent review of the final proposed head and applicable visual acceptance are complete. Merge only with explicit maintainer approval. Publish through the [Release workflow](scripts/release/RELEASING.md) with its protected approval.
- Put decisions, qualification results and limitations in the PR. Attach screenshots and clips there or use CI artifacts. Keep diagnostics under untracked `.workspace/`. Do not add tracked research, implementation, handoff or status reports.

## Public developer Skills

Public application guidance lives in [the site Skill sources](site/ai/skills/). Use this file for repository engineering guidance. When changing a public API, check which Skills or linked examples describe the affected workflow. The site build validates Skill references against the built declarations and packages the resources with the site snapshot.

## Maintainer documentation skills

Canonical maintainer writing rules live in version control so every session applies them, including fresh Cloud sessions without user-level skill installations:

- Use [the ExoJS documentation skill](.agents/skills/exojs-docs/SKILL.md) for Guides, READMEs, `docs/`, runnable teaching examples and TSDoc/TypeDoc API comments.
- Use [the ExoJS editorial skill](.agents/skills/exojs-editorial/SKILL.md) for Sundial blog release stories, engineering articles and interactive showcases.

Keep maintainer skills under `.agents/skills/`, separate from public end-user Developer Skills in `site/ai/skills/`. Repository rules and formatting override general user-level writing skills where they disagree.

## Worktrees

Base independent work on current `origin/next` and target `next`. Put new linked worktrees outside the repository under the configurable development root (`DEV_ROOT`, default `~/Development`): `<DEV_ROOT>/.worktrees/<project>/<short-name>/`; private workspaces/handoffs live under `<DEV_ROOT>/.workspace/<project>/<short-name>/` and caches under `<DEV_ROOT>/.cache/<project>/<short-name>/`. Use `~/.config/dev-hygiene/tools/new-worktree.ps1` where available; never hardcode machine-specific absolute paths in repository code. Existing active/paused worktrees under the legacy in-repo `.worktrees/` remain valid until their owners complete handoffs and release them. Check concurrent work before editing shared files. Keep each checkout's writable dependencies and generated output separate and reuse the shared package store on the same volume. Check disk space before large operations. Keep active and unmerged worktrees, and inspect clean status, remote integration, processes and locks before retiring a worktree through native Git without force; reuse existing inventories and metadata rather than repeated status/log scans. Preserve a recovery point before destructive operations. Reuse authorization for routine steps within the task.
