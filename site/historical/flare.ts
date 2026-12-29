import { Application, Color, FixedResolutionCanvasSizing, Graphics, Scene } from 'exojs-019';

export const stage = async (mount: HTMLElement, signal: AbortSignal) => {
  let action!: (i: number) => string;
  class Fade extends Scene {
    public override init(): void {
      const pair = (factor: number) => {
        const g = new Graphics();
        this.root.addChild(g);

        for (const offset of [0, 480]) {
          const ink = (rgb: number) => {
            const value = (n: number) => Math.round((n & 255) * (offset ? 1 : factor));
            g.fillColor = new Color(value(rgb >> 16), value(rgb >> 8), value(rgb));

            return g;
          };

          const box = (c: number, x: number, y: number, w: number, h: number) => ink(c).drawRectangle(x + offset, y, w, h);
          box(0x161636, 0, 0, 480, 540);
          for (let i = 0; i < 60; i++) ink(0xffdb9c).drawCircle(offset + 8 + ((i * 77) % 462), 15 + ((i * i * 31) % 400), 1 + (i % 3));
          ink(0xffffff).drawCircle(offset + 289, 157, 92);

          for (let i = 0; i < 23; i++) {
            const y = 340 + Math.floor(Math.sin(i * 37) * 45);
            box(0x404571, 10 + i * 20, y, 20, 540 - y);
            box(0xf1c67c, 13 + i * 20, y + 18, 5, 8);
          }

          box(0x0b102b, 0, 408, 480, 132);
          for (let i = 0; i < 35; i++) box(i % 2 ? 0x655994 : 0x9befff, (i * 31) % 420, 414 + ((i * i * 3) % 113), 20 + i, 3);

          const lantern = (x: number, y: number, r: number) => {
            box(0xff7654, x - 2, 0, 4, y);
            box(0xffb837, x - 3, y, 6, r * 1.63);
            box(0xff5267, x - 8, y + r * 1.55, 16, r * 0.52);
            ink(0xfa3551).drawCircle(offset + x, y, r);
            ink(0xff783b).drawCircle(offset + x, y, r * 0.8);
            ink(0xffde73).drawCircle(offset + x, y, r * 0.59);
            ink(0xfffddb).drawCircle(offset + x, y, r * 0.36);
            for (const sign of [-1, 1]) box(0x371331, x - r * 0.54, y + sign * r * 0.87 - r * 0.1, r * 1.08, r * 0.22);
          };

          lantern(416, 124, 39);
          lantern(110, 208, 88);
          lantern(254, 310, 48);
        }

        const shade = new Graphics();
        shade.fillColor = new Color(0, 0, 0, 1 - factor);
        shade.drawRectangle(480, 0, 480, 540);
        this.root.addChild(shade);

        return [g, shade];
      };

      const amounts = [1, 0.5, 0.15];
      const pairs = amounts.map(pair);

      action = i => {
        pairs.forEach((nodes, n) => {
          for (const node of nodes) node.visible = n === i;
        });

        return `Light remaining: ${String(Math.round(amounts[i] * 100))}%`;
      };

      action(1);
    }
  }
  const backend = new URLSearchParams(location.search).get('backend');
  const app = new Application({
    backend: { type: backend === 'webgl2' || backend === 'webgpu' ? backend : 'auto' },
    scenes: { Fade },
    canvas: { width: 960, height: 540, mount, pixelRatio: 1, sizing: new FixedResolutionCanvasSizing() },
  });
  signal.addEventListener(
    'abort',
    () => {
      void app.destroy();
    },
    { once: true },
  );
  await app.start(Fade);

  return { action, backend: app.backend.backendType };
};
