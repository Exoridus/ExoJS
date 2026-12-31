import { coreAssetTypes } from '#assets/coreAssetTypes';
import { Loader } from '#assets/Loader';
import { materializeAssetTypes } from '#core/extensions/materialize';
import { Sprite } from '#rendering/sprite/Sprite';
import { Texture } from '#rendering/texture/Texture';
import { ScaleModes } from '#rendering/types';

const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const gate = <T>(): { promise: Promise<T>; resolve(value: T): void } => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });

  return { promise, resolve };
};

/** Count native decode ownership, without pretending these objects allocate GPU or image memory. */
class CountedBitmap {
  public readonly width: number;
  public readonly height: number;
  public closes = 0;
  public readonly closed: Promise<void>;
  private readonly _closed: () => void;

  public constructor(size: number, onClose: () => void) {
    this.width = size;
    this.height = size;
    const closed = gate<void>();

    this.closed = closed.promise;

    this._closed = () => {
      onClose();
      closed.resolve();
    };
  }

  public close(): void {
    this.closes++;
    this._closed();
  }
}

interface DecodeStep {
  readonly size: number;
  readonly error?: Error;
  readonly entered?: () => void;
  readonly resume?: Promise<void>;
}

/** Only fetch and the browser's bitmap decoder are substituted; Loader and TextureFactory are real. */
const bitmapFixture = () => {
  const bitmaps: CountedBitmap[] = [];
  const live = new Set<CountedBitmap>();
  let peakLive = 0;
  let step: DecodeStep = { size: 4 };
  const fetch = vi.fn(async () => new Response(pngHeader));
  const decode = vi.fn(async () => {
    const request = step;
    let bitmap: CountedBitmap | undefined;

    if (request.error === undefined) {
      bitmap = new CountedBitmap(request.size, () => live.delete(bitmap!));
      bitmaps.push(bitmap);
      live.add(bitmap);
      peakLive = Math.max(peakLive, live.size);
    }

    request.entered?.();
    await request.resume;

    if (request.error !== undefined) {
      throw request.error;
    }

    return bitmap!;
  });

  vi.stubGlobal('ImageBitmap', CountedBitmap);
  vi.stubGlobal('createImageBitmap', decode);
  vi.stubGlobal('fetch', fetch);

  return {
    bitmaps,
    live,
    fetch,
    decode,
    get peakLive(): number {
      return peakLive;
    },
    next(value: DecodeStep): void {
      step = value;
    },
  };
};

const createLoader = (): Loader => {
  const loader = new Loader({ basePath: '/' });

  materializeAssetTypes(loader, coreAssetTypes);

  return loader;
};

const descriptors = () =>
  [
    { type: Texture, source: 'shared.png', textureOptions: { scaleMode: ScaleModes.Nearest } },
    { type: Texture, source: 'shared.png', textureOptions: { scaleMode: ScaleModes.Linear } },
  ] as const;

const expectResident = (loader: Loader, generation: number, claims: number, reloadPending = false): void => {
  const rows = loader.inspect();

  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ state: 'ready', generation, claims, reloadPending, dependencies: [] });
  expect(rows[0]?.owners).toHaveLength(claims);
  expect(loader.stats()).toMatchObject({ ready: 1, pending: 0, failed: 0, bytes: 64 });
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('repeated texture reload resource lifetime', () => {
  test('50 alternating valid and invalid edits keep two handles and 128 sprites within one resident bitmap plus one candidate', async () => {
    const fixture = bitmapFixture();
    const loader = createLoader();
    const firstScope = loader.createScope();
    const secondScope = loader.createScope();
    const [firstDescriptor, secondDescriptor] = descriptors();
    const first = firstScope.get(firstDescriptor);
    const second = secondScope.get(secondDescriptor);
    const sprites = Array.from({ length: 128 }, (_, index) => new Sprite(index < 64 ? first : second));
    const observerFailure = new Error('Rejected reload observer.');

    const rejectUpdate = (): never => {
      first._removeUpdateListener(rejectUpdate);

      throw observerFailure;
    };

    let resume: (() => void) | undefined;

    try {
      await Promise.all([first.loaded, second.loaded]);
      expect(first).not.toBe(second);
      expect(first.source).toBe(second.source);
      expect(fixture.fetch).toHaveBeenCalledTimes(1);
      let accepted = first.source as unknown as CountedBitmap;
      let generation = 1;
      let claims = 2;

      expectResident(loader, generation, claims);

      for (let edit = 0; edit < 50; edit++) {
        const valid = edit % 2 === 0;
        const failure = Math.floor(edit / 2) % 3;
        const corrupt = !valid && failure === 0;
        const resize = !valid && failure === 1;
        const entered = gate<void>();
        const continueDecode = gate<void>();
        const previous = accepted;
        const revisions = sprites.map(sprite => sprite._contentRevision);

        resume = () => continueDecode.resolve();
        fixture.next({
          size: resize ? 8 : 4,
          ...(corrupt ? { error: new Error('Invalid image bytes.') } : {}),
          entered: () => entered.resolve(),
          resume: continueDecode.promise,
        });

        if (!valid && failure === 2) {
          first._addUpdateListener(rejectUpdate);
        }

        const replacement = secondScope.reload(secondDescriptor);
        const outcome = replacement.then(
          () => undefined,
          (error: unknown) => error,
        );

        await entered.promise;
        expectResident(loader, generation, claims, true);
        expect(first.source).toBe(previous);
        expect(second.source).toBe(previous);
        expect(previous.closes).toBe(0);
        expect(fixture.live.size).toBe(corrupt ? 1 : 2);
        expect(sprites.map(sprite => sprite._contentRevision)).toEqual(revisions);
        continueDecode.resolve();
        resume = undefined;

        if (valid) {
          expect(await outcome).toBeUndefined();
          accepted = first.source as unknown as CountedBitmap;
          generation++;
          expect(accepted).not.toBe(previous);
          expect(previous.closes).toBe(1);
        } else {
          expect(await outcome).toBeInstanceOf(Error);
          expect(first.source).toBe(previous);
          expect(previous.closes).toBe(0);
        }

        expect(second.source).toBe(accepted);
        expect([first.ready, second.ready]).toEqual([true, true]);
        expect([first.scaleMode, second.scaleMode]).toEqual([ScaleModes.Nearest, ScaleModes.Linear]);
        expect(fixture.live).toEqual(new Set([accepted]));

        for (const bitmap of fixture.bitmaps) {
          expect(bitmap.closes).toBe(bitmap === accepted ? 0 : 1);
        }

        for (const [index, sprite] of sprites.entries()) {
          expect(sprite.texture).toBe(sprite.destroyed ? null : index < 64 ? first : second);

          if (sprite.destroyed || corrupt || resize) {
            expect(sprite._contentRevision).toBe(revisions[index]);
          } else {
            expect(sprite._contentRevision).toBeGreaterThan(revisions[index]!);
          }
        }

        if (edit === 24) {
          for (const sprite of sprites.slice(0, 64)) {
            sprite.destroy();
          }

          firstScope.destroy();
          claims = 1;
          expect(accepted.closes).toBe(0);
        }

        expectResident(loader, generation, claims);
      }

      expect(generation).toBe(26);
      expect(fixture.peakLive).toBe(2);
      expect(fixture.bitmaps).toHaveLength(42);
      expect(fixture.fetch).toHaveBeenCalledTimes(51);
      expect(fixture.decode).toHaveBeenCalledTimes(51);
      secondScope.destroy();
      expect(fixture.live.size).toBe(0);
      expect(loader.inspect()).toHaveLength(0);
      expect(loader.stats()).toMatchObject({ ready: 0, pending: 0, failed: 0, bytes: 0 });
      expect([first.source, second.source]).toEqual([null, null]);
      loader.destroy();
      loader.destroy();

      expect(fixture.bitmaps.every(bitmap => bitmap.closes === 1)).toBe(true);
    } finally {
      resume?.();
      first._removeUpdateListener(rejectUpdate);

      for (const sprite of sprites) {
        if (!sprite.destroyed) {
          sprite.destroy();
        }
      }

      firstScope.destroy();
      secondScope.destroy();
      loader.destroy();
      first.destroy();
      second.destroy();
    }
  });

  test('ten loader lifetimes release shared handles and dispose late uncooperative decode results once', async () => {
    const fixture = bitmapFixture();

    for (let cycle = 0; cycle < 10; cycle++) {
      fixture.next({ size: 4 });
      const loader = createLoader();
      const firstScope = loader.createScope();
      const secondScope = loader.createScope();
      const [firstDescriptor, secondDescriptor] = descriptors();
      const first = firstScope.get(firstDescriptor);
      const second = secondScope.get(secondDescriptor);
      const sprites = [new Sprite(first), new Sprite(second)];
      const entered = gate<void>();
      const continueDecode = gate<void>();
      const released = new Set<Texture>();

      try {
        await Promise.all([first.loaded, second.loaded]);
        const previous = first.source as unknown as CountedBitmap;

        first.addReleaseListener(() => released.add(first));
        second.addReleaseListener(() => released.add(second));
        fixture.next({ size: 4, entered: () => entered.resolve(), resume: continueDecode.promise });
        const outcome = secondScope.reload(secondDescriptor).catch((error: unknown) => error);

        await entered.promise;
        const candidate = fixture.bitmaps[fixture.bitmaps.length - 1]!;

        expectResident(loader, 1, 2, true);
        expect(fixture.live.size).toBe(2);
        firstScope.destroy();
        expectResident(loader, 1, 1, true);
        expect(released.size).toBe(0);
        expect(previous.closes).toBe(0);

        if (cycle % 2 === 0) {
          secondScope.destroy();
        } else {
          loader.destroy();
        }

        await expect(outcome).resolves.toMatchObject({ name: 'AbortError' });
        expect(loader.inspect()).toHaveLength(0);
        expect(released).toEqual(new Set([first, second]));
        expect(previous.closes).toBe(1);
        expect(candidate.closes).toBe(0);
        expect(fixture.live).toEqual(new Set([candidate]));
        continueDecode.resolve();
        await candidate.closed;
        expect(fixture.live.size).toBe(0);
        expect(candidate.closes).toBe(1);
        expect(loader.inspect()).toHaveLength(0);
        loader.destroy();
        secondScope.destroy();
        loader.destroy();
        expect(fixture.bitmaps.every(bitmap => bitmap.closes === 1)).toBe(true);
      } finally {
        continueDecode.resolve();

        for (const sprite of sprites) {
          sprite.destroy();
        }

        firstScope.destroy();
        secondScope.destroy();
        loader.destroy();
        first.destroy();
        second.destroy();
      }
    }

    expect(fixture.peakLive).toBe(2);
    expect(fixture.bitmaps).toHaveLength(20);
    expect(fixture.bitmaps.every(bitmap => bitmap.closes === 1)).toBe(true);
    expect(fixture.live.size).toBe(0);
    expect(fixture.fetch).toHaveBeenCalledTimes(20);
  });
});
