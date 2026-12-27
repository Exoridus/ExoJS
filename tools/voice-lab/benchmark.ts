import { cpus } from 'node:os';
import { type Member, select } from './relevance.ts';

function trial(count: number) {
  const times: number[] = [];
  let previous = new Map<string, Set<string>>();
  let additions = 0,
    removals = 0,
    peak = 0,
    sum = 0,
    maxAdds = 0;
  const members: Member[] = Array.from({ length: count }, (_, i) => ({
    key: String(i),
    room: 'lake',
    team: String(i % 2),
    teamOnly: i % 7 === 0,
    hidden: false,
    listen: true,
    publish: true,
    x: 0,
    y: 0,
  }));
  for (let tick = -100; tick < 1000; tick++) {
    for (const [i, m] of members.entries()) {
      m.x = 270 * Math.sin(i * 31 + tick * 0.019);
      m.y = 220 * Math.cos(i * 17 + tick * 0.022);
      m.hidden = (i + tick) % 113 === 0;
    }
    const start = performance.now();
    const next = select(members, previous);
    const duration = performance.now() - start;
    if (tick >= 0) {
      times.push(duration);
      for (const [key, peers] of next) {
        const prior = previous.get(key)!;
        const added = [...peers].filter(k => !prior.has(k)).length;
        additions += added;
        removals += added + prior.size - peers.size;
        maxAdds = Math.max(maxAdds, added);
        sum += peers.size;
        peak = Math.max(peak, peers.size);
      }
    }
    previous = next;
  }
  times.sort((a, b) => a - b);
  return {
    count,
    decisions: count * times.length,
    p50ms: times[499],
    p95ms: times[949],
    p99ms: times[989],
    meanEdges: sum / times.length,
    peakPerListener: peak,
    maxAdds,
    additions,
    removals,
  };
}
console.log(
  JSON.stringify(
    {
      kind: 'simulated policy only',
      node: process.version,
      cpu: cpus()[0]?.model,
      ticks: 1000,
      warmup: 100,
      runs: [4, 32, 128].map(trial),
    },
    null,
    2,
  ),
);
