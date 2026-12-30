import { gates, occupied, type Point, type Reef } from './game.ts';

const circle = (ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string): void => {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
};

const backdrop = (): HTMLCanvasElement => {
  const canvas = document.createElement('canvas');
  canvas.width = 1600;
  canvas.height = 800;
  const g = canvas.getContext('2d')!;
  g.scale(1.6, 1.6);
  let seed = 73;
  const random = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const water = g.createRadialGradient(400, -130, 20, 440, 0, 640);
  water.addColorStop(0, '#52ded6');
  water.addColorStop(0.4, '#0c7589');
  water.addColorStop(0.8, '#0a3857');
  water.addColorStop(1, '#0a203d');
  g.fillStyle = water;
  g.fillRect(0, 0, 1000, 500);

  for (let i = 0; i < 60; i++) {
    const x = random() * 1250;
    g.fillStyle = 'rgba(151,255,242,0.023)';
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x + random() * 70, 0);
    g.lineTo(x - 180, 500);
    g.lineTo(x - 280, 500);
    g.fill();
  }

  for (let i = 0; i < 420; i++) {
    circle(g, random() * 1000, random() * 500, random() * 1.3, '#bafff940');
  }

  for (let layer = 0; layer < 3; layer++) {
    const ink = ['#0a3652aa', '#07243cee', '#06192b'][layer]!;
    g.fillStyle = ink;
    g.beginPath();
    g.moveTo(0, 500);

    for (let x = 0; x <= 1000; x += 5) {
      const edge = Math.pow(Math.abs(x - 500) / 500, 5);
      g.lineTo(x, 390 + layer * 49 - edge * (250 - layer * 82) + Math.sin(x * 0.027 + layer * 3) * 25 + random() * 10);
    }

    g.lineTo(1000, 500);
    g.fill();

    for (let i = 0; i < 75; i++) {
      const side = random() > 0.5 ? 1 : -1;
      const x = 500 + side * (245 + random() * 260);
      const h = (Math.abs(x - 500) - 245) * random() * (1.55 - layer * 0.38) + 30;

      for (let j = 0; j < 5; j++) {
        g.beginPath();
        g.moveTo(x, 500);
        const end = x + random() * 100 - 50;
        const y = 500 - h * random();
        g.bezierCurveTo(x - 35, 435, end + 40, y + 50, end, y);
        g.bezierCurveTo(end + 55, y + 55, x - 5, 435, x + 12, 500);
        g.fill();
      }
    }
  }

  for (let i = 0; i < 95; i++) {
    const x = random() * 1000;
    const y = 500 - random() * (20 + 90 * Math.pow(Math.abs(x - 500) / 500, 4));
    circle(g, x, y, random() * 3 + 1, i % 3 ? '#3ce5bd99' : '#ffb989');
  }

  return canvas;
};

const background = backdrop();
const colors = ['#ffc16a', '#70f4e4', '#f39aff', '#b5fa84'];

export const water = (g: CanvasRenderingContext2D, t: number): void => {
  g.setTransform(1.6, 0, 0, 1.6, 0, 0);
  g.drawImage(background, 0, 0, 1000, 500);

  for (let i = 0; i < 36; i++) {
    const x = 1000 - ((t * 26 + Math.sin(i * 12) * 62 + Math.floor(i / 12) * 386 + 110) % 1130);
    const y = 75 + Math.floor(i / 12) * 122 + Math.cos(i * 21 + t) * 17;
    g.fillStyle = '#06314480';
    g.beginPath();
    g.ellipse(x, y, 6, 2.4, 0, 0, Math.PI * 2);
    g.moveTo(x + 4, y);
    g.lineTo(x + 10, y - 4);
    g.lineTo(x + 10, y + 4);
    g.fill();
  }
};

export const paint = (
  g: CanvasRenderingContext2D,
  reef: Reef,
  me: number,
  target: Point | undefined,
  t: number,
  ghost?: Point,
  correcting = false,
): void => {
  water(g, t);
  const rings = gates[reef.pairs % gates.length]!;
  g.strokeStyle = '#b8ffe366';
  g.lineWidth = 1.5;
  g.setLineDash([3, 8]);
  g.beginPath();
  g.moveTo(...rings[0]);
  g.lineTo(...rings[1]);
  g.stroke();
  g.setLineDash([]);

  for (const [x, y] of rings) {
    const active = occupied(reef, [x, y]);
    g.save();
    g.translate(x, y);
    g.shadowColor = active ? '#64ffd0' : '#ffcf74';
    g.shadowBlur = 22;
    g.strokeStyle = g.shadowColor;
    g.lineWidth = 3;
    circle(g, 0, 0, 43, active ? '#67ffd04d' : '#ffeea218');
    g.stroke();
    g.lineWidth = 1;
    circle(g, 0, 0, 50 + Math.sin(t * 3) * 3, 'transparent');
    g.stroke();
    g.lineWidth = 6;
    g.beginPath();
    g.arc(0, 0, 56, -Math.PI / 2, (Math.PI * 2 * reef.charge) / 30 - Math.PI / 2);
    g.stroke();

    if (!active) {
      g.rotate(t * 0.6);
      g.strokeRect(-7, -7, 14, 14);
    }

    g.restore();
  }

  submarines(g, reef, me, target, t, ghost, correcting);
};

export const submarines = (
  g: CanvasRenderingContext2D,
  reef: Reef,
  me: number,
  target: Point | undefined,
  t: number,
  ghost?: Point,
  correcting = false,
): void => {
  for (const {
    id,
    position: [x, y],
  } of reef.divers) {
    const mine = me === id;
    const color = colors[(id - 1) % 4]!;
    g.save();

    if (mine && ghost && Math.hypot(ghost[0] - x, ghost[1] - y) > 2) {
      g.strokeStyle = correcting ? '#ff8e88' : '#c8fff4';
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(...ghost);
      g.stroke();
      g.setLineDash([5, 4]);
      g.beginPath();
      g.ellipse(...ghost, 23, 14, 0, 0, Math.PI * 2);
      g.stroke();
      g.setLineDash([]);
    }

    if (mine && correcting) {
      g.lineWidth = 3;
      g.strokeStyle = '#ff9189';
      circle(g, x, y, 34 + Math.sin(t * 14) * 4, '#fa665425');
      g.stroke();
    }

    if (mine && target && Math.hypot(target[0] - x, target[1] - y) > 10) {
      g.strokeStyle = '#ffffff88';
      g.setLineDash([2, 6]);
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(...target);
      g.stroke();
      g.setLineDash([]);
      circle(g, ...target, 4, 'white');
    }

    g.translate(x, y + Math.sin(t * 3 + id) * 1.5);
    g.textAlign = 'center';
    g.fillStyle = 'white';
    g.font = g.canvas.clientWidth < 600 ? 'bold 29px system-ui' : 'bold 15px system-ui';
    g.fillText(mine ? 'YOU' : `P${id}`, 0, y < 60 ? 45 : -24);
    g.scale(x < 500 ? 1 : -1, 1);

    for (let j = 0; j < 6; j++) {
      const a = (t * 0.6 + j / 6) % 1;
      circle(g, -26 - a * 22, -a * 32 + Math.sin(a * 20) * 3, 1 + a * 2, '#acffff88');
    }

    g.fillStyle = '#0c243b';
    g.fillRect(-28, -7, 16, 14);
    g.fillStyle = color;
    g.fillRect(-30, -9, 5, 18);
    g.fillRect(-8, -18, 11, 12);
    g.shadowColor = color;
    g.shadowBlur = 15;
    g.beginPath();
    g.ellipse(0, 0, 23, 14, 0, 0, Math.PI * 2);
    g.fill();
    g.shadowBlur = 0;
    circle(g, 8, -2, 10, '#09223d');
    circle(g, 8, -2, 7, '#2388ae');
    circle(g, 10, -5, 3, '#cdffff');
    circle(g, -11, 0, 3, '#0a3b54');
    circle(g, 22, 3, 3, '#fffac8');
    g.restore();
  }
};
