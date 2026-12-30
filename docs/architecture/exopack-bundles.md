# ExoPack bundle boundaries and byte cost

This qualification compares ordinary production artifacts from baseline `647838f4ade3628ca14c1d5e41c55bd73b2aed2b` and reviewed checkout `2ac4b142e190a6edb409cc5f94c8458c5025f570` on 2026-12-15. The current production source stamp is `844e2ca900e67784a3f52a6fcf6c72f85f9e6694`, matching the final implementation from `e2e5772788b1fbed6a534b582ec148edd9c84620`. Both builds use the same dependency lock. The baseline was built in an independent detached worktree with its own dependency installation; the development and publication checkouts were not repointed to that installation.

The [reproducible harness](../../scripts/qualification/exopack-bundle.ts) and [machine-readable results](../../scripts/qualification/results/exopack/bundles.json) record artifact hashes, source-map hashes, repository source stamps, tool versions, module contributions and the harness SHA-256. The harness verifies that each production source stamp matches its checkout before and after the comparison and rejects unpublished source inputs in consumer bundles.

## Measured sizes

The consumer entries re-export the named APIs from built `dist/esm` modules. Both revisions use esbuild 0.28.2 with browser/ESM output, ES2022 target, minification, tree shaking and identical options. Gzip uses Node's level 9 implementation. Measurements used Node 24.24.0 on Linux x64; they measure byte size, not execution time or memory use.

| Consumer bundle                             | Minified bytes | Gzip bytes |
| ------------------------------------------- | -------------: | ---------: |
| Baseline `Loader`                           |        474,474 |    135,835 |
| Current `Loader`                            |        479,873 |    137,449 |
| Current `AssetPack`                         |         28,348 |      9,405 |
| Current `Loader` and `AssetPack` together   |        507,903 |    146,345 |
| All current `@codexo/exojs/exopack` exports |         28,450 |      9,457 |

The Loader integration adds **5,399 minified bytes and 1,614 gzip bytes** in this consumer. Its mount, resolution and representation behavior therefore has a measured mandatory code cost. Adding `AssetPack` to the current Loader consumer adds **28,030 minified bytes and 8,896 gzip bytes**. This optional gzip cost is measured from the combined bundle, where shared code and compression context are accounted for; independently compressed bundle sizes are not additive.

The complete prebuilt core artifact also changes. Direct gzip of `dist/exo.esm.js` grows from 502,254 to 503,921 bytes, an increase of 1,667 bytes; its raw size grows from 1,872,828 to 1,878,263 bytes. These direct-file figures use the same gzip settings on both production outputs. The repository's `pnpm size` gate may rebundle its inputs, so its reported size is a separate measurement. The existing full-core budget remains **700 KB**, unchanged by this work. No new or raised budget was used to obtain these results.

## Optional implementation boundary

The harness checks two independent emitted representations. Neither complete core source map contains an `assets/pack/` source. Neither Loader consumer has an emitted contribution from `dist/esm/assets/pack/`. The opt-in consumers contain seven pack implementation modules, including the reader, index validation, random-access sources and cryptographic helper. These checks cover emitted implementation code; a type-only reference to `AssetPack` does not contribute its class implementation.

Loader's integration helpers remain present in the ordinary core path. The current consumer includes `assetPackMounts` and `assetSourceRequest`, together with the existing Loader and decoder. The measured mandatory delta above captures their aggregate impact after tree shaking and minification. Bundle exclusion alone would not establish zero allocation, zero branch cost, startup improvements or a runtime performance advantage; those properties require separate execution measurements.

## Reproduction

From a reviewed implementation checkout, create an independent baseline worktree and build both revisions through their normal production command:

```sh
git worktree add --detach ../exojs-size-baseline 647838f4ade3628ca14c1d5e41c55bd73b2aed2b
pnpm --dir ../exojs-size-baseline install --frozen-lockfile --offline --ignore-scripts
pnpm --dir ../exojs-size-baseline build
pnpm install --frozen-lockfile --offline --ignore-scripts
pnpm build
node scripts/qualification/exopack-bundle.ts ../exojs-size-baseline .
```

An empty dependency store requires a normal lockfile-pinned installation before the offline reproduction can succeed. Each checkout needs its own `node_modules`; copying workspace dependency links from another checkout can resolve the wrong implementation. The harness accepts an optional final JSON output path. Its source-stamp and equal-lock assertions prevent comparing stale artifacts or silently different dependency versions.

This result qualifies built production artifacts. Installed npm consumers, browser operation, compression throughput, frame pacing and release-wide budgets are recorded by their respective qualification workflows.
