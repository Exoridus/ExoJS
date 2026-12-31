import { Signal } from '#core/Signal';

import { dispatchResourceSignal } from '#core/resourceSignals';

let nextArrayId = 1;

/** Same-size RGBA8 layers in linear, premultiplied form, suitable for filtering on either backend. */
export class TextureArray3D {
  public readonly id = nextArrayId++;
  public readonly onChanged = new Signal();
  public readonly onDestroy = new Signal();
  public readonly width: number;
  public readonly height: number;
  public readonly nearest: boolean;
  public readonly colorSpace = 'linear' as const;
  public readonly alphaMode = 'premultiplied' as const;
  private readonly _layers: Uint8Array[];
  private _version = 1;
  private _destroyed = false;

  public constructor(
    width: number,
    height: number,
    layers: readonly Uint8Array[],
    options: { nearest?: boolean; colorSpace?: 'linear' | 'srgb'; alphaMode?: 'straight' | 'premultiplied' } = {},
  ) {
    if (
      !Number.isSafeInteger(width) ||
      !Number.isSafeInteger(height) ||
      width < 1 ||
      height < 1 ||
      !Number.isSafeInteger(width * height * 4)
    ) {
      throw new RangeError('TextureArray3D requires positive integral dimensions.');
    }

    if (layers.length === 0 || layers.length > 2048) {
      throw new RangeError('TextureArray3D requires 1..2048 layers; device limits may be lower.');
    }

    this.width = width;
    this.height = height;
    this.nearest = options.nearest ?? false;
    this._layers = layers.map(layer => this._convert(layer, options.colorSpace ?? 'srgb', options.alphaMode ?? 'straight'));
  }

  public get layers(): readonly Uint8Array[] {
    return this._layers;
  }

  public get version(): number {
    return this._version;
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  public updateLayer(
    index: number,
    bytes: Uint8Array,
    options: { colorSpace?: 'linear' | 'srgb'; alphaMode?: 'straight' | 'premultiplied' } = {},
  ): this {
    if (this._destroyed) {
      throw new Error('Cannot update a destroyed TextureArray3D.');
    }

    if (!Number.isInteger(index) || index < 0 || index >= this._layers.length) {
      throw new RangeError('Texture array layer index is out of range.');
    }

    this._layers[index] = this._convert(bytes, options.colorSpace ?? 'srgb', options.alphaMode ?? 'straight');
    this._version++;
    dispatchResourceSignal(this.onChanged);

    return this;
  }

  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;

    try {
      dispatchResourceSignal(this.onDestroy);
    } finally {
      this.onChanged.destroy();
      this.onDestroy.destroy();
    }
  }

  private _convert(bytes: Uint8Array, space: 'linear' | 'srgb', alpha: 'straight' | 'premultiplied'): Uint8Array {
    if (!(bytes instanceof Uint8Array) || bytes.length !== this.width * this.height * 4) {
      throw new RangeError('Texture array layer has the wrong RGBA8 byte length.');
    }

    if (!['linear', 'srgb'].includes(space) || !['straight', 'premultiplied'].includes(alpha)) {
      throw new RangeError('Unknown texture-array color interpretation.');
    }

    const result = new Uint8Array(bytes.length);

    for (let offset = 0; offset < bytes.length; offset += 4) {
      const coverage = bytes[offset + 3]! / 255;

      for (let channel = 0; channel < 3; channel++) {
        let value = bytes[offset + channel]! / 255;

        if (alpha === 'premultiplied') {
          value = coverage > 0 ? Math.min(1, value / coverage) : 0;
        }

        if (space === 'srgb') {
          value = value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        }

        result[offset + channel] = Math.round(value * coverage * 255);
      }

      result[offset + 3] = bytes[offset + 3]!;
    }

    return result;
  }
}
