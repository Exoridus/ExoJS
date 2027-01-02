import type { NetworkConnection } from './connection';

/** A decoder must validate untrusted data and throw on invalid payloads. */
export interface NetworkCodec<T> {
  encode(value: T): unknown;
  decode(value: unknown): T;
}

/** Bump version when either payload or game rules become incompatible. */
export interface NetworkProtocol<Input, State> {
  readonly version: number;
  /** Default held controls are replaceable. Step commands consume one turn each. */
  readonly inputMode?: 'held' | 'step';
  readonly input: NetworkCodec<Input>;
  readonly snapshot: NetworkCodec<State>;
}

/** Latest applied sequence. In step mode, input is undefined on idle turns. Sequence 0 means no command yet. */
export interface NetworkPlayer<Input> {
  readonly id: number;
  readonly sequence: number;
  readonly input: Input | undefined;
  readonly receivedTick: number;
}

/** Pairs authoritative state with its server tick and input acknowledgement so clients can replay pending commands. */
export interface NetworkSnapshot<State> {
  readonly tick: number;
  readonly acknowledged: number;
  readonly value: State;
}

export const readFrame = (connection: NetworkConnection): unknown[] => {
  const packet = connection.receive();

  if (packet?.delivery !== 'ordered') {
    throw new Error('Expected ordered packet');
  }

  const data: unknown = JSON.parse(packet.text);

  if (!Array.isArray(data)) {
    throw new Error('Invalid frame');
  }

  return data;
};

export const writeFrame = (connection: NetworkConnection, frame: unknown[]): boolean => {
  if (connection.send(JSON.stringify(frame))) {
    return true;
  }

  connection.close('send limit');

  return false;
};

export const elapsed = (ms: number): void => {
  if (!Number.isFinite(ms) || ms < 0) {
    throw new RangeError('Expected finite elapsed milliseconds');
  }
};

export const counter = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
