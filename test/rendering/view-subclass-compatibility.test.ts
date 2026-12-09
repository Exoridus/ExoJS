import { Camera2D } from '#rendering/Camera2D';
import { View } from '#rendering/View';

class ObservedView extends View {
  public transformCalls = 0;
  public boundsCalls = 0;

  protected override updateTransform(): this {
    this.transformCalls++;

    return super.updateTransform();
  }

  protected override updateBounds(): this {
    this.boundsCalls++;

    return super.updateBounds();
  }
}

describe('legacy View protected projection hooks', () => {
  test('ordinary owned and borrowed views keep the direct Camera2D implementation', () => {
    const ordinary = new View(20, 30, 200, 100);
    const borrowed = new View({ camera: ordinary.camera });

    expect(Object.getPrototypeOf(ordinary.camera)).toBe(Camera2D.prototype);
    expect(borrowed.camera).toBe(ordinary.camera);
    expect(borrowed.getTransform()).toBe(ordinary.getTransform());

    borrowed.destroy();
    ordinary.destroy();
  });

  test('dispatches lazily once per dirty channel and preserves authoritative projection state', () => {
    const view = new ObservedView(20, 30, 200, 100);

    expect(view.transformCalls).toBe(0);
    expect(view.boundsCalls).toBe(0);
    expect(view.getBounds()).toMatchObject({ x: -80, y: -20, width: 200, height: 100 });
    expect(view.transformCalls).toBe(1);
    expect(view.boundsCalls).toBe(1);
    expect(view.getTransform()).toBe(view.camera.getTransform());
    expect(view.getInverseTransform()).toBe(view.camera.getInverseTransform());
    expect(view.getBounds()).toBe(view.camera.getBounds());
    view.screenToWorld(50, 25);
    view.worldToScreen(0, 0, 640, 480);
    view.uvToWorld(0.5, 0.5);
    view.setViewport(0.5, 0, 0.5, 1);
    view.getBounds();
    expect(view.transformCalls).toBe(1);
    expect(view.boundsCalls).toBe(1);

    view.move(10, -5).rotate(90).setZoom(2);
    view.getBounds();
    expect(view.transformCalls).toBe(2);
    expect(view.boundsCalls).toBe(2);
    // At 90 degrees, the positive world-Y half-width maps to the clip right.
    const clip = view.camera.project(30, 75);

    expect(clip.x).toBeCloseTo(1, 12);
    expect(clip.y).toBeCloseTo(0, 12);
    view.destroy();
  });

  test('continues through multiple superclass hooks without recursion', () => {
    const order: string[] = [];

    class ParentView extends View {
      protected override updateTransform(): this {
        order.push('parent');

        return super.updateTransform();
      }
    }
    class ChildView extends ParentView {
      protected override updateTransform(): this {
        order.push('before');
        expect(super.updateTransform()).toBe(this);
        order.push('after');

        return this;
      }
    }

    const view = new ChildView(20, 30, 200, 100);

    expect(order).toEqual([]);
    expect(view.worldToScreen(20, 30)).toEqual({ x: 100, y: 50 });
    view.getInverseTransform();
    view.getBounds();
    expect(order).toEqual(['before', 'parent', 'after']);
    view.destroy();
  });

  test('discovers field hooks initialized after super and deeper subclass construction', () => {
    class FieldView extends View {
      public calls = 0;
      protected override updateTransform = (): this => {
        this.calls++;

        return super.updateTransform();
      };
    }
    class ChildFieldView extends FieldView {}

    const view = new ChildFieldView(12, 24, 80, 40);

    expect(view.calls).toBe(0);
    expect(view.worldToScreen(12, 24)).toEqual({ x: 40, y: 20 });
    expect(view.calls).toBe(1);
    view.move(4, 2);
    const world = view.screenToWorld(40, 20);

    expect(world.x).toBeCloseTo(16, 12);
    expect(world.y).toBeCloseTo(26, 12);
    expect(view.calls).toBe(2);
    view.destroy();
  });

  test('reentrant continuation reads share modified projection, inverse, conversions and bounds', () => {
    class ShiftedView extends ObservedView {
      protected override updateTransform(): this {
        super.updateTransform();
        const matrix = this.getTransform();

        matrix.x += 0.5;
        matrix.y -= 0.25;

        return this;
      }

      protected override updateBounds(): this {
        super.updateBounds();
        const bounds = this.getBounds();

        bounds.set(bounds.x - 3, bounds.y - 5, bounds.width + 6, bounds.height + 10);

        return this;
      }
    }

    const view = new ShiftedView(100, 50, 200, 100);

    // Independent scalar oracle: clip=(world-center)*(0.01,-0.02)+(0.5,-0.25).
    expect(view.worldToScreen(100, 50)).toEqual({ x: 150, y: 62.5 });
    expect(view.screenToWorld(100, 50)).toEqual({ x: 50, y: 37.5 });
    expect(view.uvToWorld(0.5, 0.5)).toEqual({ x: 50, y: 37.5 });
    const inverse = view.getInverseTransform();

    expect(inverse.a).toBeCloseTo(100, 12);
    expect(inverse.d).toBeCloseTo(-50, 12);
    expect(inverse.x).toBeCloseTo(50, 12);
    expect(inverse.y).toBeCloseTo(37.5, 12);
    expect(view.getBounds()).toMatchObject({ x: -53, y: -17.5, width: 206, height: 110 });
    view.setViewport(0.25, 0.5, 0.5, 0.5);
    expect(view.worldToScreen(100, 50, 800, 400)).toEqual({ x: 500, y: 325 });
    expect(view.screenToWorld(500, 325, 800, 400)).toEqual({ x: 100, y: 50 });
    expect(view.transformCalls).toBe(1);
    expect(view.boundsCalls).toBe(1);
    view.destroy();
  });

  test('retries the complete transform after a nested read partially changes its basis and throws', () => {
    const failure = new Error('projection hook failed');

    class FailingView extends ObservedView {
      protected override updateTransform(): this {
        super.updateTransform();
        this.getTransform().a *= 2;

        if (this.transformCalls === 1) {
          throw failure;
        }

        return this;
      }
    }

    const view = new FailingView(0, 0, 200, 100);

    expect(() => view.getTransform()).toThrow(failure);
    expect(view.getTransform().a).toBeCloseTo(0.02, 12);
    expect(view.getInverseTransform().a).toBeCloseTo(50, 12);
    expect(view.worldToScreen(50, 0)).toEqual({ x: 200, y: 50 });
    expect(view.transformCalls).toBe(2);
    view.destroy();
  });

  test('retries failed bounds after a nested getter has materialized its rectangle', () => {
    const failure = new Error('bounds hook failed');

    class FailingBoundsView extends ObservedView {
      protected override updateBounds(): this {
        super.updateBounds();
        const bounds = this.getBounds();

        if (this.boundsCalls === 1) {
          bounds.width = 1;

          throw failure;
        }

        bounds.width += 4;

        return this;
      }
    }

    const view = new FailingBoundsView(0, 0, 200, 100);

    expect(() => view.getBounds()).toThrow(failure);
    expect(view.getBounds()).toMatchObject({ x: -100, y: -50, width: 204, height: 100 });
    expect(view.boundsCalls).toBe(2);
    view.destroy();
  });

  test('rejects camera borrowing for every View subclass without claiming or destroying the camera', () => {
    class EmptyView extends View {}

    const camera = new Camera2D(0, 0, 200, 100);

    expect(() => new EmptyView({ camera })).toThrow(/View subclasses cannot borrow.*Camera2D subclass/);
    expect(() => new ObservedView({ camera })).toThrow(/View subclasses cannot borrow/);
    expect(camera.destroyed).toBe(false);
    const ordinary = new View({ camera });

    expect(ordinary.camera).toBe(camera);
    ordinary.destroy();
    camera.destroy();
  });

  test.each(['view', 'camera'] as const)('releases hook closures when %s teardown has a throwing listener', owner => {
    const view = new ObservedView(0, 0, 200, 100);
    const camera = view.camera;
    const failure = new Error('camera listener failed');
    const centerDisposed = vi.spyOn(camera.center, 'destroy');

    camera._watchCamera(() => {
      throw failure;
    });

    expect(() => (owner === 'view' ? view.destroy() : camera.destroy())).toThrow(failure);
    expect(camera.destroyed).toBe(true);
    expect(centerDisposed).toHaveBeenCalledOnce();
    expect(camera).toHaveProperty('_transformHook', null);
    expect(camera).toHaveProperty('_boundsHook', null);
    expect(() => view.destroy()).not.toThrow();
    expect(() => camera.destroy()).not.toThrow();
  });
});
