import { createWebGpuTestBackend, readWebGpuPixels, renderWebGpuOnce } from './_backendSetup';
import { checkSpineMultipage } from './_spineMultipage';

test('WebGPU renders Spine atlas pages for region, rigid and weighted attachments after a live skin change', async () => {
  const backend = await createWebGpuTestBackend(64);

  try {
    await checkSpineMultipage(async skeleton => {
      expect(await renderWebGpuOnce({ skip: reason => expect.fail(reason) }, backend, skeleton)).toBe(true);

      return readWebGpuPixels(backend, 64);
    });
  } finally {
    backend.destroy();
  }
});
