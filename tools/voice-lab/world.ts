import { randomUUID } from 'node:crypto';
import { NetworkAuthority, NetworkServer } from '@codexo/exojs/network';
import type { Member, Point, VoiceAccess } from './relevance.ts';

export interface Pilot extends Member {
  name: string;
  beacon: boolean;
}

const state = {
  encode: (p: Pilot) => p,
  decode: (value: unknown): Pilot => {
    const p = value as Pilot;
    if (
      !p ||
      !Number.isFinite(p.x) ||
      !Number.isFinite(p.y) ||
      ![p.key, p.room, p.team, p.name].every(x => typeof x === 'string') ||
      ![p.teamOnly, p.publish, p.listen, p.hidden, p.beacon].every(x => typeof x === 'boolean')
    )
      throw new Error('Bad pilot');
    return { ...p };
  },
};
const none = {
  encode: () => null,
  decode: (x: unknown) => {
    if (x !== null) throw new Error('No action');
    return null;
  },
};

/** Local fixture. Position changes are speed-limited targets, never peer-authored world coordinates. */
export class World implements VoiceAccess {
  private objects = new NetworkAuthority<Pilot, null>({ version: 1, state, action: none }, { epoch: Date.now(), decide: () => undefined });
  private clock = new NetworkServer({ version: 1, input: none, snapshot: none }, { replication: this.objects, tickRate: 20 });
  private ids = new Map<string, number>();
  private targets = new Map<string, Point>();
  private tickets = new Map<string, { key: string; until: number }>();

  spawn(name: string, team: string, x: number, y: number, beacon = false, room = 'inlet') {
    const key = randomUUID();
    this.ids.set(
      key,
      this.objects.spawn({ key, name, x, y, beacon, team, room, teamOnly: false, hidden: false, listen: !beacon, publish: true }),
    );
    return key;
  }

  issue(key: string) {
    if (!this.ids.has(key)) throw new Error('Expired grant');
    for (const [id, ticket] of this.tickets) if (ticket.key === key) this.tickets.delete(id);
    const id = randomUUID();
    this.tickets.set(id, { key, until: performance.now() + 8000 });
    return id;
  }

  redeem(id: string) {
    const ticket = this.tickets.get(id);
    this.tickets.delete(id);
    if (ticket && ticket.until > performance.now() && this.ids.has(ticket.key)) return ticket.key;
    return undefined;
  }

  remove(key: string) {
    this.objects.despawn(this.ids.get(key)!);
    this.ids.delete(key);
    this.targets.delete(key);
    for (const [id, ticket] of this.tickets) if (ticket.key === key) this.tickets.delete(id);
  }

  read(key: string) {
    const id = this.ids.get(key);
    return id ? this.objects.get(id)?.state : undefined;
  }

  set(key: string, patch: Partial<Omit<Pilot, 'key'>>) {
    const p = this.read(key);
    if (p) this.objects.set(this.ids.get(key)!, { ...p, ...patch });
  }

  visible(key: string) {
    const me = this.read(key);
    return Array.from(this.ids.keys(), k => this.read(k)!).filter(p => !p.hidden && p.room === me?.room);
  }

  steer(key: string, { x, y }: Point) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Invalid target');
    this.targets.set(key, { x: Math.min(940, Math.max(60, x)), y: Math.min(445, Math.max(80, y)) });
  }

  advance(ms: number) {
    this.clock.advance(ms, () => {
      for (const [key, target] of this.targets) {
        const p = this.read(key)!;
        const x = target.x - p.x,
          y = target.y - p.y;
        const step = Math.min(1, 8 / Math.hypot(x, y));
        this.set(key, { x: p.x + x * step, y: p.y + y * step });
        if (step === 1) this.targets.delete(key);
      }
      return null;
    });
  }
}
