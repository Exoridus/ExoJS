import { createWebGl2TestBackend, readWebGl2Pixel, renderWebGl2Once } from './_backendSetup';
import { checkSpineMultipage } from './_spineMultipage';

test('WebGL2 renders Spine atlas pages for region, rigid and weighted attachments after a live skin change', async () => {
  const backend = await createWebGl2TestBackend(64);

  try {
    await checkSpineMultipage(async skeleton => {
      renderWebGl2Once(backend, skeleton);

      return (x, y) => readWebGl2Pixel(backend, x, y);
    });
  } finally {
    backend.destroy();
  }
});
