import { WebGl2Backend } from './webgl2/WebGl2Backend';
import type { WebGpuBackend } from './webgpu/WebGpuBackend';

/** @internal Observe recoverable loss and release that observer before terminal teardown. */
export const observeNativeBackendLifetime = (
  backend: WebGl2Backend | WebGpuBackend,
  onLoss: () => void,
  onDestroy = onLoss,
): (() => void) => {
  const loss = backend instanceof WebGl2Backend ? backend.onContextLost : backend.onDeviceLost;
  const stopLoss = loss.subscribe(onLoss);
  const stopDestroy = backend._onDestroy.subscribe(
    () => {
      stopLoss();
      onDestroy();
    },
    { once: true },
  );

  return () => {
    stopLoss();
    stopDestroy();
  };
};
