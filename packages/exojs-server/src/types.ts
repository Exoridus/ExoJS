import type { NetworkCodec, NetworkConnection } from '@codexo/exojs/network';

export interface SessionSchema<Intent, Sample, View> {
  readonly version: number;
  readonly intent: NetworkCodec<Intent>;
  readonly sample: NetworkCodec<Sample>;
  readonly view: NetworkCodec<View>;
}

/** Subject comes from authentication. Only the opaque member ID appears on the wire. */
export interface Member {
  readonly id: string;
  readonly subject: string;
}

export interface SessionOptions<State, Intent, Sample, View> {
  schema: SessionSchema<Intent, Sample, View>;
  state: NetworkCodec<State>;
  initial: State;
  admit(subject: string): boolean;
  /** Return a replacement or deny. Called synchronously against a detached copy. */
  decide(state: State, member: Member, intent: Intent, tick: number): State | undefined;
  project(state: State, recipient: Member): View;
  /** A finite score selects a sample. Highest first, undefined hides it. */
  priority(recipient: Member, source: Member, sample: Sample): number | undefined;
  /** Optional policy for untrusted ephemeral data, including movement bounds. */
  allowSample?(member: Member, sample: Sample, tick: number): boolean;
  /** Opt into the existing NetworkServer protocol on its own ordered subchannel. Return false to deny. Sending starts after this hook. */
  connected?(member: Member, connection: NetworkConnection, resumed: boolean): void | boolean;
  disconnected?(member: Member): void;
  step?(tick: number): void;
  tickRate?: number;
  capacity?: number;
  fanout?: number;
  pastTicks?: number;
  futureTicks?: number;
  resumeMs?: number;
  /** When true, revalidate against current state even after concurrent writes. */
  allowRebase?: boolean;
}

export type Outcome = 'accepted' | 'denied' | 'late' | 'conflict' | 'expired';

export interface Resume {
  epoch: string;
  version: number;
  session: string;
  schema: number;
  token: string;
}
