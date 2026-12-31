// The asset format contract as this package consumes it. It is the same
// contract `@codexo/exojs/assets/formats` declares, restated structurally because
// Core is built with this package and so cannot be one of its dependencies; a
// type test keeps the two mutually assignable.

/**
 * The stable identity of an asset format: the id of the asset type that loads
 * it and the file suffixes that name it.
 *
 * The runtime asset type and build tooling read the same value, so a
 * format's id and suffixes are declared once. A format module imports nothing
 * at runtime, which keeps it loadable in Node and other tooling without a
 * browser, an application or a renderer.
 *
 * Suffixes have no leading dot and may be compound (`aseprite.json`). A path
 * matches its longest claimed suffix, so `hero.aseprite.json` resolves to an
 * `aseprite.json` claim before a `json` one.
 */
export interface AssetFormat {
  readonly id: string;
  readonly extensions: readonly string[];
}

/** A named export of a module, as generated code imports it. */
export interface AssetModuleExport {
  /** Bare module specifier, such as `'@codexo/exojs/tiled'`. */
  readonly module: string;
  readonly name: string;
}

/**
 * A TypeScript type, as an analyzer describes an asset's content:
 *
 * - `{ literals }` is a union of string literals, `never` when empty;
 * - `{ ref }` names `string`, `number`, `boolean`, `unknown` or `never`, or,
 *   with `from`, a type exported by that module;
 * - `{ members }` is an object type, `{ union }` a union and `{ array }` a
 *   readonly array.
 */
export type AssetSchemaType =
  | { readonly literals: readonly string[] }
  | { readonly ref: string; readonly from?: string }
  | { readonly members: readonly AssetSchemaMember[] }
  | { readonly union: readonly AssetSchemaType[] }
  | { readonly array: AssetSchemaType };

/** One property of an object {@link AssetSchemaType}. */
export interface AssetSchemaMember {
  readonly name: string;
  readonly type: AssetSchemaType;
  readonly optional?: boolean;
}

/** What an analyzer reports about one asset file. */
export interface AssetAnalysis {
  /** The resource's schema, passed to {@link AssetImportFormat.resource}. */
  readonly schema: AssetSchemaType;
  /**
   * The descriptor's `source`, root-relative, when it is not the analyzed file
   * itself - for a sidecar that describes another file.
   */
  readonly source?: string;
  /** Further string fields of the descriptor, such as a sidecar path. Paths are root-relative. */
  readonly options?: Readonly<Record<string, string>>;
}

/**
 * What an analyzer may use. Paths are relative to the asset root and use `/`
 * separators; they may climb above the root (`../shared/terrain.tsj`).
 * Every file read through it is reported as a dependency of the analyzed file.
 */
export interface AssetAnalysisContext {
  /** The analyzed file. */
  readonly path: string;
  /** Reads a file as UTF-8 text; fails the analysis when it cannot. */
  read(path: string): string;
  /** Reads raw bytes without text conversion, by default from the analyzed file. */
  bytes(path?: string): Uint8Array;
  /** Parses a file as JSON, by default the analyzed one; fails the analysis when it is not valid JSON. */
  json(path?: string): unknown;
  /** Whether a file exists. */
  exists(path: string): boolean;
  /** Resolves a reference written in the analyzed file against that file's directory. */
  resolve(reference: string): string;
  /** Rejects the file with a reason the build reports next to its path. */
  fail(reason: string): never;
}

/**
 * How build tooling turns files of one format into typed asset descriptors:
 * which suffixes it claims, which runtime type a descriptor names, and,
 * optionally, how the file's content refines the loaded resource's type.
 *
 * Only {@link AssetFormat} and {@link runtime} are required. Without
 * {@link analyze}, a descriptor is typed by its runtime type alone. Analysis
 * reads authored files as data and never loads them through an application.
 *
 * @example
 * ```ts
 * export const questsImport: AssetImportFormat = {
 *   id: 'com.example.quests',
 *   extensions: ['quests.json'],
 *   runtime: { module: './questType', name: 'questsType' },
 * };
 * ```
 */
export interface AssetImportFormat extends AssetFormat {
  /**
   * The value a descriptor's `type` holds: an asset type class constructible without arguments, an
   * instance, or a resource class that declares its type.
   */
  readonly runtime: AssetModuleExport;
  /**
   * The resource type a descriptor narrows to once its content is analyzed,
   * given the generated schema type's name. It must be a subtype of what
   * {@link runtime} produces.
   */
  readonly resource?: {
    readonly imports: readonly AssetModuleExport[];
    readonly type: (schema: string) => string;
  };
  /** Reads one file and describes its content; reject a malformed file through {@link AssetAnalysisContext.fail}. */
  readonly analyze?: (context: AssetAnalysisContext) => AssetAnalysis;
  /**
   * Contribute a named export instead of the default one, for a second
   * interpretation of files another format claims. A streaming LDtk project
   * beside the eager map is the built-in case.
   */
  readonly exportName?: string;
}
