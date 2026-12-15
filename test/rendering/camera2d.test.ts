import { Time } from '#core/units';
import { Rectangle } from '#math/Rectangle';
import { CameraController } from '#rendering/camera/CameraController';
import { CameraRig } from '#rendering/camera/CameraRig';
import { Camera2D } from '#rendering/Camera2D';
import { Container } from '#rendering/Container';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { View } from '#rendering/View';

describe('Camera2D and independent presentations', () => {
  test('two views share authoritative pose and projection but own their viewport', () => {
    const camera = new Camera2D({ center: { x: 100, y: 50 }, size: { width: 200, height: 100 } });
    const left = new View({ camera, viewport: [0, 0, 0.5, 1] });
    const right = new View({ camera, viewport: [0.5, 0, 0.5, 1] });
    const rightRevision = right.updateId;

    expect(left.center).toBe(camera.center);
    expect(left.size).toBe(camera.size);
    expect(left.getTransform()).toBe(right.getTransform());
    left.center.x = 120;
    expect(camera.center.x).toBe(120);
    expect(right.updateId).toBeGreaterThan(rightRevision);
    expect(left.worldToScreen(120, 50, 800, 600)).toEqual({ x: 200, y: 300 });
    expect(right.worldToScreen(120, 50, 800, 600)).toEqual({ x: 600, y: 300 });
    const cameraRevision = camera.updateId;
    left.viewport.x = 0.125;
    expect(camera.updateId).toBe(cameraRevision);
    expect(right.viewport.x).toBe(0.5);
    left.destroy();
    right.destroy();
    expect(camera.destroyed).toBe(false);
    camera.destroy();
  });

  test('projection matches an independent rotated camera basis and inverse', () => {
    const camera = new Camera2D({ center: { x: 80, y: -30 }, size: { width: 160, height: 90 }, rotation: 37, zoom: 2 });
    const angle = (37 * Math.PI) / 180;
    const point = { x: 97, y: -42 };
    const dx = point.x - 80;
    const dy = point.y + 30;
    const expected = { x: (Math.cos(angle) * dx + Math.sin(angle) * dy) / 40, y: (Math.sin(angle) * dx - Math.cos(angle) * dy) / 22.5 };
    const out = { x: 0, y: 0 };

    expect(camera.project(point.x, point.y, out)).toBe(out);
    expect(out.x).toBeCloseTo(expected.x, 12);
    expect(out.y).toBeCloseTo(expected.y, 12);
    camera.unproject(out.x, out.y, out);
    expect(out.x).toBeCloseTo(point.x, 12);
    expect(out.y).toBeCloseTo(point.y, 12);
    camera.destroy();
  });

  test.each([0, 37, 90, 137])('bounds contain every unshaken camera corner at %i degrees', rotation => {
    const camera = new Camera2D({ size: { width: 200, height: 100 }, rotation, zoom: 1.5 });
    const bounds = new Rectangle(-50, -60, 400, 300);
    camera.setBounds(bounds);
    const radians = (rotation * Math.PI) / 180;
    const cos = Math.cos(radians);
    const sin = Math.sin(radians);

    for (const center of [-1000, 1000]) {
      camera.setCenter(center, center).update(0);

      for (const signX of [-1, 1]) {
        for (const signY of [-1, 1]) {
          const x = camera.center.x + cos * signX * (200 / 3) - sin * signY * (100 / 3);
          const y = camera.center.y + sin * signX * (200 / 3) + cos * signY * (100 / 3);
          expect(x).toBeGreaterThanOrEqual(bounds.left - 1e-10);
          expect(x).toBeLessThanOrEqual(bounds.right + 1e-10);
          expect(y).toBeGreaterThanOrEqual(bounds.top - 1e-10);
          expect(y).toBeLessThanOrEqual(bounds.bottom + 1e-10);
        }
      }
    }

    camera.destroy();
    bounds.destroy();
  });

  test('view-created cameras are owned while injected resources are borrowed', () => {
    const root = new Container();
    const target = new RenderTexture(64, 32);
    const view = new View({ root, target });
    const camera = view.camera;

    expect(view.center.x).toBe(32);
    expect(view.center.y).toBe(16);
    expect(view.width).toBe(64);
    view.destroy();
    view.destroy();
    expect(camera.destroyed).toBe(true);
    expect(root.destroyed).toBe(false);
    expect(target.destroyed).toBe(false);
    root.destroy();
    target.destroy();
  });

  test('rejects conflicting camera initialization and destroyed camera injection', () => {
    const camera = new Camera2D();
    expect(() => new View({ camera: {} as Camera2D })).toThrow(/Camera2D instance/);
    expect(() => new View({ camera: null as unknown as Camera2D })).toThrow(/Camera2D instance/);
    expect(() => new View({ camera, zoom: 2 })).toThrow(/camera/i);
    camera.destroy();
    expect(() => new View({ camera })).toThrow(/destroyed/i);
  });

  test('camera destruction notifies every listener and releases projection resources before reporting failures', () => {
    const camera = new Camera2D({ size: { width: 100, height: 100 } });
    const centerDisposed = vi.spyOn(camera.center, 'destroy');
    const projectionDisposed = vi.spyOn(camera.getTransform(), 'destroy');
    const first = new Error('first destruction listener');
    const second = new Error('second destruction listener');
    const finalListener = vi.fn();
    camera._watchCamera(() => {
      throw first;
    });
    camera._watchCamera(() => {
      throw second;
    });
    camera._watchCamera(finalListener);

    let failure: unknown;

    try {
      camera.destroy();
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors).toEqual([first, second]);
    expect(finalListener).toHaveBeenCalledOnce();
    expect(centerDisposed).toHaveBeenCalledOnce();
    expect(projectionDisposed).toHaveBeenCalledOnce();
    expect(camera.destroyed).toBe(true);
    expect(() => camera.destroy()).not.toThrow();
    expect(finalListener).toHaveBeenCalledOnce();
  });

  test('a throwing view destruction listener cannot strand a borrowed camera claim or presentation resources', () => {
    const camera = new Camera2D({ size: { width: 100, height: 100 } });
    const root = new Container();
    const target = new RenderTexture(64, 64);
    const view = new View({ camera, root, target });
    const viewportDisposed = vi.spyOn(view.viewport, 'destroy');
    const failure = new Error('controller cleanup failed');
    const finalListener = vi.fn();
    view._claimCamera(() => {
      throw failure;
    });
    view._watchCamera(finalListener);

    expect(() => view.destroy()).toThrow(failure);
    expect(view.root).toBeNull();
    expect(view.target).toBeNull();
    expect(view.clear).toBeNull();
    expect(viewportDisposed).toHaveBeenCalledOnce();
    expect(finalListener).toHaveBeenCalledOnce();
    expect(camera.destroyed).toBe(false);
    expect(root.destroyed).toBe(false);
    expect(target.destroyed).toBe(false);

    const next = new CameraController(camera);
    next.setRig(new CameraRig({ state: { x: 50 } }));
    expect(camera.center.x).toBe(50);
    next.destroy();
    expect(() => view.destroy()).not.toThrow();
    expect(() => camera.destroy()).not.toThrow();
    expect(finalListener).toHaveBeenCalledOnce();
    root.destroy();
    target.destroy();
  });

  test('view-owned cameras are still destroyed after a presentation listener fails', () => {
    const view = new View({ size: { width: 100, height: 100 } });
    const failure = new Error('view cleanup failed');
    view._watchCamera(() => {
      throw failure;
    });

    expect(() => view.destroy()).toThrow(failure);
    expect(view.destroyed).toBe(true);
    expect(view.camera.destroyed).toBe(true);
    expect(() => view.destroy()).not.toThrow();
  });

  test('input mapping selects one viewport at shared edges and uses content UVs independently of output size', () => {
    const camera = new Camera2D({ center: { x: 70, y: 30 }, size: { width: 80, height: 40 } });
    const left = new View({ camera, viewport: [0, 0, 0.5, 1] });
    const right = new View({ camera, viewport: [0.5, 0, 0.5, 1] });
    expect(left.containsScreenPoint(400, 200, 800, 400)).toBe(false);
    expect(right.containsScreenPoint(400, 200, 800, 400)).toBe(true);
    expect(right.containsScreenPoint(800, 200, 800, 400)).toBe(false);
    expect(right.containsScreenPoint(600, 400, 800, 400)).toBe(false);
    expect(right.screenToWorld(600, 200, 800, 400)).toEqual({ x: 70, y: 30 });
    const point = { x: 0, y: 0 };
    expect(right.uvToWorld(0, 0, point)).toBe(point);
    expect(point.x).toBeCloseTo(30, 12);
    expect(point.y).toBeCloseTo(10, 12);
    right.uvToWorld(1, 1, point);
    expect(point.x).toBeCloseTo(110, 12);
    expect(point.y).toBeCloseTo(50, 12);
    camera.setRotation(90);
    const corner = right.screenToWorld(400, 0, 800, 400);
    right.uvToWorld(0, 0, point);
    expect(corner.x).toBeCloseTo(90, 12);
    expect(corner.y).toBeCloseTo(-10, 12);
    expect(point.x).toBeCloseTo(corner.x, 12);
    expect(point.y).toBeCloseTo(corner.y, 12);
    left.destroy();
    right.destroy();
    camera.destroy();
  });

  test('CameraController accepts a camera and enforces ownership across its views', () => {
    const camera = new Camera2D({ size: { width: 200, height: 100 } });
    const view = new View({ camera });
    const controller = new CameraController(camera);
    controller.setRig(new CameraRig({ state: { x: 40, y: 60, zoom: 2 } }));
    expect(view.center.x).toBe(40);
    expect(view.zoomLevel).toBe(2);
    const competitor = new CameraController(view);
    expect(() => competitor.update(Time.seconds(0))).toThrow(/active CameraController/);
    competitor.destroy();
    controller.destroy();
    view.destroy();
    camera.destroy();
  });

  test('destroying a presentation releases its controller without destroying a borrowed camera', () => {
    const camera = new Camera2D({ size: { width: 100, height: 100 } });
    const view = new View({ camera });
    const controller = new CameraController(view);
    controller.setRig(new CameraRig({ state: { x: 30 } }));
    view.destroy();
    expect(camera.destroyed).toBe(false);
    const next = new CameraController(camera);
    next.setRig(new CameraRig({ state: { x: 50 } }));
    expect(camera.center.x).toBe(50);
    next.destroy();
    camera.destroy();
  });
});
