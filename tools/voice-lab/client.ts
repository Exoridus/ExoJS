import { connect, SessionClient } from '@codexo/exojs-server/client';
import type { Resume } from '@codexo/exojs-server';
import { routes, sail, type Mission } from './mission.ts';
import { schema, type Fleet, type Target, type Update } from './session.ts';
import { AudioInput, AudioSystem, getAudioContext } from '@codexo/exojs/audio';
import { Time } from '@codexo/exojs';
import { VoiceSession } from './VoiceSession.ts';
import type { Pilot } from './world.ts';
import { chart } from './chart.ts';
import type { Point } from './relevance.ts';

const button = (id: string) => document.querySelector<HTMLButtonElement>('#' + id)!;
const device = document.querySelector<HTMLSelectElement>('#device')!;
let mixer: AudioSystem | undefined;
const url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host;
const token = location.hash.slice(1);
history.replaceState(null, '', '/' + location.search);
let game: SessionClient<null, Update, string[]> | undefined;
let pilots: Pilot[] = [];
let me = '';
let sequence = 0;
const requests = new Map<number, (ticket: string | null | undefined) => void>();
const stations: VoiceSession[] = [];
let main: VoiceSession | undefined;
let connected = false;
let moving: Point | undefined;
const send = (op: string, data: unknown, request?: number) => {
  game?.connection.send(JSON.stringify({ op, data, request }));
};
const paint = chart(document.querySelector('canvas')!, point => {
  moving = point;
});

function session(key: string) {
  return new VoiceSession(
    {
      url: url + '/voice',
      ticket: () =>
        new Promise<string | null>((resolve, reject) => {
          const id = ++sequence;
          const timeout = setTimeout(() => {
            requests.delete(id);
            reject(new Error('No ticket'));
          }, 3000);
          requests.set(id, ticket => {
            clearTimeout(timeout);
            if (ticket === undefined) reject(new Error('Voice service unavailable'));
            else resolve(ticket);
            requests.delete(id);
          });
          send('ticket', key, id);
        }),
    },
    mixer!,
  );
}

class Noise extends AudioInput {
  private node: AudioBufferSourceNode;
  constructor(seed: number) {
    const ctx = getAudioContext();
    const out = ctx.createMediaStreamDestination();
    super(out.stream, { ownsTracks: true });
    const buffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let sample = 0;
    for (let i = 0; i < data.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      sample = 0.82 * sample + 0.18 * (seed / 2147483648 - 1);
      data[i] = sample * 0.35 * (0.42 + 0.58 * Math.sin((Math.PI * i) / ctx.sampleRate) ** 12);
    }
    this.node = ctx.createBufferSource();
    this.node.buffer = buffer;
    this.node.loop = true;
    this.node.connect(out);
    this.node.start();
  }
  override destroy() {
    if (!this.destroyed) {
      this.node.stop();
      this.node.disconnect();
    }
    super.destroy();
  }
}

const query = new URLSearchParams(location.search);
const config: { hash?: number[]; voice: boolean; lab: boolean } = await fetch('/config').then(r => r.json());
const impairment = (key: string, max: number) => Math.max(0, Math.min(max, Number(query.get(key)) || 0));
const loss = impairment('loss', 90),
  lag = impairment('lag', 500),
  jitter = impairment('jitter', 250);
let mission: Mission | undefined;
let resume: Resume | undefined;
let predicted: Point | undefined;
let target: Target | undefined;
let lastTick = -1,
  received = 0,
  dropped = 0,
  rtt = 0,
  attempts = 0,
  lastFrame = 0,
  ack = 0;
let retry: number | undefined;
const lifetime = new AbortController();
const details = document.querySelector('details')!;
details.open = config.lab;
button('network').onclick = () => {
  details.open = !details.open;
};
const display = (id: string, text: string) => {
  button(id).textContent = text;
};
if (!config.voice) button('join').hidden = true;
display(
  'simulation',
  lag || jitter || loss ? 'Simulated snapshots · ' + lag + ' ms ± ' + jitter + ' · ' + loss + '% loss' : 'Live snapshots',
);
function reconcile(update: Fleet, tick: number) {
  if (tick <= lastTick) return;
  lastTick = tick;
  pilots = update.pilots;
  mission = update.mission;
  ack = update.ack;
  const local = pilots.find(p => p.key === me);
  if (!local) return;
  // One replaceable destination is the complete pending movement history.
  const steps = Math.min(12, (lag + rtt / 2) / 50);
  predicted = target ? sail(local, target, steps) : local;
  if (target && ack === target.seq && Math.hypot(target.x - local.x, target.y - local.y) < 0.2) target = undefined;
  const lead = mission.lead === me;
  const done = mission.stage === routes.length;
  document.body.dataset.stage = String(mission.stage);
  document.body.dataset.role = lead ? 'lead' : 'wing';
  document.body.dataset.position = Math.round(local.x) + ',' + Math.round(local.y);
  display('identity', local.name + ' / ' + (lead ? 'Lead' : 'Wing') + ' / ' + local.team);
  display('objective', done ? 'Passage open' : config.lab ? 'Proximity radio' : 'Signal ' + (mission.stage + 1) + ' / 3');
  display(
    'task',
    config.lab
      ? 'Steer between the buoys'
      : done
        ? 'All three relays restored'
        : (lead ? 'Take the gold ring' : 'Take the blue ring') +
          ' · ' +
          (pilots.length < 2
            ? 'Waiting for crew'
            : mission.hold
              ? 'Hold ' + Math.ceil((40 - mission.hold) / 20) + ' s'
              : 'Hold both for 2 s'),
  );
  button('restart').hidden = !done || !lead;
  button('progress').style.width = mission.hold * 2.5 + '%';
}

async function joinGame() {
  const signal = lifetime.signal;
  const wire = await connect({
    webSocket: url + '/world',
    signal,
    ...(config.hash && !query.has('ws')
      ? {
          webTransport: 'https://' + (query.has('fallback') ? '127.0.0.1:18991' : location.host) + '/world',
          hashes: [{ algorithm: 'sha-256', value: Uint8Array.from(config.hash) }],
          timeoutMs: 1800,
          fallback: () => {
            document.body.dataset.fallback = 'true';
          },
        }
      : {}),
  });
  const client = await SessionClient.join(wire, schema, { session: 'inlet', credential: token, signal, ...(resume ? { resume } : {}) });
  game = client;
  lastFrame = performance.now();
  client.onClose = disconnected;
  client.onSnapshot = (update, tick) => {
    if (!('pilots' in update)) return;
    lastFrame = performance.now();
    received++;
    if (Math.random() * 100 < loss) {
      dropped++;
      return;
    }
    const delay = Math.max(0, lag + jitter * (Math.random() * 2 - 1));
    if (delay)
      window.setTimeout(() => {
        if (client === game) reconcile(update, tick);
      }, delay);
    else reconcile(update, tick);
  };
  me = client.view[0]!;
  resume = client.resume;

  connected = true;
  attempts = 0;
  document.body.dataset.profile = client.profile;
  document.body.dataset.resumed = String(client.resumed);

  display('network', client.profile === 'h3' ? 'WebTransport' : 'WebSocket');
  send('echo', performance.now());
}
void joinGame().catch(disconnected);
setInterval(() => {
  if (!game) return;
  if (performance.now() - lastFrame > 6000) {
    game.close();
    return;
  }
  game.ping();
  send('echo', performance.now());
  display('network', (game.profile === 'h3' ? 'WebTransport' : 'WebSocket') + ' · ' + Math.round(rtt) + ' ms');
  display('diagnostics', received + ' snapshots · ' + dropped + ' simulated drops · ' + game.connection.bufferedBytes + ' B queued');
}, 1000);
function leave() {
  main?.leave();
  for (const s of stations) s.leave();
}
function disconnected() {
  game = undefined;
  for (const resolve of requests.values()) resolve(null);
  leave();
  stations.length = 0;
  main = undefined;
  connected = false;
  predicted = target = moving = mission = undefined;
  lastTick = -1;
  ack = 0;
  pilots = [];
  delete document.body.dataset.profile;
  clearTimeout(retry);
  if (lifetime.signal.aborted) return;
  // An unclean loss can leave the old peer active for the full 15 s host idle timeout.
  if (resume && attempts < 11) {
    display('network', 'Reconnecting');
    retry = window.setTimeout(() => void joinGame().catch(disconnected), Math.min(2500, 250 * 2 ** attempts++) + Math.random() * 150);
  } else {
    display('network', 'Offline');
    display('task', 'Use an unused private pilot link');
  }
}
button('restart').onclick = () => send('restart', null);
button('reconnect').onclick = () => game?.close();
window.addEventListener('pagehide', () => {
  lifetime.abort();
  clearTimeout(retry);
  leave();
  game?.close();
  mixer?.destroy();
});
async function listDevices() {
  try {
    const selected = device.value;
    device.replaceChildren(new Option('Default', ''));
    for (const input of await AudioInput.enumerateDevices()) {
      if (input.deviceId) device.add(new Option(input.label || 'Audio input', input.deviceId));
    }
    device.value = selected;
    if (device.selectedIndex < 0) device.selectedIndex = 0;
  } catch {
    device.disabled = true;
  }
}
button('join').onclick = () => {
  if (!game || !connected || !config.voice) return;
  if (!main) {
    mixer ??= new AudioSystem();
    main = session(me);
    for (const key of game.view.slice(1)) stations.push(session(key));
  }
  if (main.state !== 'offline' && main.state !== 'denied') {
    leave();
    return;
  }
  details.open = true;
  void getAudioContext().resume();
  void main.join();
  for (const s of stations) void s.join();
  void listDevices();
};
button('mic').onclick = async () => {
  if (!main) return;
  if (main.source || main.capture === 'Waiting for permission') main.stop();
  else {
    await main.microphone(device.value);
    await listDevices();
  }
};
device.onchange = () => {
  if (main?.source === 'mic' || main?.capture === 'Waiting for permission') main.stop();
};
button('signal').onclick = async () => {
  if (!main) return;
  if (main.source) main.stop();
  else {
    await main.testSignal(() => new Noise(5));
    if (main.source === 'test') main.configure({ open: true });
  }
};
button('mode').onclick = () => main?.configure({ open: !main.open, held: false });
button('deaf').onclick = () => main?.configure({ deaf: !main.deaf, held: false });
button('mute').onclick = () => main?.configure({ muted: !main.muted, held: false });
button('team').onclick = () => send('toggleTeam', null);

const hold = button('hold');
const release = () => main?.configure({ held: false });
hold.onpointerdown = e => {
  hold.setPointerCapture(e.pointerId);
  main?.configure({ held: true });
};
hold.onlostpointercapture = hold.onpointercancel = hold.onpointerup = release;
window.addEventListener('blur', release);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) release();
});
window.addEventListener('keydown', e => {
  if (e.code === 'KeyV' && !e.repeat && main?.source && !main.open && !e.ctrlKey && !e.metaKey) main.configure({ held: true });
});
window.addEventListener('keyup', e => {
  if (e.code === 'KeyV') release();
});

let prev: { rx: number; tx: number; t: number } | undefined;
setInterval(async () => {
  const link = main?.link;
  if (!link) {
    prev = undefined;
    button('rate').textContent = '— kb/s';
    button('rtt').textContent = '— ms';
    return;
  }
  try {
    const { rx, tx, rtt } = await link.stats();
    if (link !== main?.link) return;
    const t = performance.now();
    const rate = (v: number) => Math.round((8 * Math.max(0, v)) / (t - prev!.t));
    if (prev) button('rate').textContent = '↓ ' + rate(rx - prev.rx) + '  ↑ ' + rate(tx - prev.tx) + ' kb/s';
    button('rtt').textContent = rtt === undefined ? '— ms' : rtt.toFixed(1) + ' ms RTT';
    prev = { rx, tx, t };
  } catch {
    prev = undefined;
  }
}, 1000);

function toggle(id: string, on: boolean) {
  button(id).setAttribute('aria-pressed', String(on));
}
setInterval(() => {
  while (game?.connection.queued) {
    const msg = JSON.parse(game.connection.receive()!.text);
    if (msg.op === 'ticket') requests.get(msg.request)?.(msg.ticket);
    if (msg.op === 'echo') rtt = performance.now() - msg.data;
    if (msg.op === 'stage' && msg.stage > 0) button('objective').animate([{ opacity: 0.1 }, { opacity: 1 }], 650);
  }
  if (moving && game) {
    target = { x: Math.min(940, Math.max(60, moving.x)), y: Math.min(445, Math.max(80, moving.y)), seq: ++sequence };
  }
  moving = undefined;
  if (target && ack < target.seq) game?.sample(target);
  for (const [i, s] of stations.entries()) {
    if (s.state === 'online' && s.capture === 'Mic off') {
      void s.testSignal(() => new Noise(i + 1)).then(() => s.configure({ open: true }));
    }
  }
  const p = pilots.find(p => p.key === me);
  const online = main?.state === 'online';
  const active = main && !['offline', 'denied'].includes(main.state);
  if (connected)
    button('hint').textContent = !online
      ? 'Join to listen. Only Enable mic requests capture. Test noise opens a synthetic channel.'
      : main?.source === 'mic'
        ? 'Switch between Push to talk and Open mic. Release mic stops capture. Deafen silences both directions.'
        : 'Solid ring admits at 200 m. Dashed ring drops at 230 m. Team only limits both directions. Test noise uses no mic.';
  button('join').disabled = !connected;
  button('join').textContent = active ? 'Leave audio' : 'Join audio';
  button('status').textContent = !connected
    ? 'Offline'
    : !active && main?.state !== 'denied'
      ? 'Listening off'
      : !online
        ? main!.state
        : main!.deaf
          ? 'Deafened'
          : main!.muted
            ? 'Muted'
            : main!.transmitting && !main!.link?.sending
              ? 'Linking input'
              : main!.transmitting
                ? main!.source === 'test'
                  ? 'Noise live'
                  : 'Mic live'
                : main!.capture;
  button('status').dataset.live = String(!!main?.transmitting);

  const n = main?.link?.tracks.size ?? 0;
  button('meter').textContent = n && !main?.link?.receiving ? 'ICE pending' : n + (n === 1 ? ' feed' : ' feeds');
  button('meter').dataset.level = String(Math.max(0, ...pilots.map(p => main?.link?.level(p.key) ?? 0)));
  const waiting = main?.capture === 'Waiting for permission';
  button('mic').textContent = waiting ? 'Cancel' : main?.source === 'mic' ? 'Release mic' : 'Enable mic';
  button('signal').textContent = main?.source === 'test' ? 'Stop noise' : 'Test noise';
  button('mic').disabled = !online || main?.source === 'test';
  button('signal').disabled = !online || !!waiting || main?.source === 'mic';
  button('mode').disabled = !main?.source;
  button('mode').textContent = main?.open ? (main?.source === 'test' ? 'Open noise' : 'Open mic') : 'Push to talk';
  hold.disabled = !main?.source || main.open || main.muted || main.deaf;
  button('team').disabled = !connected;
  button('mute').disabled = button('deaf').disabled = !online;
  toggle('team', !!p?.teamOnly);
  toggle('mode', !!main?.open);
  toggle('hold', !!main?.held);
  toggle('mute', !!main?.muted);
  toggle('deaf', !!main?.deaf);
  toggle('signal', main?.source === 'test');
  if (p && mixer) {
    mixer.listener.position.set(p.x, p.y);
    for (const other of pilots) main?.link?.place(other.key, other);
    mixer.preFrame(Time.seconds(0.05));
  }
}, 50);
let rendered = performance.now();
function render() {
  const now = performance.now();
  if (predicted && target) predicted = sail(predicted, target, Math.min(2, (now - rendered) / 50));
  rendered = now;
  const visible = predicted ? pilots.map(p => (p.key === me ? { ...p, ...predicted } : p)) : pilots;
  paint(
    visible,
    me,
    key => (key === me ? (main?.transmitting ? 1 : 0) : main?.link?.tracks.has(key) ? main.link.level(key) : -1),
    config.lab ? undefined : mission,
    main?.state === 'online',
  );
  setTimeout(() => requestAnimationFrame(render), 24);
}
render();
