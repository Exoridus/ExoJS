import { connect, SessionClient } from '../../src/client.ts';
import { type Point, schema, stars } from './schema.ts';
import { cell, constellation, landscape, mosaic } from './sky.ts';

const board = location.pathname === '/board';
const query = new URLSearchParams(location.search);
const canvas = document.querySelector('canvas')!;
const g = canvas.getContext('2d')!;
const sky = document.createElement('canvas');
const message = document.querySelector('#prompt')!;
const readout = document.querySelector('output')!;
const status = document.querySelector('small')!;

if (board) {
  document.querySelector('h1')!.textContent = 'Shared mosaic';
  const link = document.querySelector('a')!;
  link.href = '/';
  link.textContent = 'Night Signal';
  canvas.setAttribute('aria-label', 'Paint shared tiles. Use arrow keys and Enter.');
}

const ticket = (await fetch('/ticket', { method: 'POST' }).then(r => r.json())) as { credential: string; hash?: number[] };
const endpoint = `https://${location.host}/session`;
const wire = await connect({
  ...(ticket.hash && !query.has('ws')
    ? {
        webTransport: query.has('blocked') ? 'https://127.0.0.1:18991/session' : endpoint,
        hashes: [{ algorithm: 'sha-256', value: Uint8Array.from(ticket.hash) }],
      }
    : {}),
  webSocket: `ws://${location.host}/session`,
  fallback: () => {
    document.body.dataset.fallback = 'true';
  },
});
const client = await SessionClient.join(wire, schema, { session: board ? 'board' : 'stars', credential: ticket.credential });
document.body.dataset.profile = client.profile;
status.textContent = client.profile === 'h3' ? 'WebTransport · HTTP/3' : 'WebSocket · ordered';
const peers = new Map<string, { point: Point; at: number }>();
let w = 0,
  h = 0,
  selection = -1,
  previous = 0;

const update = () => {
  const count = board ? client.view.reduce((a, b) => a + b, 0) : client.view[0]!;
  document.body.dataset.revision = String(client.revision);
  readout.textContent = `${count} / ${board ? 64 : 7}`;
  message.textContent = board
    ? 'Tap a tile to paint together.'
    : count === 7
      ? 'Constellation complete. Tap to play again.'
      : 'Follow the golden star to trace the constellation.';
};

update();

client.onView = (_, lane) => {
  update();

  if (lane === 'independent') {
    document.body.dataset.read = 'true';
  }
};

client.onSample = (id, point) => {
  peers.set(id, { point, at: performance.now() });
  document.body.dataset.peer = 'true';
};

client.onResult = (_, result) => {
  if (result === 'conflict') {
    message.textContent = 'Another player moved first. Try the next light.';
  }

  if (result === 'late') {
    message.textContent = 'That move arrived late. Try again.';
    client.ping();
  }
};

client.onDrain = () => {
  message.textContent = 'Server restarting…';
};

const clock = setInterval(() => client.ping(), 1500);

client.onClose = () => {
  clearInterval(clock);
  status.textContent = 'Disconnected';
  message.textContent = 'Reload to join again.';
};

client.read();

const position = (i: number): Point => (board ? cell(i, w, h) : [stars[i]![0] * w, stars[i]![1] * h]);

const render = (time: number) => {
  if (canvas.clientWidth !== w || canvas.clientHeight !== h) {
    w = canvas.clientWidth;
    h = canvas.clientHeight;
    const scale = Math.min(2, devicePixelRatio);
    sky.width = canvas.width = w * scale;
    sky.height = canvas.height = h * scale;
    g.setTransform(scale, 0, 0, scale, 0, 0);
    const bg = sky.getContext('2d')!;
    bg.scale(scale, scale);
    landscape(bg, w, h);
  }

  g.drawImage(sky, 0, 0, w, h);

  if (board) {
    mosaic(g, w, h, client.view);
  } else {
    constellation(g, w, h, client.view[0]!, time);
  }

  for (const [id, p] of peers) {
    if (time - p.at > 1700) {
      peers.delete(id);
      continue;
    }

    const [u, v] = p.point,
      x = u * w,
      y = v * h;
    g.fillStyle = '#8effdd';
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + 17, y + 11);
    g.lineTo(x + 9, y + 13);
    g.lineTo(x + 6, y + 20);
    g.fill();
  }

  if (selection >= 0) {
    const [x, y] = position(selection);
    g.strokeStyle = 'white';
    g.strokeRect(x - 16, y - 16, 32, 32);
  }

  requestAnimationFrame(render);
};

requestAnimationFrame(render);

const sample = (e: PointerEvent) => {
  const now = performance.now();

  if (now - previous < 40 || !w || !h) {
    return;
  }

  previous = now;
  client.sample([Math.max(0, Math.min(1, e.offsetX / w)), Math.max(0, Math.min(1, e.offsetY / h))]);
};

canvas.onpointermove = sample;

canvas.onpointerdown = e => {
  sample(e);
  selection = -1;

  if (!board && client.view[0] === 7) {
    client.action(7);

    return;
  }

  const size = Math.min(w, h) * 0.05;

  for (let i = 0; i < (board ? 64 : 7); i++) {
    const [x, y] = position(i);

    if (board ? Math.max(Math.abs(x - e.offsetX), Math.abs(y - e.offsetY)) < size : Math.hypot(x - e.offsetX, y - e.offsetY) < 30) {
      client.action(i);

      return;
    }
  }
};

canvas.onkeydown = e => {
  const length = board ? 64 : 7;

  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    client.action(!board && client.view[0] === 7 ? 7 : Math.max(selection, 0));

    return;
  }

  const step = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: board ? -8 : -1, ArrowDown: board ? 8 : 1 } as Record<string, number>)[e.key];

  if (step) {
    e.preventDefault();
    selection = (selection + length + step) % length;
  }
};

canvas.onfocus = () => {
  selection = 0;
};

canvas.onblur = () => {
  selection = -1;
};

window.addEventListener('pagehide', () => client.close());
