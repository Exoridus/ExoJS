import type { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';

import type { SpatialFrameMetrics } from '#rendering/3d/rendering/spatialRendering';
import { type SpatialLightAssignment, spatialLightRecordTexel, spatialLightTextureWidth } from '#lighting/3d/SpatialLightAssignment';

const bytesPerRow = spatialLightTextureWidth * 16;
const recordRow = spatialLightRecordTexel / spatialLightTextureWidth;

/** Native memory and upload accounting of the owning spatial renderer. */
export interface LightAssignmentAccounting {
  allocate(bytes: number): void;
  free(bytes: number): void;
  /** Records a backend texture upload; frame metrics are updated by the texture. */
  upload(bytes: number): void;
}

/** At most three rectangular writes. Skip headers and indices only on a consecutive, appearance-only update. */
const upload = (
  accounting: LightAssignmentAccounting,
  metrics: SpatialFrameMetrics,
  lights: SpatialLightAssignment,
  previous: number,
  write: (row: number, width: number, height: number) => void,
): void => {
  const records = lights.recordsOnly && previous === lights.version - 1;
  const start = lights.listMode || records ? recordRow : 0;
  const end = records ? lights.data[7]! : lights.texels;
  const rows = Math.floor(end / spatialLightTextureWidth);
  const tail = end % spatialLightTextureWidth;

  if (lights.listMode) {
    write(0, 2, 1);
  }

  if (rows > start) {
    write(start, spatialLightTextureWidth, rows - start);
  }

  if (tail) {
    write(rows, tail, 1);
  }

  const bytes = (end - start * spatialLightTextureWidth + (lights.listMode ? 2 : 0)) * 16;
  accounting.upload(bytes);
  metrics.textureUploadedBytes += bytes;
  metrics.lightAssignmentUploadedBytes += bytes;
};

/**
 * WebGL2 texture unit of the light assignment. Units 0..15 hold the material, shadow, depth, array and instance
 * textures; unit 16 is also Core's shared transform-buffer unit. Both bind through the backend's per-unit cache,
 * so each rebinds its own texture before drawing and neither can be skipped by a stale cache entry.
 */
export const webGl2LightAssignmentUnit = 16;

/** Grow-only WebGL2 copy of a {@link SpatialLightAssignment}, uploaded only when its version changes. */
export class WebGl2LightAssignmentTexture {
  #texture: WebGLTexture | null = null;
  #rows = 0;
  #version = -1;

  public constructor(private readonly _accounting: LightAssignmentAccounting) {}

  public sync(backend: WebGl2Backend, lights: SpatialLightAssignment, metrics: SpatialFrameMetrics): void {
    const gl = backend.context;

    if (this.#texture === null || this.#rows < lights.rows) {
      const rows = Math.max(lights.rows, this.#rows * 2);

      if (spatialLightTextureWidth > backend.maxTextureSize || rows > backend.maxTextureSize) {
        throw new RangeError('Spatial light assignment exceeds the WebGL2 texture size limit.');
      }

      this.#texture ??= gl.createTexture();
      this.bind(backend);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, spatialLightTextureWidth, rows, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      this._accounting.free(this.#rows * bytesPerRow);
      this._accounting.allocate(rows * bytesPerRow);
      this.#rows = rows;
      this.#version = -1;
    }

    if (this.#version !== lights.version) {
      this.bind(backend);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);

      upload(this._accounting, metrics, lights, this.#version, (row, width, height) => {
        gl.texSubImage2D(
          gl.TEXTURE_2D,
          0,
          0,
          row,
          width,
          height,
          gl.RGBA_INTEGER,
          gl.UNSIGNED_INT,
          lights.data,
          row * spatialLightTextureWidth * 4,
        );
      });
      this.#version = lights.version;
    }
  }

  /** Bind to {@link webGl2LightAssignmentUnit} through the backend's per-unit cache. */
  public bind(backend: WebGl2Backend): void {
    backend.setActiveTextureUnit(webGl2LightAssignmentUnit).bindRawTexture(this.#texture);
  }

  public reset(gl: WebGL2RenderingContext): void {
    if (this.#texture !== null) {
      gl.deleteTexture(this.#texture);
    }

    this._accounting.free(this.#rows * bytesPerRow);
    this.#texture = null;
    this.#rows = 0;
    this.#version = -1;
  }
}

/** Grow-only WebGPU copy of a {@link SpatialLightAssignment}, uploaded only when its version changes. */
export class WebGpuLightAssignmentTexture {
  #texture: GPUTexture | null = null;
  #view: GPUTextureView | null = null;
  #rows = 0;
  #version = -1;

  public constructor(private readonly _accounting: LightAssignmentAccounting) {}

  /** Valid after {@link sync}; replaced when the texture grows. */
  public get view(): GPUTextureView {
    return this.#view!;
  }

  /** `flush` submits pending work before a grown texture replaces the one it may reference. */
  public sync(device: GPUDevice, lights: SpatialLightAssignment, metrics: SpatialFrameMetrics, flush: () => void): void {
    if (this.#texture === null || this.#rows < lights.rows) {
      const rows = Math.max(lights.rows, this.#rows * 2);

      if (rows > device.limits.maxTextureDimension2D) {
        throw new RangeError('Spatial light assignment exceeds the WebGPU texture size limit.');
      }

      const texture = device.createTexture({
        label: 'spatial-light-assignment',
        size: [spatialLightTextureWidth, rows],
        format: 'rgba32uint',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });

      if (this.#texture !== null) {
        flush();
        this.#texture.destroy();
      }

      this._accounting.free(this.#rows * bytesPerRow);
      this._accounting.allocate(rows * bytesPerRow);
      this.#texture = texture;
      this.#view = texture.createView();
      this.#rows = rows;
      this.#version = -1;
    }

    if (this.#version !== lights.version) {
      upload(this._accounting, metrics, lights, this.#version, (row, width, height) => {
        device.queue.writeTexture({ texture: this.#texture!, origin: [0, row] }, lights.data, { offset: row * bytesPerRow, bytesPerRow }, [
          width,
          height,
        ]);
      });
      this.#version = lights.version;
    }
  }

  public reset(): void {
    this.#texture?.destroy();
    this._accounting.free(this.#rows * bytesPerRow);
    this.#texture = this.#view = null;
    this.#rows = 0;
    this.#version = -1;
  }
}
