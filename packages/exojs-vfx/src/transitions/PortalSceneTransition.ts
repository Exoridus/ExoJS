import { ProceduralSceneTransition, type ProceduralSceneTransitionOptions } from './ProceduralSceneTransition';

/** A procedural circular portal with bounded capture refraction. */
export class PortalSceneTransition extends ProceduralSceneTransition {
  public constructor(options: ProceduralSceneTransitionOptions = {}) {
    super('portal', options);
  }
}
