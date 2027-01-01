import { sail } from './mission.ts';
import { VoiceTickets } from './VoiceTickets.ts';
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
  private tickets = new VoiceTickets(key => this.read(key));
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

  issue(key: string) {
    return this.tickets.issue(key);
  }
  redeem(id: string) {
    return this.tickets.redeem(id);
  }

  remove(key: string) {
    this.objects.despawn(this.ids.get(key)!);
    this.ids.delete(key);
    this.owners.delete(key);
    this.targets.delete(key);
    this.tickets.revoke(key);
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
      this.tickets.prune();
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
        const next = sail(p, target);
        this.set(key, next);
        if (next.x === target.x && next.y === target.y) this.targets.delete(key);
      }
      return null;
    });
  }
}
