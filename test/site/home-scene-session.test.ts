// @vitest-environment jsdom
import { BrowserPlatform } from '@codexo/exojs/platform';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PagePlatform } from '../../site/src/home/runtime/platform';
import { type SceneEvents, type SceneHost, SceneSession, type SceneStatus } from '../../site/src/home/SceneSession';

/** The frames of the browser, delivered by hand. */
let frames = new Map<number, FrameRequestCallback>();
let handles = 0;
let hidden = false;

const nextFrame = (time = 0): void => {
  const due = [...frames.values()];
  frames = new Map();

  for (const callback of due) {
    callback(time);
  }
};

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
};

const setHidden = (value: boolean): void => {
  hidden = value;
  document.dispatchEvent(new Event('visibilitychange'));
};

beforeEach(() => {
  frames = new Map();
  hidden = false;
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
    frames.set(++handles, callback);

    return handles;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(handle => void frames.delete(handle));
});

afterEach(() => void vi.restoreAllMocks());

const open = (create?: (host: SceneHost) => Promise<SceneHost>) => {
  const host = { running: false, halted: false, destroy: vi.fn() };
  const seen: SceneStatus[] = [];
  const made: SceneEvents[] = [];
  const session = new SceneSession<SceneHost>({
    supported: () => true,
    create: events => {
      made.push(events);

      return create ? create(host) : Promise.resolve(host);
    },
    onStatus: status => seen.push(status),
  });

  const present = (): void => {
    made[0]?.onFrame();
    nextFrame();
  };

  return { host, seen, session, made, present, events: () => made[0] as SceneEvents };
};

describe('scene session', () => {
  it('goes live only after a frame was drawn and the browser came back for the next one', async () => {
    const { session, events, host } = open();
    const started = session.start();
    await settle();
    expect(session.status).toBe('loading');
    expect(host.running).toBe(true);
    events().onFrame();
    expect(session.status).toBe('loading');
    nextFrame();
    expect(session.status).toBe('live');
    await expect(started).resolves.toBe(host);
  });

  it('waits with the engine until the document is shown for the first time', async () => {
    hidden = true;
    const { session, made, present } = open();
    void session.start();
    await settle();
    expect(made).toHaveLength(0);
    setHidden(false);
    await settle();
    present();
    expect(session.status).toBe('live');
  });

  it('draws only while the document is shown, the page is awake and the canvas is in view', async () => {
    const { session, host, present } = open();
    void session.start();
    await settle();
    present();
    setHidden(true);
    expect(host.running).toBe(false);
    setHidden(false);
    expect(host.running).toBe(true);
    window.dispatchEvent(new Event('pagehide'));
    expect(host.running).toBe(false);
    window.dispatchEvent(new Event('pageshow'));
    expect(host.running).toBe(true);
    session.visible = false;
    setHidden(true);
    setHidden(false);
    expect(host.running).toBe(false);
    session.visible = true;
    expect(host.running).toBe(true);
    expect(session.status).toBe('live');
  });

  it('shows the picture again after a loss, and the scene after its first new frame', async () => {
    const { session, host, seen, events, present } = open();
    void session.start();
    await settle();
    present();
    events().onLost();
    expect(session.status).toBe('lost');
    expect(host.running).toBe(false);
    present();
    expect(session.status).toBe('lost');
    events().onRestored();
    expect(session.status).toBe('loading');
    expect(host.running).toBe(true);
    present();
    expect(seen).toEqual(['loading', 'live', 'lost', 'loading', 'live']);
  });

  it('does not keep loading when the graphics go away before the first frame', async () => {
    const { session, events } = open();
    const started = session.start();
    await settle();
    events().onFrame();
    events().onLost();
    nextFrame();
    expect(session.status).toBe('lost');
    await expect(started).resolves.toBeNull();
  });

  it('does not take a frame from before a loss for one after it', async () => {
    const { session, events, seen, present } = open();
    void session.start();
    await settle();
    events().onFrame();
    events().onLost();
    events().onRestored();
    nextFrame();
    expect(session.status).toBe('loading');
    present();
    expect(seen).toEqual(['loading', 'lost', 'loading', 'live']);
  });

  it('rests on request and goes on with the same scene', async () => {
    const { session, events, host, made, present } = open();
    const first = session.start();
    session.rest();
    await expect(first).resolves.toBeNull();
    await settle();
    expect(session.status).toBe('waiting');
    expect(host.running).toBe(false);
    const second = session.start();
    expect(host.running).toBe(true);
    present();
    await expect(second).resolves.toBe(host);
    session.rest();
    expect(host.running).toBe(false);
    events().onLost();
    expect(session.status).toBe('waiting');
    await expect(session.start()).resolves.toBeNull();
    expect(session.status).toBe('lost');
    events().onRestored();
    present();
    expect(session.status).toBe('live');
    expect(made).toHaveLength(1);
  });

  it('gives up when the device cannot be recovered or the loop has stopped', async () => {
    const first = open();
    void first.session.start();
    await settle();
    first.present();
    first.events().onError(new Error('one broken frame'));
    await settle();
    expect(first.session.status).toBe('live');
    first.events().onError(Object.assign(new Error('no device'), { code: 'device-recovery-failed' }));
    expect(first.session.status).toBe('failed');
    expect(first.host.running).toBe(false);

    const second = open();
    void second.session.start();
    await settle();
    second.present();
    second.events().onError(new Error('the last broken frame'));
    second.host.halted = true;
    await settle();
    expect(second.session.status).toBe('failed');
  });

  it('reports a scene that cannot start, and none where graphics are missing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { session } = open(() => Promise.reject(new Error('404')));
    await expect(session.start()).resolves.toBeNull();
    expect(session.status).toBe('failed');

    const bare = new SceneSession({ supported: () => false, create: () => Promise.reject(new Error('unused')), onStatus: vi.fn() });
    await expect(bare.start()).resolves.toBeNull();
    expect(bare.status).toBe('unsupported');
  });

  it('destroys a scene that arrives after the session ended', async () => {
    let arrive = (): void => undefined;
    const { session, host, seen } = open(made => new Promise(resolve => (arrive = () => resolve(made))));
    const started = session.start();
    await settle();
    await session.destroy();
    arrive();
    await settle();
    expect(host.destroy).toHaveBeenCalledOnce();
    await expect(started).resolves.toBeNull();
    expect(seen).toEqual(['loading']);
    setHidden(true);
    expect(host.running).toBe(false);
  });
});

describe('page platform', () => {
  it('holds one frame back and hands out the same one afterwards', () => {
    const platform = new PagePlatform(document.createElement('canvas'));
    const callback = vi.fn();
    platform.requestFrame(callback);
    platform.running = false;
    expect(frames.size).toBe(0);
    nextFrame();
    expect(callback).not.toHaveBeenCalled();
    platform.running = true;
    platform.running = true;
    expect(frames.size).toBe(1);
    nextFrame(16);
    nextFrame(32);
    expect(callback).toHaveBeenCalledExactlyOnceWith(16);
    platform.destroy();
  });

  it('prepares a frame right before it is drawn', () => {
    const platform = new PagePlatform(document.createElement('canvas'));
    const order: string[] = [];
    platform.beforeFrame = () => order.push('prepare');
    platform.requestFrame(() => order.push('draw'));
    expect(order).toEqual([]);
    nextFrame();
    expect(order).toEqual(['prepare', 'draw']);
    platform.destroy();
  });

  it('forgets a frame that is cancelled while it is held', () => {
    const platform = new PagePlatform(document.createElement('canvas'));
    const callback = vi.fn();
    platform.running = false;
    platform.cancelFrame(platform.requestFrame(callback));
    platform.running = true;
    nextFrame();
    expect(callback).not.toHaveBeenCalled();
    expect(platform).toBeInstanceOf(BrowserPlatform);
    platform.destroy();
  });
});
