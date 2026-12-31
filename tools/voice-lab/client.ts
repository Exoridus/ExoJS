import { connect, SessionClient } from '@codexo/exojs-server/client';
import { schema } from './session.ts';
import { AudioInput, AudioSystem, getAudioContext } from '@codexo/exojs/audio';
import { Time } from '@codexo/exojs';
import { VoiceSession } from './VoiceSession.ts';
import type { Pilot } from './world.ts';
import { chart } from './chart.ts';
import type { Point } from './relevance.ts';

const button = (id: string) => document.querySelector<HTMLButtonElement>('#' + id)!;
const device = document.querySelector<HTMLSelectElement>('#device')!;
const mixer = new AudioSystem();
const url = 'ws://' + location.host;
const token = location.hash.slice(1);
history.replaceState(null, '', '/');
let game: SessionClient<null, null, string[]> | undefined;
let pilots: Pilot[] = [];
let me = '';
let sequence = 0;
const requests = new Map<number, (ticket: string | null) => void>();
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
            resolve(ticket);
            requests.delete(id);
          });
          send('ticket', key, id);
        }),
    },
    mixer,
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

async function joinGame() {
  const wire = await connect({ webSocket: url + '/world' });
  game = await SessionClient.join(wire, schema, { session: 'inlet', credential: token });
  game.onClose = disconnected;
  me = game.view[0]!;
  main = session(me);
  connected = true;
  for (const key of game.view.slice(1)) stations.push(session(key));
}
void joinGame().catch(disconnected);
setInterval(() => game?.ping(), 5000);
function leave() {
  main?.leave();
  for (const s of stations) s.leave();
}
function disconnected() {
  game = undefined;
  for (const resolve of requests.values()) resolve(null);
  leave();
  connected = false;
  pilots = [];
  button('hint').textContent = 'Open an unused private pilot link from the local server. Links expire after 30 minutes.';
}
window.addEventListener('pagehide', () => {
  leave();
  game?.close();
  mixer.destroy();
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
  if (!main || !connected) return;
  if (main.state !== 'offline' && main.state !== 'denied') {
    leave();
    return;
  }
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
    if (msg.op === 'frame') pilots = msg.pilots;
  }
  if (moving) {
    send('move', moving);
    moving = undefined;
  }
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
  if (p) button('identity').textContent = p.name + ' / ' + p.team + ' crew';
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
  if (p) {
    mixer.listener.position.set(p.x, p.y);
    for (const other of pilots) main?.link?.place(other.key, other);
    mixer.preFrame(Time.seconds(0.05));
  }
}, 50);
function render() {
  paint(pilots, me, key => (key === me ? (main?.transmitting ? 1 : 0) : main?.link?.tracks.has(key) ? main.link.level(key) : -1));
  setTimeout(() => requestAnimationFrame(render), 24);
}
render();
