import { type AssetFactory, type AssetSourceCodec, AssetType, jsonSourceCodec, type LoaderScope } from '@codexo/exojs/assets';
import { Texture } from '@codexo/exojs/rendering';

export interface CharacterLookDefinition {
  readonly name: string;
  /** A regular asset locator, relative to the application's loader base path. */
  readonly image: string;
}

interface CharacterLookState {
  readonly name: string;
  readonly texture: Texture;
}

/** Game-owned appearance data. Gameplay position, animation and equipment live elsewhere. */
export class CharacterLook {
  public constructor(public current: CharacterLookState | null) {}

  public destroy(): void {
    // The dependency scope owns the texture. Clearing this resource does not destroy a shared image.
    this.current = null;
  }
}

const parseDefinition = (raw: unknown): CharacterLookDefinition => {
  const definition = raw as Partial<CharacterLookDefinition> | null;

  if (typeof definition?.name !== 'string' || typeof definition.image !== 'string' || definition.image.length === 0) {
    throw new TypeError('A character look needs a name and a non-empty image locator.');
  }

  return { name: definition.name, image: definition.image };
};

// #region guide:reload-composite
export class CharacterLookType extends AssetType<CharacterLookDefinition, CharacterLook, undefined, string> {
  public readonly id = 'example.character-look';
  public override readonly leaf = 'none' as const;
  public override readonly codec: AssetSourceCodec<CharacterLookDefinition, string> = {
    fromResponse: response => response.text(),
    fromBytes: bytes => Promise.resolve(new TextDecoder().decode(bytes)),
    decode: async (stored, context) => parseDefinition(await jsonSourceCodec.decode(stored, context)),
  };

  public createFactory(): AssetFactory<CharacterLookDefinition, CharacterLook> {
    return {
      create: async (source, context) => {
        const definition = parseDefinition(source);
        const texture = await context.dependencies.load({ type: Texture, source: definition.image });

        return new CharacterLook(Object.freeze({ name: definition.name, texture }));
      },
      dispose: look => {
        look.destroy();
      },
      reload: {
        prepare: (resources, candidate) => {
          const next = candidate.current;
          const previous = resources.map(resource => resource.current);

          if (next === null || previous.some(state => state === null)) {
            throw new Error('Cannot replace a destroyed character look.');
          }

          return {
            commit: () => {
              resources.forEach(resource => {
                resource.current = next;
              });
            },
            rollback: () => {
              resources.forEach((resource, index) => {
                resource.current = previous[index]!;
              });
            },
            dispose: () => {
              candidate.destroy();
            },
          };
        },
      },
    };
  }
}

export const characterLookType = new CharacterLookType();
export const characterLookExtension = { id: 'example.character-looks', assets: [characterLookType] };

export const refreshCharacterLook = async (scope: LoaderScope): Promise<CharacterLook> => {
  const descriptor = { type: characterLookType, source: 'characters/hero.look.json' };
  const look = await scope.load(descriptor);
  await scope.reload(descriptor);

  return look; // Stable object. Read look.current again after an accepted replacement.
};
// #endregion guide:reload-composite
