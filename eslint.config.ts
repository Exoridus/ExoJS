import { globSync } from 'node:fs';
import { resolve } from 'node:path';

import { collectDeprecatedExports, exoEngineRulesConfig, exoPlugin, exoRulesConfig } from '@codexo/eslint-plugin-exojs';
import { coreInternalDirs, createImportBoundaries } from '@codexo/exojs-config/eslint';
import { languageBaselineConfig, nodeToolingConfig } from '@codexo/exojs-config/eslint/base';
import { typeAwareCorrectnessRules } from '@codexo/exojs-config/eslint/correctness';
import { extensionSourceConfig } from '@codexo/exojs-config/eslint/extension';
import { packageTestConfig } from '@codexo/exojs-config/eslint/package-test';
import { authoringStyleConfig, prettierCompatConfig } from '@codexo/exojs-config/eslint/style';
import { vitestConfig } from '@codexo/exojs-config/eslint/vitest';
import { defineConfig } from 'eslint/config';
import security from 'eslint-plugin-security';
import globals from 'globals';
import tseslint from 'typescript-eslint';

import { nativeEslintOverrides } from './scripts/lint-native.ts';

// `no-deprecated-api`'s table, read from the engine's own JSDoc rather than
// hand-maintained: every exported symbol under `src/` whose doc comment
// carries `@deprecated`. Computed once, from this repository's own sources -
// a consumer package generating the same table for its installed dependency
// would point `collectDeprecatedExports` at that dependency's shipped
// `.d.ts` files instead (see `deprecatedApi.ts`'s doc comment).
const deprecatedApi = collectDeprecatedExports(
  globSync('src/**/*.ts', { cwd: import.meta.dirname }).map(file => resolve(import.meta.dirname, file)),
);

// Every tree the root config governs. Site sources are absent: the site owns
// its own config. Generated files (`examples/**/*.js`) are ignored below.
const STYLE_FILES = [
  'src/**/*.{ts,mts}',
  'test/**/*.{ts,tsx}',
  'examples/**/*.{ts,tsx}',
  'scripts/**/*.{ts,mts,cts,mjs}',
  '*.config.ts',
  'packages/*/src/**/*.{ts,tsx}',
  'packages/*/test/**/*.{ts,tsx}',
  'packages/*/*.config.ts',
  'packages/create-exo-app/templates/**/*.ts',
  'packages/create-exo-app/bin/*.js',
];

export default defineConfig([
  {
    // `examples/**/*.js` is generated from the `.ts` beside it by
    // `examples:generate` and is Git-ignored build output; the `.ts` is the
    // only source anything here should hold an opinion about.
    ignores: [
      'dist/**',
      'node_modules/**',
      'src/vendor/**',
      'src/assets/factories/basis/basis_transcoder.mjs',
      'site/dist/**',
      'site/node_modules/**',
      'site/public/vendor/**',
      'coverage/**',
      '**/*.min.*',
      'examples/**/*.js',
      'examples/assets/maps/*.tsx',
      'packages/exojs-assets/src/generated/**',
      // Transient fixture directories a suite writes into a scanned tree and
      // removes again. They exist only while that suite runs, so a lint pass
      // that overlaps it would otherwise report files nobody authored.
      '**/__*__/**',
      // Private working context: plans, probes and throwaway adapters that are
      // not repository source and are never shipped. The lint scripts reach it
      // only through a broad glob, and when they do it reports on code nobody
      // maintains.
      '.workspace/**',
      '.superpowers/**',
    ],
  },

  // A disable directive that no longer suppresses anything is a claim about the
  // code that has stopped being true: the rule was turned off, the line was
  // rewritten, the violation went away. Reporting them keeps the remaining ones
  // meaningful instead of accumulating as noise nobody dares remove.
  {
    linterOptions: {
      reportUnusedDisableDirectives: 'error',
    },
  },

  ...languageBaselineConfig({ tsconfigRootDir: import.meta.dirname }),

  // The shared authoring style (`@codexo/exojs-config/eslint/style`): every
  // authored tree looks the same, whatever correctness bar it is held to. The
  // type-aware half runs only where a TypeScript program exists - the engine
  // source here, the extension packages' own source through their factory.
  ...authoringStyleConfig({ files: STYLE_FILES }),
  ...authoringStyleConfig({ files: ['src/**/*.ts', 'src/assets/factories/basis/*.d.mts'], typeAware: true }),

  // Engine source
  {
    files: ['src/**/*.ts', 'src/assets/factories/basis/*.d.mts'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
      globals: {
        ...globals.browser,
        ...globals.es2024,
        ...globals.worker,
      },
    },
    rules: {
      // Unused bindings. Import hygiene itself is part of the shared style.
      'unused-imports/no-unused-vars': [
        'warn',
        {
          argsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
          destructuredArrayIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          ignoreRestSiblings: true,
        },
      ],

      // Engine-specific import boundaries (shared policy from @codexo/exojs-config):
      // enforce `#` package-internal subpath imports; forbid the removed `@/` alias,
      // parent-relative imports, bare package-internal paths, core→extension
      // imports, and cross-package /src deep imports.
      'no-restricted-imports': ['error', { patterns: createImportBoundaries({ internalDirs: coreInternalDirs }) }],

      // Core ESLint
      complexity: ['error', 20],
      'default-case-last': 'error',
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'guard-for-in': 'error',
      'max-lines': ['error', { max: 999, skipBlankLines: true, skipComments: true }],
      'no-bitwise': 'off',
      'no-caller': 'error',
      'no-console': 'error',
      'no-eval': 'error',
      'no-extra-bind': 'error',
      'no-label-var': 'error',
      'no-nested-ternary': 'error',
      'no-new-func': 'error',
      'no-new-wrappers': 'error',
      'no-promise-executor-return': 'error',
      // Scene.init() must be synchronous: TypeScript's
      // void-returning override bivariance lets an `async init()` override
      // compile even though it silently breaks activation timing. Catch the
      // authoring mistake at lint time rather than only at runtime.
      'no-restricted-syntax': [
        'error',
        {
          selector: 'MethodDefinition[value.async=true][key.name="init"]',
          message:
            'Scene.init() must be synchronous — an async override runs after activation instead of gating it. Move asynchronous setup into load() instead.',
        },
      ],
      'no-self-compare': 'error',
      'no-sequences': 'error',
      'no-template-curly-in-string': 'error',
      'no-unmodified-loop-condition': 'error',
      'no-unreachable-loop': 'error',
      // ESLint 10 promoted `no-useless-assignment` to recommended. It catches
      // real dead stores, and also flags idiomatic safety-net initializers in
      // hot math/rendering paths - but the tree satisfies it everywhere today,
      // so there is nothing left for a softer level to buy.
      'no-useless-assignment': 'error',
      'no-useless-escape': 'error',
      'no-useless-return': 'error',
      radix: 'error',
      // Base rules disabled in favor of TS / plugin variants.
      'no-shadow': 'off',
      'dot-notation': 'off',

      // TypeScript correctness
      '@typescript-eslint/ban-ts-comment': [
        'error',
        {
          'ts-expect-error': 'allow-with-description',
          'ts-ignore': false,
          'ts-nocheck': false,
          'ts-check': false,
        },
      ],
      '@typescript-eslint/class-literal-property-style': 'error',
      '@typescript-eslint/consistent-type-assertions': [
        'error',
        {
          assertionStyle: 'as',
          objectLiteralTypeAssertions: 'never',
        },
      ],
      '@typescript-eslint/default-param-last': 'error',
      '@typescript-eslint/explicit-function-return-type': [
        'error',
        {
          allowExpressions: true,
          allowTypedFunctionExpressions: true,
          allowHigherOrderFunctions: true,
        },
      ],
      '@typescript-eslint/explicit-member-accessibility': 'error',
      '@typescript-eslint/no-confusing-void-expression': ['error', { ignoreArrowShorthand: true }],
      '@typescript-eslint/no-empty-function': [
        'warn',
        {
          allow: ['private-constructors', 'protected-constructors', 'decoratedFunctions', 'overrideMethods'],
        },
      ],
      // Two deliberate uses of `{}` run through the engine: an empty interface
      // as the declaration-merging point consumers augment (FontRegistry,
      // SceneRegistry), and `= {}` as the empty-registry default of a generic
      // that is already fenced in by its `extends` constraint. Both were
      // carrying inline disables saying so.
      '@typescript-eslint/no-empty-object-type': ['error', { allowInterfaces: 'always', allowObjectTypes: 'always' }],
      // `abstract new (...args: any[]) => T` is the only way to write "any
      // constructor producing T": with `unknown[]`, parameter contravariance
      // makes the type reject every constructor that declares real parameters,
      // so `typeof Texture` would no longer match. Four type aliases carried an
      // inline disable for exactly this; the rule ships an option for it.
      '@typescript-eslint/no-explicit-any': ['error', { ignoreRestArgs: true }],
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-meaningless-void-operator': 'error',
      '@typescript-eslint/no-misused-promises': [
        'error',
        {
          checksVoidReturn: {
            arguments: false,
            attributes: false,
          },
        },
      ],
      '@typescript-eslint/no-mixed-enums': 'error',
      '@typescript-eslint/no-non-null-asserted-nullish-coalescing': 'error',
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/no-redundant-type-constituents': 'error',
      '@typescript-eslint/no-require-imports': 'error',
      '@typescript-eslint/no-shadow': 'error',
      '@typescript-eslint/no-unsafe-call': 'error',
      '@typescript-eslint/no-unsafe-enum-comparison': 'error',
      '@typescript-eslint/no-unnecessary-boolean-literal-compare': 'error',
      '@typescript-eslint/no-unnecessary-condition': 'error',
      '@typescript-eslint/no-unnecessary-type-arguments': 'error',
      '@typescript-eslint/no-unnecessary-type-assertion': 'error',
      '@typescript-eslint/no-unsafe-argument': 'error',
      '@typescript-eslint/no-unsafe-assignment': 'error',
      '@typescript-eslint/no-unsafe-member-access': 'error',
      '@typescript-eslint/no-unsafe-return': 'error',
      // Base no-unused-vars handled by `unused-imports/no-unused-vars` above.
      '@typescript-eslint/no-unused-vars': 'off',
      '@typescript-eslint/non-nullable-type-assertion-style': 'error',
      '@typescript-eslint/prefer-for-of': 'off',
      '@typescript-eslint/prefer-readonly': 'off',
      '@typescript-eslint/prefer-reduce-type-parameter': 'error',
      '@typescript-eslint/prefer-regexp-exec': 'error',
      '@typescript-eslint/require-await': 'error',
      '@typescript-eslint/restrict-template-expressions': [
        'error',
        {
          allowNumber: true,
          allowBoolean: false,
          allowAny: false,
          allowNullish: false,
          allowRegExp: false,
        },
      ],
      '@typescript-eslint/return-await': ['error', 'in-try-catch'],
      '@typescript-eslint/strict-boolean-expressions': 'error',
      '@typescript-eslint/unbound-method': 'error',
      '@typescript-eslint/unified-signatures': 'error',

      // Engine-specific naming convention
      '@typescript-eslint/naming-convention': [
        'error',
        {
          // const namespace objects (Ease, Perf, Collision, ...) are PascalCase
          // by convention; const constants may be UPPER_CASE - both alongside camelCase.
          selector: 'variable',
          modifiers: ['const'],
          format: ['strictCamelCase', 'StrictPascalCase', 'UPPER_CASE'],
          leadingUnderscore: 'allow',
          trailingUnderscore: 'forbid',
        },
        {
          selector: 'variableLike',
          format: ['strictCamelCase'],
          leadingUnderscore: 'allow',
          trailingUnderscore: 'forbid',
        },
        {
          selector: 'memberLike',
          format: ['strictCamelCase'],
          leadingUnderscore: 'allow',
          trailingUnderscore: 'forbid',
        },
        {
          selector: 'typeLike',
          format: ['StrictPascalCase'],
          leadingUnderscore: 'forbid',
          trailingUnderscore: 'forbid',
        },
        // Acronyms are the one place the Strict* formats get in the way: they
        // reject consecutive capitals, so `UIRoot`, `HTMLText` and `_peekUI`
        // each carried an inline disable repeating the same sentence. These
        // two entries carry a `filter`, which outranks the generic selectors
        // above, and relax only the capitalisation - a name without one of
        // these acronyms stays strict.
        {
          selector: 'typeLike',
          filter: { regex: '(HTML|UI|JSON)', match: true },
          format: ['PascalCase'],
          leadingUnderscore: 'forbid',
          trailingUnderscore: 'forbid',
        },
        {
          selector: ['variableLike', 'memberLike'],
          filter: { regex: '(HTML|UI|JSON|DPad)', match: true },
          format: ['camelCase', 'PascalCase'],
          leadingUnderscore: 'allow',
          trailingUnderscore: 'forbid',
        },
        // Same acronym exception, repeated for the `variable` + `const`
        // selector above: that one is more specific than the grouped
        // `variableLike` entry, so it would otherwise win and reject
        // `GamepadButton.DPadUp`.
        {
          selector: 'variable',
          modifiers: ['const'],
          filter: { regex: '(HTML|UI|JSON|DPad)', match: true },
          format: ['camelCase', 'PascalCase', 'UPPER_CASE'],
          leadingUnderscore: 'allow',
          trailingUnderscore: 'forbid',
        },
        // A type property spelled in SCREAMING_CASE is a verbatim mirror of a
        // constant some external API hands us under that exact name (WebGL
        // extension constants, for one). Renaming it would break the lookup,
        // so the shape declaration has to keep the foreign spelling.
        {
          selector: 'typeProperty',
          filter: { regex: '^[A-Z][A-Z0-9_]*$', match: true },
          format: ['UPPER_CASE'],
          leadingUnderscore: 'forbid',
          trailingUnderscore: 'forbid',
        },
        {
          selector: 'enumMember',
          format: null,
          custom: {
            regex: '^[A-Z][A-Za-z0-9]*$|^[a-z][A-Za-z0-9]*$|^[A-Z][A-Z0-9_]*$',
            match: true,
          },
          leadingUnderscore: 'forbid',
          trailingUnderscore: 'forbid',
        },
      ],

      // Security
      ...security.configs.recommended.rules,
      'security/detect-object-injection': 'off',
      'security/detect-non-literal-regexp': 'off',
      'security/detect-possible-timing-attacks': 'off',
      'security/detect-bidi-characters': 'error',

      // Unicorn
      'unicorn/error-message': 'error',
      // Two casings, and the choice carries meaning: PascalCase names a file
      // after the single symbol it exports, camelCase marks a module that is a
      // set of functions or constants with no such symbol. A third spelling
      // would only add a coin flip. `check-file-symbol-naming` enforces which
      // of the two a given file has earned.
      'unicorn/filename-case': [
        'error',
        {
          cases: { camelCase: true, pascalCase: true },
          // A file named after a class whose acronym casing is part of the
          // public API (`UIRoot`, `HTMLText`), an ambient declaration file, and
          // the published `@codexo/exojs/rendering/sdk` subpath, whose file name
          // IS the entry point consumers import.
          ignore: [/\.d\.ts$/u, /^renderer-sdk\.ts$/u, /^(?:HTMLText|UIClipBox|UIRoot)\.ts$/u],
        },
      ],
      'unicorn/no-instanceof-builtins': 'error',
      'unicorn/no-typeof-undefined': 'error',
      'unicorn/prefer-array-find': 'error',
      'unicorn/prefer-array-some': 'error',
      'unicorn/prefer-default-parameters': 'error',
      'unicorn/prefer-node-protocol': 'error',
      'unicorn/prefer-string-replace-all': 'error',
      'unicorn/throw-new-error': 'error',

      // Measured strict/unicorn additions, plus the promotions of the
      // warnings above. Last so those promotions take effect.
      ...typeAwareCorrectnessRules,
    },
  },

  // Extension package source (runtime packages: particles, tilemap, tiled, ...).
  // `packages/exojs-react` lints its own tree with the same shared policy.
  ...extensionSourceConfig({ files: ['packages/exojs-*/src/**/*.ts'], tsconfigRootDir: import.meta.dirname }),

  // ExoJS's own rules (`@codexo/eslint-plugin-exojs`), over the engine and every
  // extension package's source. One call covering both globs: `exoRulesConfig`
  // registers the plugin as well as the rules.
  //
  // `strict` rather than `recommended` because this repository is where the
  // deprecation table is generated - a symbol marked `@deprecated` in `src/`
  // must not still be imported from `src/` or from a package that ships beside
  // it. Consumers choose the tier that fits their own migration.
  ...exoRulesConfig({ files: ['src/**/*.ts', 'packages/exojs-*/src/**/*.ts'], deprecatedApi, tier: 'strict' }),

  // Document migrations are opt-in per file by syntax, so the rules can cover
  // every TypeScript file that may declare a versioned document.
  {
    files: ['src/**/*.ts', 'packages/exojs-*/src/**/*.ts', 'test/**/*.{ts,tsx}'],
    plugins: { exojs: exoPlugin },
    rules: {
      'exojs/migration-step': 'error',
      'exojs/migration-purity': 'error',
      'exojs/migration-chain': 'error',
    },
  },

  // The engine-internal rules (`exojs-engine/*`), over the engine only. They
  // enforce promises this repository's own doc comments make and reach no
  // consumer: they live in a second plugin object under their own key, which
  // only this call registers.
  //
  // The hook list is the set of methods whose JSDoc states the prohibition:
  // `Filter.getOutputBounds` runs once per frame for every filtered node, and
  // `SceneNode._notifyEnclosingRetainedGroup` runs on every own-transform
  // mutation. A hook joins this list when its documentation makes the promise,
  // not the other way round.
  ...exoEngineRulesConfig({ files: ['src/**/*.ts'], allocationFreeHooks: ['getOutputBounds', '_notifyEnclosingRetainedGroup'] }),

  // The published build tooling runs in Node: it drives esbuild and reads the
  // filesystem. The generic `packages/exojs-*/src` block grants browser
  // globals, which is the wrong environment here, so the Node ones are added on
  // top. What actually keeps DOM usage out is the package's own tsconfig
  // (`lib: es2022`, `types: node`), where a `document` reference is an error.
  {
    files: ['packages/exojs-build/src/**/*.ts'],
    languageOptions: {
      globals: { ...globals.node, ...globals.es2024 },
    },
  },

  // The published command line tool runs in Node for the same reason, and its
  // console output is the product rather than a debug leftover.
  {
    files: ['packages/exojs-cli/src/**/*.ts'],
    languageOptions: {
      globals: { ...globals.node, ...globals.es2024 },
    },
    rules: {
      'no-console': 'off',
    },
  },

  // @codexo/exojs-bench is an internal benchmark TOOL - a Node CLI plus an
  // in-browser rendering harness - not a shipped library. It legitimately
  // monkeypatches live graphics contexts and casts through `unknown` to
  // instrument arbitrary engines, and it was linted under the relaxed `test/**`
  // profile at its former `test/perf/baseline/` location. Preserve that profile
  // after the move to `packages/exojs-bench/src`: disable the strict type-aware
  // rules the generic `packages/exojs-*/src` block turns on, and grant the
  // node+browser globals the mixed driver/harness runtime needs. (Its `test/**`
  // files are already covered by the extension-test blocks below.)
  {
    files: ['packages/exojs-bench/src/**/*.ts'],
    ...tseslint.configs.disableTypeChecked,
  },
  {
    files: ['packages/exojs-bench/src/**/*.ts'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: {
        projectService: false,
      },
      globals: {
        ...globals.browser,
        ...globals.node,
        ...globals.es2024,
      },
    },
    rules: {
      // Match the relaxed `test/**` profile the harness was authored under: it
      // legitimately casts through `unknown` to instrument foreign engines,
      // drives an inherently branchy CLI, and asserts on bounds-guaranteed array
      // accesses. These are the src-strict-only rules that never applied at its
      // former `test/perf/baseline/` home.
      complexity: 'off',
      '@typescript-eslint/explicit-function-return-type': 'off',
      '@typescript-eslint/consistent-type-assertions': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
      'no-console': 'off',
    },
  },

  // Extension package tests. `packages/exojs-react` lints its own tree.
  ...packageTestConfig({ files: ['packages/exojs-*/test/**/*.{ts,tsx}', 'packages/eslint-plugin-exojs/test/**/*.ts'] }),

  // Site sources are deliberately absent here. ESLint resolves the config
  // nearest to each linted file, so `site/eslint.config.ts` governs them even
  // when the run starts at the repository root - a block for them here would
  // never be consulted. The root `lint` script still globs them so they stay in
  // this gate; what they are linted WITH belongs to the site.

  // ---------------------------------------------------------------------------
  // Per-subsystem overrides for src/. Scoped narrowly because these directories
  // either have hot-path lifecycle invariants, browser-API variance, or typed-
  // array plumbing that would create excessive false positives. Each block is
  // a known-deviation marker, NOT a license - every entry below is a candidate
  // for tightening once the underlying code is refactored.
  // ---------------------------------------------------------------------------

  // Audio graph integration keeps defensive runtime checks against browser
  // API variance.
  {
    files: ['src/audio/**/*.ts'],
    rules: {
      '@typescript-eslint/no-unnecessary-condition': 'off',
      '@typescript-eslint/strict-boolean-expressions': 'off',
      '@typescript-eslint/class-literal-property-style': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },

  // The standalone esbuild inputs resolve relative to the worklet or worker,
  // outside the engine source conditions. Restrict those edges to DSP leaves.
  {
    files: ['src/audio/dsp/{effects,workers,worklets}/*.ts', 'src/audio/music/BeatDetector.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: createImportBoundaries({ internalDirs: coreInternalDirs }).map(pattern =>
            pattern.group.includes('../*')
              ? {
                  regex: String.raw`^\.\./(?!(?:processors/\w+|\.\./music/meterTypes|(?:dsp/)?worklets/[\w-]+\.worklet\.ts\?worklet)$)`,
                  message: pattern.message,
                }
              : pattern,
          ),
        },
      ],
    },
  },

  // Rendering hot paths rely on lifecycle invariants and a broad browser API
  // surface; keep strict coverage elsewhere while reducing noise here. Covers
  // the whole subtree, WebGL2 and WebGPU alike - the backends, capability
  // probes and renderer lifecycles all sit under it.
  {
    files: ['src/rendering/**/*.ts'],
    rules: {
      '@typescript-eslint/no-unnecessary-condition': 'off',
      '@typescript-eslint/strict-boolean-expressions': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/prefer-nullish-coalescing': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      complexity: 'off',
    },
  },

  // Geometry/math defaults are intentionally terse and not harmful when using
  // falsy defaults (0, empty, etc.).
  {
    files: ['src/math/**/*.ts', 'src/core/**/*.ts', 'src/debug/**/*.ts', 'src/input/**/*.ts'],
    rules: {
      '@typescript-eslint/prefer-nullish-coalescing': 'off',
      '@typescript-eslint/no-unnecessary-condition': 'off',
      '@typescript-eslint/strict-boolean-expressions': 'off',
      '@typescript-eslint/no-unsafe-enum-comparison': 'off',
      complexity: 'off',
      '@typescript-eslint/class-literal-property-style': 'off',
      '@typescript-eslint/no-empty-function': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/prefer-optional-chain': 'off',
    },
  },

  // The input channel map addresses a slot as "category base + index", so every
  // member of the keyboard and pointer enums is an addition. That is the design,
  // not a literal waiting to be inlined: writing the same values as bitwise ORs
  // would satisfy the rule while quietly depending on every sub-value staying
  // under the 256-slot category size.
  {
    files: ['src/input/types.ts'],
    rules: {
      '@typescript-eslint/prefer-literal-enum-member': 'off',
    },
  },

  {
    files: [
      'src/rendering/webgpu/WebGpuBackend.ts',
      'src/rendering/webgpu/WebGpuMeshRenderer.ts',
      'src/rendering/webgpu/WebGpuSpriteRenderer.ts',
      'src/rendering/webgpu/WebGpuTextRenderer.ts',
    ],
    rules: {
      // Cohesive WebGPU backend/renderer surface; each file is a single
      // tightly-coupled unit (device/pipeline state, draw submission), and the
      // text renderer additionally carries its whole WGSL module as one
      // template literal that cannot be split the way `max-lines` assumes.
      // Splitting would scatter that state across files for no readability
      // gain. Known deviation, candidate for a later extraction.
      'max-lines': 'off',
    },
  },

  // Files that crossed the 999-line ceiling only because mandatory braces turned
  // every one-line guard into three lines. Each is pinned at its present size, so
  // none of them gains room to grow and no other file's limit moves. Remove an
  // entry when its file is split.
  {
    files: ['src/assets/AssetResidency.ts'],
    rules: { 'max-lines': ['error', { max: 1055, skipBlankLines: true, skipComments: true }] },
  },
  {
    files: ['src/input/InteractionSystem.ts'],
    rules: { 'max-lines': ['error', { max: 1000, skipBlankLines: true, skipComments: true }] },
  },
  {
    files: ['src/rendering/webgl2/WebGl2MeshRenderer.ts'],
    rules: { 'max-lines': ['error', { max: 1016, skipBlankLines: true, skipComments: true }] },
  },
  {
    files: ['src/lighting/2d/backends/FrameLightingBackend.ts'],
    rules: { 'max-lines': ['error', { max: 1034, skipBlankLines: true, skipComments: true }] },
  },

  {
    files: ['src/assets/factories/basis/basis_transcoder.d.mts'],
    rules: {
      // This declaration must preserve the official transcoder's module name and ABI spelling.
      'unicorn/filename-case': 'off',
      '@typescript-eslint/naming-convention': 'off',
    },
  },

  // Build-time constants intentionally follow ecosystem-style ALL_CAPS names.
  {
    files: ['src/typings.d.ts'],
    rules: {
      '@typescript-eslint/naming-convention': 'off',
    },
  },

  // ObjectLayer exposes `TileMapObjectKind`, a PascalCase `as const` enum-like value
  // object whose members (Rectangle, Polygon, ...) are PascalCase by convention
  // and whose string values are the Tiled wire format. This matches how the
  // core engine declares enum-like constants; the package naming policy is
  // relaxed here just for this file.
  {
    files: ['src/tilemap/ObjectLayer.ts'],
    rules: {
      '@typescript-eslint/naming-convention': 'off',
    },
  },

  // MapWorld exposes `MapLevelSide`, a PascalCase `as const` enum-like value
  // object, declared the same way as `TileMapObjectKind` above and relaxed for the
  // same reason.
  {
    files: ['src/tilemap/MapWorld.ts'],
    rules: {
      '@typescript-eslint/naming-convention': 'off',
    },
  },

  // Extension bitmask / validation constants follow ALL_CAPS convention.
  {
    files: [
      'src/tilemap/types.ts',
      'src/tilemap/TileLayer.ts',
      'src/tilemap/webgl2/WebGl2TileChunkRenderer.ts',
      'src/tilemap/webgpu/WebGpuTileChunkRenderer.ts',
      'src/importers/tiled/gid.ts',
      'src/importers/tiled/url.ts',
      'src/importers/tiled/validate.ts',
    ],
    rules: {
      '@typescript-eslint/naming-convention': 'off',
    },
  },

  // Extension renderer / GPU hot paths - same relaxed policy as core rendering.
  {
    files: ['src/tilemap/webgl2/**/*.ts', 'src/tilemap/webgpu/**/*.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-unnecessary-condition': 'off',
      complexity: 'off',
    },
  },

  // Extension tilemap core - geometry and data-path relaxations.
  {
    files: [
      'src/tilemap/chunkGeometry.ts',
      'src/tilemap/TileChunk.ts',
      'src/tilemap/TileSet.ts',
      'src/tilemap/TileMapView.ts',
      'src/tilemap/TileLayer.ts',
      'src/tilemap/tilemapExtension.ts',
    ],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-unnecessary-condition': 'off',
      '@typescript-eslint/strict-boolean-expressions': 'off',
    },
  },

  // Extension particle renderer / render-mode / GPU hot paths.
  {
    files: ['src/vfx/particles/renderers/**/*.ts', 'src/vfx/particles/renderModes/**/*.ts', 'src/vfx/particles/gpu/**/*.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-unnecessary-condition': 'off',
    },
  },

  // Extension particle modules / render modes with intentionally empty
  // lifecycle stubs.
  {
    files: [
      'src/vfx/particles/modules/ParticleDeathModule.ts',
      'src/vfx/particles/modules/ParticleSpawnModule.ts',
      'src/vfx/particles/modules/ParticleUpdateModule.ts',
      'src/vfx/particles/renderModes/ParticleRenderMode.ts',
    ],
    rules: {
      '@typescript-eslint/no-empty-function': 'off',
    },
  },

  // Particle system class - combined overload is a public API decision. The
  // channel storage next to it indexes capacity-sized typed arrays by a slot
  // the simulation itself handed out, so the bounds are an invariant rather
  // than something to re-check per particle.
  {
    files: ['src/vfx/particles/ParticleSystem.ts', 'src/vfx/particles/ParticleStorage.ts'],
    rules: {
      '@typescript-eslint/unified-signatures': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },

  // Keyframe sampling and pose blending index typed arrays sized by the
  // channel and key counts they were built from, on the per-frame path; the
  // bounds are an invariant of construction rather than something to
  // re-check per sample.
  {
    files: ['src/animation/AnimationClip.ts', 'src/animation/AnimationPose.ts', 'src/animation/AnimationController.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },

  // Skeleton pose, constraint and skinning math indexes typed arrays laid out
  // per bone, slot and vertex by the rig that sized them.
  {
    files: ['src/skeleton/**/*.ts', 'src/importers/spine/index.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },

  // UASTC validates each 16-byte source block before reading fixed-size endpoint,
  // partition and weight scratch. Like the sampling loops above, subsequent
  // indexed reads express construction invariants; input bounds remain checked.
  {
    files: [
      'src/assets/factories/basis/native/uastc/UastcBlock.ts',
      'src/assets/factories/basis/native/uastc/UastcBc1.ts',
      'src/assets/factories/basis/native/uastc/UastcBc7.ts',
      'src/assets/factories/basis/native/uastc/UastcEtc.ts',
      'src/assets/factories/basis/native/uastc/astcPacking.ts',
    ],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },

  // Zstandard hot loops index entropy tables with states that table construction
  // keeps in range, and read 32-bit words whose position is derived from the
  // validated end marker. Input lengths and every consumed bit remain checked.
  {
    files: [
      'src/assets/factories/basis/native/zstd/NativeZstdDecoder.ts',
      'src/assets/factories/basis/native/zstd/zstdBits.ts',
      'src/assets/factories/basis/native/zstd/zstdEntropy.ts',
    ],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },

  // The ETC1S BC7 writer and chroma postfilter index validated codebook entries,
  // fixed-size block scratch and immutable lookup tables whose indices are
  // bounded by construction, like the UASTC block modules above.
  {
    files: ['src/assets/factories/basis/native/etc1s/etc1sBc7.ts', 'src/assets/factories/basis/native/etc1s/Etc1sBc7Filter.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },

  // Particle extension descriptor - backend-type comparison is intentional.
  {
    files: ['src/vfx/particles/particlesExtension.ts', 'src/vfx/particles/modules/BurstSpawn.ts'],
    rules: {
      '@typescript-eslint/no-unnecessary-condition': 'off',
      '@typescript-eslint/strict-boolean-expressions': 'off',
    },
  },

  // Extracted audio-effects/DSP package - same defensive audio regime as the
  // core audio graph it was split from (browser API variance, DSP hot paths).
  {
    files: ['src/audio/dsp/**/*.ts', 'src/audio/music/**/*.ts', 'src/audio/formats/**/*.ts'],
    rules: {
      '@typescript-eslint/no-unnecessary-condition': 'off',
      '@typescript-eslint/strict-boolean-expressions': 'off',
      '@typescript-eslint/class-literal-property-style': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
      complexity: 'off',
    },
  },

  // The worklet sources run inside AudioWorkletGlobalScope - no DOM, no
  // module imports at runtime - and typecheck separately against
  // tsconfig.worklets.json (see worklet-globals.d.ts),
  // not the package's main (DOM-lib) program covered by `projectService`
  // above. Disable type-aware linting here (matching the test/example
  // precedent elsewhere in this file) and supply just the AudioWorklet-
  // specific globals so `no-undef` doesn't false-positive; DOM globals are
  // explicitly banned via `no-restricted-globals` as a lint-level backstop.
  {
    files: ['src/audio/dsp/worklets/*.worklet.ts'],
    ...tseslint.configs.disableTypeChecked,
  },
  {
    files: ['src/audio/dsp/worklets/*.worklet.ts', 'test/domains/audio-fx/fixtures/*.worklet.ts'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: { projectService: false, project: null },
      globals: {
        ...globals.es2024,
        AudioWorkletProcessor: 'readonly',
        AudioParamDescriptor: 'readonly',
        registerProcessor: 'readonly',
        sampleRate: 'readonly',
        currentTime: 'readonly',
        currentFrame: 'readonly',
      },
    },
    rules: {
      'no-restricted-globals': [
        'error',
        'window',
        'document',
        'navigator',
        'fetch',
        'localStorage',
        'sessionStorage',
        'alert',
        'confirm',
        'prompt',
      ],
    },
  },

  // Worker sources run in a DedicatedWorkerGlobalScope - no DOM - and are
  // bundled into a string at build time, so they belong to no importer's
  // program. `tsconfig.workers.json` is their type-safety authority (it is the
  // only place `lib: webworker` can be selected without colliding with the DOM
  // lib every other program needs). ESLint's ProjectService cannot serve two
  // conflicting global libs for one file, so type-aware linting is off here and
  // the full syntactic/correctness/stylistic policy stays on; DOM globals are
  // banned outright as a lint-level backstop that repeats the compiler's answer.
  {
    files: ['**/*.worker.ts'],
    ...tseslint.configs.disableTypeChecked,
  },
  {
    files: ['**/*.worker.ts'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: { projectService: false, project: null },
      globals: {
        ...globals.es2024,
        ...globals.worker,
      },
    },
    rules: {
      'no-restricted-globals': ['error', 'window', 'document', 'localStorage', 'sessionStorage', 'alert', 'confirm', 'prompt'],
    },
  },

  // Physics indexes flat vertex/normal buffers (`number[]`) at provably in-bounds
  // positions; those reads use `arr[i]!` - the same convention core's hot math
  // paths use. Allow the non-null assertion here (packages discourage it by
  // default; the audio-fx override below does the same for its hot code).
  {
    files: ['src/physics/**/*.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },

  // The tilemap outline tracer walks a flat `[x, y, ...]` coordinate list and a
  // per-vertex direction table by computed index, the same convention the
  // physics package's math paths use above. The bounds are established by the
  // surrounding loop, so `arr[i]!` says what the reader already knows.
  {
    files: ['src/tilemap/physics/outline.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/strict-boolean-expressions': 'off',
    },
  },

  // Spatial matrices own sixteen coefficients; plane and ancestor arrays are
  // indexed within fixed or explicitly maintained loop bounds, like Core math.
  {
    files: [
      'src/math/Matrix4.ts',
      'src/math/Box3.ts',
      'src/math/Sphere3.ts',
      'src/math/Frustum.ts',
      'src/math/Ray3.ts',
      'src/rendering/3d/Camera3D.ts',
      'src/rendering/3d/Node3D.ts',
      'src/rendering/3d/Geometry3D.ts',
      'src/rendering/3d/InstancedMesh3D.ts',
      'src/rendering/3d/Sprite3D.ts',
      'src/rendering/3d/TextureArray3D.ts',
      'src/rendering/3d/DirtyRangeTracker.ts',
    ],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },

  // Spatial submissions validate population capacity and texture-table indices
  // before entering either backend. The fixed uniform/instance records and
  // prepared resource caches below are indexed only within those bounds.
  {
    files: [
      'src/rendering/3d/SpatialRenderer.ts',
      'src/rendering/3d/rendering/**',
      'src/lighting/3d/SpatialLightAssignment.ts',
      // Optional lighting owns a fixed 64-float uniform block and four texture bindings.
      'src/rendering/3d/lighting/ScreenSpaceLighting.ts',
      'src/rendering/3d/lighting/LightingComposite.ts',
    ],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },

  // The lighting package's geometry paths walk their own typed arrays by an
  // index they just built from the loop bounds - an alpha texel, a segment
  // quadruple, a contour point, a shadow bin. Every read is in range by
  // construction, and `noUncheckedIndexedAccess` would only add a branch per
  // element to a load-time pass over a whole texture or to a per-frame pass
  // over every occluding edge on screen.
  {
    files: [
      'src/lighting/2d/normals/deriveNormals.ts',
      'src/lighting/2d/readAlphaField.ts',
      'src/lighting/2d/occluders/*.ts',
      'src/lighting/2d/backends/FrameLightingBackend.ts',
      'src/lighting/2d/backends/transportGeometry.ts',
    ],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },

  // The pathfinding search reads its own typed-array state by an index it just
  // derived - a heap slot, a node id, a cell offset it bounds-checked one line
  // earlier. `noUncheckedIndexedAccess` widens every one of those reads to
  // `| undefined`, and the alternatives are a branch per read in the hottest
  // loop in the package or a `?? 0` that would turn a real out-of-range bug
  // into a silently wrong path.
  {
    files: ['src/navigation/**/*.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },

  // A package's Rolldown config belongs to no package's TypeScript program:
  // each package tsconfig covers `src/**` only, so the ProjectService has no
  // type information to serve for these files and every type-aware rule throws
  // on them. The syntactic and stylistic policy still applies.
  {
    files: ['packages/*/rolldown.config.ts'],
    ...tseslint.configs.disableTypeChecked,
  },
  {
    files: ['packages/*/rolldown.config.ts'],
    languageOptions: {
      parserOptions: { projectService: false, project: null },
    },
  },

  // Material binding names are GLSL/WGSL identifiers, which the shader sources
  // declare in snake_case with the engine's `u_` prefix. The object literal has
  // to spell them exactly as the shader does.
  {
    files: [
      'src/lighting/2d/LitMaterial.ts',
      'src/lighting/2d/DensityMedium.ts',
      'src/lighting/2d/FieldEmission.ts',
      'src/lighting/2d/backends/FrameLightingBackend.ts',
      'src/lighting/2d/backends/lightQuads.ts',
      'src/lighting/2d/backends/normalBatches.ts',
      'src/lighting/2d/backends/radianceField.ts',
    ],
    rules: {
      '@typescript-eslint/naming-convention': 'off',
    },
  },

  // `Map.forEach` is the allocation-free way to walk a Map: `for...of` builds a
  // fresh iterator on every step, which these two per-frame paths cannot
  // afford. Deleting the current entry mid-`forEach` is well-defined and both
  // files rely on it. Scoped to the two files that actually run per frame
  // rather than the whole package, so the rule keeps working everywhere else.
  {
    files: ['src/physics/2d/ContactGraph.ts', 'src/physics/2d/broadphase/AabbTreeBroadPhase.ts'],
    rules: {
      'unicorn/no-for-each': 'off',
    },
  },

  // Deleting the entry the loop is currently on is well-defined for a Map and
  // is how the recognizer expires long-press candidates in the same pass that
  // ages them. The rule cannot tell that from the array case it exists for, and
  // the alternatives (a snapshot spread, or a second pass over a pending list)
  // both allocate on a per-frame path.
  {
    files: ['src/input/GestureRecognizer.ts'],
    rules: {
      'unicorn/no-loop-iterable-mutation': 'off',
    },
  },

  // LDtk marks its runtime-computed fields with a `__` prefix (`__identifier`,
  // `__type`, ...). These types mirror an external file format verbatim, so the
  // prefix is data, not a naming choice we get to make.
  {
    files: ['src/importers/ldtk/**/*.ts'],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        {
          selector: ['typeProperty', 'objectLiteralProperty'],
          format: null,
          leadingUnderscore: 'allowDouble',
        },
      ],
    },
  },

  // The input channel constants (`Pointer.X`, `GamepadButton.South`, ...) are
  // exposed as namespaces on purpose: it is the public spelling of the whole
  // input API, and these three files are the only namespaces in the engine.
  {
    files: ['src/input/Pointer.ts', 'src/input/GamepadAxis.ts', 'src/input/GamepadButton.ts'],
    rules: {
      '@typescript-eslint/no-namespace': 'off',
    },
  },

  // The one sanctioned console sink. Every routed DEV log and the one-time
  // startup banner leave the engine through this file, so `no-console` is the
  // wrong rule here rather than a violation to silence line by line.
  {
    files: ['src/core/Logger.ts'],
    rules: {
      'no-console': 'off',
    },
  },

  // Root test tree. `test/tsconfig.json` is the nearest project for these files,
  // so the project service resolves them to the very program `pnpm
  // typecheck:test` gates them with. That identity is the point: while ESLint
  // typed this tree through a separate wide-include config, the two programs
  // enabled different options, and a type-aware autofix could silently turn the
  // gate red.
  {
    files: ['test/**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
      globals: {
        ...globals.browser,
        ...globals.node,
        ...globals.jest,
        ...globals.es2024,
      },
    },
    rules: {
      // A promise dropped in a test is the failure mode this whole tree exists
      // to prevent: the assertions after it run before the work does, so the
      // test passes without proving anything. Measured across `test/**` it
      // costs exactly one report, so it is on.
      '@typescript-eslint/no-floating-promises': 'error',
      // Equally quiet (two reports) and equally load-bearing: a value that
      // stringifies to `[object Object]` makes the assertion compare noise.
      '@typescript-eslint/no-base-to-string': 'error',
      // The rules below stay off, but not for the reason that stood here
      // before: it cited ts-jest, which this repo has not used since the
      // Vitest migration. The real reason is the shape of test code and the
      // measured cost of each rule across `test/**`:
      //   no-unsafe-call 293, no-unsafe-member-access 279,
      //   no-unsafe-assignment 241, no-unsafe-argument 89, no-unsafe-return 12
      //     - the price of shape-only mocks; the type gate (`pnpm
      //       typecheck:test`) is what actually holds these files honest.
      //   require-await 395 - an `async` test body with no `await` is normal.
      //   unbound-method 236 - `expect(obj.method)` reads the method by design.
      // Revisit any of them by flipping it on and re-measuring, not by
      // reasoning about it.
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/unbound-method': 'off',
      '@typescript-eslint/no-unused-vars': 'off',
      '@typescript-eslint/class-literal-property-style': 'off',
      '@typescript-eslint/no-empty-function': 'off',
      '@typescript-eslint/no-redundant-type-constituents': 'off',
      '@typescript-eslint/explicit-function-return-type': 'off',
      '@typescript-eslint/require-await': 'off',
      // 1114 reports across 234 files, all autofixable, none of them a defect.
      // The test program turns `noUncheckedIndexedAccess` off, which is what
      // makes the `arr[0]!` on a fixture or a captured mock-call tuple
      // "unnecessary" - and what would make every one of them load-bearing
      // again the day that option is reconsidered for this tree. Enabling the
      // rule buys a repo-wide mechanical churn through test code and no
      // correctness.
      '@typescript-eslint/no-unnecessary-type-assertion': 'off',
      // Tests deliberately use bracket notation (`obj['_member']`) as a
      // project-wide friend-class convention to spy on protected/private
      // underscore-prefixed members. Autofix to dot notation breaks
      // TS visibility check on protected/private fields.
      '@typescript-eslint/dot-notation': 'off',
      'dot-notation': 'off',
      // `mockResolvedValue(undefined)` and its kin need the argument to satisfy
      // their signature, so call arguments are left alone.
      'unicorn/no-useless-undefined': ['error', { checkArguments: false, checkArrowFunctionBody: false }],
      // A mock that stands in for a class is called with `new`, and Vitest only
      // constructs a `vi.fn` implementation that is a `function` or a `class`;
      // an arrow there throws "is not a constructor".
      'prefer-arrow-callback': 'off',
      'no-console': 'off',
      'max-lines': 'off',
    },
  },
  // The domain fixtures are excluded from test/tsconfig.json. Keep the test
  // rules and point typed lint at the same isolated realms as the compiler.
  {
    files: ['test/domains/audio-fx/fixtures/*.worklet.ts'],
    languageOptions: {
      parserOptions: { projectService: false, project: './tsconfig.worklets.json' },
    },
  },
  {
    files: ['test/domains/tilemap/browser/fixtures/sum-sampler.worker.ts'],
    languageOptions: {
      parserOptions: { projectService: false, project: './tsconfig.workers.json' },
    },
  },

  // Vitest test-quality rules, over both the root suite and every package's.
  ...vitestConfig({ files: ['test/**/*.{ts,tsx}', 'packages/exojs-*/test/**/*.{ts,tsx}', 'packages/eslint-plugin-exojs/test/**/*.ts'] }),
  // Node's built-in test runner, not Vitest: these tests launch real child
  // processes and must not run inside Vitest's worker/sandbox model. The
  // vitest plugin's import and disabled-test rules do not apply here.
  {
    files: ['test/ci/*.node.ts'],
    rules: {
      'vitest/no-import-node-test': 'off',
      'vitest/no-disabled-tests': 'off',
    },
  },
  // Node / config files / scripts - not part of any tsconfig `include`, so
  // type-aware rules (from the global `recommendedTypeChecked`/
  // `stylisticTypeChecked` configs applied unscoped above) have no type
  // information to work with here. `parserOptions.project: null` below only
  // starves those rules of a program; it doesn't disable them, so without
  // this explicit opt-out (the same pattern `packages/exojs-bench/src` and
  // the extension-package `test/**` blocks use) linting a file matched only
  // by this block crashes on the first typed rule it hits (e.g.
  // `@typescript-eslint/await-thenable`). The four `no-unsafe-*` rules below
  // were previously re-enabled after that blanket disable, which crashed the
  // same way (`no-unsafe-argument` needs type info too) - dropped rather than
  // given a real tsconfig program, since these files intentionally sit
  // outside any typed program.
  ...nodeToolingConfig({
    files: [
      '*.config.ts',
      'eslint.config.ts',
      'scripts/**/*.{ts,mts,cts}',
      'scripts/**/*.mjs',
      'packages/create-exo-app/bin/*.js',
      // Asset generators and Vite hooks are Node tooling.
      'packages/exojs-assets/scripts/*.ts',
      'packages/exojs-assets/src/vite.ts',
    ],
  }),

  // scripts/webgpu-probe.ts runs as a Node process that drives a Playwright
  // page, but several of its callbacks are passed to `page.evaluate()` and
  // execute inside the browser page instead - so the same file legitimately
  // references both Node and browser globals. Layer `globals.browser` on top
  // of the Node/scripts block above just for this file, rather than widening
  // browser globals onto every `scripts/**` file.
  {
    files: ['scripts/webgpu-probe.ts'],
    languageOptions: {
      globals: {
        ...globals.browser,
      },
    },
  },

  // The published lint rules: a Node package with its own tsconfig, outside the
  // `packages/exojs-*` globs above because its npm name follows ESLint's plugin
  // convention rather than the engine's. It is never linted by its own rules -
  // it is not engine code, and a rule reporting on the file that defines it
  // would be reporting on the fixture, not on a mistake.
  {
    files: ['packages/eslint-plugin-exojs/src/**/*.ts'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
      globals: {
        ...globals.node,
        ...globals.es2024,
      },
    },
  },

  // create-exo-app: a Node CLI scaffolder with its own tsconfig. Console output is
  // the tool's primary interface, so no-console is allowed here.
  {
    files: ['packages/create-exo-app/src/**/*.ts'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
      globals: {
        ...globals.node,
        ...globals.es2024,
      },
    },
    rules: {
      'no-console': 'off',
    },
  },

  // Scaffold templates. Consumer code like the example catalog, and treated the
  // same way: the engine's type-aware policy is the wrong bar for material whose
  // job is to be copied, but the templates still have to sort their imports and
  // not drop a promise.
  {
    files: ['packages/create-exo-app/templates/*/src/**/*.ts'],
    ...tseslint.configs.disableTypeChecked,
  },
  {
    files: ['packages/create-exo-app/templates/*/src/**/*.ts'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      // Named project rather than the project service: the service would resolve
      // each template's own `tsconfig.json`, which is the scaffolded project's
      // and resolves `@codexo/exojs` from npm. `tsconfig.templates.json` is the
      // program that resolves the workspace sources instead.
      parserOptions: {
        projectService: false,
        project: './tsconfig.templates.json',
        tsconfigRootDir: import.meta.dirname,
      },
      globals: {
        ...globals.browser,
        ...globals.es2024,
      },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': 'off',
      'unused-imports/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
        },
      ],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-console': 'error',
      'unicorn/prefer-node-protocol': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
    },
  },

  // A template's own `vite.config.ts` is the scaffolded project's build config,
  // not part of `tsconfig.templates.json` - that program is the template SOURCE
  // compiled against the workspace engine. No named project reaches these files,
  // so they keep the service-free setup and give up the type-aware rule with it.
  {
    files: ['packages/create-exo-app/templates/*/*.ts'],
    ...tseslint.configs.disableTypeChecked,
  },
  {
    files: ['packages/create-exo-app/templates/*/*.ts'],
    languageOptions: {
      parserOptions: { projectService: false, project: null },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'off',
    },
  },

  // Playground examples. The `.ts` file is the authored source; the `.js`
  // sibling beside it is generated, Git-ignored build output and is ignored
  // above rather than linted here.
  //
  // Type-aware rules are off: the engine's policy is the wrong bar for
  // copy-paste material - the catalog carries 387 findings against it, mostly
  // `array-type` and the `no-unsafe-*` family, on code whose job is to be
  // read and copied.
  {
    files: ['examples/**/*.{ts,tsx}'],
    ...tseslint.configs.disableTypeChecked,
  },
  {
    files: ['examples/**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      // Named project rather than the project service: the service resolves the
      // nearest `tsconfig.json`, which is the engine's own program over `src/**`
      // and does not contain these files. The catalog's type-aware rules are off
      // (above), but `no-floating-promises` below is not, and it cannot run
      // without a program.
      parserOptions: {
        projectService: false,
        project: './tsconfig.examples.json',
        tsconfigRootDir: import.meta.dirname,
      },
      globals: {
        ...globals.browser,
        ...globals.es2024,
      },
    },
    rules: {
      '@typescript-eslint/no-empty-function': 'error',
      // Base no-unused-vars handled by `unused-imports/no-unused-vars` below,
      // which honours the `_` prefix; leaving both on double-reports.
      '@typescript-eslint/no-unused-vars': 'off',
      'unused-imports/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
        },
      ],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      // The playground shows a preview's console in its Output panel, so a
      // log line is one of the ways an example explains what just happened.
      'no-console': 'off',
      // The sync-init() rule (see the engine-source block) is deliberately NOT
      // enabled here yet: most of the catalog still uses the pre-v0.17
      // async `init(loader)` hook and is migrated in the dedicated examples
      // sweep (v0.17 core model, slice G), not opportunistically per-slice.
      'unicorn/prefer-node-protocol': 'error',
      // The one type-aware rule the catalog keeps. A dropped promise in an
      // example is not a style question: the rejection is swallowed, the reader
      // copies the shape, and the failure surfaces somewhere else entirely.
      // Everything the rule flags here is either a missing `await` or a
      // deliberate fire-and-forget that should say so with `void`.
      '@typescript-eslint/no-floating-promises': 'error',
    },
  },

  // Three files in the tree are unreachable through `tsconfig.examples.json`, so
  // a named project cannot parse them: the Monaco-only shim and the worker
  // source the generator inlines are outside the program on purpose, and
  // `runtime.d.ts` is inside the include glob but never lands in the program -
  // TypeScript resolves that module through the `runtime.ts` it is generated
  // from and drops the declaration twin. They keep the service-free setup, which
  // means giving up the catalog's one type-aware rule for these three files.
  {
    files: ['examples/**/*.worker.ts', 'examples/shared/editor-support.d.ts', 'examples/shared/runtime.d.ts'],
    languageOptions: {
      parserOptions: { projectService: false, project: null },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'off',
    },
  },

  // Guide sources (examples/guides/**) - the running programs the guide
  // chapters embed regions of. They are authored in TypeScript and never
  // transpiled to a `.js` twin, so unlike the rest of the example catalog the
  // `.ts` file is what gets linted. They inherit the catalog's policy above,
  // including its program and its one type-aware rule, and add the two
  // relaxations a listing needs.
  {
    files: ['examples/guides/**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.es2024,
      },
    },
    rules: {
      '@typescript-eslint/no-empty-function': 'error',
      '@typescript-eslint/no-unused-vars': 'off',
      // A guide listing shows the reader what to write, and stops there: the
      // hook skeleton ignores its own `delta`, the analyser listing names the
      // four values it demonstrates and reads none of them. Renaming those to
      // `_delta` and `_low` would put the workaround in the documentation, so
      // unused bindings are allowed here. A stale IMPORT is still an error -
      // that one is drift, not narration.
      'unused-imports/no-unused-vars': 'off',
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      // The debugging chapters document logging, so a listing whose subject is
      // `logger.warn` or a console dump of the pass inspector has to be able to
      // show one. Nothing here executes.
      'no-console': 'off',
      'unicorn/prefer-node-protocol': 'error',
    },
  },

  // Build/release tooling and root config files. These run under Node, never
  // ship to consumers, and report progress on stdout by design - `no-console`
  // is the wrong rule here, not a violation to silence per-line.
  {
    files: ['scripts/**/*.ts', '*.config.ts'],
    rules: {
      'no-console': 'off',
    },
  },

  // Prettier compatibility is the final authored style layer. It also
  // re-enables `curly`, which Prettier compatibility would otherwise leave off.
  ...prettierCompatConfig({ files: STYLE_FILES }),

  // Empty for ordinary ESLint and editor invocations. The standard lint runner
  // supplies this only after native rules passed on the same verified inputs.
  ...nativeEslintOverrides(import.meta.dirname),
]);
