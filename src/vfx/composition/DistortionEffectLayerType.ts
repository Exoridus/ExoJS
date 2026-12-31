import { Container } from '#rendering/Container';
import type { RenderNode } from '#rendering/RenderNode';
import { DistortionField } from '#vfx/DistortionField';
import { DistortionSource } from '#vfx/DistortionSource';

import type { DistortionEffectLayer, EffectParameterValue, EffectProperty } from './effectDefinition';
import { EffectFormatError } from './EffectFormatError';
import type { EffectLayerContext, EffectLayerRuntime, EffectLayerType } from './EffectLayerType';

const limits: Readonly<Record<string, readonly [number, number]>> = {
  radius: [0, 1e6],
  strength: [-16000, 16000],
  thickness: [0.001, 2],
};

const source = (layer: DistortionEffectLayer): DistortionSource => {
  const { type: _type, field: _field, ...options } = layer;

  return new DistortionSource(options);
};

class DistortionEffectRuntime implements EffectLayerRuntime {
  public readonly node: RenderNode = new Container();
  private readonly _source: DistortionSource;
  private _field: DistortionField | null;
  private _enabled = true;

  public constructor(layer: DistortionEffectLayer, field: DistortionField) {
    this._source = source(layer);
    // Hidden until advance has placed it; the field may render before the first step.
    this._source.enabled = false;
    this._field = field;

    try {
      field.add(this._source);
    } catch (error) {
      this.node.destroy();

      throw error;
    }
  }

  public get complete(): boolean {
    return this._field === null;
  }

  public advance(_delta: number, _elapsed: number, emitting: boolean): void {
    if (!emitting) {
      this._release();

      return;
    }

    const transform = this.node.getWorldTransform();
    this._source.x = transform.x;
    this._source.y = transform.y;
    this._source.enabled = this._enabled;
  }

  public set(property: EffectProperty, value: EffectParameterValue): void {
    const range = Object.hasOwn(limits, property) ? limits[property] : undefined;

    if (property === 'enabled' && typeof value === 'boolean') {
      this._enabled = value;
    } else if (range !== undefined && typeof value === 'number' && value >= range[0] && value <= range[1]) {
      this._source[property as 'radius' | 'strength' | 'thickness'] = value;
    } else {
      throw new EffectFormatError(`binding.${property}`, 'unsupported or out-of-range distortion property');
    }
  }

  public destroy(): void {
    this._release();
    this.node.destroy();
  }

  private _release(): void {
    this._field?.remove(this._source);
    this._field = null;
  }
}

/** Options for {@link DistortionEffectLayerType}. */
export interface DistortionEffectLayerTypeOptions {
  /**
   * Receives the source of every layer that names no `field` resource. The caller owns, renders and
   * destroys the field after the instances that use it; its domain must be world coordinates, since
   * sources follow the layer's world position.
   */
  readonly field?: DistortionField;
}

/**
 * Runtime for the built-in `distortion` layer: register it in VisualEffectOptions.layerTypes or a
 * VisualEffectAssetType. Each playing layer borrows one source slot of the field, so the field's
 * `maxSources` bounds concurrent layers; exceeding it fails the instance. Distortion layers are
 * analytic and seek directly.
 */
export class DistortionEffectLayerType implements EffectLayerType<DistortionEffectLayer> {
  public readonly type = 'distortion';
  public readonly analytic = true;
  private readonly _field: DistortionField | undefined;

  public constructor(options: DistortionEffectLayerTypeOptions = {}) {
    this._field = options.field;
  }

  public validate(data: Readonly<Record<string, unknown>>): void {
    try {
      // Packing applies the same kind and range checks the field enforces when it renders.
      source(data as unknown as DistortionEffectLayer)._pack(new Float32Array(16), 0, 0, 0);
    } catch (error) {
      throw new EffectFormatError('distortion', error instanceof Error ? error.message : String(error));
    }
  }

  public instantiate(layer: DistortionEffectLayer, context: EffectLayerContext): EffectLayerRuntime {
    const field = layer.field === undefined ? this._field : context.resources.get(layer.field);

    if (!(field instanceof DistortionField)) {
      throw new EffectFormatError('field', 'expected a DistortionField resource or a registered field');
    }

    return new DistortionEffectRuntime(layer, field);
  }
}
