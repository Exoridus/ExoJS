# @codexo/eslint-plugin-exojs

Catch asynchronous frame hooks, missing teardown calls and unregistered systems in ExoJS projects.

Version 0.2.0 requires Node.js 24 or newer and ESLint 9 or newer. Version 0.1.0 does not include the document migration rules or `exoTypedPlugin`.

```bash
npm install --save-dev eslint @codexo/eslint-plugin-exojs
```

The default tiers check syntax. The optional `exoTypedPlugin` needs parser services, TypeScript 5 or newer and typescript-eslint 8 or newer. The [scene lifecycle guide](https://exoridus.github.io/ExoJS/next/guide/runtime/scenes-and-lifecycle/) explains which hooks the engine awaits.

## Setup

For JavaScript, save this flat config as `eslint.config.mjs` and run `npx eslint src`.

```js
import { exoRulesConfig } from '@codexo/eslint-plugin-exojs';

export default [...exoRulesConfig({ files: ['src/**/*.js'] })];
```

For TypeScript, add the ExoJS rules to your existing flat config. For a new project, install `typescript` and `typescript-eslint` as dev dependencies and configure the parser in `eslint.config.mjs`.

```ts
import { exoRulesConfig } from '@codexo/eslint-plugin-exojs';
import tseslint from 'typescript-eslint';

const files = ['src/**/*.ts'];

export default [{ files, languageOptions: { parser: tseslint.parser } }, ...exoRulesConfig({ files })];
```

`exoRulesConfig` registers the plugin under the `exojs` prefix and turns on one tier of rules. Register it by hand instead if you would rather choose rules individually:

```ts
import { exoPlugin } from '@codexo/eslint-plugin-exojs';
import tseslint from 'typescript-eslint';

export default [
  {
    files: ['src/**/*.ts'],
    languageOptions: { parser: tseslint.parser },
    plugins: { exojs: exoPlugin },
    rules: { 'exojs/no-async-update': 'error' },
  },
];
```

## Tiers

| Tier                    | Rules                                                                                                                 |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `recommended` (default) | `no-async-update`, `no-async-render-hook`, `no-self-enabled-check`, `require-super-destroy`, `no-unregistered-system` |
| `strict`                | everything in `recommended`, plus `no-deprecated-api`                                                                 |

Both tiers report errors. To check for deprecated imports, use the strict tier with the declarations from your installed version of `@codexo/exojs`. Add the resulting rules to your TypeScript flat config.

```ts
import { globSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

import { collectDeprecatedExports, exoRulesConfig } from '@codexo/eslint-plugin-exojs';
import tseslint from 'typescript-eslint';

const files = ['src/**/*.ts'];
const engineDist = dirname(createRequire(import.meta.url).resolve('@codexo/exojs'));
const deprecatedApi = collectDeprecatedExports(globSync('**/*.d.ts', { cwd: engineDist }).map(file => resolve(engineDist, file)));

export default [{ files, languageOptions: { parser: tseslint.parser } }, ...exoRulesConfig({ files, tier: 'strict', deprecatedApi })];
```

## Rules

### Document migrations

Use `exojs/migration-step`, `exojs/migration-purity`, and `exojs/migration-chain` on files that declare versioned documents. The first rule checks named steps such as `AtlasV1ToV2` for literal bounds and synchronous migration bodies. The second looks for external runtime state and direct input or instance mutation. The third checks literal migration chains passed to `new DocumentHistory(...)`. Dynamic chains still receive runtime validation. Set `pattern` to change the class-name pattern, preserving the two version capture groups. `migration-purity` also accepts a `runtimeImports` list of prohibited import prefixes.

### `exojs/no-async-update`

Flags `async preFrame` / `fixedUpdate` / `update` / `draw` / `postFrame` / `render` on a class, a class field or an object literal.

The frame loop calls these synchronously and drops the promise: the work lands a frame or more later, out of order, and a rejection surfaces as an unhandled rejection instead of through the application's error pipeline. Start the asynchronous work in the hook and await it elsewhere.

Matched by name alone, with no check that the object really is a system or a scene - these six names are distinctive enough that an unrelated `async fixedUpdate()` does not occur in practice. `load()`, `unload()` and `destroy()` are genuinely asynchronous or genuinely teardown, and are not in the set. A computed key (`async ['update']()`) is not checked.

### `exojs/no-async-render-hook`

Flags `async execute` in a class that `extends RenderPass`, and `async apply` or `async getOutputBounds` in a class that `extends Filter`.

Same defect, opposite trade-off: `execute` and `apply` are ordinary words, so this rule pays for its specificity with the `extends` clause instead of trusting the name. A pass that returns a promise draws after the frame it belonged to, into a render target the pool may already have handed to someone else.

Configure other bases with `hooks`:

```ts
export const rules = {
  'exojs/no-async-render-hook': ['error', { hooks: { RenderPass: ['execute'], MyEffectBase: ['run'] } }],
};
```

Only a literal `extends <Identifier>` is matched, so a subclass that reaches `RenderPass` through an intermediate class in another file is not seen.

### `exojs/no-self-enabled-check`

Flags any read of `this.enabled` inside `execute` of a class that `extends RenderPass`.

`enabled` is the containing pipeline's decision, not the pass's: the pipeline skips a disabled pass, and executing a pass directly is meant to run it regardless. A self-check gives the same flag two authorities and silently overrides the direct call.

This is a check on the pattern, not the position - a guard on the last line counts exactly as much as one on the first. Reading `enabled` on another pass (`child.enabled`) is untouched; that is how a pipeline skips its own children. Writing `this.enabled = false` is untouched too. Reaching the field through a destructuring (`const { enabled } = this`) is not seen.

Configure with `baseClasses` and `hook`.

### `exojs/require-super-destroy`

Flags a `destroy()` override that never calls `super.destroy()`, in a class extending one of a configured list of base classes.

GPU lifetime in ExoJS is deterministic and not tied to garbage collection, so the base's `destroy()` is what actually releases the buffers a render root owns, unlinks the node from its parent, and raises the flag that makes a second call a no-op. The call may sit anywhere in the override - the rule looks for it, not for it being first.

The base list is configuration on purpose: without it the rule would report every subclass of every base, including the majority whose base has no `destroy()` at all. It defaults to the ExoJS types that own something a subclass cannot release for it, exported as `EXO_DESTROY_BASE_CLASSES`. `Scene` is not among them - its `destroy()` is an empty hook for your own cleanup, and the scene's engine-owned teardown runs separately.

```ts
import { EXO_DESTROY_BASE_CLASSES } from '@codexo/eslint-plugin-exojs';

export const rules = {
  'exojs/require-super-destroy': ['error', { baseClasses: [...EXO_DESTROY_BASE_CLASSES, 'MyEntityBase'] }],
};
```

### `exojs/no-unregistered-system`

Flags `const system = new SomethingSystem()` when nothing in the file passes it to `systems.add(...)` and nothing calls a phase on it by hand.

A system does nothing until something drives it, and the symptom is silence rather than an error.

The rule reports only when it can see the whole life of the binding. If the binding is exported, returned, passed to a function, or stored on an object, registration may happen somewhere no single-file check can see, and the rule stays quiet. System-shaped is a name test (`System$`), not a type test.

Configure with `pattern`, `registry`, `registerMethod` and `lifecycleMethods`.

### `exojs/no-deprecated-api`

Flags an import of a name the engine's own JSDoc marks `@deprecated`, with that tag's replacement note as the message. In the `strict` tier only.

Import specifiers only, matched against the imported name rather than the local binding, so an aliased import is caught too. A namespace import (`import * as Exo`) is not tracked.

## Typed native JSX callbacks

`exoTypedPlugin` adds `exojs-types/no-unbound-jsx-callback`. It delegates the existing `typescript-eslint` `unbound-method` rule and suppresses only a method that is proven to carry ExoJS's imported `@bound` symbol and is passed directly to a native JSX callback slot. The checker resolves import aliases, namespace imports, and supported inherited bound methods/overrides. An unrelated decorator named `bound` does not qualify. Arrow fields, wrappers, explicit `.bind()`, and `this: void` retain the general rule's normal behavior.

```ts
import { exoTypedPlugin } from '@codexo/eslint-plugin-exojs';

// Add after your existing type-checked TypeScript configuration.
export default [
  {
    files: ['src/native/**/*.tsx'],
    plugins: { 'exojs-types': exoTypedPlugin },
    rules: {
      '@typescript-eslint/unbound-method': 'off',
      'exojs-types/no-unbound-jsx-callback': 'error',
    },
  },
];
```

This scoped replacement retains the general method check in the selected files; it does not turn off unbound-method validation. Only proven safe native `@bound` JSX slots are exempted. Other expressions and React files retain the delegated check. The `ignoreStatic` option is forwarded to the existing rule. Type information must be enabled through `parserOptions.project` or `projectService`. Native JSX is identified by the file-level `@jsxImportSource` or the program's `jsxImportSource`, not by tag names. Runtime code cannot reliably identify arbitrary unbound functions.

Native inline value readers are intentional. Apply React-specific callback-allocation rules only to React files, and use separate JSX source contexts; this rule does not warn about plain snapshots or readers with no observed dependencies.

Decorator recognition requires the method's source declaration in the TypeScript program. Published declaration files normally omit decorators; when that proof is unavailable, the rule conservatively requires a wrapper, an explicit bind, or a suitable `this: void` signature.

## Engine-internal rules

`exojs-engine/*` enforces contracts the ExoJS engine's own source makes - written promises in its doc comments, not promises made on your behalf. They ship in a second plugin object, `exoEnginePlugin`, registered under its own `exojs-engine` key, so they are unreachable from a config that has not asked for them: ESLint rejects the rule id outright rather than silently ignoring it. They are in no tier, and `exoEngineRulesConfig` is the supported entry point if you want one anyway.

### `exojs-engine/no-allocation-in-hot-hook`

Flags object and array literals, `new`, per-call closures, and array-returning standard-library calls inside a method named in its `methods` option. It cannot see an allocation behind a helper call and does not try.

Creating a nested function, including a local function declaration, is reported as a per-call closure. Its parameter defaults and body are separate execution: a callback passed to `queueMicrotask`, a timer or a promise reaction therefore produces only the closure diagnostic. The rule inspects a nested function's contents only when it is a non-`async`, non-generator inline function used in one of these synchronous forms:

- A direct immediately invoked function expression, or the exact receiver of an immediately invoked noncomputed `.call` or `.apply`.
- The first argument to a noncomputed `every`, `filter`, `find`, `findIndex`, `findLast`, `findLastIndex`, `flatMap`, `forEach`, `map`, `reduce`, `reduceRight`, `some`, `sort` or `toSorted` method.
- The second argument to `Array.from`, or the first argument to `new Promise`.

These callback models match names and argument positions, assuming the synchronous Array/TypedArray contracts for the listed methods; they do not resolve receiver types or shadowed builtins. A custom or lazy iterator method with the same name can therefore be classified as synchronous. Unknown callback APIs, named helper calls, aliases, computed invocation forms and `.bind` remain opaque. Nested `async` and generator functions also remain opaque, including their synchronous portions: the rule does not perform `await`/`yield` control-flow analysis. Their creation still produces a closure diagnostic. An immediate call inside a deferred function stays behind that outer execution boundary.

## Experimental Oxlint integration

Oxlint's JavaScript plugin API can load the same ExoJS rule modules without rewriting their AST checks. Two **opt-in** subpaths provide default exports with the plugin metadata Oxlint expects:

```json
{
  "jsPlugins": ["@codexo/eslint-plugin-exojs/oxlint", "@codexo/eslint-plugin-exojs/oxlint-engine"],
  "rules": {
    "exojs/no-async-update": "error",
    "exojs/require-super-destroy": "error",
    "exojs-engine/no-allocation-in-hot-hook": ["error", { "methods": ["getOutputBounds"] }]
  }
}
```

The `oxlint-engine` entry is engine-only and must not be enabled by general ExoJS consumer presets. The `recommended` / `strict` ESLint presets remain unchanged. The module/namespace contract is unit-tested; a separate real-Oxlint CLI smoke test compares one known red and one clean fixture per rule against ESLint. Full RuleTester matrices, TypeScript parser/option contexts, suppression behavior, Windows parity and timing still require verification before transferring ownership. Oxlint JS plugins are currently experimental. No default lint or CI coverage is removed by these entries.

## License

MIT
