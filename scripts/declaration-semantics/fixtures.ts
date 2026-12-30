/**
 * Scene fixtures for the public type-surface contracts.
 *
 * The point of the consumer that compiles this file is the *shape* of these two
 * classes, so it stays deliberately close to a template scene: `Scene<void>` for
 * both, differing only in how much a subclass contributes. What the shipped
 * declarations must preserve is the activation-data type, so the fixtures exist
 * in both flavours - no data, and data. The asset types pin the descriptor
 * contracts: leaf-policy branding, required option bags and required sources. The components pin
 * exact-class lookup, the host constraint and typed query rows.
 */
import { BehaviorComponent, Component, Scene, type Seconds } from '@codexo/exojs';
import { type AssetFactory, AssetType } from '@codexo/exojs/assets';
import { type Sprite } from '@codexo/exojs/rendering';

export interface PlayerData {
  readonly hp: number;
  readonly name: string;
}

/** A scene that takes no activation data, like every starter template's scene. */
export class BareScene extends Scene {}

/** A scene that requires activation data. */
export class DataScene extends Scene<PlayerData> {}

/** An asset type with an object payload that keeps the default `'ref'` leaf. */
export class MetaAssetType extends AssetType<unknown, { readonly hp: number }> {
  public readonly id = 'com.example.meta';

  public createFactory(): AssetFactory<unknown, { readonly hp: number }> {
    return { create: () => Promise.resolve({ hp: 1 }) };
  }
}

/** An asset type whose option bag has a required field. */
export class LocalizedAssetType extends AssetType<unknown, string, { readonly locale: string }> {
  public readonly id = 'com.example.localized';

  public createFactory(): AssetFactory<unknown, string, { readonly locale: string }> {
    return { create: () => Promise.resolve('text') };
  }
}

/** An asset type built from text it must be given: its descriptors need a source. */
export class NotesAssetType extends AssetType<string, readonly string[]> {
  public readonly id = 'com.example.notes';

  public createFactory(): AssetFactory<string, readonly string[]> {
    return { create: text => Promise.resolve(text.split('\n')) };
  }
}

/** A component any node can carry. */
export class Health extends Component {
  public current = 100;
}

/** A second component, for multi-class queries. */
export class Armor extends Component {
  public value = 5;
}

/** A behaviour that requires a sprite as its host. */
export class Spin extends BehaviorComponent<Sprite> {
  public override update(delta: Seconds): void {
    this.node.rotate(delta);
  }
}
