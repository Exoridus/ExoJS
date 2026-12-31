import { ProceduralSceneTransition, type ProceduralSceneTransitionOptions } from './ProceduralSceneTransition';

/** Noise-driven native burn with a glowing boundary. */
export class BurnAwaySceneTransition extends ProceduralSceneTransition {
  public constructor(options: ProceduralSceneTransitionOptions = {}) {
    super('burn', options);
  }
}
