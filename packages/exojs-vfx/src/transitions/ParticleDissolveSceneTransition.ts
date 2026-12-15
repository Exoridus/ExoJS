import { ParticleSceneTransition, type ParticleSceneTransitionOptions } from './ParticleSceneTransition';

/** Disperses the outgoing capture into native analytic particles, holds safely, then fades in the committed scene. */
export class ParticleDissolveSceneTransition extends ParticleSceneTransition {
  public constructor(options: ParticleSceneTransitionOptions = {}) {
    super('exit', options);
  }
}
