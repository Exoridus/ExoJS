import { sortTextQuads } from '#rendering/text/sortTextQuads';
import { Texture } from '#rendering/texture/Texture';
import { BlendModes } from '#rendering/types';

test('text batches keep first-seen atlas order and stable ties within each blend and shader', () => {
  const first = Texture.white;
  const second = Texture.black;
  const keys = new Map<Texture, number>();
  const a = { atlasTexture: first, shaderType: 'sdf', blendMode: BlendModes.Normal } as const;
  const b = { ...a, atlasTexture: second };
  const c = { ...a };
  const quads = [a, c];

  sortTextQuads(quads, keys);
  expect(keys.size).toBe(0);

  const mixed = [{ ...a, blendMode: BlendModes.Additive }, b, a, { ...a, shaderType: 'msdf' }, c, { ...a, shaderType: 'color' }] as const;
  const sorted = [...mixed];

  sortTextQuads(sorted, keys);
  expect(sorted.map(quad => mixed.indexOf(quad))).toEqual([5, 3, 2, 4, 1, 0]);
});
