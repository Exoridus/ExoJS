import { NetworkClient, type NetworkConnection, type NetworkPlayer, type NetworkProtocol } from '@codexo/exojs/network';

export type Point = [number, number];
export interface Diver {
  id: number;
  position: Point;
}
export interface Reef {
  divers: Diver[];
  pairs: number;
  charge: number;
}

export const gates: Array<[Point, Point]> = [
  [
    [260, 165],
    [740, 330],
  ],
  [
    [380, 365],
    [610, 130],
  ],
  [
    [165, 285],
    [835, 195],
  ],
];

const integer = (value: unknown, max = Number.MAX_SAFE_INTEGER): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max;

const point = (data: unknown): Point => {
  if (!Array.isArray(data) || data.length !== 2 || !integer(data[0], 1000) || !integer(data[1], 500)) {
    throw new Error('Bad target');
  }

  return [data[0], data[1]];
};

export const protocol: NetworkProtocol<Point, Reef> = {
  version: 1,
  input: { encode: value => value, decode: point },
  snapshot: {
    encode: value => value,
    decode(data) {
      if (
        !data ||
        typeof data !== 'object' ||
        !('pairs' in data) ||
        !integer(data.pairs) ||
        !('charge' in data) ||
        !integer(data.charge, 29) ||
        !('divers' in data) ||
        !Array.isArray(data.divers) ||
        data.divers.length > 4
      ) {
        throw new Error('Bad reef');
      }

      const divers = data.divers.map((d: unknown) => {
        if (!d || typeof d !== 'object' || !('id' in d) || !integer(d.id) || !d.id || !('position' in d)) {
          throw new Error('Bad diver');
        }

        return { id: d.id, position: point(d.position) };
      });

      return { pairs: data.pairs, charge: data.charge, divers };
    },
  },
};

export const occupied = (reef: Reef, [x, y]: Point): boolean => reef.divers.some(({ position: [a, b] }) => Math.hypot(x - a, y - b) < 43);

const berths: Point[] = [
  [375, 280],
  [625, 215],
  [410, 140],
  [590, 360],
];

export const swim = ([x, y]: Point, input: Point, boost = false): Point => {
  const dx = Math.max(30, Math.min(970, input[0])) - x;
  const dy = Math.max(35, Math.min(465, input[1])) - y;
  const speed = boost ? 77 : 7;
  const scale = speed / Math.max(speed, Math.hypot(dx, dy));

  return [x + Math.round(dx * scale), y + Math.round(dy * scale)];
};

export interface Helm {
  target: Point;
  boost: boolean;
}

export const mission: NetworkProtocol<Helm, Reef> = {
  version: 2,
  inputMode: 'step',
  input: {
    encode: ({ target, boost }) => [target, boost],
    decode(data) {
      if (!Array.isArray(data) || data.length !== 2 || typeof data[1] !== 'boolean') {
        throw new Error('Bad helm');
      }

      return { target: point(data[0]), boost: data[1] };
    },
  },
  snapshot: protocol.snapshot,
};

/** Check membership before admitting each snapshot to interpolation history. */
export const joinMission = (wire: NetworkConnection): NetworkClient<Helm, Reef> => {
  const client = new NetworkClient<Helm, Reef>(wire, {
    ...mission,
    snapshot: {
      encode: mission.snapshot.encode,
      decode(data): Reef {
        const reef = mission.snapshot.decode(data);
        const ids = new Set(reef.divers.map(d => d.id));

        if (!ids.has(client.id) || ids.size !== reef.divers.length) {
          throw new Error('Invalid pilot roster');
        }

        return reef;
      },
    },
  });

  return client;
};

export const simulate = (reef: Reef, tick: number, players: ReadonlyArray<NetworkPlayer<Point>>): Reef => {
  const divers: Diver[] = [];

  for (const { id, input, receivedTick } of players) {
    const old = reef.divers.find(d => d.id === id);
    // Session iteration places incumbents before new arrivals. With at most
    // three incumbents and four separated berths, one berth is always free.
    const [x, y] = old?.position ?? berths.find(([a, b]) => divers.every(({ position: [u, v] }) => Math.hypot(u - a, v - b) > 64))!;

    if (!input || tick - receivedTick > 12) {
      divers.push({ id, position: [x, y] });
      continue;
    }

    divers.push({ id, position: swim([x, y], input) });
  }

  const result = { divers, pairs: reef.pairs, charge: 0 };
  const targets = gates[reef.pairs % gates.length]!;

  if (targets.every(target => occupied(result, target))) {
    result.charge = reef.charge + 1;

    if (result.charge === 30) {
      result.pairs++;
      result.charge = 0;
    }
  }

  return result;
};

/** Boost is locked in this mission. Consume the request, allowing only normal thrust. */
export const authority = (reef: Reef, tick: number, players: ReadonlyArray<NetworkPlayer<Helm>>): Reef =>
  simulate(
    reef,
    tick,
    players.map(player => ({ ...player, receivedTick: tick, input: player.input?.target })),
  );

export const distance = (a: Point, b: Point): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

export const pilot = {
  select: (reef: Reef, id: number): Point => reef.divers.find(d => d.id === id)!.position,
  step: (state: Point, input: Helm): Point => swim(state, input.target, input.boost),
  distance,
  present(state: Point, before: Point, after: Point, ms: number): Point {
    const weight = Math.max(0, 1 - ms / 160) ** 2;

    return [state[0] + (before[0] - after[0]) * weight, state[1] + (before[1] - after[1]) * weight];
  },
};

export const mix = (from: Reef, to: Reef, ratio: number): Reef => ({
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
