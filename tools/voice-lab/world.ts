import { none } from './session.ts';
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
/** Local fixture. Position changes are speed-limited targets, never peer-authored world coordinates. */
export class World implements VoiceAccess {
  private objects = new NetworkAuthority<Pilot, null>({ version: 1, state, action: none }, { epoch: Date.now(), decide: () => undefined });
  private clock = new NetworkServer({ version: 1, input: none, snapshot: none }, { replication: this.objects, tickRate: 20 });
  private ids = new Map<string, number>();
  private owners = new Map<string, string>();
  private targets = new Map<string, Point>();
  private tickets = new Map<string, { key: string; until: number }>();

  spawn(name: string, team: string, x: number, y: number, owner?: string) {
    const key = randomUUID();
    const beacon = owner !== undefined;
    if (beacon) this.owners.set(key, owner);
    const room = 'inlet';
    this.ids.set(
      key,
      this.objects.spawn({ key, name, x, y, beacon, team, room, teamOnly: false, hidden: false, listen: !beacon, publish: true }),
    );
    return key;
  }

  private permitted(key: string) {
    const pilot = this.read(key);
    return pilot && !pilot.hidden && (pilot.publish || pilot.listen);
  }

  issue(key: string) {
    if (!this.permitted(key)) throw new Error('Expired grant');
    for (const [id, ticket] of this.tickets) if (ticket.key === key) this.tickets.delete(id);
    const id = randomUUID();
    this.tickets.set(id, { key, until: performance.now() + 8000 });
    return id;
  }

  redeem(id: string) {
    const ticket = this.tickets.get(id);
    this.tickets.delete(id);
    if (ticket && ticket.until > performance.now() && this.permitted(ticket.key)) return ticket.key;
    return undefined;
  }

  remove(key: string) {
    this.objects.despawn(this.ids.get(key)!);
    this.ids.delete(key);
    this.owners.delete(key);
    this.targets.delete(key);
    for (const [id, ticket] of this.tickets) if (ticket.key === key) this.tickets.delete(id);
  }

  private stateOf(key: string) {
    const id = this.ids.get(key);
    return id ? this.objects.get(id)?.state : undefined;
  }

  read(key: string) {
    const pilot = this.stateOf(key);
    if (!pilot?.beacon) return pilot;
    // Keep ownership out of replicated pilot state. A buoy cannot outlive its pilot's publishing rights.
    const owner = this.stateOf(this.owners.get(key)!);
    if (!owner || owner.hidden || !owner.publish || owner.room !== pilot.room) {
      return { ...pilot, hidden: true, publish: false };
    }
    return pilot;
  }

  set(key: string, patch: Partial<Omit<Pilot, 'key' | 'beacon'>>) {
    const p = this.stateOf(key);
    if (!p) return;
    this.objects.set(this.ids.get(key)!, { ...p, ...patch });
    if ('hidden' in patch || 'publish' in patch || 'listen' in patch || 'room' in patch) {
      for (const [id, ticket] of this.tickets) if (!this.permitted(ticket.key)) this.tickets.delete(id);
    }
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
