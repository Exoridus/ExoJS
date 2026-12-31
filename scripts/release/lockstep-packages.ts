/**
 * Release roles and versions for packages in the ExoJS workspace.
 *
 * NOT derivable from here (different runtimes - kept in sync manually, guarded
 * by `verify:release-matrix` where possible):
 *   - `site/scripts/sync-exo-vendor.ts` vendor tree - a smaller, site-owned
 *     set (the offline examples site only embeds packages it uses).
 */

/**
 * What a workspace package is to the release, which decides how it is built,
 * checked and published:
 *
 * - `core`: `@codexo/exojs` itself, built at the repository root.
 * - `adapter`: a separately published library loaded by a running engine; it
 *   declares the engine as a peer and its built tree is vendored into the
 *   offline full-zip release.
 * - `tooling`: build, lint, project and scaffolding tools.
 * - `content`: optional data packages with no engine code of their own.
 */
export type PackageRole = 'core' | 'adapter' | 'tooling' | 'content';

/** Engine adapters declare Core as a peer and ship in the offline distribution. */
export const isEngineExtension = (pkg: { readonly role: PackageRole }): boolean => pkg.role === 'adapter';

/** Order is canonical PUBLISH_ORDER: Core first (peer of every extension), then extensions. */
export interface LockstepPackage {
  /** npm package name. */
  readonly name: string;
  /** Package directory relative to the repo root (`.` for Core). */
  readonly dir: string;
  /**
   * Release role. Being on the engine's version line is a separate question:
   * Core is on the line but is not an extension, and so is the app scaffolder,
   * which moves with the engine release but is a command that writes a project
   * rather than a library the engine loads, so it declares no engine peer and
   * has no vendored runtime tree.
   */
  readonly role: PackageRole;
  /**
   * Whether the package participates in the offline external-consumer smoke
   * (`npm install --offline` + Node/TS import in a throwaway project). `react`
   * is excluded: its `react`/`react-dom` peers are not resolvable offline.
   */
  readonly inOfflineSmoke: boolean;
  /**
   * How the package-policy gate judges the package. A lockstep package is
   * normally an imported library; `create-exo-app` ships a command-line
   * executable, so the runtime profile's `dist/esm` expectations do not describe
   * it.
   */
  readonly profile?: 'runtime' | 'cli';
}

export const LOCKSTEP_PACKAGES = [
  { name: '@codexo/exojs', dir: '.', role: 'core', inOfflineSmoke: true },
  { name: '@codexo/exojs-tiled', dir: 'packages/exojs-tiled', role: 'adapter', inOfflineSmoke: true },
  { name: '@codexo/exojs-react', dir: 'packages/exojs-react', role: 'adapter', inOfflineSmoke: false },
  // The app scaffolder. It is on the engine's line because the version it
  // scaffolds is its own: `create-exo-app@0.19` writes a project that asks for
  // `@codexo/exojs@0.19.x`. The template source carries no engine version, so a
  // scaffolder-only patch never needs a template edit. It is not an extension -
  // see `role`.
  { name: 'create-exo-app', dir: 'packages/create-exo-app', role: 'tooling', inOfflineSmoke: false, profile: 'cli' },
] as const satisfies readonly LockstepPackage[];

/**
 * Published packages that are deliberately NOT on the engine's lockstep version
 * line, with the reason each one is off it.
 *
 * A package belongs here when its version means something different from "the
 * engine release this goes with": build tooling a consumer keeps in
 * `devDependencies` across engine upgrades, and command-line utilities a
 * consumer runs without pinning to an engine release. Enumerating them is what
 * lets `verify:release-matrix` assert the independence instead of silently
 * ignoring whatever is missing from `LOCKSTEP_PACKAGES`.
 */
export interface IndependentPackage {
  /** npm package name. */
  readonly name: string;
  /** Package directory relative to the repo root. */
  readonly dir: string;
  readonly role: 'tooling' | 'content';
  /** Why this package is not on the lockstep line. */
  readonly reason: string;
}

export const INDEPENDENT_PACKAGES = [
  {
    name: '@codexo/exojs-build',
    dir: 'packages/exojs-build',
    role: 'tooling',
    reason: 'build-time tooling; a consumer keeps one version across engine upgrades and it depends on no engine API',
  },
  {
    name: '@codexo/exojs-cli',
    dir: 'packages/exojs-cli',
    role: 'tooling',
    reason: 'project tooling; installed once via npx and never pinned to an engine version, and it depends on no engine API',
  },
  {
    name: '@codexo/eslint-plugin-exojs',
    dir: 'packages/eslint-plugin-exojs',
    role: 'tooling',
    reason:
      'lint tooling; a consumer keeps one version in devDependencies across engine upgrades and its rules read source text, not engine API',
  },
] as const satisfies readonly IndependentPackage[];

/**
 * The independent packages judged against the published-tooling policy profile
 * (`verifyToolingPackage`): a library published from this repository that ships
 * `dist/esm`, is imported rather than executed, and depends on no engine API.
 *
 * `@codexo/exojs-cli` is deliberately absent. It is a `bin` entry point rather
 * than a library, so the profile's `exports`, `sideEffects` and
 * no-engine-dependency expectations do not describe it - the CLI legitimately
 * depends on the engine to read back what it packs.
 */
const TOOLING_PACKAGE_NAMES = new Set<string>(['@codexo/exojs-build', '@codexo/eslint-plugin-exojs']);

export const TOOLING_PACKAGES = INDEPENDENT_PACKAGES.filter(p => TOOLING_PACKAGE_NAMES.has(p.name));

/** Union of the names a coordinated release can publish (literal type). */
export type OfficialPackageName = (typeof LOCKSTEP_PACKAGES)[number]['name'];

/** The engine-extension subset: published libraries that declare the engine as a peer. */
export const EXTENSION_PACKAGES = LOCKSTEP_PACKAGES.filter(isEngineExtension);

/**
 * Every workspace package the release knows about, by role. The published sets
 * above and the build set below are its projections; a package missing here is
 * neither built into Core nor published.
 */
export const RELEASE_MATRIX: ReadonlyArray<{ readonly name: string; readonly dir: string; readonly role: PackageRole }> = [
  ...LOCKSTEP_PACKAGES,
  ...INDEPENDENT_PACKAGES,
];
