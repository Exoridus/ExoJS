# @codexo/exojs-config

This private workspace supplies shared TypeScript, lint, test and build configuration. Use it when changing repository tooling. For an application, start with the [Vite starter](../create-exo-app/README.md). See the [workspace conventions](../../CONTRIBUTING.md#shared-configuration) before adding an override.

It is consumed **without a build step**: every export is executable ESM JavaScript or plain JSON, resolved through the pnpm workspace symlink.

## Exports

| Subpath                                     | Contents                                                        |
| ------------------------------------------- | --------------------------------------------------------------- |
| `@codexo/exojs-config/typescript/base.json` | shared compiler baseline                                        |
| `…/typescript/library.json`                 | base + declaration emit (Core)                                  |
| `…/typescript/extension.json`               | library profile for official extensions                         |
| `…/typescript/test.json`                    | base + `allowJs`/no-emit for type-checking tests                |
| `…/typescript/compiler`                     | `runTypeScriptCompiler()`, `typescriptCompilerPath()`           |
| `@codexo/exojs-config/eslint`               | `createImportBoundaries()`, `coreInternalDirs`                  |
| `…/eslint/base`                             | language baseline, Node tooling profile                         |
| `…/eslint/style`                            | shared authoring style, `prettierCompatConfig()`                |
| `…/eslint/correctness`                      | type-aware correctness rules                                    |
| `…/eslint/extension`, `…/react`             | extension-package and React source policy                       |
| `…/eslint/package-test`, `…/vitest`         | test policy                                                     |
| `@codexo/exojs-config/prettier`             | `formatOptions` for Oxfmt; Prettier config for generators       |
| `@codexo/exojs-config/vitest`               | `createJsdomTestProject()`, `srcConditions`, `shaderStubPlugin` |
| `@codexo/exojs-config/rolldown`             | `createExtensionBuildOptions()`                                 |
| `@codexo/exojs-config/package-policy`       | `verifyRuntimePackage()`, `verifyConfigPackage()`               |

## Usage

```jsonc
// a package tsconfig.json
{
  "extends": "@codexo/exojs-config/typescript/extension.json",
  "compilerOptions": {/* rootDir, customConditions, paths */},
}
```

```ts
// a package rolldown.config.ts
import { createExtensionBuildOptions } from '@codexo/exojs-config/rolldown';
export default createExtensionBuildOptions({ root: import.meta.dirname, sourceCondition: '@codexo/exojs-particles-source' });
```

## Binaries

| Command          | Purpose                                                         |
| ---------------- | --------------------------------------------------------------- |
| `exo-tsc [args]` | the repository's TypeScript compiler, arguments forwarded as-is |

`exo-tsc` exists because the repository carries two compilers side by side — the
TypeScript 6 JavaScript Compiler API and the TypeScript 7 native compiler — and
both ship a `tsc` binary. Naming it through this package means no package script
depends on which one the installer happened to link. `exo-tsc --exojs-compiler-version`
reports the native compiler's version without invoking it.

Declarations are a separate step (`scripts/build-extension.ts` runs a `tsc --emitDeclarationOnly` pass against the package's own `tsconfig.build.json`), since Rolldown has no declaration emitter of its own.

The Root composes the shared presets with repository-specific globs (ESLint), the browser WebGL2/WebGPU projects (Vitest), and release assembly (Rolldown/scripts). Those repository-specific concerns deliberately stay in the Root, not here.
