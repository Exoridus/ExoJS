/// <reference lib="dom" />
import type { Point, Reef } from './game.ts';
import { submarines, water } from './scene.ts';

export const hatch = (
  g: CanvasRenderingContext2D,
  reef: Reef,
  me: number,
  target: Point | undefined,
  t: number,
  gap: number,
  powered: boolean,
): void => {
  water(g, t);
  g.save();
  g.translate(500, 252);
  const light = powered ? '#93ffdb' : '#ff7162';

  const box = (x: number, y: number, w: number, h: number, color: string, r = 0): void => {
    g.fillStyle = color;
    g.beginPath();
    g.roundRect(x, y, w, h, r);
    g.fill();
  };

  const arc = (r: number, width: number, color: string, start = 0, end = Math.PI * 2): void => {
    g.beginPath();
    g.strokeStyle = color;
    g.lineWidth = width;
    g.arc(0, 0, r, start, end);
    g.stroke();
  };

  const glow = g.createRadialGradient(0, 0, 20, 0, 0, 300);
  glow.addColorStop(0, '#c7ffff');
  glow.addColorStop(0.35, '#38fbe6');
  glow.addColorStop(1, '#00ffe000');

  for (const sign of [-1, 1]) {
    g.save();
    g.scale(sign, 1);

    for (let i = 0; i < 3; i++) {
      const y = 95 + i * 25;
      box(125, y, 430, 23, '#041829', 8);
      box(125, y + 2, 430, 9, '#275167', 6);

      for (let x = 185; x < 500; x += 65) {
        box(x, y - 2, 11, 26, '#0e293d', 3);
      }
    }

    box(75, -86, 85, 291, '#06182a', 18);
    box(85, -48, 67, 228, '#143851', 12);
    box(133, -15, 6, 155, '#487686', 4);
    box(94, 147, 75, 60, '#0b273d', 9);
    g.restore();
  }

  box(-224, 189, 448, 21, '#041c32', 5);
  box(-194, 180, 388, 10, '#407182', 3);
  arc(76, 152, '#042037');

  for (let i = 0; i < 6; i++) {
    arc(18 + i * 19, 3, '#377b88');
  }

  g.fillStyle = glow;
  g.globalAlpha = gap;
  g.fillRect(-300, -300, 600, 600);
  g.globalAlpha = 1;
  g.save();
  g.beginPath();
  g.arc(0, 0, 125, 0, 7);
  g.clip();

  for (const side of [-1, 1]) {
    g.save();
    g.scale(side, 1);
    g.translate(1 + gap * 124, 0);
    box(0, -130, 130, 260, '#07213a');

    for (let y = -117; y < 120; y += 40) {
      box(5, y, 124, 37, '#28536a', 4);
      box(5, y, 124, 4, '#396d7d', 2);
      box(25, y + 9, 90, 20, '#153e58', 3);
    }

    box(1, -125, 16, 250, '#4e7582', 2);
    box(3, -120, 4, 240, '#13283a');

    for (let y = -124; y < 135; y += 24) {
      box(7, y, 9, 13, '#fbab53');
    }

    box(0, -34, 36, 68, '#071d31', 8);
    box(6, -26, 20, 52, '#1d4052', 5);
    box(10, -16, 5, 32, light, 2);
    g.restore();
  }

  g.restore();
  arc(139, 44, '#031427');
  arc(143, 31, '#326177');
  arc(148, 18, '#143550');
  arc(158, 4, '#578992');
  arc(120, 4, '#6fa7a7');

  for (let i = 0; i < 32; i++) {
    const a = (i * Math.PI) / 16;
    arc(142, 23, '#071f35', a, a + 0.036);
    arc(143, 5, '#72a1a1', a + 0.09, a + 0.13);
  }

  g.shadowColor = light;
  g.shadowBlur = 20;

  for (let i = 0; i < 4; i++) {
    arc(129, 6, light, 0.12 + (i * Math.PI) / 2, 1.45 + (i * Math.PI) / 2);
  }

  g.shadowBlur = 0;
  box(-65, -181, 130, 45, '#051c2f', 9);
  box(-55, -174, 110, 31, '#143a4e', 5);
  g.fillStyle = '#beeff2';
  g.font = 'bold 22px monospace';
  g.textAlign = 'center';
  g.fillText('L O C K', 0, -151);
  g.translate(255, 87);
  box(-36, -46, 72, 100, '#031528', 10);
  box(-31, -41, 62, 87, '#235266', 9);
  box(-22, -17, 44, 55, '#052239', 6);
  box(-15, powered ? -11 : 13, 30, 19, light, 4);
  g.shadowColor = light;
  g.shadowBlur = 17;
  box(-18, -31, 36, 6, light, 3);
  g.restore();
  submarines(g, reef, me, target, t);
};
