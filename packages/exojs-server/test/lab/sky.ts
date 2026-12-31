import { type Point, stars } from './schema.ts';

const tau = Math.PI * 2;

const fill = (g: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) => {
  g.beginPath();
  g.arc(x, y, r, 0, tau);
  g.fillStyle = color;
  g.fill();
};

const glow = (g: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) => {
  const grad = g.createRadialGradient(x, y, 0, x, y, r);
  grad.addColorStop(0, color);
  grad.addColorStop(1, 'transparent');
  g.fillStyle = grad;
  g.fillRect(x - r, y - r, 2 * r, 2 * r);
};

export const landscape = (g: CanvasRenderingContext2D, w: number, h: number) => {
  let seed = 705;

  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;

    return seed / 4294967296;
  };

  const wash = g.createLinearGradient(0, 0, 0, h);
  ['#0c1836', '#173866', '#365c82', '#eb9384', '#543c67'].forEach((c, i) => wash.addColorStop([0, 0.33, 0.62, 0.825, 1][i]!, c));
  g.fillStyle = wash;
  g.fillRect(0, 0, w, h);
  g.globalCompositeOperation = 'screen';

  for (let i = 0; i < 420; i++) {
    const t = i / 420;
    const x = t * w,
      y = h * (0.23 + 0.085 * Math.sin(6 * t) + 0.06 * Math.sin(13 * t));
    const beam = g.createLinearGradient(x, y - h * 0.28, x, y + h * 0.06);
    beam.addColorStop(0, 'transparent');
    beam.addColorStop(0.8, '#34dfb112');
    beam.addColorStop(1, 'transparent');
    g.strokeStyle = beam;
    g.lineWidth = w / 180;
    g.beginPath();
    g.moveTo(x, y + h * 0.06);
    g.lineTo(x + w * 0.07, y - h * 0.28);
    g.stroke();
  }

  for (let i = 0; i < (w * h) / 1150; i++) {
    const x = random() * w,
      y = random() * h * 0.77;
    g.globalAlpha = random() * 0.7 + 0.2;
    fill(g, x, y, random() ** 3 * 1.1 + 0.2, '#ddf5ff');
  }

  g.globalAlpha = 1;
  glow(g, w * 0.82, h * 0.72, h * 0.42, '#fea68780');
  g.globalCompositeOperation = 'source-over';

  for (let k = 0; k < 4; k++) {
    const color = ['#635477', '#423e68', '#232c4b', '#101e33'][k]!;
    g.beginPath();
    g.moveTo(0, h);

    for (let i = 0; i <= 300; i++) {
      const t = i / 300;
      const y =
        0.795 +
        k * 0.043 -
        0.095 * Math.abs(Math.cos(t * 3 + k * 0.8)) +
        0.039 * Math.sin(10 * t + 2 * k) +
        0.009 * Math.sin(90 * t) +
        random() * 0.009;
      g.lineTo(t * w, y * h);
    }

    g.lineTo(w, h);
    g.closePath();
    g.fillStyle = color;
    g.fill();
  }

  for (let i = 0; i < w * 0.5; i++) {
    const x = random() * w,
      base = h * (0.94 + 0.08 * Math.sin((x / w) * 4) + 0.04 * random()),
      height = h * (0.025 + random() * 0.089);
    g.fillStyle = '#0a182c';
    g.beginPath();
    g.moveTo(x, base - height);
    g.lineTo(x - height * 0.16, base + 3);
    g.lineTo(x + height * 0.16, base + 3);
    g.fill();
    g.fillRect(x - height * 0.15, base, height * 0.3, h - base);
  }

  const x = w * 0.79,
    y = h * 0.807,
    r = h * 0.019;
  g.fillStyle = '#121d31';
  g.fillRect(x - r, y, r * 2, h - y);
  g.beginPath();
  g.moveTo(x - r * 1.45, y);
  g.lineTo(x, y - r * 1.8);
  g.lineTo(x + r * 1.45, y);
  g.fill();
  g.fillStyle = '#ffd690';
  g.fillRect(x - r * 0.67, y + r * 0.24, r * 1.34, r * 0.86);
  g.globalCompositeOperation = 'screen';
  glow(g, x, y + r * 0.6, r * 5, '#ffb457cf');
  g.globalCompositeOperation = 'source-over';
};

export const constellation = (g: CanvasRenderingContext2D, w: number, h: number, progress: number, time: number) => {
  const light = '#ffdda0';
  g.beginPath();

  for (const [x, y] of stars.slice(0, progress)) {
    g.lineTo(x * w, y * h);
  }

  g.strokeStyle = '#ffdc98';
  g.lineWidth = 1.6;
  g.shadowColor = '#ffbf5b';
  g.shadowBlur = 8;
  g.stroke();
  g.shadowBlur = 0;
  stars.forEach(([u, v], i) => {
    const x = u * w,
      y = v * h,
      active = i === progress,
      r = active ? 17 : i < progress ? 10 : 5;

    if (active) {
      glow(g, x, y, 65, '#ffbd5190');
      g.strokeStyle = '#fff0c8aa';
      g.beginPath();
      g.arc(x, y, 24 + 3 * Math.sin(time / 310), 0, tau);
      g.stroke();
    }

    if (i < progress) {
      glow(g, x, y, 27, '#f8ae55ae');
    }

    g.fillStyle = i <= progress ? light : '#cadff7';
    g.beginPath();

    for (let k = 0; k < 8; k++) {
      const a = (k * tau) / 8,
        d = k % 2 ? r * 0.28 : r;
      g.lineTo(x + Math.sin(a) * d, y + Math.cos(a) * d);
    }

    g.closePath();
    g.fill();
    fill(g, x, y, r * 0.2, 'white');
  });
};

export const cell = (index: number, w: number, h: number): Point => {
  const d = Math.min(w, h) * 0.1;

  return [w / 2 + ((index % 8) - 3.5) * d, h / 2 + (Math.floor(index / 8) - 3.5) * d];
};

export const mosaic = (g: CanvasRenderingContext2D, w: number, h: number, values: number[]) => {
  g.fillStyle = '#07112899';
  g.fillRect(0, 0, w, h);
  const d = Math.min(w, h) * 0.1;
  values.forEach((value, i) => {
    const [x, y] = cell(i, w, h);
    g.fillStyle = value ? '#ffe19f' : '#729ecd42';
    g.beginPath();
    g.roundRect(x - d * 0.46, y - d * 0.46, d * 0.92, d * 0.92, 4);
    g.fill();
  });
};
