# Presentation and capture handoff

## Visual modernization

Keep the current Home, Docs, Playground and Benchmarks primary navigation. Blog and Tools should not appear until they contain useful content. The new version picker is intentionally modest. Use the existing application layout and version resolver rather than designing a second website application from scratch.

- Version selection is explicitly a change of destination and engine identity; retain locale, route, query and fragment where possible. Render an unavailable-release state instead of hiding incompatible content or switching to the newest version.
- Catalog cards should use the version manifest and exact catalog record for source, capability, curriculum, featured and media selection. Compare the selected manifest with another manifest to classify added, changed and removed entries. Do not infer identity across renames. Curated featured and showcase lists can be version-authored catalog data rather than hardcoded presentation content.
- Use the existing Playground project editing and export contracts. Never make a source reader appear executable; only enable Run when a verified runtime matching the selected version is available.
- Keep source-region snippet components and the existing accessible static API pages. The subsystem navigation index is shared across locales; browser clients fetch only the referenced subsystem. The archive reader consumes a separate compact index and lossless record payloads.
- Existing current-version global search is Pagefind. A future scope selector should consume the validated archive search data, label the exact availability and keep navigation deliberate. Do not conflate version labels with search results from another runtime.
- Keep benchmark raw evidence, provenance, comparisons and gates. A new interactive benchmark canvas is not part of this migration.

## Local capture and qualification

Use the established gallery capture recipes and manifests without replacing their fingerprints. Bind captures to the exact Example source, assets, runtime SHA, backend and configuration. Store media by its bytes and link it through the version-specific media metadata. When any input fingerprint changes, recapture only affected scenarios. The reader profile excludes large media; a fully qualified showcase application must resolve poster and motion resources from a manifest with the necessary media profile.

Run physical RTX WebGL2 and WebGPU verification on the local workstation after the final qualified integration baseline is available. Preserve existing screenshot/motion recipes, capture resolution, deterministic scripted interactions and evidence conventions. Capture the version picker at desktop/mobile sizes, API sidebar and member anchors, current-runtime Playground example editing, historical unavailable-runtime status, language selection and search version scopes. Compare verified stable/next/preview channel composition before requesting publishing approval. No generated imagery is evidence of engine output.

Cloud verification can exercise static navigation, content integrity, software-rendered browser workflows and controlled preview fixtures, but cannot substitute for physical rendering qualification. The existing physical capture gates remain unchanged.
