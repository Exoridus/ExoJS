---
name: exojs-docs
description: Write and review ExoJS technical documentation, Guide pages, READMEs, architecture docs and TSDoc API comments. Use for maintainer documentation work on ExoJS itself.
---

# ExoJS technical documentation

Read `AGENTS.md`, `CONTRIBUTING.md` and, for `site/` work, `site/AGENTS.md`. This is a maintainer skill. Keep it outside `site/ai/`, public skill bundles and published packages. For Sundial blog release stories, engineering articles and interactive showcases, use `.agents/skills/exojs-editorial/SKILL.md`.

Repository conventions override general user-level writing skills when they disagree. In ExoJS, code snippets follow Oxfmt and ESLint (2-space indentation, never tabs), Markdown prose uses one long line per paragraph rather than hard column wraps, and punctuation stays ASCII.

## Document mode and audience

Follow [Diataxis](https://diataxis.fr/) and give each document one primary mode:

- **Tutorial**. Guide a learner to one working result in order. State what the reader builds and what each step produces. Keep background explanation to one clause and link out.
- **How-to**. Solve a concrete developer task with direct steps and realistic forks. Assume competence and name the page by the task.
- **Reference**. Describe symbols, options, units, defaults and contracts dryly and accurately. Mirror the public API structure.
- **Explanation**. Explain one bounded design topic: constraints, alternatives, trade-offs and history. Put design commentary here, not inside reference tables or procedures.

Split and link when a page starts mixing modes. Keep maintainer documentation separate from public end-user Developer Skills in `site/ai/skills/`. When a public API changes, check whether any public Skill or linked example in `site/ai/` needs a matching update.

## Prose and terminology

Apply [Google developer documentation style](https://developers.google.com/style/):

- Write clear, natural contemporary English. Address the reader as "you" in present tense and prefer active voice.
- Use exact exported symbol, subpath (`@codexo/exojs/...`), file, flag and command names rather than vague synonyms. Keep one name per concept across prose, code and controls.
- Use sentence-case headings, straight ASCII quotes and periods or commas instead of em dashes or decorative punctuation. Do not use decorative emojis.
- Cut generic AI filler and hedging: avoid words such as "delve", "crucial", "pivotal", "showcase", "testament", "underscore", "vibrant", "leverage" and "utilize", abstract metaphor nouns ("substrate", "wedge", "harness", "scaffolding", "paradigm", "flywheel"), "not just X, but Y" framing, forced lists of three, trailing "-ing" clauses that add no fact, bold labels that restate their line and generic closing summaries.

## Code samples and API links

Follow [Google Technical Writing sample code guidance](https://developers.google.com/tech-writing/two/sample-code):

- Every teaching excerpt that demonstrates runtime behavior, including small fragments, must trace back to a genuinely runnable canonical example following the Guide sources rules in `CONTRIBUTING.md`. Place complete authored programs under `examples/guides/**` (or `packages/exojs-react/examples/guides/*.tsx` for the React chapter) and embed full listings or named regions through `SourceSnippet` rather than maintaining unbacked inline copies.
- Isolated signatures, type shapes or explanatory fragments are permitted only when clearly labeled as non-runnable and not presented as runnable usage. Fenced TypeScript fragments in MDX remain checked by `pnpm typecheck:guides`.
- Keep examples portable and self-contained: use public package imports (`@codexo/exojs`, `@codexo/exojs/<subpath>`, `@codexo/exojs-assets`), avoid Playground-only globals, show canvas mounting and awaited startup, and clean up owned resources when lifecycle matters.
- Do not lock in any Guide preview presentation, embed layout or interactive chrome design in documentation rules before that preview design has separate maintainer approval.
- Keep symbol names, parameter values and initial states identical across prose, excerpt and full source.
- Verify links against current routes (`/ExoJS/api/<symbol>/`, `/ExoJS/guide/...`), current package manifests and built declarations. Note when a page on `next` describes unreleased behavior that differs from the latest npm release.

## TSDoc comments for TypeDoc

Follow [TSDoc](https://tsdoc.org/) and [TypeDoc TSDoc support](https://typedoc.org/documents/Doc_Comments.TSDoc_Support.html) within ExoJS's existing TypeDoc pipeline (`site/scripts/build-api.ts`). Do not replace TypeDoc or change public API signatures for documentation edits.

- Document contractual behavior where it matters: units (seconds, radians, pixels, world units, bytes), defaults, coordinate systems, ownership and disposal lifecycle, mutability or immutability, failure modes and thrown errors, and side effects.
- Put the core contract in the summary paragraph first. `site/scripts/build-api.ts` renders `comment.summary` into class/type overview paragraphs and collapses member summaries to a single line (stripping inline backticks on member rows), so member summaries must read cleanly as one plain sentence.
- Use TypeDoc-supported syntax (`{@link Symbol}`, `@param`, `@returns`, `@defaultValue`, `@deprecated`, `@remarks`, `@example`) and ExoJS's recognized modifier tags (`@stable`, `@advanced`, `@internal`, `@readonly`, `@override`, `@public`, `@protected`, `@private`). Remember that `@advanced` classifies a symbol as advanced tier and `@internal` excludes it from public API output.
- Do not restate obvious TypeScript types, write empty tags, or invent unrecognized custom tags.

## Evidence and review

- Ground technical claims in checked code, tests, declarations or recorded measurements. Preserve hardware, browser, backend (WebGPU vs WebGL2), build and workload conditions on every performance or capability statement.
- Check git history and merged PR discussions before explaining why a design exists. Cite recorded decisions, label your own inferences explicitly and leave unrecorded motives open.
- Validate changes with the narrowest relevant checks: `pnpm docs:api:check` for API comments, `pnpm typecheck:examples` for `examples/guides/**`, `pnpm typecheck:guides` for fenced MDX fragments, `pnpm exec vitest run test/site/readme-examples.test.ts` for README snippets, and `pnpm --dir site test:ai` or `pnpm site:build` when site or Guide sources change.
- Scale independent review to risk per `AGENTS.md`: for substantial documentation rewrites, public API contract changes or benchmark and architecture claims, have an independent reviewer check accuracy, code-to-prose consistency, link validity and unsupported claims before leaving Draft.
