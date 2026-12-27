/// <reference lib="dom" />
import { NetworkClient, NetworkPrediction, WebSocketConnection } from '@codexo/exojs/network';

import { distance, type Helm, mission, pilot, type Point, type Reef, swim } from './game.ts';
import { LabLink } from './link.ts';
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

const connect = () => {
  const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/play`);
  const link = new LabLink(new WebSocketConnection(socket));
  const client = new NetworkClient(link, mission);

  return { link, client, prediction: new NetworkPrediction(client, pilot) };
};

let { link, client, prediction } = connect();
let target: Point | undefined;
let boost = false;
let predicted = true;
let lastChange = 0;
let correction = 0;
let probe: { start: number; origin: Point; on?: number; off?: number } | undefined;

const startProbe = (): void => {
  const origin = prediction.current;
  const snapshot = client.latest;

  if (origin && snapshot && !distance(origin, pilot.select(snapshot.value, client.id)) && !distance(origin, prediction.visible!)) {
    probe = { start: performance.now(), origin };
  }
};

element('mode').onclick = () => {
  predicted = !predicted;
  element('mode').setAttribute('aria-pressed', String(predicted));
  element('mode').textContent = predicted ? 'Prediction on' : 'Prediction off';
};

element('boost').onclick = () => {
  if (prediction.current) {
    startProbe();
    const [x, y] = prediction.current;
    target = [x < 500 ? 950 : 50, y];
    boost = true;
  }
};

const keys = new Set<string>();
let last = performance.now();
let heartbeat = 0;
let cursor = 0;

const steer = (event: PointerEvent): void => {
  const r = canvas.getBoundingClientRect();

  if (!r.width || !r.height) {
    return;
  }

  startProbe();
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

    if (!keys.size) {
      startProbe();
    }

    keys.add(key);
  }
};

window.onkeyup = event => {
  keys.delete(event.key.toLowerCase());
};

window.onblur = () => keys.clear();
window.onpagehide = () => prediction.close();

element('leave').onclick = () => {
  if (client.state === 'closed') {
    ({ link, client, prediction } = connect());
    last = performance.now();
    cursor = 0;
    heartbeat = 0;
  } else {
    prediction.close();
  }

  lastChange = correction = 0;
  probe = undefined;
  boost = false;
  target = undefined;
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
  link.delay = setting('delay');
  link.jitter = setting('jitter');
  link.advance(ms);
  const previous = client.latest;
  prediction.advance(ms, (position): Helm | undefined => {
    const [x, y] = position;
    const dx = down('d', 'right') - down('a', 'left');
    const dy = down('s', 'down') - down('w', 'up');

    if (!boost && (dx || dy)) {
      target = [Math.max(0, Math.min(1000, x + 32 * dx)), Math.max(0, Math.min(500, y + 32 * dy))];
    }

    const goal = target ?? position;

    if ((!boost && !distance(position, swim(position, goal)) && now < heartbeat) || link.drop(setting('loss'))) {
      return undefined;
    }

    heartbeat = now + 500;
    const command = { target: goal, boost };
    boost = false;

    return command;
  });
  link.advance(0);
  const state = client.latest;
  const visible = prediction.visible;

  if (state !== previous && prediction.correction > 0) {
    lastChange = now;
    correction = prediction.correction;
  }

  const closed = client.state === 'closed';
  const label = closed ? 'Reconnect' : 'Disconnect';

  if (element('leave').textContent !== label) {
    element('leave').textContent = label;
  }

  element('boost').toggleAttribute('disabled', !visible);

  if (state && visible && !closed) {
    cursor = Math.max(state.tick - 4, Math.min(state.tick, cursor + (ms * client.tickRate) / 1000));
    const reef = client.sample(cursor, mix)!;
    const confirmed = pilot.select(state.value, client.id);
    const local = predicted ? visible : confirmed;
    const ghost = predicted ? confirmed : visible;
    const divers = reef.divers.filter(d => d.id !== client.id);
    divers.push({ id: client.id, position: local });
    const correcting = correction > 0 && now - lastChange < 2000;
    paint(ctx, { ...state.value, divers }, client.id, target, now / 1000, ghost, correcting);

    if (probe) {
      const elapsed = Math.round(performance.now() - probe.start);

      if (distance(probe.origin, visible) > 0) {
        probe.on ??= elapsed;
      }

      if (distance(probe.origin, confirmed) > 0) {
        probe.off ??= elapsed;
      }
    }

    canvas.dataset.settled = String(
      !distance(confirmed, local) && !distance(confirmed, visible) && !distance(confirmed, swim(confirmed, target ?? confirmed)),
    );
    element('response').textContent = `On ${probe?.on ?? '–'} ms  /  Off ${probe?.off ?? '–'} ms`;
    element('correction').textContent = correcting ? `Boost denied · −${correction.toFixed(1)} u` : `Last fix ${correction.toFixed(1)} u`;
    element('correction').classList.toggle('alert', correcting);
    element('latency').textContent =
      `Ack RTT ${prediction.rttMs === undefined ? '–' : Math.round(prediction.rttMs)} ms · Replay ${prediction.replayed} · Pending ${prediction.pending}`;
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
    element('latency').textContent = '';
    element('response').textContent = '';
    element('correction').textContent = '';
    paint(ctx, { pairs: 0, charge: 0, divers: [] }, 0, undefined, now / 1000);
  }

  element('sim').textContent =
    `${link.waiting} delayed · ${link.dropped} dropped · ${prediction.stalls} stalled · ${link.bufferedBytes} B buffered · ${client.stale} stale snapshots`;
  requestAnimationFrame(update);
};

requestAnimationFrame(update);
