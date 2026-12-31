import { Color } from '#core/Color';
import type { Light } from '#lighting/2d/lights/Light';
import { PointLight } from '#lighting/2d/lights/PointLight';
import { SpotLight } from '#lighting/2d/lights/SpotLight';

import type { EffectParameterValue, EffectProperty, LightEffectLayer } from '#vfx/composition/EffectDefinition';
import { EffectFormatError } from '#vfx/composition/EffectFormatError';
import type { EffectLayerRuntime, EffectLayerType } from '#vfx/composition/EffectLayerType';

const limits: Readonly<Record<string, readonly [number, number]>> = {
  intensity: [0, 10000],
  radius: [0, 1e6],
  height: [0, 1e6],
  softness: [0, 1],
  angle: [0, 90],
  coneSoftness: [0, 1],
};

class LightEffectRuntime implements EffectLayerRuntime {
  public readonly node: Light;
  private readonly _intensity: number;
  private _open = true;
  private _enabled = true;

  public constructor(layer: LightEffectLayer) {
    const { type: _type, kind, tint, ...options } = layer;
    const color = Color.fromHex(tint ?? '#ffffff');

    this.node = kind === 'spot' ? new SpotLight({ ...options, color }) : new PointLight({ ...options, color });
    this._intensity = this.node.intensity;
    // Dark until the first advance has placed it.
    this.node.enabled = false;
  }

  public get complete(): boolean {
    return !this._open;
  }

  public advance(_delta: number, _elapsed: number, emitting: boolean): void {
    this._open = emitting;
    this.node.enabled = emitting && this._enabled;
  }

  public set(property: EffectProperty, value: EffectParameterValue): void {
    if (property === 'tint' && value instanceof Color) {
      this.node.color.copy(value);
    } else if (property === 'enabled' && typeof value === 'boolean') {
      this._enabled = value;
      this.node.enabled &&= value;
    } else if (property === 'opacity' && typeof value === 'number' && value >= 0 && value <= 1) {
      this.node.intensity = this._intensity * value;
    } else if (property === 'radius' && typeof value === 'number' && value >= 0 && value <= 1e6) {
      (this.node as PointLight | SpotLight).radius = value;
    } else {
      throw new EffectFormatError(`binding.${property}`, 'unsupported or out-of-range light property');
    }
  }

  public destroy(): void {
    this.node.destroy();
  }
}

/**
 * Runtime for the built-in `light` layer: register it in VisualEffectOptions.layerTypes or a
 * VisualEffectAssetType. Each playing layer owns a PointLight or SpotLight that shines while the
 * layer's window is open and joins the scene's Lighting like any other light. `opacity` scales the
 * authored intensity, `radius` sets the light radius and `tint` its color. Light layers are analytic
 * and seek directly.
 */
export class LightEffectLayerType implements EffectLayerType<LightEffectLayer> {
  public readonly type = 'light';
  public readonly analytic = true;

  public validate(data: Readonly<Record<string, unknown>>): void {
    if (data.kind !== undefined && data.kind !== 'point' && data.kind !== 'spot') {
      throw new EffectFormatError('kind', 'expected point or spot');
    }

    if (data.tint !== undefined && !(typeof data.tint === 'string' && /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(data.tint))) {
      throw new EffectFormatError('tint', 'expected a hex color');
    }

    for (const [key, [min, max]] of Object.entries(limits)) {
      const value = data[key];

      if (value !== undefined && !(typeof value === 'number' && value >= min && value <= max)) {
        throw new EffectFormatError(key, `expected a number in [${min}, ${max}]`);
      }
    }
  }

  public instantiate(layer: LightEffectLayer): EffectLayerRuntime {
    return new LightEffectRuntime(layer);
  }
}
