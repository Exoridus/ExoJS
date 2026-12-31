import type { MockInstance } from 'vitest';

import { getAudioContext } from '#audio/audioContext';
import { createSpatialSmoothingSettings } from '#audio/spatialSmoothing';
import { VirtualAudioListener } from '#audio/VirtualAudioListener';
import { Signal } from '#core/Signal';
import { Drawable } from '#rendering/Drawable';
import { RetainedContainer } from '#rendering/RetainedContainer';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const getCtx = (): AudioContext => getAudioContext();

const getListenerMock = (): {
  positionX: { setValueAtTime: MockInstance };
  positionY: { setValueAtTime: MockInstance };
  positionZ: { setValueAtTime: MockInstance };
  forwardX: { setValueAtTime: MockInstance };
  forwardY: { setValueAtTime: MockInstance };
  forwardZ: { setValueAtTime: MockInstance };
  upX: { setValueAtTime: MockInstance };
  upY: { setValueAtTime: MockInstance };
  upZ: { setValueAtTime: MockInstance };
  // NO context property - matches real WebAudio spec
} => (getCtx() as unknown as { listener: ReturnType<typeof getListenerMock> }).listener;

const makeSceneNodeStub = (x: number, y: number) => ({
  getWorldTransform: vi.fn().mockReturnValue({ x, y }),
});

const makeViewStub = (x: number, y: number) => ({
  center: { x, y },
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('AudioListener', () => {
  test('automatic velocity settles after detaching a target and follows manual movement', () => {
    const settings = createSpatialSmoothingSettings();

    settings.dopplerFactor = 1;

    const listener = new VirtualAudioListener(settings);
    const target = { x: 0, y: 0 };
    let now = 0;

    vi.spyOn(getCtx(), 'currentTime', 'get').mockImplementation(() => now);
    listener.target = target;
    listener._tick();
    target.x = 10;
    now = 1;
    listener._tick();

    expect(listener.velocity.x).toBe(10);

    listener.target = null;
    now = 2;
    listener._tick();

    expect(listener.velocity.x).toBe(0);

    listener.position.set(30, 5);
    now = 3;
    listener._tick();

    expect([listener.velocity.x, listener.velocity.y]).toEqual([20, 5]);

    listener.velocity = { x: 3, y: 4 };
    now = 4;
    listener._tick();
    expect([listener.velocity.x, listener.velocity.y]).toEqual([3, 4]);

    listener.destroy();
  });

  beforeEach(() => {
    // Reset mock call history on listener AudioParams
    const l = getListenerMock();
    (l.positionX.setValueAtTime as MockInstance).mockClear();
    (l.positionY.setValueAtTime as MockInstance).mockClear();
    (l.positionZ.setValueAtTime as MockInstance).mockClear();
    (l.forwardX.setValueAtTime as MockInstance).mockClear();
    (l.forwardY.setValueAtTime as MockInstance).mockClear();
    (l.forwardZ.setValueAtTime as MockInstance).mockClear();
    (l.upX.setValueAtTime as MockInstance).mockClear();
    (l.upY.setValueAtTime as MockInstance).mockClear();
    (l.upZ.setValueAtTime as MockInstance).mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // 1. Construction - listener exists, default position 0,0.
  test('constructs with default position (0, 0)', () => {
    const listener = new VirtualAudioListener();
    expect(listener.position.x).toBe(0);
    expect(listener.position.y).toBe(0);
    listener.destroy();
  });

  test('constructs with default velocity (0, 0)', () => {
    const listener = new VirtualAudioListener();
    expect(listener.velocity.x).toBe(0);
    expect(listener.velocity.y).toBe(0);
    listener.destroy();
  });

  test('target defaults to null', () => {
    const listener = new VirtualAudioListener();
    expect(listener.target).toBeNull();
    listener.destroy();
  });

  // 2. target = sceneNode: _tick() reads sceneNode.getWorldTransform (AU1:
  // the WORLD matrix, not the group-relative global one).
  test('_tick() reads position from SceneNode.getWorldTransform() when target is a SceneNode', () => {
    const listener = new VirtualAudioListener();
    const node = makeSceneNodeStub(100, 200);
    listener.target = node as unknown as Parameters<(typeof listener)['target'] extends infer T ? (t: T) => void : never>[0];
    listener._tick();
    expect(node.getWorldTransform).toHaveBeenCalledTimes(1);
    expect(listener.position.x).toBe(100);
    expect(listener.position.y).toBe(200);
    listener.destroy();
  });

  // AU1: a listener following a node inside a translated RetainedContainer
  // must observe the node's WORLD position.
  test('_tick() resolves the world position for a target node inside a translated RetainedContainer', () => {
    const listener = new VirtualAudioListener();
    const group = new RetainedContainer();
    const hero = new Drawable();

    group.setPosition(-500, 40);
    hero.setPosition(600, 10);
    group.addChild(hero);

    listener.target = hero;
    listener._tick();

    expect(listener.position.x).toBe(100);
    expect(listener.position.y).toBe(50);

    listener.destroy();
    group.destroy();
  });

  // 3. target = view: _tick() reads view.center
  test('_tick() reads position from View.center when target is a View', () => {
    const listener = new VirtualAudioListener();
    const view = makeViewStub(300, 400);
    listener.target = view as unknown as Parameters<(typeof listener)['target'] extends infer T ? (t: T) => void : never>[0];
    listener._tick();
    expect(listener.position.x).toBe(300);
    expect(listener.position.y).toBe(400);
    listener.destroy();
  });

  // 4. target = { x, y }: _tick() reads plain
  test('_tick() reads position from plain {x, y} object when target is set', () => {
    const listener = new VirtualAudioListener();
    listener.target = { x: 50, y: 75 };
    listener._tick();
    expect(listener.position.x).toBe(50);
    expect(listener.position.y).toBe(75);
    listener.destroy();
  });

  // 5. target = null: _tick() does NOT modify position
  test('_tick() does not modify position when target is null', () => {
    const listener = new VirtualAudioListener();
    listener.target = { x: 10, y: 20 };
    listener._tick();
    expect(listener.position.x).toBe(10);

    listener.target = null;
    listener.position.set(999, 999);
    listener._tick();
    expect(listener.position.x).toBe(999);
    expect(listener.position.y).toBe(999);
    listener.destroy();
  });

  // `ctx.listener` is process-wide, so it is pinned at the origin once
  // at setup and never moved. A moving listener reaches the mix through each
  // voice's RELATIVE panner position instead - see
  // test/audio/listener-virtualization.test.ts.
  test('setup pins the global WebAudio listener at the origin', () => {
    const l = getListenerMock();
    new VirtualAudioListener().destroy();

    expect(l.positionX.setValueAtTime).toHaveBeenCalledWith(0, expect.any(Number));
    expect(l.positionY.setValueAtTime).toHaveBeenCalledWith(0, expect.any(Number));
    expect(l.positionZ.setValueAtTime).toHaveBeenCalledWith(0, expect.any(Number));
  });

  test('_tick() never writes to the global WebAudio listener position', () => {
    const listener = new VirtualAudioListener();
    const l = getListenerMock() as unknown as {
      positionX: { setValueAtTime: MockInstance; setTargetAtTime: MockInstance };
      positionY: { setValueAtTime: MockInstance; setTargetAtTime: MockInstance };
    };

    l.positionX.setValueAtTime.mockClear();
    l.positionY.setValueAtTime.mockClear();

    listener.target = { x: 100, y: 0 };
    listener._tick();
    listener.target = { x: 130, y: 40 };
    listener._tick();

    expect(l.positionX.setValueAtTime).not.toHaveBeenCalled();
    expect(l.positionX.setTargetAtTime).not.toHaveBeenCalled();
    expect(l.positionY.setValueAtTime).not.toHaveBeenCalled();
    expect(l.positionY.setTargetAtTime).not.toHaveBeenCalled();

    // The virtual position itself still tracks the target.
    expect(listener.position.x).toBe(130);
    expect(listener.position.y).toBe(40);

    listener.destroy();
  });

  // 7. Setup writes orientation (forward = -Z, up = +Y)
  test('construction sets up 2D orientation: forward (0,0,-1) and up (0,1,0)', () => {
    // The _setup method is called synchronously when AudioContext is running.
    const l = getListenerMock();
    new VirtualAudioListener().destroy();
    expect(l.forwardZ.setValueAtTime).toHaveBeenCalledWith(-1, expect.any(Number));
    expect(l.forwardX.setValueAtTime).toHaveBeenCalledWith(0, expect.any(Number));
    expect(l.forwardY.setValueAtTime).toHaveBeenCalledWith(0, expect.any(Number));
    expect(l.upX.setValueAtTime).toHaveBeenCalledWith(0, expect.any(Number));
    expect(l.upY.setValueAtTime).toHaveBeenCalledWith(1, expect.any(Number));
    expect(l.upZ.setValueAtTime).toHaveBeenCalledWith(0, expect.any(Number));
  });

  // 8. destroy() clears state
  test('destroy() nulls out target and internal listener reference', () => {
    const listener = new VirtualAudioListener();
    listener.target = { x: 1, y: 2 };
    listener.destroy();
    expect(listener.target).toBeNull();
  });

  test('destroy() can be called multiple times without throwing', () => {
    const listener = new VirtualAudioListener();
    expect(() => {
      listener.destroy();
      listener.destroy();
    }).not.toThrow();
  });

  test('_tick() is a no-op after destroy()', () => {
    const listener = new VirtualAudioListener();
    listener.target = { x: 5, y: 10 };
    listener.destroy();
    // Should not throw
    expect(() => listener._tick()).not.toThrow();
  });

  test('changing target updates position on next _tick()', () => {
    const listener = new VirtualAudioListener();
    listener.target = { x: 1, y: 2 };
    listener._tick();
    expect(listener.position.x).toBe(1);

    listener.target = { x: 99, y: 88 };
    listener._tick();
    expect(listener.position.x).toBe(99);
    expect(listener.position.y).toBe(88);
    listener.destroy();
  });

  // ---- Regression tests: AudioListener._ctx bugfix ----

  // R1. _tick() does not throw even though WebAudio listener has no .context property
  test('_tick() does not throw when WebAudio listener has no .context property (regression)', () => {
    const listener = new VirtualAudioListener();
    // Verify the mock listener has no context property (real-browser parity)
    const l = getListenerMock();
    expect((l as unknown as { context?: unknown }).context).toBeUndefined();
    // _tick() must not crash
    listener.target = { x: 1, y: 2 };
    expect(() => listener._tick()).not.toThrow();
    listener.destroy();
  });

  // R2. setup reads the clock from _ctx, not from the (spec-absent) listener.context
  test('setup pins the origin using _ctx.currentTime (not listener.context)', () => {
    const l = getListenerMock();
    l.positionX.setValueAtTime.mockClear();

    const listener = new VirtualAudioListener();

    expect((l as unknown as { context?: unknown }).context).toBeUndefined();
    expect(l.positionX.setValueAtTime).toHaveBeenCalledWith(0, expect.any(Number));

    listener.target = { x: 55, y: 66 };
    listener._tick();
    expect(listener.position.x).toBe(55);
    expect(listener.position.y).toBe(66);

    listener.destroy();
  });

  // R3. _tick() with target = null does not update position and does not throw
  test('_tick() with target=null neither updates position nor throws', () => {
    const listener = new VirtualAudioListener();
    expect(() => listener._tick()).not.toThrow();
    expect(listener.position.x).toBe(0);
    expect(listener.position.y).toBe(0);
    listener.destroy();
  });

  // R4. _tick() reads global transform from a SceneNode target
  test('_tick() reads the world transform from a SceneNode target', () => {
    const listener = new VirtualAudioListener();
    const node = makeSceneNodeStub(77, 88);
    listener.target = node as unknown as Parameters<(typeof listener)['target'] extends infer T ? (t: T) => void : never>[0];
    listener._tick();
    expect(node.getWorldTransform).toHaveBeenCalledTimes(1);
    expect(listener.position.x).toBe(77);
    expect(listener.position.y).toBe(88);
    listener.destroy();
  });

  // ---- Deferred setup (AudioContext not ready at construction time) ----

  test('subscribes to onAudioContextReady when the context is not ready yet, and sets up once it fires', async () => {
    vi.resetModules();
    const fakeSignal = new Signal<[AudioContext]>();
    const fakeCtx = {
      currentTime: 0,
      listener: {
        positionX: { setValueAtTime: vi.fn() },
        positionY: { setValueAtTime: vi.fn() },
        positionZ: { setValueAtTime: vi.fn() },
        forwardX: { setValueAtTime: vi.fn() },
        forwardY: { setValueAtTime: vi.fn() },
        forwardZ: { setValueAtTime: vi.fn() },
        upX: { setValueAtTime: vi.fn() },
        upY: { setValueAtTime: vi.fn() },
        upZ: { setValueAtTime: vi.fn() },
      },
    } as unknown as AudioContext;

    vi.doMock('#audio/audioContext', () => ({
      getAudioContext: () => fakeCtx,
      isAudioContextReady: () => false,
      onAudioContextReady: fakeSignal,
    }));

    const { VirtualAudioListener: DeferredAudioListener } = await import('#audio/VirtualAudioListener');
    const listener = new DeferredAudioListener();

    // Not set up yet - no orientation has been written.
    const l = fakeCtx.listener as unknown as { forwardZ: { setValueAtTime: MockInstance } };
    expect(l.forwardZ.setValueAtTime).not.toHaveBeenCalled();
    expect(fakeSignal.count).toBe(1);

    // The AudioContext becomes ready - the listener's deferred setup runs and
    // it unsubscribes from the (one-shot) global signal.
    fakeSignal.dispatch(fakeCtx);

    expect(l.forwardZ.setValueAtTime).toHaveBeenCalledWith(-1, expect.any(Number));
    expect(fakeSignal.count).toBe(0);

    listener.destroy();
    vi.doUnmock('#audio/audioContext');
    vi.resetModules();
  });

  // ---- Legacy WebAudio listener API (setOrientation / setPosition) ----

  test('falls back to setOrientation() when positionX/forwardX-style AudioParams are absent', async () => {
    vi.resetModules();
    const setOrientation = vi.fn();
    const setPosition = vi.fn();
    const legacyCtx = {
      currentTime: 0,
      listener: { setOrientation, setPosition },
    } as unknown as AudioContext;

    vi.doMock('#audio/audioContext', () => ({
      getAudioContext: () => legacyCtx,
      isAudioContextReady: () => true,
      onAudioContextReady: new Signal<[AudioContext]>(),
    }));

    const { VirtualAudioListener: LegacyAudioListener } = await import('#audio/VirtualAudioListener');
    const listener = new LegacyAudioListener();

    expect(setOrientation).toHaveBeenCalledWith(0, 0, -1, 0, 1, 0);
    // Pinned at the origin, exactly like the AudioParam path.
    expect(setPosition).toHaveBeenCalledWith(0, 0, 0);

    setPosition.mockClear();
    listener.target = { x: 7, y: 9 };
    listener._tick();

    expect(setPosition).not.toHaveBeenCalled();
    expect(listener.position.x).toBe(7);

    listener.destroy();
    vi.doUnmock('#audio/audioContext');
    vi.resetModules();
  });

  test('does nothing (no throw) when the WebAudio listener exposes neither AudioParam nor legacy orientation/position APIs', async () => {
    vi.resetModules();
    const bareCtx = {
      currentTime: 0,
      listener: {},
    } as unknown as AudioContext;

    vi.doMock('#audio/audioContext', () => ({
      getAudioContext: () => bareCtx,
      isAudioContextReady: () => true,
      onAudioContextReady: new Signal<[AudioContext]>(),
    }));

    const { VirtualAudioListener: BareAudioListener } = await import('#audio/VirtualAudioListener');
    const listener = new BareAudioListener();

    listener.target = { x: 3, y: 4 };
    expect(() => listener._tick()).not.toThrow();

    listener.destroy();
    vi.doUnmock('#audio/audioContext');
    vi.resetModules();
  });

  // ---- Defensive branch: _readTargetPosition's own null guard ----
  //
  // `_tick()` already guards `if (this.target !== null)` before ever calling
  // `_readTargetPosition()`, so the method's internal `if (target === null)
  // return;` cannot be reached through the public API. It is exercised
  // directly here purely for coverage of this defensive check.
  test('_readTargetPosition() is a no-op when called directly with a null target', () => {
    const listener = new VirtualAudioListener();
    listener.position.set(1, 2);
    const readTargetPosition = (listener as unknown as { _readTargetPosition: () => void })._readTargetPosition.bind(listener);

    expect(listener.target).toBeNull();
    expect(() => readTargetPosition()).not.toThrow();
    expect(listener.position.x).toBe(1);
    expect(listener.position.y).toBe(2);

    listener.destroy();
  });

  test('listener.velocity is settable and marks it explicit (no auto-derivation overwrite)', () => {
    const listener = new VirtualAudioListener();
    listener.velocity = { x: 5, y: 5 };
    expect(listener.velocity.x).toBe(5);
    expect(listener.velocity.y).toBe(5);
  });
});
