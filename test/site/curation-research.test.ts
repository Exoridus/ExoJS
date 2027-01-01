// @vitest-environment node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

import { SceneNode } from '#core/SceneNode';

import { Color, Graphics, Text } from '../support/example-runtime';

const gestures = readFileSync('examples/guides/mouse-and-pointer/recipes.ts', 'utf8');

describe('executable teaching contracts', () => {
  it.each([Math.PI / 2, -Math.PI / 2])('follows a screen-space gesture of %s radians in the same direction', angleDelta => {
    const callback = /application\.input\.onRotate\.add\(angleDelta => \{([\s\S]*?)\n\s*\}\);/.exec(gestures)?.[1];
    expect(callback).toBeDefined();
    const map = new SceneNode();
    runInNewContext(callback!, { angleDelta, map });
    const transform = map.getTransform();
    expect(transform.a).toBeCloseTo(0);
    expect(transform.c).toBeCloseTo(Math.sign(angleDelta));
    map.destroy();
  });

  it('reports completed frame cost after draw and flush, rather than a reset statistic', () => {
    const source = ts.transpileModule(readFileSync('examples/scene-graph/retained-container.ts', 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const sceneSource = source.slice(source.indexOf('class RetainedContainerScene'), source.indexOf('const app = new Application'));
    const stats = { frameTimeMs: 0, submittedNodes: 5760, drawCalls: 2, bufferUploadBytes: 0, encoderRenderPasses: null };
    const phases: Array<{ postFrame(): void }> = [];
    const status = vi.fn();
    const panel = { status, dispose: vi.fn() };
    class Scene {
      app = { width: 1280, height: 720, input: { onPointerTap: { subscribe: vi.fn() } }, backend: { stats } };
      systems = { add: (system: { postFrame(): void }) => phases.push(system) };

      track<T>(resource: T): T {
        return resource;
      }
    }
    interface Probe {
      comparison: { text: string };
      init(): void;
      draw(context: { stats: typeof stats; renderView(): void; render(): void }): void;
      buildField(): { setPosition(): void };
    }
    const Target = runInNewContext(`(${sceneSource})`, {
      Scene,
      Graphics,
      Color,
      Text,
      Camera2D: class {
        resize() {}

        setCenter() {}
      },
      View: class {},
      DropShadowFilter: class {},
      createAtlasTexture: () => ({}),
      demoPanel: () => panel,
      toggle: () => ({}),
      FIELD_COUNT: 5760,
    }) as new () => Probe;
    const scene = new Target();
    scene.buildField = () => ({ setPosition() {} });
    scene.init();
    const context = { stats, renderView() {}, render() {} };
    scene.draw(context);
    expect(status).not.toHaveBeenCalled();
    expect(phases).toHaveLength(1);
    stats.frameTimeMs = 20;
    phases[0]!.postFrame();
    expect(status).toHaveBeenLastCalledWith(expect.stringContaining('20.00 ms CPU frame'));
    stats.frameTimeMs = 80;
    phases[0]!.postFrame();
    expect(status).toHaveBeenLastCalledWith(expect.stringContaining('26.00 ms CPU frame'));
    scene.draw(context);
    expect(scene.comparison.text).toContain('Retained 26.00 ms');
  });
});
