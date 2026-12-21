import type { WebGl2Backend } from '@codexo/exojs/renderer-sdk';

import type { SpatialFrameMetrics } from '../spatialRendering';
import { type SpatialLightAssignment, spatialLightRecordTexel, spatialLightTextureWidth } from './SpatialLightAssignment';

const bytesPerRow = spatialLightTextureWidth * 16;
const recordRow = spatialLightRecordTexel / spatialLightTextureWidth;

/** List-mode images upload the two parameter texels and the record rows; full images upload every used row. */
const uploadBytes = (lights: SpatialLightAssignment): number =>
  lights.listMode ? 32 + (lights.rows - recordRow) * bytesPerRow : lights.rows * bytesPerRow;

/** Native memory and upload accounting of the owning spatial renderer. */
export interface LightAssignmentAccounting {
  allocate(bytes: number): void;
  free(bytes: number): void;
  /** Records a backend texture upload; frame metrics are updated by the texture. */
  upload(bytes: number): void;
}

const recordUpload = (accounting: LightAssignmentAccounting, metrics: SpatialFrameMetrics, bytes: number): void => {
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
  private _texture: WebGLTexture | null = null;
  private _rows = 0;
  private _version = -1;

  public constructor(private readonly _accounting: LightAssignmentAccounting) {}

  public sync(backend: WebGl2Backend, lights: SpatialLightAssignment, metrics: SpatialFrameMetrics): void {
    const gl = backend.context;

    if (this._texture === null || this._rows < lights.rows) {
      const rows = Math.max(lights.rows, this._rows * 2);

      if (spatialLightTextureWidth > backend.maxTextureSize || rows > backend.maxTextureSize) {
        throw new RangeError('Spatial light assignment exceeds the WebGL2 texture size limit.');
      }

      this._texture ??= gl.createTexture();
      this.bind(backend);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, spatialLightTextureWidth, rows, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      this._accounting.free(this._rows * bytesPerRow);
      this._accounting.allocate(rows * bytesPerRow);
      this._rows = rows;
      this._version = -1;
    }

    if (this._version !== lights.version) {
      this.bind(backend);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);

      if (lights.listMode) {
        // Only the parameter texels and the light records exist; the header and index texels are not packed.
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 2, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, lights.data, 0);
      }

      // A list without lights has no record rows to upload.
      if (lights.listMode && lights.rows > recordRow) {
        gl.texSubImage2D(
          gl.TEXTURE_2D,
          0,
          0,
          recordRow,
          spatialLightTextureWidth,
          lights.rows - recordRow,
          gl.RGBA_INTEGER,
          gl.UNSIGNED_INT,
          lights.data,
          recordRow * spatialLightTextureWidth * 4,
        );
      } else if (!lights.listMode) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, spatialLightTextureWidth, lights.rows, gl.RGBA_INTEGER, gl.UNSIGNED_INT, lights.data, 0);
      }

      recordUpload(this._accounting, metrics, uploadBytes(lights));
      this._version = lights.version;
    }
  }

  /** Bind to {@link webGl2LightAssignmentUnit} through the backend's per-unit cache. */
  public bind(backend: WebGl2Backend): void {
    backend.setActiveTextureUnit(webGl2LightAssignmentUnit).bindRawTexture(this._texture);
  }

  public reset(gl: WebGL2RenderingContext): void {
    if (this._texture !== null) {
      gl.deleteTexture(this._texture);
    }

    this._accounting.free(this._rows * bytesPerRow);
    this._texture = null;
    this._rows = 0;
    this._version = -1;
  }
}

/** Grow-only WebGPU copy of a {@link SpatialLightAssignment}, uploaded only when its version changes. */
export class WebGpuLightAssignmentTexture {
  private _texture: GPUTexture | null = null;
  private _view: GPUTextureView | null = null;
  private _rows = 0;
  private _version = -1;

  public constructor(private readonly _accounting: LightAssignmentAccounting) {}

  /** Valid after {@link sync}; replaced when the texture grows. */
  public get view(): GPUTextureView {
    return this._view!;
  }

  /** `flush` submits pending work before a grown texture replaces the one it may reference. */
  public sync(device: GPUDevice, lights: SpatialLightAssignment, metrics: SpatialFrameMetrics, flush: () => void): void {
    if (this._texture === null || this._rows < lights.rows) {
      const rows = Math.max(lights.rows, this._rows * 2);

      if (rows > device.limits.maxTextureDimension2D) {
        throw new RangeError('Spatial light assignment exceeds the WebGPU texture size limit.');
      }

      const texture = device.createTexture({
        label: 'spatial-light-assignment',
        size: [spatialLightTextureWidth, rows],
        format: 'rgba32uint',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });

      if (this._texture !== null) {
        flush();
        this._texture.destroy();
      }

      this._accounting.free(this._rows * bytesPerRow);
      this._accounting.allocate(rows * bytesPerRow);
      this._texture = texture;
      this._view = texture.createView();
      this._rows = rows;
      this._version = -1;
    }

    if (this._version !== lights.version) {
      if (lights.listMode) {
        device.queue.writeTexture({ texture: this._texture }, lights.data, { bytesPerRow }, [2, 1]);
      }

      // A list without lights has no record rows to upload.
      if (lights.listMode && lights.rows > recordRow) {
        device.queue.writeTexture(
          { texture: this._texture, origin: [0, recordRow] },
          lights.data,
          { offset: recordRow * bytesPerRow, bytesPerRow },
          [spatialLightTextureWidth, lights.rows - recordRow],
        );
      } else if (!lights.listMode) {
        device.queue.writeTexture({ texture: this._texture }, lights.data, { bytesPerRow }, [spatialLightTextureWidth, lights.rows]);
      }

      recordUpload(this._accounting, metrics, uploadBytes(lights));
      this._version = lights.version;
    }
  }

  public reset(): void {
    this._texture?.destroy();
    this._accounting.free(this._rows * bytesPerRow);
    this._texture = this._view = null;
    this._rows = 0;
    this._version = -1;
  }
}
