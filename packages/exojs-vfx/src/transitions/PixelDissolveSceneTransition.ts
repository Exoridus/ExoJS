import { ProceduralSceneTransition, type ProceduralSceneTransitionOptions } from './ProceduralSceneTransition';

/** Seeded procedural pixel dissolve with logical-pixel cell sizes. */
export class PixelDissolveSceneTransition extends ProceduralSceneTransition {
  public constructor(options: ProceduralSceneTransitionOptions = {}) {
    super('pixels', options);
  }
}
