---
name: exojs-editorial
description: Plan, write and review ExoJS release stories, engineering articles and interactive showcases for the Sundial blog. Use for maintainer editorial work on ExoJS itself.
---

# ExoJS editorial desk

Read AGENTS.md, site/AGENTS.md, `.agents/skills/exojs-docs/SKILL.md` and the current blog collection. This is a maintainer tool. Keep it outside site/ai, public skill bundles and packages. Follow `exojs-docs` for shared prose, code-sample, API-link and evidence standards; use this skill for Sundial blog commissioning, release staging and interactive article review.

## Commission the piece

Write down the reader's decision and a moment that could change it. Draft the index line first. Can someone scanning only the title, topics and summary tell what they can build? Compare the lead with the strongest omitted capability. Replace the lead if the omission would misrepresent the release.

- **Release**. Read the whole tagged change record. Rank changes by new creative possibilities, impact on existing projects and strength of evidence. A patch might deserve one audible correction. A new renderer deserves a scene that combines systems. Explain the breaking change most likely to surprise the reader. Link the full release.
- **Engineering**. Follow a surprising observation back to the constraint, alternatives and actual choice. Show evidence that distinguishes explanations. Give the boundary case where the advice changes. Link the relevant release.
- **Showcase**. Put the finished work first. Let the reader change something an artist would care about. Reveal one difficult shot or interaction through the implementation. Credit the makers and link the complete source. A second page needs its own discovery beyond the release demo.

Choose the structure after seeing the material. Avoid quotas and repeated section rhythms. Connect related posts in both directions. Send reference questions to the relevant guide.

## Establish the record

1. Confirm release publication date, tag commit and shipped npm version independently. Compare the previous stable tag, examples, public declarations and qualification reports. Use the repository's history and merged PR discussion for intent. Code establishes behaviour. Attribute interpretations and leave missing motives open.
2. Keep a working list pairing each consequential claim with its source. Preserve conditions on measurements, including hardware, build and workload. Name reproductions and distinguish recorded data from a new rendering.
3. Exercise the exact package through public imports. Type-check excerpts in their stated context. Test the interaction itself. Never substitute the workspace package for a release. Record asset provenance, modifications and licences. Verify source links at the tag and generated links at the deployed base.

## Write through the experience

Use contemporary English and the vocabulary in the public API. Lead with the change or the image that carries the idea. Direct attention to something specific before explaining its cause. Give readers a small piece of code they can change and a way to inspect the whole program. Keep names, values and initial states consistent across prose, code and controls.

Read aloud. Keep a distinctive phrase, a surprising number, an honest trade-off. Cut generic launch claims, imaginary developer frustrations, unsupported "we wanted" stories and paragraphs that restate headings. No em dashes. Vary pace. Leave natural contractions alone. Respect original quotations and technical terms. If an edit loses precision or personality, revert it.

## Review on the page

- Compare the original with the edit. Record one improvement or regression in subject choice, voice, reader value, naturalness and factual precision. Ask a separate reviewer to challenge the strongest claim.
- Test the first screen, action, result and reset. Capture the meaningful state, including narrow screens. Prefer engine output for rendering, sound for audio, diagrams for invisible relationships. Check keyboard, touch, reduced motion, silent and static fallbacks, hidden tabs, resource teardown and both applicable backends.
- Check mobile code, dates, source access, cross-links, filters, channel independence and indexing. Check that the release and its companion teach different things. Report results and remaining uncertainty in the PR. Keep review media out of the source tree except published article assets.

One useful test after staging a still is to hide the caption. Can a reviewer point to the promised subject? In the first 0.22 draft the lead discussed a ferry outside the frame. The revised shot lets readers follow the light behind an ear. Keep the shot-specific detail even if a generic sentence would be shorter.
