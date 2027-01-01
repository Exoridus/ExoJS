import type { Point } from './relevance.ts';
import type { Pilot } from './world.ts';
import type { Mission } from './mission.ts';
import type { SessionSchema } from '@codexo/exojs-server';

// The dedicated welcome carries only this connection's voice keys. World commands
// and private ticket replies use its ordered NetworkConnection.
export const none = {
  encode: () => null,
  decode: (value: unknown) => {
    if (value !== null) throw new Error('Unsupported action');
    return null;
  },
};

export interface Fleet {
  pilots: Pilot[];
  mission: Mission;
  ack: number;
}
export interface Target extends Point {
  seq: number;
}
export type Update = Fleet | Target;

const sample = {
  encode(data: Update) {
    if ('seq' in data) return [data.seq, data.x, data.y];
    return [
      data.ack,
      data.mission,
      data.pilots.map(p => [p.key, p.name, p.team, Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10, p.beacon, p.teamOnly]),
    ];
  },
  decode(value: unknown): Update {
    if (!Array.isArray(value) || value.length !== 3 || !Number.isSafeInteger(value[0]) || value[0] < 0) throw new Error('Bad sample');
    const [seq, x, y] = value;
    if (Number.isFinite(x) && Number.isFinite(y) && x >= 60 && x <= 940 && y >= 80 && y <= 445) return { seq, x, y };
    if (
      !Array.isArray(y) ||
      y.length > 6 ||
      !x ||
      typeof x.lead !== 'string' ||
      !Number.isInteger(x.stage) ||
      x.stage < 0 ||
      x.stage > 3 ||
      !Number.isInteger(x.hold) ||
      x.hold < 0 ||
      x.hold >= 40 ||
      !Array.isArray(x.lit) ||
      x.lit.length !== 2 ||
      !x.lit.every((v: unknown) => typeof v === 'boolean')
    )
      throw new Error('Bad fleet');
    const pilots = y.map(row => {
      if (!Array.isArray(row) || row.length !== 7) throw new Error('Bad pilot');
      const [key, name, team, x, y, beacon, teamOnly] = row;
      if (
        ![key, name, team].every(v => typeof v === 'string') ||
        ![x, y].every(Number.isFinite) ||
        typeof beacon !== 'boolean' ||
        typeof teamOnly !== 'boolean'
      )
        throw new Error('Bad pilot');
      return { key, name, team, x, y, beacon, teamOnly, room: 'inlet', listen: false, publish: false, hidden: false };
    });
    return { pilots, mission: x, ack: seq };
  },
};

export const schema: SessionSchema<null, Update, string[]> = {
  version: 2,
  intent: none,
  sample,
  view: {
    encode: keys => keys,
    decode(value) {
      if (!Array.isArray(value) || !value.length || value.length > 3 || !value.every(key => typeof key === 'string' && key.length === 36))
        throw new Error('Invalid pilot assignment');
      return value;
    },
  },
};
