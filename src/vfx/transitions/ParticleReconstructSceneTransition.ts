import { ParticleSceneTransition, type ParticleSceneTransitionOptions } from './ParticleSceneTransition';

/** Fades out the outgoing scene, holds safely, then reconstructs the committed incoming capture from analytic particles. */
export class ParticleReconstructSceneTransition extends ParticleSceneTransition {
  public constructor(options: ParticleSceneTransitionOptions = {}) {
    super('enter', options);
  }
}
