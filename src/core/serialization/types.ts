import type { AssetReference } from '#assets/AssetReference';
import type { VersionedDocument } from '#core/document/DocumentHistory';

/** One explicitly registered component's type, version, optional identity and body. */
export type SerializedComponent = VersionedDocument & { readonly $id?: number };

/**
 * Current scene-serialization format version. Written into every
 * {@link SerializedScene} and {@link SerializedPrefab}. Readers accept versions
 * 4 and 5. Version 5 writes shear terminology, drawable children and inherited
 * visual modulation; readers retain version-4 transform compatibility.
 */
export const SERIALIZATION_VERSION = 5;

/**
 * Plain-old-JSON description of a single scene-graph node.
 *
 * Always carries a `type` tag (the registered type name) plus an open set of
 * common transform/visual fields and type-specific fields. Every field is
 * JSON-serialisable; runtime-only state (caches, dirty flags, matrices,
 * signals, GPU resources) is never present.
 *
 * Common fields are written by the framework and omitted when they hold their
 * default value, so a freshly-constructed node serialises to `{ type }` alone.
 */
export interface SerializedNode {
  /** Registered type name, e.g. `"Container"`, `"Sprite"`, `"Text"`. */
  type: string;
  /** Optional node identity ({@link SceneNode.name}); omitted when `null`. */
  name?: string;
  /** Versioned component values attached to this node. */
  components?: readonly SerializedComponent[];
  /** Type-specific and common fields. */
  [key: string]: unknown;
}

/**
 * Top-level serialized form of a {@link Scene} produced by
 * {@link Scene.serialize} and consumed by {@link Scene.deserialize}.
 */
export interface SerializedScene {
  /** Format version this document was written with ({@link SERIALIZATION_VERSION}). */
  version: number;
  /** The scene's structural root container subtree. */
  root: SerializedNode;
  /** The scene's screen-fixed UI layer ({@link Scene.ui}), if it was materialized. */
  ui?: SerializedNode;
}

/**
 * Top-level serialized form of a {@link Prefab} produced by
 * {@link Prefab.toJSON} and consumed by {@link Prefab.fromJSON}.
 *
 * Carries the same `version` field as {@link SerializedScene} and for the same
 * reason: a prefab is documented as persistable to disk or over the network, so
 * a document has to outlive the code that wrote it.
 */
export interface SerializedPrefab {
  /** Format version this document was written with ({@link SERIALIZATION_VERSION}). */
  version: number;
  /** The captured subtree root. */
  root: SerializedNode;
}

/**
 * Options for {@link Scene.serialize} and {@link Prefab.from}.
 */
export interface SerializeOptions {
  /**
   * Components without a registry entry are refused by default. Set this to
   * write the tree's visual data alone:
   * structure, transforms, visuals and asset references, with every component
   * left out. Restoring such a document yields nodes without components.
   */
  readonly omitComponents?: boolean;
}

/**
 * Options for {@link Scene.deserialize} and {@link Prefab.instantiate}.
 */
export interface DeserializeOptions {
  /**
   * Approves a `Video` source the default policy refuses. By default a
   * serialized video loads only from the page's own origin (HTTP(S), or a
   * same-origin `blob:` URL); anything else, including cross-origin and `data:`
   * sources, makes deserialization throw. The callback receives the source
   * resolved against the document base URL and returns `true` to allow it.
   * Documents are untrusted input, so allow only sources you recognise.
   *
   * The check inspects the URL only: a same-origin URL that redirects to
   * another origin is not detected. In a page with an opaque origin (a
   * sandboxed frame or `file:`) the default refuses every source, relative
   * paths included.
   */
  readonly allowVideoSource?: (source: URL) => boolean;
}

/**
 * Serialized reference to a loaded asset (e.g. a {@link Texture}).
 *
 * Names the request the asset was loaded with, never the asset data: the
 * logical source the caller wrote - the one an asset variant rule was declared
 * for, not the file one device happened to select - along with the options
 * that identify the resource and any presentation options its type saves.
 * The receiving loader chooses its own source variant. Preload assets whose
 * node serializers use {@link DeserializeContext.resolveAsset}. A Sprite with
 * a typed texture reference loads when attached to a scene.
 *
 * A typed reference carries the registered type ID beside its logical source.
 */
export type SerializedAssetRef = AssetReference | string | Omit<AssetReference, '$type'>;
