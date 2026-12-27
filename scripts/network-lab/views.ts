/// <reference lib="dom" />
import { MemoryConnection, NetworkClient, NetworkPrediction, NetworkReplica, WebSocketConnection } from '@codexo/exojs/network';

import { mission, mix, pilot, type Point } from './game.ts';
import { hatch } from './hatch.ts';
import { LabLink } from './link.ts';
import { schema, station } from './lock.ts';

declare const sources: Record<string, string>;
const transport = document.querySelector<HTMLSelectElement>('#transport')!;
const delay = document.querySelector('input')!;
const views = document.querySelector('#views')!;
const join = document.querySelector<HTMLButtonElement>('#join')!;
const race = document.querySelector<HTMLButtonElement>('#race')!;
const file = document.querySelector<HTMLSelectElement>('#file')!;

for (const name of Object.keys(sources)) {
  file.add(new Option(name, name));
}

const show = (): void => {
  document.querySelector('code')!.textContent = sources[file.value]!;
};

file.onchange = show;
show();
let host: ReturnType<typeof station> | undefined;
let room = '';

const connect = () => {
  if (host) {
    const [a, b] = MemoryConnection.pair();
    host.server.accept(b);

    return a;
  }

  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';

  return new WebSocketConnection(new WebSocket(`${scheme}://${location.host}/lock/${room}`));
};

const panel = (letter: string) => {
  const view = document.querySelector('template')!.content.querySelector('article')!.cloneNode(true) as HTMLElement;
  views.append(view);
  const canvas = view.querySelector('canvas')!;
  const g = canvas.getContext('2d', { alpha: false })!;
  canvas.setAttribute('aria-label', `Steer pilot ${letter}`);
  const status = view.querySelector('output')!;
  const leave = view.querySelector<HTMLButtonElement>('.leave')!;
  const gate = view.querySelector<HTMLButtonElement>('.door')!;
  const power = view.querySelector<HTMLButtonElement>('.power')!;
  const log = view.querySelector('aside')!;
  const [doorText, powerText] = Array.from(view.querySelectorAll('b'));
  view.querySelector('strong')!.textContent = `Pilot ${letter}`;
  let target: Point | undefined;
  let gap = 0,
    cursor = 0;
  let door = 0,
    breaker = 0,
    open = false,
    powered = false;

  const report = (message: string, error = false): void => {
    log.textContent = message;
    log.dataset.error = String(error);
  };

  const start = () => {
    const link = new LabLink(connect());
    const replica = new NetworkReplica(schema);
    const client = new NetworkClient(link, mission, { replication: replica });
    const prediction = new NetworkPrediction(client, pilot);
    door = breaker = cursor = gap = 0;
    open = powered = false;
    target = undefined;
    doorText!.textContent = powerText!.textContent = 'Syncing…';
    report('Waiting for server');
    replica.observe((id, object) => {
      if (!object) {
        return;
      }

      const { state, revision } = object;

      if (state.kind === 'door') {
        if (!door) {
          gap = Number(state.isOpen);
        }

        door = id;
        open = state.isOpen;
        doorText!.textContent = `Door ${open ? 'open' : 'closed'} · r${revision}`;
        gate.textContent = open ? 'Close door' : 'Open door';
      } else {
        breaker = id;
        powered = state.powered;
        powerText!.textContent = `Power ${powered ? 'on' : 'off'} · r${revision}`;
        power.textContent = powered ? 'Cut power' : 'Restore power';
      }
    });

    return { link, replica, client, prediction };
  };

  let session = start();
  const close = (): void => session.prediction.close();

  leave.onclick = () => {
    if (session.client.state === 'closed') {
      session = start();
    } else {
      close();
    }
  };

  const toggle = (id: number): void => {
    const action = id === door ? 'door' : 'power';
    const sent = session.replica.request(id, 'toggle', result => {
      if (result === 'denied') {
        let reason = 'move closer';

        if (id === door && !powered) {
          reason = 'restore power first';
        }

        if (id === breaker && open) {
          reason = 'close the door first';
        }

        report(`Denied · ${reason}`, true);
      } else if (result === 'stale') {
        report('Stale · another request won', true);
      } else {
        report(`Server · ${action} ${result}`, result !== 'accepted');
      }
    });
    report(sent ? `Requested ${action} toggle…` : 'Request unavailable', !sent);
  };

  gate.onclick = () => toggle(door);
  power.onclick = () => toggle(breaker);

  canvas.onclick = e => {
    const r = canvas.getBoundingClientRect();
    target = [
      Math.max(0, Math.min(1000, Math.round(((e.clientX - r.left) * 1000) / r.width))),
      Math.max(0, Math.min(500, Math.round(((e.clientY - r.top) * 500) / r.height))),
    ];
  };

  canvas.onkeydown = e => {
    if (!e.key.startsWith('Arrow')) {
      return;
    }

    e.preventDefault();
    const [x, y] = target ?? session.prediction.current ?? [500, 250];
    target = [
      Math.max(30, Math.min(970, x + 60 * (Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')))),
      Math.max(35, Math.min(465, y + 60 * (Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp')))),
    ];
  };

  let prior = '';

  const update = (ms: number, now: number): void => {
    const { link, prediction, client } = session;
    link.delay = delay.valueAsNumber;
    link.advance(ms);
    prediction.advance(ms, state => ({ target: target ?? state, boost: false }));
    const snapshot = client.latest;
    const visible = prediction.visible;
    const offline = client.state === 'closed';
    const ready = !!(visible && snapshot && door && breaker);
    const phase = offline ? 'Offline' : ready ? 'Online' : 'Joining';

    if (prior !== phase) {
      prior = phase;
      leave.textContent = offline ? 'Reconnect' : 'Disconnect';
      gate.disabled = power.disabled = !ready;
      canvas.style.opacity = offline ? '0.26' : '1';

      if (offline) {
        doorText!.textContent = powerText!.textContent = '—';
        report(`Disconnected · ${client.reason ?? 'local state cleared'}`);
      }

      if (ready) {
        report(`Server synced · player ${client.id}`);
      }
    }

    const label = ready ? `P${client.id} · ${Math.round(prediction.rttMs ?? 0)} ms RTT` : phase;

    if (status.textContent !== label) {
      status.textContent = label;
    }

    if (!snapshot || !visible || !ready) {
      return;
    }

    cursor = Math.max(snapshot.tick - 4, Math.min(snapshot.tick, cursor + (ms * client.tickRate) / 1000));
    const remote = client.sample(cursor, mix)!;
    const divers = remote.divers.filter(d => d.id !== client.id);
    divers.push({ id: client.id, position: visible });
    gap += Math.sign(Number(open) - gap) * Math.min(ms / 420, Math.abs(Number(open) - gap));
    hatch(g, { ...remote, divers }, client.id, target, now / 1000, gap, powered);
  };

  return { update, close, gate };
};

const panels: Array<ReturnType<typeof panel>> = [];

const reset = (): void => {
  for (const p of panels) {
    p.close();
  }

  panels.length = 0;
  views.replaceChildren();
  host?.server.close();
  room = transport.value === 'ws' ? crypto.randomUUID() : '';
  host = transport.value === 'local' ? station(Date.now()) : undefined;
  panels.push(panel('A'), panel('B'));
  join.disabled = false;
};

join.onclick = () => {
  panels.push(panel('C'));
  join.disabled = true;
};

race.onclick = () => {
  panels[0]!.gate.click();
  panels[1]!.gate.click();
};

document.querySelector<HTMLButtonElement>('#reset')!.onclick = reset;

if (!['http:', 'https:'].includes(location.protocol)) {
  transport.value = 'local';
  transport.options[0]!.disabled = true;
}

transport.onchange = reset;

const describe = (): void => {
  document.querySelector('label span')!.textContent = `${delay.value} ms`;
};

delay.oninput = describe;
describe();
reset();
let last = performance.now();

const draw = (now: number): void => {
  const ms = Math.max(0, now - last);
  last = now;
  host?.advance(ms);

  for (const view of panels) {
    view.update(ms, now);
  }

  race.disabled = panels[0]!.gate.disabled || panels[1]!.gate.disabled;
  requestAnimationFrame(draw);
};

requestAnimationFrame(draw);
