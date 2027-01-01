import { randomUUID } from 'node:crypto';
import type { Member, VoiceAccess } from './relevance.ts';

/** Use a fresh key for each gameplay connection. Issue only after checking ownership. */
export class VoiceTickets implements VoiceAccess {
  private readonly tickets = new Map<string, { key: string; room: string; until: number }>();

  constructor(
    readonly read: VoiceAccess['read'],
    private readonly capacity = 256,
  ) {
    if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 16384) throw new RangeError('Invalid ticket capacity');
  }

  private permitted(key: string): Readonly<Member> | undefined {
    const m = this.read(key);
    return m && m.key === key && m.room && !m.hidden && (m.publish || m.listen) ? m : undefined;
  }

  issue(key: string): string {
    this.prune();
    const m = this.permitted(key);
    if (!m) throw new Error('Expired grant');
    this.revoke(key);
    if (this.tickets.size >= this.capacity) throw new Error('Ticket capacity');
    const id = randomUUID();
    this.tickets.set(id, { key, room: m.room, until: performance.now() + 8000 });
    return id;
  }

  redeem(id: string): string | undefined {
    const ticket = this.tickets.get(id);
    this.tickets.delete(id);
    return ticket && ticket.until > performance.now() && this.permitted(ticket.key)?.room === ticket.room ? ticket.key : undefined;
  }

  revoke(key: string): void {
    for (const [id, ticket] of this.tickets) if (ticket.key === key) this.tickets.delete(id);
  }

  prune(): void {
    for (const [id, ticket] of this.tickets)
      if (ticket.until <= performance.now() || this.permitted(ticket.key)?.room !== ticket.room) this.tickets.delete(id);
  }
}
