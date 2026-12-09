import { Color } from '#core/Color';
import { Rectangle } from '#math/Rectangle';
import { Camera2D } from '#rendering/Camera2D';
import { Container } from '#rendering/Container';
import type { RenderBackend } from '#rendering/RenderBackend';
import { RenderingContext } from '#rendering/RenderingContext';
import { RetainedContainer } from '#rendering/RetainedContainer';
import { Sprite } from '#rendering/sprite/Sprite';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import { View } from '#rendering/View';

const colors = [Color.red, Color.green, Color.blue, Color.yellow];
const expected = [
  [255, 0, 0, 255],
  [0, 255, 0, 255],
  [0, 0, 255, 255],
  [255, 255, 0, 255],
];

/** Pixel oracle uses quadrant membership and authored solid colors, not engine transform calculations. */
export const multiViewFoundationSuite = (createBackend: () => Promise<RenderBackend>): void => {
  test.each(['ordinary', 'retained', 'nested-retained'] as const)(
    'a View subroot includes its translated and rotated %s ancestors',
    async kind => {
      const backend = await createBackend();
      const context = new RenderingContext(backend);
      const target = new RenderTexture(32, 32);
      const source = document.createElement('canvas');
      source.width = 6;
      source.height = 4;
      const painter = source.getContext('2d')!;
      painter.fillStyle = '#ffffff';
      painter.fillRect(0, 0, 6, 4);
      const texture = new Texture(source);
      const root = new Sprite(texture).setTint(Color.red).setPosition(3, 4);
      const parent = kind === 'ordinary' ? new Container() : new RetainedContainer();
      parent.setPosition(16, 8).setRotation(37).addChild(root);
      const outer = kind === 'nested-retained' ? new RetainedContainer() : null;
      outer?.setPosition(4, 4).setRotation(-23).addChild(parent);
      const view = new View({ root, target, clear: Color.black, updateMode: 'on-demand' });
      // Authored node rotation follows ExoJS's documented R(-rotation) basis.
      const angle = (-37 * Math.PI) / 180;
      const cosine = Math.cos(angle);
      const sine = Math.sin(angle);
      const outerCosine = Math.cos((23 * Math.PI) / 180);
      const outerSine = Math.sin((23 * Math.PI) / 180);

      try {
        for (let frame = 0; frame < 2; frame++) {
          const parentX = 16 + (outer === null ? frame * 2 : 0);
          const parentY = 8 + (outer === null ? frame : 0);
          const outerX = 4 + frame * 2;
          const outerY = 4 + frame;
          parent.setPosition(parentX, parentY);
          outer?.setPosition(outerX, outerY);
          expect(context.renderView(view)).toBe(true);
          backend.flush();
          const pixels = (await context.readPixels(target)).data;

          for (let y = 0; y < 32; y++) {
            for (let x = 0; x < 32; x++) {
              // Inverse rigid basis at the pixel center, independent of engine
              // matrices, bounds and retained-coordinate helpers.
              let px = x + 0.5;
              let py = y + 0.5;

              if (outer !== null) {
                const outerDx = px - outerX;
                const outerDy = py - outerY;
                px = outerCosine * outerDx + outerSine * outerDy;
                py = -outerSine * outerDx + outerCosine * outerDy;
              }

              const dx = px - parentX;
              const dy = py - parentY;
              const localX = cosine * dx + sine * dy - 3;
              const localY = -sine * dx + cosine * dy - 4;
              const inside = localX >= 0 && localX < 6 && localY >= 0 && localY < 4;
              const offset = (y * 32 + x) * 4;
              expect(Array.from(pixels.subarray(offset, offset + 4)), `${kind} frame ${frame} pixel ${x},${y}`).toEqual([
                inside ? 255 : 0,
                0,
                0,
                255,
              ]);
            }
          }

          expect(context.renderView(view)).toBe(false);
        }
      } finally {
        view.destroy();
        (outer ?? parent).destroy();
        texture.destroy();
        target.destroy();
        context.destroy();
        backend.destroy();
      }
    },
  );

  test('four cameras share one world with exact independent selection and stable target restoration', async () => {
    const backend = await createBackend();
    const context = new RenderingContext(backend);
    const originalTarget = backend.renderTarget;
    const originalView = backend.view;
    const output = new RenderTexture(64, 64);
    const source = document.createElement('canvas');
    source.width = 16;
    source.height = 16;
    const painter = source.getContext('2d')!;
    painter.fillStyle = '#ffffff';
    painter.fillRect(0, 0, 16, 16);
    const texture = new Texture(source);
    const world = new Container();
    const clearRoot = new Container();
    const cameras = colors.map((_, index) => new Camera2D({ center: { x: index * 64 + 8, y: 8 }, size: { width: 16, height: 16 } }));
    const views = cameras.map(
      (camera, index) =>
        new View({ camera, root: world, target: output, viewport: [(index % 2) / 2, Math.floor(index / 2) / 2, 0.5, 0.5] }),
    );
    colors.forEach((color, index) => world.addChild(new Sprite(texture).setPosition(index * 64, 0).setTint(color)));

    const assertFrame = async (indices: readonly number[]): Promise<void> => {
      const frame = await context.readPixels(output);

      for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 64; x++) {
          const quadrant = Number(x >= 32) + 2 * Number(y >= 32);
          const rgba = expected[indices[quadrant]!]!;
          const offset = (y * 64 + x) * 4;

          for (let channel = 0; channel < 4; channel++) {
            expect(frame.data[offset + channel]).toBe(rgba[channel]);
          }
        }
      }
    };

    try {
      for (let frame = 0; frame < 5; frame++) {
        backend.resetStats();
        context.renderTo(clearRoot, { target: output, clear: Color.black });
        views.forEach(view => context.renderView(view));
        backend.flush();
        expect(backend.renderTarget).toBe(originalTarget);
        expect(backend.view).toBe(originalView);
        await assertFrame([0, 1, 2, 3]);
      }

      cameras[0]!.setCenter(72, 8);
      views.forEach(view => context.renderView(view));
      backend.flush();
      await assertFrame([1, 1, 2, 3]);
      expect(views[1]!.screenToWorld(48, 16, 64, 64)).toEqual({ x: 72, y: 8 });
    } finally {
      views.forEach(view => view.destroy());
      cameras.forEach(camera => camera.destroy());
      world.destroy();
      clearRoot.destroy();
      texture.destroy();
      output.destroy();
      context.destroy();
      backend.destroy();
    }
  });

  test('an offscreen preview reuses its image until native content or camera changes', async () => {
    const backend = await createBackend();
    const context = new RenderingContext(backend);
    const target = new RenderTexture(16, 16);
    const source = document.createElement('canvas');
    source.width = 16;
    source.height = 16;
    const painter = source.getContext('2d')!;
    painter.fillStyle = '#ffffff';
    painter.fillRect(0, 0, 16, 16);
    const texture = new Texture(source);
    const root = new Sprite(texture).setTint(Color.red);
    const parent = new Container();
    parent.addChild(root);
    const view = new View({ root, target, clear: Color.black, updateMode: 'on-demand' });
    const region = new Rectangle(8, 8, 1, 1);

    try {
      expect(context.renderView(view)).toBe(true);
      backend.flush();
      const count = backend.stats.drawCalls;
      expect(context.renderView(view)).toBe(false);
      backend.flush();
      expect(backend.stats.drawCalls).toBe(count);
      expect(Array.from((await context.readPixels(target, { region })).data)).toEqual(expected[0]);
      root.setTint(Color.blue);
      expect(context.renderView(view)).toBe(true);
      backend.flush();
      expect(Array.from((await context.readPixels(target, { region })).data)).toEqual(expected[2]);
      root.setTint(Color.white);
      parent.setModulate(Color.green);
      expect(context.renderView(view)).toBe(true);
      backend.flush();
      expect(Array.from((await context.readPixels(target, { region })).data)).toEqual(expected[1]);
      expect(context.renderView(view)).toBe(false);
      parent.groupOpacity = 0.5;
      expect(context.renderView(view)).toBe(false);
      view.setCenter(40, 40);
      expect(context.renderView(view)).toBe(true);
      backend.flush();
      expect(Array.from((await context.readPixels(target, { region })).data)).toEqual([0, 0, 0, 255]);
    } finally {
      view.destroy();
      region.destroy();
      parent.destroy();
      texture.destroy();
      target.destroy();
      context.destroy();
      backend.destroy();
    }
  });
};
