import { Skeleton, SkeletonData, type SkeletonDefinition, skeletonType } from '@codexo/exojs/skeleton';

import { coreAssetTypes } from '#assets/coreAssetTypes';
import { Loader } from '#assets/Loader';
import { materializeAssetTypes } from '#core/extensions/materialize';
import { Texture } from '#rendering/texture/Texture';

const definition: SkeletonDefinition = {
  bones: [{ name: 'root' }],
  slots: [{ name: 'body', bone: 'root', attachment: 'body' }],
  skins: { default: { body: { body: {} } }, alternate: { body: { body: { region: 'cloth' } } } },
  images: { body: 'first.png', cloth: 'second.png', shared: 'first.png' },
};

const createLoader = (rig: SkeletonDefinition = definition): Loader => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
      const source = input instanceof Request ? input.url : String(input);

      return new Response(source.endsWith('.json') ? JSON.stringify(rig) : new Uint8Array(8));
    }),
  );
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => ({ width: 32, height: 16, close: vi.fn() })),
  );
  const loader = new Loader({ basePath: '/' });

  materializeAssetTypes(loader, [...coreAssetTypes, skeletonType]);

  return loader;
};

afterEach(() => vi.unstubAllGlobals());

describe('loaded skeleton image dependencies', () => {
  test('shared rig claims retain pages until the last rig owner leaves, while an independent page owner survives', async () => {
    const loader = createLoader();
    const first = loader.createScope();
    const second = loader.createScope();
    const external = loader.createScope();
    const descriptor = { type: skeletonType, source: 'characters/hero.skeleton.json' };

    try {
      const page = await external.load({ type: Texture, source: 'characters/first.png' });
      const [firstRig, secondRig] = await Promise.all([first.load(descriptor), second.load(descriptor)]);
      const firstSkeleton = new Skeleton(firstRig);
      const secondSkeleton = new Skeleton(secondRig, { skin: 'alternate' });

      expect(firstRig).toBeInstanceOf(SkeletonData);
      expect(secondRig).toBe(firstRig);
      expect(loader.inspect()).toHaveLength(3);
      expect(firstRig.findAttachment(0, 'body')?.type === 'region' && firstRig.findAttachment(0, 'body')).toMatchObject({
        region: { texture: page },
      });
      firstSkeleton.destroy();
      first.destroy();
      expect(loader.inspect()).toHaveLength(3);
      expect(page.loadState).toBe('ready');
      secondSkeleton.skin = 'default';
      secondSkeleton.updatePose();
      secondSkeleton.destroy();
      second.destroy();
      expect(loader.inspect()).toHaveLength(1);
      expect(page.loadState).toBe('ready');
      external.destroy();
      expect(loader.inspect()).toHaveLength(0);
      expect(page.loadState).toBe('loading');
      expect(page.destroyed).toBe(false);
    } finally {
      loader.destroy();
    }
  });

  test('repeated load, skin switch and scope destruction release all dependency claims', async () => {
    const loader = createLoader();

    try {
      for (let iteration = 0; iteration < 5; iteration++) {
        const scope = loader.createScope();
        const rig = await scope.load({ type: skeletonType, source: 'characters/hero.skeleton.json' });
        const skeleton = new Skeleton(rig);

        skeleton.skin = 'alternate';
        skeleton.updatePose();
        expect(loader.inspect()).toHaveLength(3);
        skeleton.destroy();
        scope.destroy();
        expect(loader.inspect()).toHaveLength(0);
      }
    } finally {
      loader.destroy();
    }
  });

  test('failed rig construction releases its images without evicting an independently held page', async () => {
    const loader = createLoader({ ...definition, slots: [{ name: 'body', bone: 'missing', attachment: 'body' }] });
    const external = loader.createScope();
    const scope = loader.createScope();

    try {
      const page = await external.load({ type: Texture, source: 'characters/first.png' });

      await expect(scope.load({ type: skeletonType, source: 'characters/broken.skeleton.json' })).rejects.toThrow('unknown bone "missing"');
      expect(page.loadState).toBe('ready');
      expect(loader.peek('characters/second.png')).toBeUndefined();
      scope.destroy();
      expect(loader.inspect()).toHaveLength(1);
      external.destroy();
      expect(loader.inspect()).toHaveLength(0);
    } finally {
      loader.destroy();
    }
  });
});
