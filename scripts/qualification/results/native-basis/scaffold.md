# Generated application and Playground package selection

The private native package passed a real `create-exo-app` minimal application build with its generated TypeScript and Vite configuration unchanged. Playground's project-export packer also selected that same native package when given the preview's resolved package directory. The ordinary production worker remains the WASM reference.

## Generated application

[The complete result](scaffold-2026-12-06.raw.json) records the successful run from 2026-12-06 04:18:17.752 to 04:18:35.379 UTC on Linux x64, Node 24.22.3. These timestamps describe a qualification run, not a performance benchmark.

The check packed the actual built `create-exo-app` package, installed it and the native engine tarball offline outside the repository, and invoked the installed `bin/create-exo-app.js`. Its generated minimal application retained `vite.config.ts`, `tsconfig.json`, `index.html` and `MainScene.ts` byte-for-byte, including after the build. The generated engine dependency was changed to a local copy of the qualification tarball. The only application-code addition was ordinary `app.loader.load({ type: 'texture', source: '/texture.ktx2' })` followed by a `Sprite`; no transcoder configuration was added.

The application then installed its own dependencies offline with the template's tooling ranges unchanged: TypeScript `^7.0.2` and Vite `^8.3.1`. The resolved versions were TypeScript **7.0.2** and Vite **8.4.1**. Its actual `tsc --noEmit` and `vite build` commands passed. The runner verified that the engine installation was physically inside the external consumer directory, that both installed texture workers matched the candidate, and that Vite emitted exactly one native texture worker automatically.

| Verified artifact             |      Bytes | SHA-256                                                            |
| ----------------------------- | ---------: | ------------------------------------------------------------------ |
| Native engine tarball         | 10,032,318 | `4af68f91e43df62b3b49c1d00a3b86495ddf99f29e96055494232e5414d2e754` |
| Packed `create-exo-app`       |    486,929 | `fc5cfa24677ae158dc9bc412c06d4afa82c90a5d791bf052053343c0bfd3da53` |
| Vite-emitted native worker    |    628,786 | `cd9e683d2b4b2a25fa3bc650ba4dbc760d10eb7bef6fec182e9f6eaeffd3ef35` |
| Atlas UASTC-Zstandard fixture |      3,822 | `fbc1dffc6f6870509da5a778ca93af2a13e841ecdc15a8bc4da0186df530ff5d` |

The emitted application audit covered five files and 2,180,706 bytes. It rejected Basis WASM/glue and applied the strict JavaScript dependency/evaluation policy to the emitted texture worker. The engine's unrelated optional WASM asset API remains outside that worker policy.

An [initial offline attempt](scaffold-cache-miss-2026-12-06.raw.json) correctly failed because the declared TypeScript 7.0.2 package was absent from the local store. A separate temporary tooling project populated the store through an ordinary online install; the recorded successful qualification then ran fully offline. This establishes offline use of an available package cache, not a network-free bootstrap of Vite and TypeScript.

Reproduce after building the fresh private package described in [the qualification guide](../../NATIVE_BASIS.md):

```sh
pnpm --filter create-exo-app build
node --import tsx scripts/qualification/native-basis-scaffold.ts
```

The runner reports missing cached tooling as a failure. It does not substitute a different compiler, relax the template dependency ranges, bypass typechecking or introduce a worker configuration into the generated application. Raw results include the exact runner-source hash and all emitted-file hashes. They also record the final application entry, package manifest and texture hashes immediately before compilation, and the runner verifies those files again after the build.

## Playground project-package selection

The preview's vendor sync already resolves `EXOJS_PACKAGE_PATH`. It now passes that selected package directory to `syncProjectPackages(corePackageRoot = repoRoot)`. The default remains the repository root; the selected directory changes only core's actual `pnpm pack` working directory. Adapter, demo-assets and build-tool package locations are unchanged.

[The real packing control](project-packages-2026-12-06.raw.json) called the packer once with its default and once with the private native package. Both invocations packed the actual six configured packages. The native core archive was extracted and audited, and both worker copies were compared to the candidate. The manifest's core version, byte length and digest agreed with the archive. Its bytes were identical to the native tarball already qualified through installed ESM and Vite consumers.

All five non-core archive records, including their SHA-256 digests, were unchanged between calls. The default control retained the reference WASM and its normal worker; the production worker was also checked after native packing and was unchanged. This control verifies actual core package selection and export-manifest integrity. It does not qualify the other packages' missing build constituents or a complete runnable Playground export.

To reproduce the two selections from the repository root:

```sh
node --import tsx --input-type=module -e 'import { syncProjectPackages } from "./site/scripts/sync-project-packages.ts"; syncProjectPackages();'
node --import tsx --input-type=module -e 'import { resolve } from "node:path"; import { syncProjectPackages } from "./site/scripts/sync-project-packages.ts"; syncProjectPackages(resolve(".workspace/native-basis-package"));'
```

Retain each generated `project-packages.json` and core tarball before the following invocation replaces them. Verify the archive's size/digest against the manifest, extract it, audit its runtime with `verify-native-basis-artifacts.ts --scope engine`, and compare both worker files with the selected package. The raw control includes the packer/caller source hashes and both complete manifests.

## Remaining scope

These are installed-package, generated-application build and project-export packing checks. The generated application and native Playground were not executed in a browser by these runs. The subsequent [coordinated distribution qualification](distribution.md) completed the actual package, demo-media and static-site builds, Full ZIP assembly, copied-runtime and nested-archive inspection, and offline adapter imports. It used an explicitly private stable-version core copy to honor the unchanged adapter peer range. That deliberate qualification copy does not establish a public prerelease peer-dependency policy for `0.20.0-native-basis.0`. No peer-dependency bypass was used in either check.

[SCAFFOLD_SHA256SUMS](SCAFFOLD_SHA256SUMS) covers the three unchanged raw reports, including the failed cache preflight. The private candidate remains non-publishable and the production default remains unchanged.
