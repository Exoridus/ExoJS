import { Color, Signal } from '@codexo/exojs';
import { type Rectangle } from '@codexo/exojs/math';
import {
  Container,
  Graphics,
  type Mesh,
  RenderingContext,
  RenderTexture,
  ScaleModes,
  Sprite,
  Texture,
  TextureFormat,
  WrapModes,
} from '@codexo/exojs/rendering';

import { LocalLayerCapture } from '../../examples/guides/render-targets/local-layer-capture';
import { createWebGl2Harness } from '../perf/rendering/harness';

const resources: Array<{ destroy(): void }> = [];

const own = <T extends { destroy(): void }>(resource: T): T => {
  resources.push(resource);

  return resource;
};

const createOwner = () => {
  const harness = own(createWebGl2Harness({ width: 192, height: 96 }));
  const context = own(new RenderingContext(harness.backend));
  const onBackendLost = own(new Signal());
  const onBackendRestored = own(new Signal());
  const owner = { rendering: context, onBackendLost, onBackendRestored };

  return { harness, context, owner };
};

const createSource = (): Container => {
  const source = own(new Container());
  const shapes = new Graphics();

  shapes.fillColor = new Color(0x347b9a, 0.63);
  shapes.drawRectangle(-17, 9, 130, 40);
  source.addChild(shapes);

  return source;
};

const options = () => ({
  bounds: { x: -17, y: 9, width: 130, height: 40 },
  tileWidth: 64,
  maxTextureBytes: 64 * 1024,
  sourceOwnership: 'borrowed' as const,
});

const tiles = (capture: LocalLayerCapture): Sprite[] => capture.node.children.map(child => child as Sprite);
const targets = (capture: LocalLayerCapture): RenderTexture[] => tiles(capture).map(sprite => sprite.texture as RenderTexture);

afterEach(() => {
  vi.restoreAllMocks();

  for (const resource of resources.splice(0).reverse()) {
    resource.destroy();
  }
});

describe('application-local capture recipe', () => {
  test('copies a local region into guttered horizontal tiles with exact color-byte accounting', () => {
    const { owner, context } = createOwner();
    const source = createSource();
    const settings = options();
    const capture = own(new LocalLayerCapture(owner, source, settings));

    settings.bounds.x = 900;
    settings.bounds.width = 1;
    expect(capture.tileCount).toBe(3);
    expect(capture.textureBytes).toBe(22848);
    expect(capture.ready).toBe(false);
    expect(capture.node.visible).toBe(false);
    expect(capture.node.parent).toBeNull();
    expect(capture.node.preserveDrawOrder).toBe(true);
    expect(tiles(capture).map(sprite => [sprite.x, sprite.y, sprite.width, sprite.height])).toEqual([
      [-17, 9, 64, 40],
      [47, 9, 64, 40],
      [111, 9, 2, 40],
    ]);
    expect(
      tiles(capture).map(sprite => {
        const frame = sprite.textureFrame;

        return [frame.x, frame.y, frame.width, frame.height];
      }),
    ).toEqual([
      [1, 1, 64, 40],
      [1, 1, 64, 40],
      [1, 1, 2, 40],
    ]);
    expect(targets(capture).map(target => [target.width, target.height, target.view.center.x, target.view.center.y])).toEqual([
      [66, 42, 15, 29],
      [66, 42, 79, 29],
      [4, 42, 112, 29],
    ]);

    for (const target of targets(capture)) {
      expect(target.format).toBe(TextureFormat.Rgba8Srgb);
      expect(target.scaleMode).toBe(ScaleModes.Linear);
      expect(target.wrapMode).toBe(WrapModes.ClampToEdge);
      expect(target.premultiplyAlpha).toBe(true);
      expect(target.generateMipMap).toBe(false);
      expect(target.flipY).toBe(true);
      expect(target.sampleCount).toBe(1);
      expect(target.depthTexture).toBeNull();
    }

    expect(capture.prepare(context)).toBe(true);
    expect(capture.ready).toBe(true);
    expect(capture.node.visible).toBe(true);
    expect(source.parent).toBeNull();
    expect(source.destroyed).toBe(false);
  });

  test('retains native paint order and the enclosing render target and view', () => {
    const { owner, context, harness } = createOwner();
    const source = createSource();
    const foreground = new Graphics();

    foreground.fillColor = new Color(0xe6a94b, 0.38);
    foreground.drawRectangle(-17, 9, 130, 40);
    foreground.zIndex = -1;
    source.addChild(foreground);
    const originalChildren = source.children;
    const originalTarget = harness.backend.renderTarget;
    const originalView = harness.backend.view;
    const capture = own(new LocalLayerCapture(owner, source, options()));
    const draw = vi.spyOn(harness.backend, 'draw');
    const clear = vi.spyOn(harness.backend, 'clear');

    expect(capture.prepare(context)).toBe(true);
    expect(draw.mock.calls.map(([node]) => node)).toEqual([
      foreground.getChildAt(0),
      (source.getChildAt(0) as Graphics).getChildAt(0),
      foreground.getChildAt(0),
      (source.getChildAt(0) as Graphics).getChildAt(0),
      foreground.getChildAt(0),
      (source.getChildAt(0) as Graphics).getChildAt(0),
    ]);
    expect(clear).toHaveBeenCalledTimes(3);
    expect(clear.mock.calls.every(([color]) => color?.equals(Color.transparentBlack))).toBe(true);
    expect(harness.backend.renderTarget).toBe(originalTarget);
    expect(harness.backend.view).toBe(originalView);
    expect(source.children).toBe(originalChildren);
    expect(source.getTransform().equals({ a: 1, b: 0, c: 0, d: 1, x: 0, y: 0 })).toBe(true);
  });

  test('moving the output reuses the image; source edits require explicit invalidation', () => {
    const { owner, context } = createOwner();
    const source = createSource();
    const capture = own(new LocalLayerCapture(owner, source, options()));
    const render = vi.spyOn(context, 'renderTo');

    capture.prepare(context);
    capture.node.setPosition(25.5, -3).setScale(1.25).setRotation(3);
    ((source.getChildAt(0) as Graphics).getChildAt(0) as Mesh).tint = Color.red;
    expect(capture.prepare(context)).toBe(true);
    expect(render).toHaveBeenCalledTimes(3);
    capture.invalidate();
    expect(capture.ready).toBe(false);
    expect(capture.node.visible).toBe(false);
    expect(capture.prepare(context)).toBe(true);
    expect(render).toHaveBeenCalledTimes(6);
    expect(capture.node.position.equals({ x: 25.5, y: -3 })).toBe(true);
  });

  test('a failed later tile hides partial output and the next prepare retries the whole region', () => {
    const { owner, context, harness } = createOwner();
    const source = createSource();
    const capture = own(new LocalLayerCapture(owner, source, options()));
    const originalTarget = harness.backend.renderTarget;
    const originalView = harness.backend.view;
    const draw = harness.backend.draw.bind(harness.backend);
    const failure = new Error('synthetic draw failure');
    let calls = 0;

    vi.spyOn(harness.backend, 'draw').mockImplementation(node => {
      if (++calls === 2) {
        throw failure;
      }

      return draw(node);
    });

    expect(() => capture.prepare(context)).toThrow(failure);
    expect(capture.node.visible).toBe(false);
    expect(capture.ready).toBe(false);
    expect(harness.backend.renderTarget).toBe(originalTarget);
    expect(harness.backend.view).toBe(originalView);
    expect(source.destroyed).toBe(false);
    expect(targets(capture).every(target => !target.destroyed)).toBe(true);
    expect(capture.prepare(context)).toBe(true);
    expect(calls).toBe(5);
  });

  test('invalidation during a capture is not cleared by that capture completing', () => {
    const { owner, context } = createOwner();
    const capture = own(new LocalLayerCapture(owner, createSource(), options()));
    const render = context.renderTo.bind(context);

    vi.spyOn(context, 'renderTo').mockImplementationOnce((node, settings) => {
      render(node, settings);
      capture.invalidate();
    });

    expect(capture.prepare(context)).toBe(false);
    expect(capture.ready).toBe(false);
    expect(capture.node.visible).toBe(false);
    expect(capture.prepare(context)).toBe(true);
  });

  test('recursive prepare rejects while leaving the outer capture retryable', () => {
    const { owner, context } = createOwner();
    const capture = own(new LocalLayerCapture(owner, createSource(), options()));

    vi.spyOn(context, 'renderTo').mockImplementationOnce(() => {
      capture.prepare(context);
    });

    expect(() => capture.prepare(context)).toThrow(/recursive|reentrant/i);
    expect(capture.ready).toBe(false);
    expect(capture.prepare(context)).toBe(true);
  });

  test('rejects another context even on a clean capture and when it uses the same backend', () => {
    const { owner, context, harness } = createOwner();
    const source = createSource();
    const capture = own(new LocalLayerCapture(owner, source, options()));
    const secondContext = own(new RenderingContext(harness.backend));

    expect(() => capture.prepare(secondContext)).toThrow(/context/i);
    expect(capture.prepare(context)).toBe(true);
    owner.rendering = secondContext;
    expect(() => capture.prepare(secondContext)).toThrow(/context/i);
    owner.rendering = context;
    expect(capture.prepare(context)).toBe(true);
  });

  test('a failed first capture does not bind the resource to that context', () => {
    const { owner, context, harness } = createOwner();
    const capture = own(new LocalLayerCapture(owner, createSource(), options()));
    const alternate = own(new RenderingContext(harness.backend));
    const failure = new Error('first capture failed');

    vi.spyOn(context, 'renderTo').mockImplementationOnce(() => {
      throw failure;
    });

    expect(() => capture.prepare(context)).toThrow(failure);
    owner.rendering = alternate;
    expect(capture.prepare(alternate)).toBe(true);
    owner.rendering = context;
    expect(() => capture.prepare(context)).toThrow(/context/i);
  });

  test('suspends through loss before the first draw and recaptures after every restoration', () => {
    const { owner, context } = createOwner();
    const capture = own(new LocalLayerCapture(owner, createSource(), options()));
    const render = vi.spyOn(context, 'renderTo');

    owner.onBackendLost.dispatch();
    expect(capture.prepare(context)).toBe(false);
    expect(render).not.toHaveBeenCalled();
    owner.onBackendRestored.dispatch();
    expect(render).not.toHaveBeenCalled();
    expect(capture.prepare(context)).toBe(true);
    expect(render).toHaveBeenCalledTimes(3);
    owner.onBackendLost.dispatch();
    expect(capture.ready).toBe(false);
    expect(capture.prepare(context)).toBe(false);
    owner.onBackendRestored.dispatch();
    expect(capture.prepare(context)).toBe(true);
    expect(render).toHaveBeenCalledTimes(6);
  });

  test('restoration during prepare cannot publish a partially refreshed image', () => {
    const { owner, context } = createOwner();
    const capture = own(new LocalLayerCapture(owner, createSource(), options()));
    const render = context.renderTo.bind(context);

    vi.spyOn(context, 'renderTo').mockImplementationOnce((node, settings) => {
      render(node, settings);
      owner.onBackendLost.dispatch();
      owner.onBackendRestored.dispatch();
    });

    expect(capture.prepare(context)).toBe(false);
    expect(capture.node.visible).toBe(false);
    expect(capture.prepare(context)).toBe(true);
  });
});

describe('local capture admission', () => {
  test.each([
    ['zero width', { bounds: { x: 0, y: 0, width: 0, height: 40 } }],
    ['fractional origin', { bounds: { x: 0.5, y: 0, width: 130, height: 40 } }],
    ['nonfinite origin', { bounds: { x: Number.NaN, y: 0, width: 130, height: 40 } }],
    ['fractional tile width', { tileWidth: 1.5 }],
    ['zero tile width', { tileWidth: 0 }],
    ['negative budget', { maxTextureBytes: -1 }],
    ['insufficient budget including gutters', { maxTextureBytes: 22847 }],
    ['too many strips', { tileWidth: 1, bounds: { x: 0, y: 0, width: 257, height: 1 } }],
    ['unsafe byte arithmetic', { bounds: { x: 0, y: 0, width: Number.MAX_SAFE_INTEGER, height: Number.MAX_SAFE_INTEGER } }],
  ] as const)('rejects %s while leaving an offered owned source with its caller', (_name, patch) => {
    const { owner } = createOwner();
    const source = createSource();
    const children = source.children;

    expect(() => new LocalLayerCapture(owner, source, { ...options(), ...patch, sourceOwnership: 'owned' })).toThrow(
      /capture|budget|bounds|tile/i,
    );
    expect(source.destroyed).toBe(false);
    expect(source.children).toBe(children);
    expect(source.parent).toBeNull();
  });

  test('accepts the exact generated-color budget', () => {
    const { owner } = createOwner();
    const capture = own(new LocalLayerCapture(owner, createSource(), { ...options(), maxTextureBytes: 22848 }));

    expect(capture.textureBytes).toBe(22848);
  });

  test.each(['parented', 'translated', 'rotated', 'scaled', 'destroyed'] as const)(
    'requires a detached identity live source: %s',
    state => {
      const { owner } = createOwner();
      const source = createSource();

      if (state === 'parented') {
        own(new Container()).addChild(source);
      } else if (state === 'translated') {
        source.x = 1;
      } else if (state === 'rotated') {
        source.rotation = 10;
      } else if (state === 'scaled') {
        source.scale.x = 2;
      } else {
        source.destroy();
      }

      expect(() => new LocalLayerCapture(owner, source, options())).toThrow(/source|local|identity/i);
    },
  );

  test('rechecks source root state before refreshing without repairing or reparenting it', () => {
    const { owner, context } = createOwner();
    const source = createSource();
    const capture = own(new LocalLayerCapture(owner, source, options()));

    capture.prepare(context);
    source.x = 7;
    capture.invalidate();
    expect(() => capture.prepare(context)).toThrow(/source|local|identity/i);
    expect(source.x).toBe(7);
    source.x = 0;
    expect(capture.prepare(context)).toBe(true);
    source.destroy();
    expect(() => capture.prepare(context)).toThrow(/source|destroyed/i);
    expect(capture.ready).toBe(false);
    expect(capture.node.visible).toBe(false);
  });

  test('rejects device extents before any render submission and retries when a suitable owner becomes available', () => {
    const { owner, context, harness } = createOwner();
    const capture = own(new LocalLayerCapture(owner, createSource(), options()));
    const render = vi.spyOn(context, 'renderTo');
    const extent = vi.spyOn(harness.backend, 'maxTextureSize', 'get').mockReturnValue(65);

    expect(() => capture.prepare(context)).toThrow(/texture|extent|device/i);
    expect(render).not.toHaveBeenCalled();
    extent.mockRestore();
    expect(capture.prepare(context)).toBe(true);
  });
});

describe('local capture ownership', () => {
  test.each(['borrowed', 'owned'] as const)('retains a %s source until explicit capture destruction', sourceOwnership => {
    const { owner, context, harness } = createOwner();
    const source = createSource();
    const capture = own(new LocalLayerCapture(owner, source, { ...options(), sourceOwnership }));
    const textures = targets(capture);
    const destroyTargets = textures.map(texture => vi.spyOn(texture, 'destroy'));
    const destroySource = vi.spyOn(source, 'destroy');
    const flush = harness.backend.flush.bind(harness.backend);

    capture.prepare(context);
    expect(source.destroyed).toBe(false);
    const finalFlush = vi.spyOn(harness.backend, 'flush').mockImplementation(() => {
      expect(source.destroyed).toBe(false);

      return flush();
    });

    capture.destroy();
    expect(finalFlush).toHaveBeenCalled();
    expect(capture.node.destroyed).toBe(true);
    expect(textures.every(texture => texture.destroyed)).toBe(true);
    expect(source.destroyed).toBe(sourceOwnership === 'owned');
    expect(destroySource).toHaveBeenCalledTimes(sourceOwnership === 'owned' ? 1 : 0);
    capture.destroy();
    capture.invalidate();
    expect(capture.prepare(context)).toBe(false);

    for (const destroy of destroyTargets) {
      expect(destroy).toHaveBeenCalledTimes(1);
    }

    finalFlush.mockRestore();
  });

  test('an owned source still borrows the external textures its sprites sample', () => {
    const { owner, context } = createOwner();
    const source = own(new Container());
    const texture = own(Texture.fromColor(Color.red, 16));

    source.addChild(new Sprite(texture));
    const capture = own(new LocalLayerCapture(owner, source, { ...options(), sourceOwnership: 'owned' }));

    capture.prepare(context);
    capture.destroy();
    expect(source.destroyed).toBe(true);
    expect(texture.destroyed).toBe(false);
  });

  test('releases generated sprites moved elsewhere and unregisters restoration listeners', () => {
    const { owner, context } = createOwner();
    const capture = own(new LocalLayerCapture(owner, createSource(), options()));
    const sprites = tiles(capture);
    const other = own(new Container());
    const render = vi.spyOn(context, 'renderTo');

    capture.prepare(context);
    other.addChild(sprites[0]!);
    capture.destroy();
    expect(sprites.every(sprite => sprite.destroyed)).toBe(true);
    expect(other.children).toHaveLength(0);
    expect(owner.onBackendLost.count).toBe(0);
    expect(owner.onBackendRestored.count).toBe(0);
    owner.onBackendRestored.dispatch();
    expect(capture.prepare(context)).toBe(false);
    expect(render).toHaveBeenCalledTimes(3);
  });

  test('destroy during renderTo defers resource teardown until the native child pass returns', () => {
    const { owner, context } = createOwner();
    const source = createSource();
    const capture = own(new LocalLayerCapture(owner, source, { ...options(), sourceOwnership: 'owned' }));
    const textures = targets(capture);
    const render = context.renderTo.bind(context);

    vi.spyOn(context, 'renderTo').mockImplementationOnce((node, settings) => {
      capture.destroy();
      expect(source.destroyed).toBe(false);
      expect(textures.every(texture => !texture.destroyed)).toBe(true);
      render(node, settings);
    });

    expect(capture.prepare(context)).toBe(false);
    expect(source.destroyed).toBe(true);
    expect(textures.every(texture => texture.destroyed)).toBe(true);
    expect(owner.onBackendRestored.count).toBe(0);
  });

  test('a throwing texture disposal still releases the remaining textures, owned source and subscriptions', () => {
    const { owner, context } = createOwner();
    const source = createSource();
    const capture = own(new LocalLayerCapture(owner, source, { ...options(), sourceOwnership: 'owned' }));
    const textures = targets(capture);
    const failure = new Error('synthetic texture cleanup failure');
    const release = textures[0]!.destroy.bind(textures[0]);

    capture.prepare(context);
    vi.spyOn(textures[0]!, 'destroy').mockImplementationOnce(() => {
      release();
      capture.destroy();

      throw failure;
    });

    expect(() => capture.destroy()).toThrow(failure);
    expect(source.destroyed).toBe(true);
    expect(textures.every(texture => texture.destroyed)).toBe(true);
    expect(owner.onBackendLost.count).toBe(0);
    expect(owner.onBackendRestored.count).toBe(0);
    expect(() => capture.destroy()).not.toThrow();
  });

  test('deferred cleanup keeps both a draw failure and a disposal failure observable', () => {
    const { owner, context } = createOwner();
    const source = createSource();
    const capture = own(new LocalLayerCapture(owner, source, { ...options(), sourceOwnership: 'owned' }));
    const textures = targets(capture);
    const drawFailure = new Error('draw failed while cancelling');
    const cleanupFailure = new Error('texture cleanup failed');
    const release = textures[0]!.destroy.bind(textures[0]);

    vi.spyOn(context, 'renderTo').mockImplementationOnce(() => {
      capture.destroy();

      throw drawFailure;
    });
    vi.spyOn(textures[0]!, 'destroy').mockImplementationOnce(() => {
      release();

      throw cleanupFailure;
    });

    let caught: unknown;

    try {
      capture.prepare(context);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(AggregateError);
    expect((caught as AggregateError).errors).toEqual([drawFailure, cleanupFailure]);
    expect((caught as AggregateError).cause).toBe(drawFailure);
    expect(source.destroyed).toBe(true);
    expect(textures.every(texture => texture.destroyed)).toBe(true);
    expect(owner.onBackendLost.count).toBe(0);
    expect(owner.onBackendRestored.count).toBe(0);
    expect(capture.prepare(context)).toBe(false);
  });

  test('failed recovery subscription setup rolls back resources without claiming the source', () => {
    const { owner } = createOwner();
    const source = createSource();
    const destroyTarget = vi.spyOn(RenderTexture.prototype, 'destroy');
    const add = owner.onBackendRestored.add.bind(owner.onBackendRestored);
    const failure = new Error('recovery subscription registration failed');

    vi.spyOn(owner.onBackendRestored, 'add').mockImplementation(handler => {
      add(handler);

      throw failure;
    });

    expect(() => new LocalLayerCapture(owner, source, { ...options(), sourceOwnership: 'owned' })).toThrow(failure);
    expect(destroyTarget).toHaveBeenCalledTimes(3);
    expect(source.destroyed).toBe(false);
    expect(owner.onBackendLost.count).toBe(0);
    expect(owner.onBackendRestored.count).toBe(0);
  });

  test('constructor rollback releases completed targets and leaves an offered owned source untouched', () => {
    const { owner } = createOwner();
    const source = createSource();
    const setFrame = Sprite.prototype.setTextureFrame;
    const candidates: RenderTexture[] = [];
    const failure = new Error('synthetic sprite setup failure');

    vi.spyOn(Sprite.prototype, 'setTextureFrame').mockImplementation(function (
      this: Sprite,
      frame: Rectangle,
      resetSize?: boolean,
    ): Sprite {
      if (frame.x !== 1 || frame.y !== 1) {
        return setFrame.call(this, frame, resetSize);
      }

      candidates.push(this.texture as RenderTexture);

      if (candidates.length === 2) {
        throw failure;
      }

      return setFrame.call(this, frame, resetSize);
    });

    expect(() => new LocalLayerCapture(owner, source, { ...options(), sourceOwnership: 'owned' })).toThrow(failure);
    expect(candidates).toHaveLength(2);
    expect(candidates.every(target => target.destroyed)).toBe(true);
    expect(source.destroyed).toBe(false);
    expect(source.parent).toBeNull();
    expect(owner.onBackendLost.count).toBe(0);
    expect(owner.onBackendRestored.count).toBe(0);
  });
});
