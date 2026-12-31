// #region guide:backend-pass
import type { BackendRenderPass } from '@codexo/exojs/rendering';
import { CallbackRenderPass, RenderPipeline } from '@codexo/exojs/rendering';
import type { RenderBackend } from '@codexo/exojs/rendering/sdk';

class ClearActiveTarget implements BackendRenderPass {
  public execute(backend: RenderBackend): void {
    backend.clear();
  }
}

const backendPass = new ClearActiveTarget();

const pipeline = new RenderPipeline().addPass(new CallbackRenderPass(pass => pass.backend.execute(backendPass)));
// #endregion guide:backend-pass
