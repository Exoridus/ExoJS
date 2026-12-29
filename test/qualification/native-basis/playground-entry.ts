/** Authored verbatim through the real Playground editor, then exported unchanged. */
import { Application, Color, ManualCanvasSizing, Scene } from '@codexo/exojs';
import { type CompressedTextureFormat, type RenderTexture, ScaleModes, Sprite, Texture, TextureFormat } from '@codexo/exojs/rendering';

export interface DeliveryTexture {
  file: string;
  width: number;
  height: number;
  format: CompressedTextureFormat;
  colorSpace: Texture['colorSpace'];
  alphaMode: Texture['alphaMode'];
  levels: Array<{ width: number; height: number; data: number[] }>;
  pixels: number[];
}

export interface DeliverySnapshot {
  ready: boolean;
  error?: string;
  backend: string;
  formats: readonly CompressedTextureFormat[];
  renderer: { vendor: string; renderer: string } | null;
  errors: string[];
  textures: DeliveryTexture[];
}

export interface DeliveryReference {
  file: string;
  format: CompressedTextureFormat;
  colorSpace: Texture['colorSpace'];
  alphaMode: Texture['alphaMode'];
  levels: Array<{ width: number; height: number; data: number[] }>;
}

export interface DeliveryBridge {
  snapshot: DeliverySnapshot;
  reference(payload: DeliveryReference): Promise<number[]>;
}

class DeliveryScene extends Scene {}

const app = new Application({
  scenes: { DeliveryScene },
  backend: { type: 'webgl2' },
  canvas: { width: 640, height: 256, mount: 'body', sizing: new ManualCanvasSizing(), pixelRatio: 1 },
  clearColor: new Color(0x192331),
  hello: false,
});
const snapshot: DeliverySnapshot = {
  ready: false,
  backend: '',
  formats: [],
  renderer: null,
  errors: [],
  textures: [],
};

const healthy = (): void => {
  const gl = (app.canvas as HTMLCanvasElement).getContext('webgl2');

  if (gl === null || gl.getError() !== gl.NO_ERROR || snapshot.errors.length !== 0) {
    throw new Error(`The delivery renderer reported an error: ${snapshot.errors.join('; ')}`);
  }
};

/** A transparent two-pixel border distinguishes a real, positioned draw from a clear-only result. */
const readTexture = async (texture: Texture): Promise<number[]> => {
  const sprite = new Sprite(texture).setPosition(2, 2);
  let target: RenderTexture | undefined;

  try {
    target = app.rendering.capture(sprite, { width: 68, height: 68, format: TextureFormat.Rgba8, clearColor: Color.transparentBlack });
    const pixels = await app.rendering.readPixels(target);
    healthy();

    return Array.from(pixels.data);
  } finally {
    try {
      target?.destroy();
    } finally {
      sprite.destroy();
    }
  }
};

const bridge: DeliveryBridge = {
  snapshot,
  async reference(payload) {
    // The qualification host supplies official target blocks. The application
    // contains no reference decoder, WASM, or transcoder selection API.
    const texture = new Texture(null, { generateMipMap: false, scaleMode: ScaleModes.Nearest }).setCompressed({
      ...payload,
      levels: payload.levels.map(level => ({ ...level, data: Uint8Array.from(level.data) })),
    });

    try {
      return await readTexture(texture);
    } finally {
      texture.destroy();
    }
  },
};
Reflect.set(globalThis, 'nativeBasisDelivery', bridge);
app.onError.add(error => {
  snapshot.errors.push(error.message);
  snapshot.ready = false;
  snapshot.error = error.message;
});

try {
  await app.start(DeliveryScene);
  snapshot.backend = app.backend.backendType;
  snapshot.formats = [...app.backend.supportedTextureFormats];
  const gl = (app.canvas as HTMLCanvasElement).getContext('webgl2');

  if (gl === null) {
    throw new Error('The delivery application requires an actual WebGL2 context.');
  }

  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  snapshot.renderer = {
    vendor: String(gl.getParameter(debug?.UNMASKED_VENDOR_WEBGL ?? gl.VENDOR)),
    renderer: String(gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)),
  };
  const sources = [
    { file: 'atlas-64x64-etc1s.ktx2', url: new URL('/assets/atlas-64x64-etc1s.ktx2', import.meta.url) },
    { file: 'gradient-64x64-uastc.ktx2', url: new URL('/assets/gradient-64x64-uastc.ktx2', import.meta.url) },
    { file: 'normal-64x64-uastc-zstd.ktx2', url: new URL('/assets/normal-64x64-uastc-zstd.ktx2', import.meta.url) },
  ];

  for (const [index, source] of sources.entries()) {
    const texture = await app.loader.load({
      type: 'texture',
      source: source.url.href,
      textureOptions: { scaleMode: ScaleModes.Nearest, generateMipMap: false },
    });
    const compressed = texture.compressed;

    if (compressed === null) {
      throw new Error(`The delivery check requires a compatible compressed target for ${source.file}.`);
    }

    snapshot.textures.push({
      file: source.file,
      width: texture.width,
      height: texture.height,
      format: compressed.format,
      colorSpace: texture.colorSpace,
      alphaMode: texture.alphaMode,
      levels: compressed.levels.map(level => ({ width: level.width, height: level.height, data: Array.from(level.data) })),
      pixels: await readTexture(texture),
    });
    app.scenes.currentScene!.root.addChild(new Sprite(texture).setScale(3).setPosition(16 + index * 208, 32));
  }

  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  healthy();
  snapshot.ready = true;
} catch (error) {
  snapshot.error = error instanceof Error ? error.message : String(error);
  snapshot.ready = false;

  throw error;
}
