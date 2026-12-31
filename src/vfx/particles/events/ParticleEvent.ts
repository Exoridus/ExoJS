import type { ParticleDeathContext } from '#vfx/particles/ParticleStorage';

/** A bounded synchronous CPU event. Attribute values use the emitting system's simulation space. */
export interface ParticleEvent extends ParticleDeathContext {
  readonly type: ParticleEventTrigger['type'];
  /** Stable emission identity, distinct from the user-controlled seed. Zero for explicit events. */
  readonly id: number;
  readonly seed: number;
  readonly depth: number;
  readonly name: string;
  readonly normalX: number;
  readonly normalY: number;
}

/** Birth captures spawn state; other conditions observe integration and update modules before CPU compaction. */
export type ParticleEventTrigger =
  | { readonly type: 'birth' | 'death' | 'collision' }
  | { readonly type: 'lifetime'; readonly at: number }
  | { readonly type: 'distance'; readonly spacing: number }
  | { readonly type: 'periodic'; readonly interval: number }
  | { readonly type: 'velocity'; readonly speed: number; readonly direction?: 'above' | 'below' }
  | {
      readonly type: 'region';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly direction?: 'enter' | 'exit';
    }
  | { readonly type: 'explicit'; readonly name: string };
