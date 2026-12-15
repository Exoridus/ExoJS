import { ProceduralSceneTransition, type ProceduralSceneTransitionOptions } from './ProceduralSceneTransition';

/** A smooth procedural five-point star iris. */
export class StarIrisSceneTransition extends ProceduralSceneTransition {
  public constructor(options: ProceduralSceneTransitionOptions = {}) {
    super('star', options);
  }
}
