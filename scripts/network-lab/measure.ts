import { strict as assert } from 'node:assert';

import { MemoryConnection, NetworkClient, NetworkPrediction, NetworkServer } from '@codexo/exojs/network';

import { authority, distance, mission, pilot, type Point, type Reef } from './game.ts';
import { LabLink } from './link.ts';

const distribution = (values: number[]) => {
  const sorted = values.slice().sort((a, b) => a - b);
  const percentile = (q: number) => sorted[Math.ceil(sorted.length * q) - 1];

  return { n: sorted.length, p50: percentile(0.5), p95: percentile(0.95), max: sorted.at(-1) };
};

const measure = (delay: number, jitter: number, loss: number) => {
  const server = new NetworkServer(mission);
  const [a, b] = MemoryConnection.pair();
  server.accept(b);
  const link = new LabLink(a);
  const client = new NetworkClient(link, mission);
  const prediction = new NetworkPrediction(client, pilot);
  let reef: Reef = { pairs: 0, charge: 0, divers: [] };
  const turn = (ms: number) => server.advance(ms, (tick, players) => (reef = authority(reef, tick, players)));
  prediction.advance(0);
  link.advance(0);
  turn(34);
  prediction.advance(0);
  link.delay = delay;
  link.jitter = jitter;
  const on: number[] = [];
  const off: number[] = [];
  const rtt: number[] = [];
  const errors: number[] = [];
  const depth: number[] = [];
  const replay: number[] = [];

  for (let trial = 0; trial < 100; trial++) {
    const origin = prediction.current!;
    const target: Point = [trial % 2 ? 375 : 625, 280];
    let boost = trial % 5 === 0;
    let peak = 0;

    // Fixed 10 ms render/poll frames, interleaved with 30 Hz server turns.
    for (let time = 10; time <= 3010; time += 10) {
      link.advance(10);
      turn(10);
      const previous = client.latest;
      prediction.advance(10, state => {
        if (!distance(state, target) || link.drop(loss)) {
          return;
        }

        const command = { target, boost };
        boost = false;

        return command;
      });
      link.advance(0);

      if (previous !== client.latest) {
        peak = Math.max(peak, prediction.correction);

        if (previous?.acknowledged !== client.latest?.acknowledged) {
          rtt.push(prediction.rttMs!);
          replay.push(prediction.replayed);
        }
      }

      if (on.length === trial && distance(origin, prediction.visible!)) {
        on.push(time);
      }

      if (off.length === trial && distance(origin, pilot.select(client.latest!.value, client.id))) {
        off.push(time);
      }

      depth.push(prediction.pending);
    }

    assert.deepEqual(prediction.current, target);
    assert.deepEqual(pilot.select(reef, client.id), target);
    assert.equal(prediction.pending, 0);
    assert.equal(peak, trial % 5 === 0 ? 70 : 0);
    errors.push(peak);
  }

  prediction.close();
  server.close();
  assert.equal(on.length, 100);
  assert.equal(off.length, 100);

  return {
    delay,
    jitter,
    loss,
    dropped: link.dropped,
    onMs: distribution(on),
    offMs: distribution(off),
    ackMs: distribution(rtt),
    peakCorrection: distribution(errors),
    pending: distribution(depth),
    replay: distribution(replay),
  };
};

console.log(JSON.stringify([measure(0, 0, 0), measure(180, 60, 10), measure(400, 120, 20)], null, 2));
