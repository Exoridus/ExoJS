/** @jsxImportSource exojs-021 */
import { Application, Color, Container, FixedResolutionCanvasSizing, Graphics, Observable, Scene, Sequencer, Text } from 'exojs-021';

export const stage = async (mount: HTMLElement, signal: AbortSignal) => {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let action!: (i: number) => string;
  class Duel extends Scene {
    public override init(): void {
      const ink = new Graphics();
      this.root.addChild(ink);
      let seed = 585;

      const random = () => {
        seed = (seed * 16807) % 2147483647;

        return seed / 2147483647;
      };

      const fill = (color: number) => {
        ink.fillColor = new Color(color);

        return ink;
      };

      fill(0x171431).drawRectangle(0, 0, 960, 540);
      for (let i = 0; i < 104; i++) fill(i % 3 ? 0x65549c : 0xfed6bc).drawCircle(random() * 960, random() * 470, random() * 1.8 + 0.6);
      fill(0xff785a).drawCircle(480, 327, 191);
      for (let i = 0; i < 13; i++) fill(0x211431).drawRectangle(286, 295 + i * 14, 388, 2 + i * 0.68);

      for (const [color, y] of [
        [0x693970, 380],
        [0x3f245a, 424],
        [0x261939, 452],
      ] as const) {
        const path = [0, 540];
        for (let i = 0; i < 25; i++) path.push(i * 40, y - 90 * random());
        fill(color).drawPolygon([...path, 960, 540]);
      }

      const hp = new Observable(3);
      const enemy = new Observable(3);
      const charge = new Observable(1);
      const round = new Observable(0);
      const caption = new Observable('INCOMING   /   1');
      const threat = [1, 1, 2, 0];
      const blue = 0x5ef7e7,
        pink = 0xff4a85;

      const craft = (tint: number) => {
        const g = new Graphics();

        const plate = (c: number, points: number[]) => {
          g.fillColor = new Color(c);
          g.drawPolygon(points);
        };

        plate(0x252044, [-105, -25, -76, -13, -86, -97, -10, -37, 128, 0, -10, 37, -86, 97, -76, 13, -105, 25]);

        for (const sign of [-1, 1]) {
          plate(tint, [-80, -85 * sign, -6, -26 * sign, -55, -22 * sign]);
          plate(0xd7e9fd, [-75, -8 * sign, -36, -35 * sign, 112, 0, -45, 0]);
          plate(0x72669a, [-55, 0, 114, 0, -27, 23 * sign]);
          plate(0x151433, [-27, 0, 0, -14 * sign, 55, 0]);
          plate(tint, [-14, 0, 3, -8 * sign, 34, 0]);
          plate(tint, [-73, sign * 7, -136, sign * 18, -82, sign * 23]);
        }

        return g;
      };

      const left = craft(blue),
        right = craft(pink);

      const meter = (count: Observable<number>, x: number, tint: number) => {
        const segment = (n: number) => (
          <Graphics
            x={n * 70}
            visible={count.map(value => value > n)}
            ref={bar => {
              bar.fillColor = new Color(tint);
              bar.drawRectangle(0, 0, 60, 10);
            }}
          />
        );

        return (
          <Container x={x} y={87}>
            {segment(0)}
            {segment(1)}
            {segment(2)}
          </Container>
        );
      };

      const energyCell = (n: number) => {
        const x = 420 + n * 60;
        fill(0x45406c).drawRoundedRectangle(x - 24, 86, 48, 22, 4);

        return (
          <Graphics
            x={x}
            y={86}
            visible={charge.map(value => value > n)}
            ref={cell => {
              cell.fillColor = new Color(blue);
              cell.drawRoundedRectangle(-24, 0, 48, 22, 4);
            }}
          />
        );
      };

      const incoming = new Graphics();
      incoming.fillColor = new Color(pink);
      incoming.drawRoundedRectangle(0, 0, 340, 16, 8);
      incoming.drawCircle(0, 8, 24);
      incoming.fillColor = new Color(0xfff6df);
      incoming.drawCircle(0, 8, 13);
      incoming.drawRoundedRectangle(0, 5, 335, 6, 3);
      incoming.visible = false;
      const bolt = new Graphics();
      bolt.fillColor = new Color(0xfff79e);
      bolt.drawRoundedRectangle(285, 239, 390, 12, 6);
      bolt.visible = false;
      const field = new Graphics();
      field.lineWidth = 7;
      field.lineColor = new Color(blue);
      field.drawCircle(215, 245, 136);
      field.visible = false;
      this.root.addChild(
        <Container>
          <Container x={215} y={245}>
            {left}
          </Container>
          <Container x={745} y={245} rotation={180}>
            {right}
          </Container>
          {field}
          {bolt}
          {incoming}
          {energyCell(0)}
          {energyCell(1)}
          {energyCell(2)}
          <Text
            text={charge.map(n => `ENERGY  ${n} / 3`)}
            x={480}
            y={54}
            anchor={{ x: 0.5, y: 0.5 }}
            fontSize={34}
            fillColor={new Color(blue)}
          />
          <Text text="YOUR HULL" x={42} y={36} fontSize={30} fillColor={new Color(blue)} />
          <Text text="RIVAL HULL" x={718} y={36} fontSize={30} fillColor={new Color(pink)} />
          {meter(hp, 42, blue)}
          {meter(enemy, 718, pink)}
          <Text text={caption} x={480} y={467} anchor={{ x: 0.5, y: 0.5 }} fontSize={42} fillColor={new Color(0xffffff)} />
        </Container>,
      );
      const clock = new Sequencer();
      this.systems.add(clock);
      let flash: ReturnType<typeof clock.play> | undefined;

      action = i => {
        const restart = i === 2;
        if (!restart && (hp.value === 0 || enemy.value === 0)) return 'Round over. Choose Reset.';
        if (i === 1 && !charge.value) return 'No charge. Block a shot first.';
        const hit = threat[round.value % threat.length];
        Observable.batch(() => {
          if (restart) {
            hp.value = 3;
            enemy.value = 3;
            charge.value = 1;
            round.value = 0;
          } else {
            if (i === 0) {
              charge.value = Math.min(3, charge.value + hit);
            } else {
              enemy.value = Math.max(0, enemy.value - charge.value);
              charge.value = 0;
              if (enemy.value > 0) hp.value = Math.max(0, hp.value - hit);
            }

            round.value++;
          }

          const next = threat[round.value % threat.length];
          if (enemy.value === 0) caption.value = 'YOU WIN';
          else if (hp.value === 0) caption.value = 'HULL LOST';
          else caption.value = next ? `INCOMING   /   ${next}` : 'RIVAL RECHARGING';
        });
        flash?.cancel();
        incoming.visible = false;
        left.visible = hp.value > 0;
        right.visible = enemy.value > 0;
        bolt.visible = false;
        field.visible = false;
        if (!still && !restart)
          flash = clock.play(function* (context) {
            field.visible = i === 0;
            bolt.visible = i === 1;
            if (bolt.visible) yield* context.wait(0.18);
            bolt.visible = false;
            incoming.setPosition(i === 0 ? 350 : 286, 237);
            incoming.visible = hit > 0 && enemy.value > 0;
            yield* context.wait(0.36);
            incoming.visible = false;
            field.visible = false;
          });

        return `${caption.value}. Hull ${hp.value}, energy ${charge.value}, rival ${enemy.value}.`;
      };
    }
  }
  const backend = new URLSearchParams(location.search).get('backend');
  const app = new Application({
    backend: { type: backend === 'webgl2' || backend === 'webgpu' ? backend : 'auto' },
    scenes: { Duel },
    canvas: { width: 960, height: 540, mount, pixelRatio: 1, sizing: new FixedResolutionCanvasSizing() },
  });
  signal.addEventListener(
    'abort',
    () => {
      void app.destroy();
    },
    { once: true },
  );
  await app.start(Duel);

  return { action, backend: app.backend.backendType };
};
