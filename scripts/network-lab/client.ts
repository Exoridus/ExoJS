/// <reference lib="dom" />
import { NetworkClient, WebSocketConnection } from '@codexo/exojs/network';

import { type Point, protocol, type Reef } from './game.ts';
import { paint } from './scene.ts';

const canvas = document.querySelector('canvas')!;
const ctx = canvas.getContext('2d')!;
const element = (id: string): HTMLElement => document.getElementById(id)!;
const controls = Array.from(document.querySelectorAll('input'));

for (const input of controls) {
  const describe = (): void => {
    input.parentElement!.querySelector('output')!.value = input.value + (input.id === 'loss' ? '%' : ' ms');
  };

  input.oninput = describe;
  describe();
}

const setting = (id: string): number => (element(id) as HTMLInputElement).valueAsNumber;
const connect = (): WebSocketConnection =>
  new WebSocketConnection(new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/play`));
let wire = connect();
let client = new NetworkClient(wire, protocol);
let target: Point | undefined;
let dropped = 0;
let seed = 47;
const random = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
const pending: Array<{ at: number; value: Point }> = [];
const keys = new Set<string>();
let last = performance.now();
let sampleAt = 0;
let cursor = 0;

const steer = (event: PointerEvent): void => {
  const r = canvas.getBoundingClientRect();

  if (!r.width || !r.height) {
    return;
  }

  target = [
    Math.max(0, Math.min(1000, Math.round(((event.clientX - r.left) * 1000) / r.width))),
    Math.max(0, Math.min(500, Math.round(((event.clientY - r.top) * 500) / r.height))),
  ];
};

canvas.onpointerdown = steer;

canvas.onpointermove = event => {
  if (event.buttons === 1) {
    steer(event);
  }
};

window.onkeydown = event => {
  if (event.target instanceof HTMLInputElement) {
    return;
  }

  const key = event.key.toLowerCase();

  if (['w', 'a', 's', 'd', 'arrowleft', 'arrowright', 'arrowup', 'arrowdown'].includes(key)) {
    event.preventDefault();
    keys.add(key);
  }
};

window.onkeyup = event => {
  keys.delete(event.key.toLowerCase());
};

window.onblur = () => keys.clear();
window.onpagehide = () => client.close();

element('leave').onclick = () => {
  if (client.state === 'closed') {
    wire = connect();
    client = new NetworkClient(wire, protocol);
    last = performance.now();
    cursor = 0;
    dropped = 0;
  } else {
    client.close();
  }

  target = undefined;
  pending.length = 0;
  keys.clear();
};

const mix = (from: Reef, to: Reef, ratio: number): Reef => ({
  ...from,
  divers: from.divers.map(d => {
    const next = to.divers.find(p => p.id === d.id);

    if (!next) {
      return d;
    }

    const [x, y] = d.position;

    return { id: d.id, position: [x + (next.position[0] - x) * ratio, y + (next.position[1] - y) * ratio] };
  }),
});

const down = (key: string, arrow: string): number => Number(keys.has(key) || keys.has(`arrow${arrow}`));

const update = (now: number): void => {
  const ms = Math.max(0, now - last);
  last = now;
  client.poll(ms);
  const state = client.latest;
  const self = state?.value.divers.find(d => d.id === client.id);

  if (self && client.state === 'active' && now >= sampleAt) {
    sampleAt = now + 50;
    const [x, y] = self.position;
    const dx = down('d', 'right') - down('a', 'left');
    const dy = down('s', 'down') - down('w', 'up');

    if (dx || dy) {
      target = [Math.max(0, Math.min(1000, x + 32 * dx)), Math.max(0, Math.min(500, y + 32 * dy))];
    }

    if (random() * 100 < setting('loss')) {
      dropped++;
    } else {
      const delay = Math.max(0, setting('delay') + (random() * 2 - 1) * setting('jitter'));

      if (pending.length >= 20) {
        pending.shift();
        dropped++;
      }

      pending.push({ at: Math.max(now + delay, pending.at(-1)?.at ?? 0), value: target ?? self.position });
    }
  }

  while (pending[0] && pending[0].at <= now) {
    client.send(pending.shift()!.value);
  }

  const closed = client.state === 'closed';
  const label = closed ? 'Reconnect' : 'Disconnect';

  if (element('leave').textContent !== label) {
    element('leave').textContent = label;
  }

  if (state && !closed) {
    cursor = Math.max(state.tick - 4, Math.min(state.tick, cursor + (ms * client.tickRate) / 1000));
    const reef = client.sample(cursor, mix)!;
    paint(ctx, reef, client.id, target, now / 1000);
    const count = state.value.divers.length;
    element('status').textContent =
      `Pilot ${client.id}  ·  ${count}/4 online  ·  ${count < 2 ? 'Waiting for a partner' : state.value.charge ? 'Charging…' : 'Linked'}`;
    element('score').textContent =
      `${state.value.pairs} pair${state.value.pairs === 1 ? '' : 's'}  /  ${Math.round((state.value.charge / 30) * 100)}%`;
    element('stats').textContent = `Server ${state.tick} · View ${cursor.toFixed(1)} · Ack ${state.acknowledged}/${client.sequence}`;
  } else {
    element('status').textContent = closed ? `Offline · ${client.reason ?? 'disconnected'}` : 'Joining…';
    element('stats').textContent = '';
    element('score').textContent = '';
    paint(ctx, { pairs: 0, charge: 0, divers: [] }, 0, undefined, now / 1000);
  }

  element('sim').textContent =
    `${pending.length} pending · ${dropped} dropped · ${wire.bufferedBytes} B buffered · ${client.stale} stale snapshots`;
  requestAnimationFrame(update);
};

requestAnimationFrame(update);
