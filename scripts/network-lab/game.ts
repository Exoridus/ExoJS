import type { NetworkPlayer, NetworkProtocol } from '@codexo/exojs/network';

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

export const simulate = (reef: Reef, tick: number, players: ReadonlyArray<NetworkPlayer<Point>>): Reef => {
  const divers = players.map(({ id, input, receivedTick }): Diver => {
    const old = reef.divers.find(d => d.id === id);
    const [x, y] = old?.position ?? [id % 2 ? 375 : 625, id % 2 ? 280 : 215];

    if (!input || tick - receivedTick > 12) {
      return { id, position: [x, y] };
    }

    const dx = Math.max(30, Math.min(970, input[0])) - x;
    const dy = Math.max(35, Math.min(465, input[1])) - y;
    const scale = 7 / Math.max(7, Math.hypot(dx, dy));

    return { id, position: [x + Math.round(dx * scale), y + Math.round(dy * scale)] };
  });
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
