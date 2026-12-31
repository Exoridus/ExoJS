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
- Scale independent review to risk: require it for public API or architecture changes, rendering, lighting, physics, networking, security, and other substantial or high-risk changes. For small isolated fixes it is optional; for documentation-only or trivial edits it is not required unless the change has substantial technical risk. For site and UX changes, perform targeted functional and visual checks. Review the final affected code and qualification inputs independently where required; resolve substantive findings before merging. Reuse review evidence for unchanged inputs only after verifying that equivalence.
- Keep PRs in Draft until the required hosted verdict, applicable independent review and visual qualification are complete. Agents may assess visual evidence against established requirements; request human acceptance only for actual design or product decisions, or when expressly required by the maintainer. Merge only within explicit maintainer authorization, without bypassing required checks or branch protections. Publish through the [Release workflow](scripts/release/RELEASING.md) with its protected approval.

## Pull requests

- Treat the PR description as the durable technical record: summarize the reason and shipped changes, compatibility and migration where applicable, material performance results, concise final validation with links to evidence, and real limitations. Include representative screenshots or clips when the change is visual. Keep the description current rather than appending a chronology.
- Do independent agent reviews and coordination privately in the working session. Do not post agent review transcripts, approval receipts, intermediate CI statuses, monitoring updates, handoffs, repeated check results, raw logs or session links in PR conversations. Use GitHub Checks/Actions for CI status and artifacts, and the task session for progress. Preserve human discussions and substantive technical findings; do not use the PR as a status board. Do not trigger automatic public agent review comments; meet any repository-required native review through the existing authorized process.
- Keep raw diagnostics, review records and handoffs under untracked `.workspace/` or in appropriate CI artifacts. Do not add tracked research, implementation, handoff or status reports.

## Public developer Skills

Public application guidance lives in [the site Skill sources](site/ai/skills/). Use this file for repository engineering guidance. When changing a public API, check which Skills or linked examples describe the affected workflow. The site build validates Skill references against the built declarations and packages the resources with the site snapshot.

## Maintainer documentation skills

Canonical maintainer writing rules live in version control so every session applies them, including fresh Cloud sessions without user-level skill installations:

- Use [the ExoJS documentation skill](.agents/skills/exojs-docs/SKILL.md) for Guides, READMEs, `docs/`, runnable teaching examples and TSDoc/TypeDoc API comments.
- Use [the ExoJS editorial skill](.agents/skills/exojs-editorial/SKILL.md) for Sundial blog release stories, engineering articles and interactive showcases.

Keep maintainer skills under `.agents/skills/`, separate from public end-user Developer Skills in `site/ai/skills/`. Repository rules and formatting override general user-level writing skills where they disagree.

## Worktrees

Base independent work on current `origin/next` and target `next`. Put new linked worktrees outside the repository under the configurable development root (`DEV_ROOT`, default `~/Development`): `<DEV_ROOT>/.worktrees/<project>/<short-name>/`; private workspaces/handoffs live under `<DEV_ROOT>/.workspace/<project>/<short-name>/` and caches under `<DEV_ROOT>/.cache/<project>/<short-name>/`. Use `~/.config/dev-hygiene/tools/new-worktree.ps1` where available; never hardcode machine-specific absolute paths in repository code. Existing active/paused worktrees under the legacy in-repo `.worktrees/` remain valid until their owners complete handoffs and release them. Check concurrent work before editing shared files. Keep each checkout's writable dependencies and generated output separate and reuse the shared package store on the same volume. Check disk space before large operations. Keep active and unmerged worktrees, and inspect clean status, remote integration, processes and locks before retiring a worktree through native Git without force; reuse existing inventories and metadata rather than repeated status/log scans. Preserve a recovery point before destructive operations. Reuse authorization for routine steps within the task.
