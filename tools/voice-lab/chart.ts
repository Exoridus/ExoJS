import { routes, radius, type Mission } from './mission.ts';
import type { Pilot } from './world.ts';
import { type Point, range } from './relevance.ts';

// Paint the bathymetry and the facets of the two ice shelves once.
function inlet() {
  const map = document.createElement('canvas');
  map.width = 1200;
  map.height = 900;
  const g = map.getContext('2d')!;

  g.translate(100, 190);
  let seed = 745;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const water = g.createLinearGradient(170, 0, 690, 490);
  water.addColorStop(0, '#1c697c');
  water.addColorStop(0.52, '#103b59');
  water.addColorStop(1, '#165e77');
  g.fillStyle = water;
  g.fillRect(-100, -190, 1200, 900);
  for (let i = 0; i < 9800; i++) {
    const x = random() * 1200 - 100,
      y = random() * 900 - 190;
    g.fillStyle = i % 3 ? '#8dd7d51a' : '#092e4d35';
    g.fillRect(x, y, random() * 10 + 1, random() * 1.2 + 0.4);
  }
  g.lineWidth = 0.6;
  g.strokeStyle = '#c1ffff1c';
  for (let i = -1; i < 12; i++) {
    g.beginPath();
    g.moveTo(i * 100, -190);
    g.lineTo(i * 100, 710);
    g.moveTo(-100, i * 100);
    g.lineTo(1100, i * 100);
    g.stroke();
  }
  function floe(x: number, y: number, rx: number, ry: number, depth: number, n: number) {
    const points = Array.from({ length: n }, (_, i) => {
      const a = (i * 2 * Math.PI) / n;
      const r = 0.73 + random() * 0.34;
      return [x + rx * r * Math.cos(a), y + ry * r * Math.sin(a)] as const;
    });
    function path(scale: number, offset: number) {
      g.beginPath();
      for (const [u, v] of points) g.lineTo(x + (u - x) * scale, y + (v - y) * scale + offset);
      g.closePath();
    }
    if (rx > 48) {
      for (let j = 7; j; j--) {
        path(1 + j * 0.077, depth);
        g.fillStyle = '#57ecc813';
        g.fill();
        g.strokeStyle = '#83edda32';
        g.stroke();
      }
    }
    path(1.09, depth + 2);
    g.fillStyle = '#062d486b';
    g.fill();
    path(1, depth);
    g.fillStyle = '#36bed0';
    g.fill();
    g.strokeStyle = '#b8faff';
    g.stroke();
    for (const [i, [u, v]] of points.entries()) {
      const [a, b] = points[(i + 1) % n]!;
      g.beginPath();
      g.moveTo(u, v);
      g.lineTo(a, b);
      g.lineTo(a, b + depth);
      g.lineTo(u, v + depth);
      g.closePath();
      g.fillStyle = ['#7dd4e0', '#4497bf', '#61bdd7', '#3283ae'][i % 4]!;
      g.fill();
    }
    path(1, 0);
    g.fillStyle = '#dbf6f7';
    g.fill();
    path(0.81, -2);
    g.fillStyle = '#f8feff';
    g.fill();
    if (rx > 48) {
      for (let i = 0; i < 10; i++) {
        const a = x + (random() - 0.5) * rx,
          b = y + (random() - 0.5) * ry;
        g.fillStyle = '#acdbeac2';
        g.beginPath();
        g.moveTo(a - 14, b + 5);
        g.lineTo(a, b - 9);
        g.lineTo(a + 12, b + 3);
        g.closePath();
        g.fill();
        g.fillStyle = '#87bfdb';
        g.beginPath();
        g.moveTo(a, b - 9);
        g.lineTo(a + 4, b + 4);
        g.lineTo(a + 12, b + 3);
        g.closePath();
        g.fill();
      }
    }
  }
  for (const [x, y, a, b] of [
    [0, 0, 150, 163],
    [185, -60, 140, 105],
    [625, -66, 206, 113],
    [1030, -8, 140, 162],
    [40, 565, 165, 146],
    [390, 629, 282, 133],
    [961, 588, 237, 157],
  ] as const) {
    floe(x, y, a, b, 15, 24);
    for (let i = 0; i < 23; i++) {
      const angle = Math.PI * random() * 2;
      const size = random() ** 3 * 16 + 1;
      floe(
        x + a * (1 + random() * 0.5) * Math.cos(angle),
        y + b * (1 + random() * 0.42) * Math.sin(angle),
        size,
        size * 0.65,
        size * 0.18,
        6,
      );
    }
  }
  return map;
}

function vessel(g: CanvasRenderingContext2D, p: Pilot, self: boolean, angle: number) {
  const color = p.team === 'Ice' ? '#65ffe5' : '#ff9977';
  g.save();
  g.fillStyle = '#06283d91';
  g.beginPath();
  g.ellipse(2, 5, 21, 10, angle, 0, Math.PI * 2);
  g.fill();
  if (p.beacon) {
    g.fillStyle = color;
    g.beginPath();
    g.ellipse(0, 2, 13, 6, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#0c3540';
    g.fillRect(-6, -14, 12, 16);
    g.fillStyle = color;
    g.fillRect(-6, -9, 12, 5);
    g.fillRect(-2, -24, 4, 10);
    g.fillStyle = 'white';
    g.fillRect(-3, -25, 6, 5);
  } else {
    g.rotate(angle);
    g.lineWidth = 2;
    g.strokeStyle = 'white';
    g.fillStyle = self ? '#ff733c' : color;
    g.beginPath();
    g.moveTo(-19, -8);
    g.lineTo(8, -9);
    g.lineTo(24, 0);
    g.lineTo(8, 9);
    g.lineTo(-19, 8);
    g.closePath();
    g.fill();
    g.stroke();
    g.fillStyle = '#173746';
    g.fillRect(-14, -6, 19, 12);
    g.fillRect(-24, -4, 6, 8);
    g.fillStyle = '#f4f4e3';
    g.fillRect(-9, -5, 10, 10);
    g.fillStyle = '#6eb6c5';
    g.fillRect(-1, -4, 2, 8);
  }
  g.restore();
}

export function chart(canvas: HTMLCanvasElement, move: (p: Point) => void) {
  const g = canvas.getContext('2d')!;
  const sea = inlet();
  let scale = 1,
    left = 0,
    top = 0;
  let target: Point | undefined;
  const keys = new Set<string>();
  const trail: Point[] = [];
  let angle = -0.2;
  const steer = (point: Point) => {
    target = point;
    move(point);
  };
  canvas.onpointerdown = e => {
    canvas.focus();
    steer({ x: (e.offsetX - left) / scale, y: (e.offsetY - top) / scale });
  };
  window.addEventListener('keydown', e => {
    if (e.target instanceof HTMLSelectElement || !e.key.startsWith('Arrow')) return;
    keys.add(e.key);
    e.preventDefault();
  });
  window.addEventListener('keyup', e => keys.delete(e.key));
  window.addEventListener('blur', () => keys.clear());
  return (pilots: Pilot[], key: string, level: (key: string) => number, mission: Mission | undefined, listening: boolean) => {
    const self = pilots.find(p => p.key === key);
    const w = canvas.clientWidth,
      h = canvas.clientHeight,
      dpr = Math.min(devicePixelRatio, 2);
    const t = performance.now() / 1000;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    scale = Math.max(w / 1100, h / 870, Math.min(w / 900, h / 485));
    const camera = (extent: number, at: number, bound: number) =>
      Math.min(Math.max(0, bound - extent), Math.max(0, at - extent / 2)) + Math.min(0, (bound - extent) / 2);
    left = -camera(w / scale, self?.x ?? 500, 1000) * scale;
    top = -camera(h / scale, self?.y ?? 260, 520) * scale;
    g.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * left, dpr * top);
    g.drawImage(sea, -100, -190, 1200, 900);
    if (!self) return;
    if (keys.size) {
      const offset = (plus: string, minus: string) => 35 * (Number(keys.has('Arrow' + plus)) - Number(keys.has('Arrow' + minus)));
      steer({ x: self.x + offset('Right', 'Left'), y: self.y + offset('Down', 'Up') });
    }
    const last = trail.at(-1);
    if (!last || Math.hypot(self.x - last.x, self.y - last.y) > 2) {
      if (last) angle = Math.atan2(self.y - last.y, self.x - last.x);
      trail.push(self);
      if (trail.length > 22) trail.shift();
    } else if (trail.length > 1) trail.shift();
    for (const [i, p] of trail.entries()) {
      g.fillStyle = 'rgba(197,251,255,' + i / 50 + ')';
      g.beginPath();
      g.arc(p.x, p.y, 3 + i * 0.25, 0, Math.PI * 2);
      g.fill();
    }
    function circle(radius: number, color: string, width = 1) {
      g.beginPath();
      g.arc(self!.x, self!.y, radius, 0, Math.PI * 2);
      g.strokeStyle = color;
      g.lineWidth = width / scale;
      g.stroke();
    }
    if (listening) {
      g.setLineDash([4 / scale, 7 / scale]);
      circle(range.exit, '#befff792');
      g.setLineDash([]);
      circle(range.enter, '#87ffe6', 1.8);
      g.fillStyle = '#4cf7cc13';
      g.fill();
      circle((range.enter * (t % 3)) / 3, '#acfadd35');
    }
    const route = mission && routes[mission.stage];
    if (route && mission) {
      const role = mission.lead === key ? 0 : 1;
      for (const [i, p] of route.entries()) {
        const color = mission.lit[i] ? '#8cffb8' : i ? '#86deff' : '#ffce61';
        const selected = role === i;
        const x = p.x * scale + left,
          y = p.y * scale + top;
        const cx = Math.max(37, Math.min(w - 37, x)),
          cy = Math.max(52, Math.min(h - 70, y));
        g.save();
        if (x !== cx || y !== cy) {
          if (selected) {
            g.translate((cx - left) / scale, (cy - top) / scale);
            g.scale(1 / scale, 1 / scale);
            g.rotate(Math.atan2(y - cy, x - cx));
            g.fillStyle = color;
            g.beginPath();
            g.moveTo(12, 0);
            g.lineTo(-8, -10);
            g.lineTo(-3, 0);
            g.lineTo(-8, 10);
            g.fill();
          }
          g.restore();
          continue;
        }
        g.translate(p.x, p.y);
        g.fillStyle = color + '24';
        g.strokeStyle = color;
        g.lineWidth = (selected ? 3 : 1.6) / scale;
        g.setLineDash(selected ? [] : [5, 5]);
        g.beginPath();
        g.arc(0, 0, radius, 0, Math.PI * 2);
        g.fill();
        g.stroke();
        g.setLineDash([]);
        g.lineWidth = 1 / scale;
        g.globalAlpha = 0.55;
        g.beginPath();
        g.arc(0, 0, radius + 5 + 3 * Math.sin(t * 4), 0, Math.PI * 2);
        g.stroke();
        g.globalAlpha = 1;
        if (!mission.lit[i]) {
          g.scale(1 / scale, 1 / scale);
          g.fillStyle = color;
          g.beginPath();
          g.moveTo(0, -14);
          g.lineTo(9, 0);
          g.lineTo(0, 14);
          g.lineTo(-9, 0);
          g.fill();
          g.fillStyle = '#15364a';
          g.fillRect(-2, -4, 4, 8);
          g.font = 'bold 11px system-ui';
          g.textAlign = 'center';
          g.fillStyle = color;
          g.fillText(i ? 'WING' : 'LEAD', 0, -radius * scale - 15);
        }
        g.restore();
      }
    }
    if (mission && !route) {
      for (let i = 0; i < 60; i++) {
        g.fillStyle = i % 2 ? '#ffcd68' : '#74ffde';
        g.fillRect((i * 71) % 1000, (i * 143 + t * 39) % 520, 4, 6);
      }
    }
    if (target && Math.hypot(target.x - self.x, target.y - self.y) > 12) {
      g.setLineDash([2, 6]);
      g.lineWidth = 2;
      g.strokeStyle = '#ffdaac';
      g.beginPath();
      g.moveTo(self.x, self.y);
      g.lineTo(target.x, target.y);
      g.stroke();
      g.setLineDash([]);
    }
    const labels: { x: number; y: number; width: number }[] = [];
    for (const p of [self, ...pilots.filter(other => other !== self)]) {
      const value = level(p.key);
      const own = p === self;
      if (value >= 0 && !own) {
        g.strokeStyle = '#8fffd9aa';
        g.setLineDash([3, 5]);
        g.beginPath();
        g.moveTo(self.x, self.y);
        g.lineTo(p.x, p.y);
        g.stroke();
        g.setLineDash([]);
      }
      g.save();
      g.translate(p.x, p.y);
      const zoom = Math.max(0.76, 1 / scale);
      g.scale(zoom, zoom);
      if (value > 0.0003) {
        g.lineWidth = 2;
        g.strokeStyle = '#9fffd9';
        g.beginPath();
        g.arc(0, 0, 28 + Math.sin(7 * t) * 3, 0, Math.PI * 2);
        g.stroke();
      }
      vessel(g, p, own, own ? angle : Math.PI * 0.82);
      g.font = 'bold 13px system-ui';
      const px = p.x * scale + left,
        py = p.y * scale + top;
      const text = own
        ? 'You'
        : (px < 0 ? '‹  ' : '') + p.name + '  ·  ' + Math.round(Math.hypot(self.x - p.x, self.y - p.y)) + ' m' + (px > w ? '  ›' : '');
      const width = g.measureText(text).width + 26;
      const size = scale * zoom;
      const x = Math.max(4 + (width * size) / 2, Math.min(w - 4 - (width * size) / 2, px));
      const sx = (x - px) / size;
      const sy =
        [-48, 42, -80, 74, -112, 106].find(
          y =>
            py + y * size > 15 &&
            py + y * size < h - 52 &&
            !labels.some(l => Math.abs(l.x - x) < ((l.width + width) * size) / 2 + 4 && Math.abs(l.y - py - y * size) < 28 * size),
        ) ?? -48;
      labels.push({ x, y: py + sy * size, width });
      g.fillStyle = own ? '#fff5db' : '#07263bf2';
      g.beginPath();
      g.roundRect(sx - width / 2, sy - 13, width, 26, 6);
      g.fill();
      g.fillStyle = own ? '#133648' : '#f2ffff';
      g.textAlign = 'center';
      g.fillText(text, sx + 5, sy + 4);
      g.fillStyle = own ? '#ff7134' : value > 0.0003 ? '#6bfbc3' : value >= 0 ? '#ebd096' : '#748d9c';
      g.beginPath();
      g.arc(sx - width / 2 + 10, sy, 3, 0, 2 * Math.PI);
      g.fill();
      g.restore();
    }
  };
}
