import { Mesh, Sprite, Texture } from '@codexo/exojs/rendering';
import { Skeleton, SkeletonData } from '@codexo/exojs/skeleton';
import { convertSpineSkeleton, parseSpineAtlas, spineAtlasRegions } from '@codexo/exojs/skeleton/spine';

const atlasText = ['first.png', 'body', 'bounds:8,4,16,8', '', 'second.png', 'cloth', 'bounds:16,8,32,16'].join('\n');
const source = {
  skeleton: { spine: '4.2.22' },
  bones: [{ name: 'root' }],
  slots: [{ name: 'body', bone: 'root', attachment: 'part' }],
  skins: [
    { name: 'default', attachments: { body: { part: { path: 'body', width: 16, height: 8 } } } },
    {
      name: 'cloth',
      attachments: {
        body: {
          part: {
            type: 'mesh',
            path: 'cloth',
            vertices: [0, 0, 16, 0, 0, 8],
            uvs: [0, 0, 1, 0, 0, 1],
            triangles: [0, 1, 2],
          },
        },
      },
    },
  ],
};

describe('imported skeleton texture ownership', () => {
  test('reuses multipage skin drawables and keeps shared pages and another instance alive after destruction', () => {
    const firstPage = new Texture().setSize(64, 32);
    const secondPage = new Texture().setSize(128, 64);
    const pages = { 'first.png': firstPage, 'second.png': secondPage };
    const { definition, warnings } = convertSpineSkeleton(source);
    const data = new SkeletonData(definition, { regions: spineAtlasRegions(parseSpineAtlas(atlasText), pages) });
    const first = new Skeleton(data);
    const second = new Skeleton(data, { skin: 'cloth' });
    const firstDestroy = vi.spyOn(firstPage, 'destroy');
    const secondDestroy = vi.spyOn(secondPage, 'destroy');

    try {
      expect(warnings).toEqual([]);

      for (let iteration = 0; iteration < 20; iteration++) {
        first.skin = 'cloth';
        first.updatePose();
        const mesh = first.children.find((child): child is Mesh => child instanceof Mesh)!;

        expect(mesh.visible).toBe(true);
        expect(mesh.texture).toBe(secondPage);
        expect([...mesh.uvs!]).toEqual([0.125, 0.125, 0.375, 0.125, 0.125, 0.375]);
        expect([...mesh.vertices]).toEqual([0, 0, 16, 0, 0, -8]);

        first.skin = 'default';
        first.updatePose();
        const sprite = first.children.find((child): child is Sprite => child instanceof Sprite)!;

        expect(sprite.visible).toBe(true);
        expect(mesh.visible).toBe(false);
        expect(sprite.texture).toBe(firstPage);
        expect([sprite.textureFrame.x, sprite.textureFrame.y, sprite.textureFrame.width, sprite.textureFrame.height]).toEqual([
          8, 4, 16, 8,
        ]);
        expect(first.children).toHaveLength(2);
      }

      const owned = [...first.children];

      first.destroy();
      first.destroy();
      expect(first.children).toHaveLength(0);
      expect(owned.every(child => child.destroyed)).toBe(true);
      expect(firstDestroy).not.toHaveBeenCalled();
      expect(secondDestroy).not.toHaveBeenCalled();
      second.bone('root').x = 5;
      second.updatePose();
      expect([...(second.children[0] as Mesh).vertices]).toEqual([5, 0, 21, 0, 5, -8]);
      const replacement = new Skeleton(data);

      expect((replacement.children[0] as Sprite).texture).toBe(firstPage);
      replacement.destroy();
      expect(firstPage.destroyed).toBe(false);
      expect(secondPage.destroyed).toBe(false);
    } finally {
      first.destroy();
      second.destroy();
      firstDestroy.mockRestore();
      secondDestroy.mockRestore();
      firstPage.destroy();
      secondPage.destroy();
    }
  });

  test('repeated conversion and destruction do not mutate imported data or take ownership of external pages', () => {
    const original = JSON.stringify(source);
    const page = new Texture().setSize(128, 64);
    const atlas = parseSpineAtlas(atlasText);
    const regions = spineAtlasRegions(atlas, { 'first.png': page, 'second.png': page });

    try {
      for (let iteration = 0; iteration < 12; iteration++) {
        const converted = convertSpineSkeleton(source);
        const skeleton = new Skeleton(new SkeletonData(converted.definition, { regions }), { skin: 'cloth' });

        skeleton.updatePose();
        skeleton.destroy();
        expect(skeleton.children).toHaveLength(0);
        expect(page.destroyed).toBe(false);
      }

      expect(JSON.stringify(source)).toBe(original);
      expect([regions.cloth!.frame!.width, regions.cloth!.frame!.height]).toEqual([32, 16]);
      expect([page.width, page.height]).toEqual([128, 64]);
    } finally {
      page.destroy();
    }
  });

  test('missing later atlas pages name the missing page without modifying supplied textures', () => {
    const page = new Texture().setSize(64, 32);
    const atlas = parseSpineAtlas(atlasText);

    try {
      expect(() => spineAtlasRegions(atlas, { 'first.png': page })).toThrow('Spine atlas page "second.png" has no texture.');
      expect(page.destroyed).toBe(false);
      expect([page.width, page.height]).toEqual([64, 32]);
      const regions = spineAtlasRegions(atlas, { 'first.png': page, 'second.png': page });

      expect(regions.body!.texture).toBe(page);
      expect(regions.cloth!.texture).toBe(page);
    } finally {
      page.destroy();
    }
  });
});
