import {
  type AssetFactory,
  type AssetReload,
  AssetType,
  binaryType,
  type Loader,
  type LoaderScope,
  type ValidatedAssetDescriptor,
} from '@codexo/exojs/assets';
import { Texture } from '@codexo/exojs/rendering';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

declare const loader: Loader;
declare const scope: LoaderScope;
const textureDescriptor = { type: Texture, source: 'hero.png' };
const texture = loader.reload(textureDescriptor);
const scopedTexture = scope.reload(textureDescriptor);
const pathTexture = loader.reload('hero.png');
const value = scope.reload({ type: 'json', source: 'settings.json', parse: (raw: unknown) => Number(raw) });
const bytes = loader.reload({ type: binaryType, source: new ArrayBuffer(8) }, { signal: new AbortController().signal });

interface PaletteSource {
  readonly colors: readonly number[];
}
interface Palette {
  colors: readonly number[];
}

class PaletteType extends AssetType<PaletteSource, Palette, { readonly limit?: number }> {
  public readonly id = 'example.palette';
  public override readonly leaf = 'none' as const;

  public createFactory(): AssetFactory<PaletteSource, Palette, { readonly limit?: number }> {
    const reload: AssetReload<Palette> = {
      prepare: (resources, candidate) => {
        const previous = resources.map(resource => resource.colors);

        return {
          commit: () => {
            resources.forEach(resource => {
              resource.colors = candidate.colors;
            });
          },
          rollback: () => {
            resources.forEach((resource, index) => {
              resource.colors = previous[index]!;
            });
          },
          dispose: () => {},
        };
      },
    };

    return { reload, create: (source, context) => Promise.resolve({ colors: source.colors.slice(0, context.options?.limit) }) };
  }
}

const paletteType = new PaletteType();
const palette = loader.reload({ type: paletteType, source: { colors: [0xff00ff] }, limit: 3 });

// @ts-expect-error the registered ID keeps its existing locator contract; binaryType accepts normalized direct input.
void loader.reload({ type: 'binary', source: new ArrayBuffer(8) });

// @ts-expect-error reload takes one identity, never an asset group.
void loader.reload({ hero: textureDescriptor });
// @ts-expect-error a raw resource is not a descriptor or locator.
void loader.reload(new Texture(null));
// @ts-expect-error custom source data must match the installed type.
void loader.reload({ type: paletteType, source: { colors: ['pink'] } });
// @ts-expect-error custom option types are preserved.
void scope.reload({ type: paletteType, source: { colors: [0xff00ff] }, limit: 'many' });
// Source presence follows the existing descriptor contract: required under
// strictNullChecks, optional when a consumer allows undefined in every type.
interface MissingPaletteSource {
  readonly type: PaletteType;
}
export type PaletteSourcePresence = Expect<
  Equal<MissingPaletteSource extends ValidatedAssetDescriptor<MissingPaletteSource> ? true : false, undefined extends number ? true : false>
>;
declare const profilePaletteInput: undefined extends number
  ? MissingPaletteSource
  : MissingPaletteSource & { readonly source: PaletteSource };
const profilePalette = loader.reload(profilePaletteInput);
const profileScopedPalette = scope.reload(profilePaletteInput);

export type TextureResult = Expect<Equal<typeof texture, Promise<Texture>>>;
export type ScopedTextureResult = Expect<Equal<typeof scopedTexture, Promise<Texture>>>;
export type PathTextureResult = Expect<Equal<typeof pathTexture, Promise<Texture>>>;
export type ParsedValueResult = Expect<Equal<typeof value, Promise<number>>>;
export type BinaryResult = Expect<Equal<typeof bytes, Promise<ArrayBuffer>>>;
export type CustomResult = Expect<Equal<typeof palette, Promise<Palette>>>;
export type ProfileCustomResult = Expect<Equal<typeof profilePalette, Promise<Palette>>>;
export type ProfileScopedCustomResult = Expect<Equal<typeof profileScopedPalette, Promise<Palette>>>;
