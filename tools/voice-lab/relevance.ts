export interface Point {
  x: number;
  y: number;
}

/** One live application session. Keys must never be recycled across admissions. */
export interface Member extends Point {
  key: string;
  room: string;
  team: string;
  teamOnly: boolean;
  hidden: boolean;
  listen: boolean;
  publish: boolean;
}

/** Trusted-side bridge. Never construct a Member from a signaling message. */
export interface VoiceAccess {
  redeem(ticket: string): string | undefined;
  read(key: string): Readonly<Member> | undefined;
}

export type Policy = (listener: Readonly<Member>, speaker: Readonly<Member>) => boolean;
export const sameChannel: Policy = (a, b) => !(a.teamOnly || b.teamOnly) || (a.team.length > 0 && a.team === b.team);

export interface Limits {
  enter: number;
  exit: number;
  cap: number;
  adds: number;
}

export const range: Limits = { enter: 200, exit: 230, cap: 4, adds: 2 };

export const eligible = (a: Member, b: Member, radius: number, policy: Policy): boolean =>
  a.key !== b.key &&
  a.listen &&
  b.publish &&
  !a.hidden &&
  !b.hidden &&
  a.room.length > 0 &&
  a.room === b.room &&
  (a.x - b.x) ** 2 + (a.y - b.y) ** 2 <= radius ** 2 &&
  policy(a, b);

/** One grid per authoritative update. Retain valid edges, never budget revocations. */
export function select(
  members: readonly Member[],
  previous: ReadonlyMap<string, ReadonlySet<string>>,
  policy: Policy = sameChannel,
  limits: Limits = range,
) {
  const { enter, exit, cap, adds } = limits;
  if (
    !(
      enter > 0 &&
      exit >= enter &&
      Number.isFinite(exit) &&
      Number.isSafeInteger(cap) &&
      cap >= 1 &&
      Number.isSafeInteger(adds) &&
      adds >= 1
    )
  ) {
    throw new RangeError('Invalid voice limits');
  }
  const grid = new Map<string, Member[]>();
  const result = new Map<string, Set<string>>();
  const cell = (x: number, y: number) => x + ',' + y;
  const valid = members.filter(m => Number.isSafeInteger(Math.floor(m.x / exit)) && Number.isSafeInteger(Math.floor(m.y / exit)));
  for (const m of valid) {
    if (result.has(m.key)) throw new Error('Duplicate session');
    result.set(m.key, new Set());
    if (!m.publish || m.hidden) continue;
    const k = cell(Math.floor(m.x / exit), Math.floor(m.y / exit));
    const bucket = grid.get(k) ?? [];
    bucket.push(m);
    grid.set(k, bucket);
  }
  for (const a of valid) {
    if (!a.listen || a.hidden) continue;
    const old = previous.get(a.key);
    const candidates: { key: string; distance: number; retained: boolean }[] = [];
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) {
        for (const b of grid.get(cell(Math.floor(a.x / exit) + dx, Math.floor(a.y / exit) + dy)) ?? []) {
          const retained = old?.has(b.key) ?? false;
          if (eligible(a, b, retained ? exit : enter, policy)) {
            candidates.push({ key: b.key, retained, distance: (a.x - b.x) ** 2 + (a.y - b.y) ** 2 });
          }
        }
      }
    candidates.sort((a, b) => Number(b.retained) - Number(a.retained) || a.distance - b.distance || (a.key < b.key ? -1 : 1));
    const chosen = result.get(a.key)!;
    let budget = adds;
    for (const c of candidates) {
      if (chosen.size === cap || (!c.retained && budget-- === 0)) break;
      chosen.add(c.key);
    }
  }
  return result;
}
