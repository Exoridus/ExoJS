import { createServer } from 'node:http';

import { DedicatedServer } from '../../src/index.ts';
import { listenWebSocket } from '../../src/node.ts';
import { certificate } from './cert.ts';
import { point } from './schema.ts';
import { listenWebTransport } from './transport.ts';

const port = Number(process.env.PORT);
const address = `127.0.0.1:${port}`;
const host = new DedicatedServer({
  authenticate: value => (/^client-\d{1,3}$/.test(value) ? value : undefined),
  maxPending: 160,
  admissionsPerSecond: 160,
});
const integer = {
  encode: (n: number) => n,
  decode(n: unknown) {
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) {
      throw new Error('Bad integer');
    }

    return n;
  },
};
const room = host.register('load', {
  schema: { version: 1, sample: point, intent: integer, view: integer },
  state: integer,
  initial: 0,
  capacity: 128,
  admit: () => true,
  decide: (state, _, intent) => (intent === 1 ? state + 1 : undefined),
  allowRebase: true,
  project: state => state,
  fanout: 4,
  pastTicks: 30,
  futureTicks: 5,
  priority: (a, b, [x]) => {
    const distance = Math.abs(Number(a.subject.slice(7)) - Number(b.subject.slice(7)));

    return distance > 0 && distance <= 6 ? 1 / distance + x * 0.01 : undefined;
  },
});
const http = createServer();
const stopWS = listenWebSocket(host, http, `http://127.0.0.1:${port}`);
const cert = certificate();
const stopWT = await listenWebTransport(host, address, `https://127.0.0.1:${process.env.PROXY}/session`, cert.pem, cert.key, console.error);
await new Promise<void>(resolve => {
  http.listen(port, '127.0.0.1', resolve);
});
let then = performance.now(),
  rss = 0;
const interval = setInterval(() => {
  const now = performance.now();
  host.advance(now - then);
  then = now;
  rss = Math.max(rss, process.memoryUsage.rss());
}, 8);
let baseline = host.metrics();
let idle = 0;
let cpu = process.cpuUsage(),
  start = then;
process.on('message', message => {
  if (message === 'idle') {
    const used = process.cpuUsage(cpu);
    idle = (used.user + used.system) / 10 / (performance.now() - start);
    cpu = process.cpuUsage();
    start = performance.now();
    baseline = host.metrics();
    rss = process.memoryUsage.rss();
    process.send?.('idle');

    return;
  }

  if (message === 'start') {
    baseline = host.metrics();
    cpu = process.cpuUsage();
    start = performance.now();
    rss = process.memoryUsage.rss();
    process.send?.('ready');

    return;
  }

  const usage = process.cpuUsage(cpu);
  const elapsed = performance.now() - start;
  const peers = room.size;
  const totals = host.metrics();
  totals.sent -= baseline.sent;
  totals.received -= baseline.received;
  clearInterval(interval);
  host.stop();
  stopWS();
  stopWT();
  http.close();
  process.send?.(
    {
      cpu: ((usage.system + usage.user) / 1000 / elapsed) * 100,
      rss: rss / 1048576,
      peers,
      elapsed,
      commits: room.state,
      idle,
      ...room.stats,
      ...totals,
      errors: room.stats.errors + totals.errors,
    },
    () => process.disconnect?.(),
  );
});
process.send?.(cert.hash);
