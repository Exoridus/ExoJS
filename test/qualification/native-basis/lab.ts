import { Application, Color, ManualCanvasSizing } from '@codexo/exojs';
import type { WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { RenderBackendType, Texture } from '@codexo/exojs/rendering';

import { BasisKtx2Runtime } from '#assets/factories/BasisKtx2Runtime';
import { selectBasisTarget } from '#assets/factories/basisTargets';
import { decodeKtx2 } from '#assets/factories/decodeKtx2';
import type { Ktx2Payload } from '#assets/factories/ktx2';
import { parseKtx2Descriptor } from '#assets/factories/ktx2Descriptor';
import type { CompressedTextureFormat } from '#rendering/texture/CompressedTextureFormat';

import { NativeBasisLabScene } from './NativeBasisLabScene';
import type { SourceMip } from './sourceMipChain';

interface Fixture {
  file: string;
  sourceFile: string;
  width: number;
  height: number;
  pattern: string;
  mode: string;
  alpha: boolean;
  srgb: boolean;
}

const element = <T extends HTMLElement>(id: string): T => {
  const found = document.getElementById(id);

  if (found === null) {
    throw new Error(`Missing lab element ${id}.`);
  }

  return found as T;
};

const fields = Object.fromEntries(
  ['backend', 'asset', 'codec', 'target', 'mip', 'filter', 'footprint', 'zoom'].map(id => [id, element<HTMLSelectElement>(id)]),
);
const status = element('status');
const params = new URLSearchParams(location.search);
fields.backend.value = params.get('backend') === 'webgpu' ? 'webgpu' : 'webgl2';
const manifest = (await (await fetch('/corpus/manifest.json')).json()) as { fixtures: Fixture[] };
const qualification = (await (await fetch('/qualification.json')).json()) as Record<string, unknown>;
const assetNames = [...new Set(manifest.fixtures.map(fixture => `${fixture.pattern}-${fixture.width}x${fixture.height}`))];
fields.asset.replaceChildren(...assetNames.map(name => new Option(name, name)));
fields.asset.value = params.get('asset') ?? (assetNames.includes('atlas-64x64') ? 'atlas-64x64' : assetNames[0]);
fields.codec.value = params.get('codec') ?? 'uastc';
const native = new BasisKtx2Runtime(() => new Worker('/candidate/ktx2.worker.js', { type: 'module', name: 'Native Basis lab' }));
const reference = new BasisKtx2Runtime(() => new Worker('/reference/ktx2.worker.js', { type: 'module', name: 'Basis reference lab' }));
const app = new Application({
  scenes: { NativeBasisLabScene },
  backend: { type: fields.backend.value === 'webgpu' ? 'webgpu' : 'webgl2' },
  canvas: { width: 1120, height: 590, mount: element('viewport'), sizing: new ManualCanvasSizing(), pixelRatio: 1 },
  clearColor: new Color(0xe4eae3),
  hello: false,
});

const textureFor = (payload: Ktx2Payload): Texture => {
  const options = { generateMipMap: false };

  return payload.kind === 'compressed' ? new Texture(null, options).setCompressed(payload) : Texture.fromPixels(payload, options);
};

const report = (id: string, value: string): void => {
  element(id).textContent = value;
};

let generation = 0;
let controller: AbortController | undefined;
let gpu: Record<string, unknown> = {};
const renderingErrors: string[] = [];
let result: {
  ready: boolean;
  gpuExact?: boolean;
  byteExact?: boolean;
  loaderExact?: boolean;
  generation?: number;
  asset?: string;
  codec?: string;
  mip?: number;
  sampling?: string;
  footprint?: number;
  error?: string;
  target?: string;
  width?: number;
  height?: number;
  nativeMs?: number;
  referenceMs?: number;
  visiblePixels?: number;
  requestedTarget?: string;
} = { ready: false };
Object.defineProperty(window, 'nativeBasisLab', {
  get: () => ({
    ...result,
    backend: app.backend.backendType,
    gpu,
    qualification,
    renderingErrors: [...renderingErrors],
    userAgent: navigator.userAgent,
  }),
});
app.onError.add(error => {
  renderingErrors.push(error.message);
  result = { ...result, ready: false, error: `Renderer error: ${error.message}` };
  status.textContent = result.error ?? error.message;
  status.dataset.error = 'true';
});

const assertRendererHealthy = (): void => {
  if (app.backend.backendType === RenderBackendType.WebGl2) {
    const gl = (app.canvas as HTMLCanvasElement).getContext('webgl2');

    if (gl !== null) {
      for (let count = 0; count < 16; count++) {
        const error = gl.getError();

        if (error === gl.NO_ERROR) {
          break;
        }

        renderingErrors.push(`WebGL error 0x${error.toString(16)}`);
      }
    }
  }

  if (renderingErrors.length > 0) {
    throw new Error(renderingErrors.join('; '));
  }
};

const loadOriginalMips = (buffer: ArrayBuffer, fixture: Fixture, signal: AbortSignal): Promise<SourceMip[]> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted.', 'AbortError'));

      return;
    }

    const worker = new Worker('/source-mips.worker.js', { type: 'module', name: 'Original source mip preview' });

    const stop = (): void => {
      signal.removeEventListener('abort', abort);
      worker.terminate();
    };

    const abort = (): void => {
      stop();
      reject(new DOMException('Aborted.', 'AbortError'));
    };

    signal.addEventListener('abort', abort, { once: true });

    worker.onmessage = ({ data }: MessageEvent<{ levels?: SourceMip[]; error?: string }>) => {
      stop();

      if (data.levels === undefined) {
        reject(new Error(data.error ?? 'Original mip preview returned no levels.'));
      } else {
        resolve(data.levels);
      }
    };

    worker.onerror = event => {
      event.preventDefault();
      stop();
      reject(new Error(event.message));
    };

    worker.onmessageerror = () => {
      stop();
      reject(new Error('Original mip preview message failed.'));
    };

    try {
      worker.postMessage({ buffer, width: fixture.width, height: fixture.height, srgb: fixture.srgb }, [buffer]);
    } catch (error) {
      stop();
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });

const etc1sAlphaAsRgb = (buffer: ArrayBuffer, levelCount: number): ArrayBuffer => {
  // Decode the AAA slice as opaque RGB so the WASM oracle exposes its red
  // value. Its legacy RGBA32 path takes alpha from the green component.
  const copy = buffer.slice(0);
  const view = new DataView(copy);
  const dfd = view.getUint32(48, true);
  const dfdLength = view.getUint32(52, true) - 16;
  view.setUint32(52, dfdLength, true);
  view.setUint32(56, 0, true);
  view.setUint32(60, 0, true);
  view.setUint32(dfd, dfdLength, true);
  view.setUint16(dfd + 10, dfdLength - 4, true);
  view.setUint8(dfd + 21, 0);

  const images = Number(view.getBigUint64(64, true)) + 20;

  for (let level = 0; level < levelCount; level++) {
    const offset = images + level * 20;
    view.setUint32(offset + 4, view.getUint32(offset + 12, true), true);
    view.setUint32(offset + 8, view.getUint32(offset + 16, true), true);
    view.setUint32(offset + 12, 0, true);
    view.setUint32(offset + 16, 0, true);
  }

  return copy;
};

const load = async (): Promise<void> => {
  const current = ++generation;
  controller?.abort();
  controller = new AbortController();
  const { signal } = controller;
  status.dataset.error = 'false';
  status.textContent = 'Transcoding in workers…';
  result = { ready: false, generation: current };

  try {
    const scene = app.scenes.currentScene;

    if (!(scene instanceof NativeBasisLabScene)) {
      throw new Error('The native scene is still starting.');
    }

    const fixture = manifest.fixtures.find(
      item => `${item.pattern}-${item.width}x${item.height}` === fields.asset.value && item.mode === fields.codec.value,
    );

    if (fixture === undefined) {
      throw new Error('This asset/codec combination is unavailable in the selected corpus.');
    }

    const buffer = await (await fetch(`/corpus/${fixture.file}`, { signal })).arrayBuffer();
    const descriptor = parseKtx2Descriptor(buffer, fixture.file);
    const mode = descriptor.universal === 'etc1s' ? 'etc1s' : descriptor.supercompressionScheme === 2 ? 'uastc-zstd' : 'uastc';

    if (
      descriptor.universal === undefined ||
      descriptor.pixelWidth !== fixture.width ||
      descriptor.pixelHeight !== fixture.height ||
      mode !== fixture.mode ||
      (descriptor.dfd.hasAlpha === true) !== fixture.alpha ||
      (descriptor.dfd.transferFunction === 2) !== fixture.srgb
    ) {
      throw new Error('The parsed texture profile and dimensions contradict the corpus manifest.');
    }

    const supported = app.backend.supportedTextureFormats.filter(
      format => selectBasisTarget([format], fixture.alpha, fixture.srgb).format !== undefined,
    );
    const previous = fields.target.value;
    fields.target.replaceChildren(
      new Option('Automatic', 'auto'),
      ...supported.map(format => new Option(format, format)),
      new Option('RGBA8 fallback', 'rgba8'),
    );
    fields.target.value =
      previous === 'auto' || previous === 'rgba8' || supported.includes(previous as CompressedTextureFormat) ? previous : 'auto';
    const formats =
      fields.target.value === 'auto' ? supported : fields.target.value === 'rgba8' ? [] : [fields.target.value as CompressedTextureFormat];
    const mip = Math.min(Number(fields.mip.value), descriptor.levelCount - 1);
    fields.mip.replaceChildren(
      ...Array.from(
        { length: descriptor.levelCount },
        (_, index) =>
          new Option(`${index} · ${Math.max(1, fixture.width >> index)}×${Math.max(1, fixture.height >> index)}`, String(index)),
      ),
    );
    fields.mip.value = String(mip);
    const selection = {
      generation: current,
      asset: fields.asset.value,
      codec: fields.codec.value,
      mip,
      sampling: fields.filter.value,
      footprint: Number(fields.footprint.value),
      requestedTarget: fields.target.value,
    };
    const startedNative = performance.now();
    const nativePayload = await decodeKtx2(
      buffer,
      fixture.file,
      formats,
      (input, desc, target, abort) => native.transcode(input, desc, target, abort),
      signal,
    );
    const nativeMs = performance.now() - startedNative;
    const startedReference = performance.now();
    const transcodeReference = reference.transcode.bind(reference);
    const referencePayload = await decodeKtx2(buffer, fixture.file, formats, transcodeReference, signal);

    if (referencePayload.kind === 'rgba8' && descriptor.universal === 'etc1s' && descriptor.dfd.basisChannels === 'rgba') {
      const alphaInput = etc1sAlphaAsRgb(buffer, descriptor.levelCount);
      const alpha = await decodeKtx2(alphaInput, fixture.file, [], transcodeReference, signal);

      if (alpha.kind !== 'rgba8' || alpha.levels.length !== referencePayload.levels.length) {
        throw new Error('Basis reference alpha did not decode all mip levels to RGBA8.');
      }

      for (const [level, { data }] of referencePayload.levels.entries()) {
        const red = alpha.levels[level].data;

        if (data.length !== red.length) {
          throw new Error('Basis reference alpha mip size differs from the color mip size.');
        }

        for (let offset = 0; offset < data.length; offset += 4) {
          data[offset + 3] = red[offset];
        }
      }
    }

    const referenceMs = performance.now() - startedReference;
    const rgba =
      referencePayload.kind === 'rgba8' ? referencePayload : await decodeKtx2(buffer, fixture.file, [], transcodeReference, signal);
    const source = new Uint8Array(await (await fetch(`/corpus/${fixture.sourceFile}`, { signal })).arrayBuffer());

    if (current !== generation) {
      return;
    }

    const nativeLevels = nativePayload.levels;
    const referenceLevels = referencePayload.levels;
    const exact =
      nativeLevels.length === referenceLevels.length &&
      nativeLevels.every(
        (level, index) =>
          level.data.length === referenceLevels[index].data.length &&
          level.data.every((byte, offset) => byte === referenceLevels[index].data[offset]),
      );

    if (!exact) {
      throw new Error('Native blocks differ from the pinned reference.');
    }

    app.loader.variants.profile = { textureFormats: formats, resolution: 1 };
    const scope = app.loader.createScope();
    let displayed = false;

    const abortScope = (): void => {
      scope.destroy();
    };

    signal.addEventListener('abort', abortScope, { once: true });

    try {
      const loaded = await scope.load({ type: 'texture', source: `/corpus/${fixture.file}?request=${current}` });
      const loadedLevels = loaded.compressed?.levels ?? loaded.pixels?.levels;

      if (
        loadedLevels?.length !== nativeLevels.length ||
        loadedLevels.some(
          (level, index) =>
            level.data.length !== nativeLevels[index].data.length ||
            level.data.some((byte, offset) => byte !== nativeLevels[index].data[offset]),
        )
      ) {
        throw new Error('Ordinary asset loading differs from the native candidate.');
      }

      if (
        loaded.compressed?.format !== (nativePayload.kind === 'compressed' ? nativePayload.format : undefined) ||
        loaded.colorSpace !== nativePayload.colorSpace ||
        loaded.alphaMode !== nativePayload.alphaMode
      ) {
        throw new Error('Ordinary asset loading chose different storage or color metadata.');
      }

      const originalLevels = await loadOriginalMips(source.buffer, fixture, signal);

      if (current !== generation || signal.aborted) {
        return;
      }

      const original = Texture.fromPixels(
        { colorSpace: fixture.srgb ? 'srgb' : 'none', alphaMode: 'straight', levels: originalLevels },
        { generateMipMap: false },
      );
      const drawing = scene.setComparison(
        [original, textureFor(rgba), textureFor(referencePayload), loaded],
        mip,
        selection.sampling,
        Number(fields.zoom.value),
        selection.footprint,
        scope,
      );
      displayed = true;
      signal.removeEventListener('abort', abortScope);
      await drawing;
    } finally {
      signal.removeEventListener('abort', abortScope);

      if (!displayed) {
        scope.destroy();
      }
    }

    if (current !== generation) {
      return;
    }

    const pixels = await scene.comparePixels();

    if (current !== generation || signal.aborted) {
      return;
    }

    assertRendererHealthy();

    if (pixels.visiblePixels === 0) {
      throw new Error('The rendered candidate contains no visible pixels.');
    }

    const target = nativePayload.kind === 'compressed' ? nativePayload.format : 'RGBA8';
    report('storage', target);
    report('source', `${fixture.width} × ${fixture.height} · ${descriptor.levelCount} authored mips`);
    report('color', `${nativePayload.alphaMode} · ${nativePayload.colorSpace}`);
    report('native-time', `${nativeMs.toFixed(2)} ms`);
    report('reference-time', `${referenceMs.toFixed(2)} ms`);
    report(
      'memory',
      `${nativeLevels.reduce((sum, level) => sum + level.data.byteLength, 0).toLocaleString()} / ${buffer.byteLength.toLocaleString()} B`,
    );
    report('blocks', 'Byte exact · all authored mips');
    report('loader', 'Automatic · byte exact');
    report('pixels', pixels.exact ? 'Exact · selected mip and filter' : 'DIFFERENT · requires investigation');
    report(
      'quality',
      `RMSE ${pixels.rmse.toFixed(3)} · PSNR ${Number.isFinite(pixels.psnr) ? `${pixels.psnr.toFixed(2)} dB` : '∞'} · max Δ ${pixels.maximum}`,
    );
    report('capabilities', `${app.backend.backendType}: ${app.backend.supportedTextureFormats.join(', ') || 'RGBA8 only'}`);
    status.textContent = `${fixture.pattern} · ${fixture.mode} · ${target} · Hover over an image to inspect the same pixels in every view.`;
    result = {
      ready: true,
      ...selection,
      gpuExact: pixels.exact,
      byteExact: exact,
      loaderExact: true,
      target,
      width: descriptor.pixelWidth,
      height: descriptor.pixelHeight,
      nativeMs,
      referenceMs,
      visiblePixels: pixels.visiblePixels,
    };

    if (!pixels.exact) {
      status.dataset.error = 'true';
    }
  } catch (error) {
    if (signal.aborted || current !== generation) {
      return;
    }

    const message = error instanceof Error ? error.message : String(error);
    status.textContent = message;
    status.dataset.error = 'true';
    result = { ready: false, generation: current, error: message };
  }
};

fields.backend.addEventListener('change', () => {
  const query = new URLSearchParams({ backend: fields.backend.value, asset: fields.asset.value, codec: fields.codec.value });
  location.search = query.toString();
});

for (const name of ['asset', 'codec', 'target', 'mip', 'filter', 'footprint', 'zoom']) {
  fields[name].addEventListener('change', () => {
    void load();
  });
}

element('reload').addEventListener('click', () => {
  void load();
});
element('controls').addEventListener('submit', event => {
  event.preventDefault();
});
element('viewport').addEventListener('pointermove', event => {
  const canvas = app.canvas as HTMLCanvasElement;
  const box = canvas.getBoundingClientRect();
  const x = ((event.clientX - box.left) * 1120) / box.width;
  const y = ((event.clientY - box.top) * 590) / box.height;
  const local = (x - 20) % 280;

  const scene = app.scenes.currentScene;

  if (scene instanceof NativeBasisLabScene && local >= 0 && local < 224 && y >= 52 && y < 276) {
    scene.inspect(local / 224, (y - 52) / 224);
  }
});
addEventListener('pagehide', () => {
  controller?.abort();
  native.destroy();
  reference.destroy();
  void app.destroy();
});

try {
  await app.start(NativeBasisLabScene);

  if (app.backend.backendType === RenderBackendType.WebGpu) {
    const info = (app.backend as WebGpuBackend).device.adapterInfo;
    gpu = {
      source: 'active WebGPU device',
      vendor: info.vendor,
      architecture: info.architecture,
      device: info.device,
      description: info.description,
      isFallbackAdapter: info.isFallbackAdapter,
    };
  } else {
    const gl = (app.canvas as HTMLCanvasElement).getContext('webgl2');

    if (gl !== null) {
      const info = gl.getExtension('WEBGL_debug_renderer_info');
      gpu = {
        source: 'active WebGL2 context',
        vendor: gl.getParameter(info?.UNMASKED_VENDOR_WEBGL ?? gl.VENDOR) as string,
        renderer: gl.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER) as string,
        version: gl.getParameter(gl.VERSION) as string,
      };
    }
  }

  await load();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  status.textContent = `Backend unavailable: ${message}`;
  status.dataset.error = 'true';
  result = { ready: false, error: message };
}
