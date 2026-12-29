// Type contract for `Assets.group()` spread into `Assets.from`. Compiled by
// `tsconfig.type-tests.json` via `pnpm typecheck:type-tests`.

import { Assets } from '@codexo/exojs/assets';
import { type Texture } from '@codexo/exojs/rendering';

import type { CatalogResourceLeaf } from './helpers/catalog-leaf';

type Equal<A, B> = (<G>() => G extends A ? 1 : 2) extends <G>() => G extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

const assets = Assets.from({
  ...Assets.group('texture', { player: 'player.png', enemy: 'enemy.png' }, { mimeType: 'image/png' }),
});

type _PlayerIsTexture = Expect<Equal<typeof assets.player, CatalogResourceLeaf<Texture>>>;
type _EnemyIsTexture = Expect<Equal<typeof assets.enemy, CatalogResourceLeaf<Texture>>>;

export type { _EnemyIsTexture, _PlayerIsTexture };
