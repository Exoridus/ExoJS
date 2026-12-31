import type { MockedFunction } from 'vitest';

import { MemoryCacheStore } from '#assets/cache/MemoryCacheStore';
import { coreAssetTypes } from '#assets/coreAssetTypes';
import { Loader } from '#assets/Loader';
import { materializeAssetTypes } from '#core/extensions/materialize';
import { parseSpritesheetDocument, Spritesheet, spritesheetType } from '#rendering/sprite/Spritesheet';

const BASE = 'https://assets.test/';
const PNG_HEADER = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const loaders: Loader[] = [];
const documents = new Map<string, string>();
const fetched: string[] = [];

class DecodedBitmap {
  public width = 64;
  public height = 16;

  public close(): void {
    this.width = 0;
    this.height = 0;
  }
}

let decode: MockedFunction<(source: ImageBitmapSource, options?: ImageBitmapOptions) => Promise<ImageBitmap>>;

const createLoader = (...extra: Array<typeof spritesheetType>): Loader => {
  const loader = new Loader({ basePath: BASE, cache: new MemoryCacheStore() });

  materializeAssetTypes(loader, [...coreAssetTypes, ...extra]);
  loaders.push(loader);

  return loader;
};

const frame = (x: number): { frame: { x: number; y: number; w: number; h: number } } => ({ frame: { x, y: 0, w: 16, h: 16 } });

beforeEach(() => {
  documents.clear();
  fetched.length = 0;
  decode = vi.fn(async () => new DecodedBitmap() as unknown as ImageBitmap);
  vi.stubGlobal('ImageBitmap', DecodedBitmap);
  vi.stubGlobal('createImageBitmap', decode);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
      const url = input instanceof Request ? input.url : String(input);
      const document = documents.get(url);

      fetched.push(url);

      return new Response(document ?? PNG_HEADER);
    }),
  );
});

afterEach(() => {
  for (const loader of loaders) {
    loader.destroy();
  }

  loaders.length = 0;
  vi.unstubAllGlobals();
});

describe('the sprite sheet asset type', () => {
  test('loads a hash document and the image beside it when a request names Spritesheet', async () => {
    documents.set(
      `${BASE}sprites/hero.spritesheet.json`,
      JSON.stringify({
        frames: { idle_0: frame(0), idle_1: frame(16) },
        animations: { idle: ['idle_0', 'idle_1'] },
        meta: { image: 'hero.png' },
      }),
    );

    const loader = createLoader();
    const sheet = await loader.load({ type: Spritesheet, source: 'sprites/hero.spritesheet.json' });

    expect(sheet).toBeInstanceOf(Spritesheet);
    expect(sheet.getFrame('idle_1').x).toBe(16);
    expect(sheet.getAnimationFrameNames('idle')).toEqual(['idle_0', 'idle_1']);
    expect(fetched).toEqual([`${BASE}sprites/hero.spritesheet.json`, `${BASE}sprites/hero.png`]);
    // Installed for the request, but the suffix stays unclaimed.
    expect(loader.resolveExtensionType('spritesheet.json')).toBeUndefined();
  });

  test('claims the compound suffix when installed, leaving plain JSON to the json type', () => {
    const loader = createLoader(spritesheetType);

    expect(loader.resolveExtensionType('spritesheet.json')).toBe('spritesheet');
    expect(loader.resolveExtensionType('json')).toBe('json');
  });

  test('reads array documents by filename', () => {
    const document = parseSpritesheetDocument({ frames: [{ filename: 'a', ...frame(0) }], meta: { image: 'a.png' } }, 'a.spritesheet.json');

    expect(document).toEqual({ data: { frames: { a: frame(0) } }, image: 'a.png' });
  });

  test('keeps a frame named __proto__ as an ordinary frame', () => {
    const document = parseSpritesheetDocument(
      JSON.parse('{"frames":{"__proto__":{"frame":{"x":0,"y":0,"w":8,"h":8}}},"meta":{"image":"a.png"}}'),
      'p.json',
    );

    expect(Object.keys(document.data.frames)).toEqual(['__proto__']);
  });

  test.each([
    [[], 'the document is not a JSON object'],
    [{ frames: 3, meta: { image: 'a.png' } }, '"frames" is neither an object nor an array'],
    [{ frames: [{ frame: frame(0).frame }], meta: { image: 'a.png' } }, 'frames[0] has no string "filename"'],
    [{ frames: { a: { frame: { x: 0 } } }, meta: { image: 'a.png' } }, 'frame "a" needs a "frame" with finite x, y, w and h'],
    [{ frames: {}, animations: { idle: 'a' }, meta: { image: 'a.png' } }, 'animation "idle" is not a list of frame names'],
    [{ frames: {} }, '"meta.image" names no image'],
  ])('rejects a malformed document: %j', (raw, reason) => {
    expect(() => parseSpritesheetDocument(raw, 'bad.spritesheet.json')).toThrow(`Sprite sheet "bad.spritesheet.json": ${reason}.`);
  });
});
