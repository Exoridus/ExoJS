import { Drawable } from '#rendering/Drawable';
import type { RenderBackend } from '#rendering/RenderBackend';
import { RenderBackendType } from '#rendering/RenderBackendType';
import type { Renderer } from '#rendering/Renderer';
import { RendererRegistry } from '#rendering/RendererRegistry';
import { createRenderStats, resetRenderStats } from '#rendering/RenderStats';
import { RenderTarget } from '#rendering/RenderTarget';
import { RenderTexture } from '#rendering/texture/RenderTexture';

import { createRenderBackendDouble } from '../support/render-backend-double';

class BaseDrawable extends Drawable {
  public override render(_backend: RenderBackend): this {
    return this;
  }
}

class DerivedDrawable extends BaseDrawable {}

const createRuntime = (): RenderBackend => {
  const renderTarget = new RenderTarget(100, 100, true);
  const stats = createRenderStats();
  const runtime: RenderBackend = {
    ...createRenderBackendDouble({ renderTarget, stats }),
    stats,
    renderTarget,
    get view() {
      return renderTarget.view;
    },
    async initialize() {
      return this;
    },
    clear() {
      return this;
    },
    resize(width: number, height: number) {
      renderTarget.resize(width, height);

      return this;
    },
    setView(view) {
      renderTarget.setView(view);

      return this;
    },
    setRenderTarget() {
      return this;
    },
    pushScissorRect() {
      return this;
    },
    popScissorRect() {
      return this;
    },
    composeWithAlphaMask() {
      return this;
    },
    acquireRenderTexture(width: number, height: number) {
      return new RenderTexture(width, height);
    },
    releaseRenderTexture(texture: RenderTexture) {
      texture.destroy();

      return this;
    },
    draw() {
      return this;
    },
    drawInstanced() {
      return this;
    },
    resetStats() {
      resetRenderStats(stats);

      return this;
    },
    execute() {
      return this;
    },
    flush() {
      return this;
    },
    destroy() {
      renderTarget.destroy();
    },
  };

  return runtime;
};

const createRenderer = (): Renderer<RenderBackend, BaseDrawable> => ({
  backendType: RenderBackendType.WebGl2,
  connect: vi.fn(),
  disconnect: vi.fn(),
  render: vi.fn(),
  flush: vi.fn(),
});

describe('Renderer', () => {
  it('declares destroy as an optional lifecycle hook', () => {
    expectTypeOf<Renderer['destroy']>().toEqualTypeOf<(() => void) | undefined>();
  });
});

describe('RendererRegistry', () => {
  test('rejects duplicate renderer registration for the same drawable type', () => {
    const registry = new RendererRegistry<RenderBackend>();

    registry.registerRenderer(BaseDrawable, createRenderer());

    expect(() => {
      registry.registerRenderer(BaseDrawable, createRenderer());
    }).toThrow('A renderer is already registered for BaseDrawable.');
  });

  test('throws a clear error when no renderer is registered', () => {
    const registry = new RendererRegistry<RenderBackend>();

    registry.connect(createRuntime());

    expect(() => {
      registry.resolve(new BaseDrawable());
    }).toThrow(
      'No renderer registered for BaseDrawable. Give the class a static rendererBinding, or register a renderer for it through an extension in ApplicationOptions.extensions.',
    );
  });

  test('resolves the nearest registered prototype renderer', () => {
    const registry = new RendererRegistry<RenderBackend>();
    const renderer = createRenderer();

    registry.registerRenderer(BaseDrawable, renderer);

    expect(registry.resolve(new DerivedDrawable())).toBe(renderer);
  });

  describe('static rendererBinding', () => {
    const createSelfRendering = () => {
      const renderer = createRenderer();
      const create = vi.fn(() => renderer);

      class SelfRendering extends BaseDrawable {
        public static override readonly rendererBinding = { targets: [SelfRendering], create };
      }

      class SelfRenderingChild extends SelfRendering {}

      return { SelfRendering, SelfRenderingChild, renderer, create };
    };

    test('creates, binds and connects the default renderer once, on the first resolve', () => {
      const { SelfRendering, renderer, create } = createSelfRendering();
      const registry = new RendererRegistry<RenderBackend>();
      const runtime = createRuntime();

      registry.connect(runtime);

      expect(create).not.toHaveBeenCalled();
      expect(registry.resolve(new SelfRendering())).toBe(renderer);
      expect(registry.resolve(new SelfRendering())).toBe(renderer);
      expect(create).toHaveBeenCalledTimes(1);
      expect(create).toHaveBeenCalledWith(runtime);
      expect(renderer.connect).toHaveBeenCalledTimes(1);
      expect([...registry.renderers()]).toContain(renderer);
    });

    test('serves subclasses without a binding of their own from the base binding', () => {
      const { SelfRendering, SelfRenderingChild, renderer, create } = createSelfRendering();
      const registry = new RendererRegistry<RenderBackend>();

      registry.connect(createRuntime());

      expect(registry.resolve(new SelfRenderingChild())).toBe(renderer);
      expect(registry.resolve(new SelfRendering())).toBe(renderer);
      expect(create).toHaveBeenCalledTimes(1);
    });

    test('an explicit registration made before first use wins over the default', () => {
      const { SelfRendering, create } = createSelfRendering();
      const registry = new RendererRegistry<RenderBackend>();
      const explicit = createRenderer();

      registry.registerRenderer(SelfRendering, explicit);
      registry.connect(createRuntime());

      expect(registry.resolve(new SelfRendering())).toBe(explicit);
      expect(create).not.toHaveBeenCalled();
    });

    test('a more specific explicit registration answers before a base default', () => {
      const { SelfRenderingChild, create } = createSelfRendering();
      const registry = new RendererRegistry<RenderBackend>();
      const explicit = createRenderer();

      registry.registerRenderer(SelfRenderingChild, explicit);
      registry.connect(createRuntime());

      expect(registry.resolve(new SelfRenderingChild())).toBe(explicit);
      expect(create).not.toHaveBeenCalled();
    });

    test('creates nothing while disconnected', () => {
      const { SelfRendering, create } = createSelfRendering();
      const registry = new RendererRegistry<RenderBackend>();

      expect(() => registry.resolve(new SelfRendering())).toThrow(
        'No renderer is available for SelfRendering while the registry is not connected',
      );
      expect(create).not.toHaveBeenCalled();
    });

    test('keeps one renderer per registry, so applications never share it', () => {
      const { SelfRendering, create } = createSelfRendering();
      const first = new RendererRegistry<RenderBackend>();
      const second = new RendererRegistry<RenderBackend>();

      first.connect(createRuntime());
      second.connect(createRuntime());
      first.resolve(new SelfRendering());
      second.resolve(new SelfRendering());

      expect(create).toHaveBeenCalledTimes(2);
    });

    test('reconnects the created renderer after a disconnect and destroys it with the registry', () => {
      const { SelfRendering, renderer } = createSelfRendering();
      const destroy = vi.fn();
      const registry = new RendererRegistry<RenderBackend>();
      const runtime = createRuntime();

      Object.assign(renderer, { destroy });
      registry.connect(runtime);
      registry.resolve(new SelfRendering());
      registry.disconnect();
      registry.connect(runtime);

      expect(renderer.disconnect).toHaveBeenCalledTimes(1);
      expect(renderer.connect).toHaveBeenCalledTimes(2);

      registry.destroy();

      expect(destroy).toHaveBeenCalledTimes(1);
    });

    test('skips the binding when the backend is unsupported', () => {
      const registry = new RendererRegistry<RenderBackend>();

      class Unsupported extends BaseDrawable {
        public static override readonly rendererBinding = { targets: [Unsupported], create: () => undefined };
      }

      registry.connect(createRuntime());

      expect(() => registry.resolve(new Unsupported())).toThrow('No renderer registered for Unsupported.');
    });
  });

  test('connects newly registered renderers immediately when already connected', () => {
    const registry = new RendererRegistry<RenderBackend>();
    const runtime = createRuntime();
    const renderer = createRenderer();

    registry.connect(runtime);
    registry.registerRenderer(BaseDrawable, renderer);

    expect(renderer.connect).toHaveBeenCalledWith(runtime);
  });
});
