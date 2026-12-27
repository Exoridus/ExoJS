import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';

import * as Exo from '../support/example-runtime';

const source = readFileSync('examples/spatial-audio/listener-and-source.ts', 'utf8');
const body = source.slice(0, source.indexOf('const app = new Application(')).replace(/^import[\s\S]*?from '[^']+';\s*/gm, '');
const compiled = ts.transpileModule(body, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;

interface SpatialScene extends Exo.Scene {
  source: { x: number; y: number };
  dragging: boolean;
  orbit: boolean;
  enabled: boolean;
  listener: { x: number; y: number };
  onDown(pointer: unknown, x: number, y: number): void;
  onMove(pointer: unknown, x: number, y: number): void;
  onUp(): void;
}

const scenes: SpatialScene[] = [];

afterEach(() => {
  for (const scene of scenes.splice(0)) {
    Exo.Scene.prototype.destroy.call(scene);
  }
});

const createScene = (locked: boolean) => {
  const play = vi.fn(() => ({ stop: vi.fn() }));
  const unlock = new Exo.Signal();
  const audio = {
    play,
    onUnlock: locked ? unlock : { add: (callback: () => void) => callback() },
    listener: { target: null, position: { x: 0, y: 0 } },
  };
  const scene = runInNewContext(`${compiled}\nnew ListenerAndSourceScene()`, {
    ...Exo,
    Sound: class {},
    AudioBuffer: class {
      getChannelData() {
        return new Float32Array(48000);
      }
    },
    window: { addEventListener() {} },
    getAudioContext: () => ({ currentTime: 0 }),
  }) as SpatialScene;
  Object.defineProperty(scene, 'app', {
    value: {
      audio,
      canvas: {},
      width: 1280,
      height: 720,
      input: { onPointerDown: new Exo.Signal(), onPointerMove: new Exo.Signal(), onPointerUp: new Exo.Signal() },
    },
  });
  Object.defineProperty(scene, 'inputs', { value: { attach() {}, onTrigger() {} } });
  scene.init();
  scenes.push(scene);

  return { scene, play, unlock };
};

it('places the source on the first press and starts playback once audio unlocks', async () => {
  const { scene, play, unlock } = createScene(true);
  scene.orbit = true;
  scene.onDown({}, 300, 200);
  expect(scene.orbit).toBe(false);
  expect(scene.source).toEqual({ x: 300, y: 200 });
  expect(scene.dragging).toBe(true);
  expect(play).not.toHaveBeenCalled();
  unlock.dispatch();
  await Promise.resolve();
  expect(play).toHaveBeenCalledOnce();
  expect(play.mock.calls[0]).toEqual([expect.anything(), expect.objectContaining({ position: scene.source })]);
});

it('taps the listener to mute a pending sound without moving the orbiting source', async () => {
  const { scene, play, unlock } = createScene(true);
  scene.orbit = true;
  const before = { ...scene.source };
  scene.onDown({}, scene.listener.x, scene.listener.y);
  expect(scene.enabled).toBe(true);
  scene.onDown({}, scene.listener.x, scene.listener.y);
  unlock.dispatch();
  await Promise.resolve();
  expect(play).not.toHaveBeenCalled();
  expect(scene.enabled).toBe(false);
  expect(scene.orbit).toBe(true);
  expect(scene.source).toEqual(before);
  expect(scene.dragging).toBe(false);
});

it('places an already unlocked source, drags it, and stops moving after release', async () => {
  const { scene, play } = createScene(false);
  scene.onDown({}, 300, 200);
  await Promise.resolve();
  expect(play).toHaveBeenCalledOnce();
  expect(scene.source).toEqual({ x: 300, y: 200 });
  scene.onMove({}, 450, 250);
  expect(scene.source).toEqual({ x: 450, y: 250 });
  scene.onUp();
  scene.onMove({}, 600, 350);
  expect(scene.source).toEqual({ x: 450, y: 250 });
  expect(scene.dragging).toBe(false);
});
