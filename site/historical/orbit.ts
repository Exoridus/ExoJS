import { Application, Color, FixedResolutionCanvasSizing, Graphics, Scene, Sprite, Text } from 'exojs-020';

export const stage = async (mount: HTMLElement, signal: AbortSignal) => {
  let action!: (i: number) => Promise<string>;
  class Mine extends Scene {
    public override async load(): Promise<void> {
      const path = `${import.meta.env.BASE_URL}blog/gem.png` as const;
      const owner = (name: string) => this.assets.createScope({ name });

      const acquire = async (name: string, x: number, y: number) => {
        const scope = owner(name);
        const texture = await scope.load(path);
        if (signal.aborted) throw new DOMException('Stopped', 'AbortError');
        const sprite = new Sprite(texture).setAnchor(0.5).setPosition(x, y);
        this.root.addChild(sprite);

        return {
          texture,
          close: () => {
            sprite.destroy();
            scope.destroy();
          },
        };
      };

      const outside = new Graphics();
      const cave = new Graphics();
      const pack = new Graphics();
      this.root.addChild(outside, cave, pack);

      const rect = (g: Graphics, c: number, x: number, y: number, w: number, h: number) => {
        g.fillColor = new Color(c);
        g.drawRectangle(x, y, w, h);
      };

      let seed = 13;

      const dice = (n: number) => {
        seed = (seed * 16807) % 2147483647;

        return Math.floor((seed / 2147483647) * n);
      };

      rect(outside, 0x68ded7, 0, 0, 960, 540);
      outside.fillColor = new Color(0xfff8bd);
      outside.drawCircle(480, 225, 129);

      for (let i = 0; i < 48; i++) {
        const x = i * 20;
        const bank = Math.floor(Math.abs(i - 24) / 4) * 20;
        rect(outside, 0x59ada8, x, 345 - bank - dice(4) * 20, 20, 400);
        rect(outside, 0x296775, x, 410 - bank - dice(3) * 20, 20, 300);
        rect(outside, 0x163951, x, 460 - bank - dice(2) * 20, 20, 250);
      }

      rect(cave, 0x24184b, 0, 0, 960, 540);

      for (let i = 0; i < 5; i++) {
        cave.fillColor = new Color([0x362365, 0x453087, 0x553b9c, 0x7850b5, 0xbf6fa9][i]);
        cave.drawCircle(480, 298, 325 - i * 59);
      }

      for (let i = 0; i < 48; i++) {
        const x = 20 * i;
        const bank = Math.floor(Math.abs(i - 24) / 4) * 30;
        rect(cave, 0x302254, x, 400 - bank - dice(4) * 20, 20, 450);
        rect(cave, 0x161330, x, 0, 20, bank + dice(4) * 20);
        const y = 480 - bank - dice(3) * 20;
        rect(cave, 0x161330, x, y, 20, 290);
        rect(cave, 0x60e2cf, x, y, 20, 8);
        rect(cave, 0xffddb4, x, 125 + dice(230), 5, 5);
      }

      rect(cave, 0x171433, 370, 370, 220, 170);
      rect(cave, 0x896fb7, 350, 346, 260, 32);
      rect(cave, 0xffd597, 350, 346, 260, 9);
      for (let i = 0; i < 3; i++) rect(cave, 0x574781, 385 + i * 68, 394, 53, 155);
      rect(pack, 0x161330, 33, 32, 158, 158);
      rect(pack, 0xffd597, 39, 38, 146, 146);
      rect(pack, 0x3a255c, 44, 43, 136, 136);
      let level: Awaited<ReturnType<typeof acquire>> | undefined = await acquire('mine', 480, 235);
      let bag: typeof level | undefined = await acquire('inventory', 112, 111);

      const ribbon = new Graphics();
      rect(ribbon, 0x171433, 193, 447, 574, 68);
      const owners = new Text('', { fontSize: 27, fillColor: new Color(0xffd597) }).setAnchor(0.5).setPosition(480, 481);
      this.root.addChild(ribbon, owners);

      const describe = () => {
        const count = Number(!!level) + Number(!!bag);
        const textures = level && level.texture === bag?.texture ? 1 : count;
        owners.text = `${count} CLAIM${count === 1 ? '' : 'S'}   /   ${textures} TEXTURE${textures === 1 ? '' : 'S'}`;
      };

      describe();

      action = async i => {
        if (i === 0) {
          if (level) {
            level.close();
            level = undefined;
          } else level = await acquire('mine', 480, 235);
          cave.visible = !!level;
        } else {
          if (bag) {
            bag.close();
            bag = undefined;
          } else bag = await acquire('inventory', 112, 111);
          pack.visible = !!bag;
        }

        describe();
        if (level && bag) return level.texture === bag.texture ? 'Two owners, one texture.' : 'Two distinct textures.';
        if (level) return `Mine only. Texture ready: ${String(level.texture.ready)}`;
        if (bag) return `Inventory only. Texture ready: ${String(bag.texture.ready)}`;

        return 'Both scopes released. Reopen either to load again.';
      };
    }
  }
  const backend = new URLSearchParams(location.search).get('backend');
  const app = new Application({
    backend: { type: backend === 'webgl2' || backend === 'webgpu' ? backend : 'auto' },
    scenes: { Mine },
    canvas: { width: 960, height: 540, mount, pixelRatio: 1, sizing: new FixedResolutionCanvasSizing() },
  });
  signal.addEventListener(
    'abort',
    () => {
      void app.destroy();
    },
    { once: true },
  );
  await app.start(Mine);

  return { action, backend: app.backend.backendType };
};
