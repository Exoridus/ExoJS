import { Color } from '#core/Color';
import { PointLight3D } from '#lighting/3d/PointLight3D';
import type { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import { Node3D } from '#rendering/3d/Node3D';

import type { EffectParameterValue, EffectProperty } from '#vfx/composition/EffectDefinition';
import type { LightEffectLayer3D } from '#vfx/3d/composition/EffectDefinition3D';
import { EffectFormatError } from '#vfx/composition/EffectFormatError';
import type { EffectLayerContext3D, EffectLayerRuntime3D, EffectLayerType3D } from '#vfx/3d/composition/EffectLayerType3D';
import { effectIdentifier, effectKeys, effectNumber, effectRecord, effectTint } from '#vfx/composition/effectValidation';

const normalizeLightLayer3D = (value: unknown, path: string): LightEffectLayer3D => {
  const item = effectRecord(value, path);
  effectKeys(item, ['type', 'environment', 'tint', 'intensity', 'radius'], path);

  if (item.type !== 'light3d') {
    throw new EffectFormatError(`${path}.type`, 'expected light3d');
  }

  return {
    type: 'light3d',
    environment: effectIdentifier(item.environment, `${path}.environment`),
    tint: effectTint(item.tint ?? '#ffffff', `${path}.tint`),
    intensity: effectNumber(item.intensity ?? 1, `${path}.intensity`, 0, 10000),
    radius: effectNumber(item.radius ?? 5, `${path}.radius`, 1e-6, 1e6),
  };
};

const origin = { x: 0, y: 0, z: 0 };
const linear = new Float32Array(4);

const linearRgb = (color: Color): [number, number, number] => {
  color.writeLinear(linear);

  const [red = 0, green = 0, blue = 0] = linear;

  return [red, green, blue];
};

class LightEffectRuntime3D implements EffectLayerRuntime3D {
  public readonly node = new Node3D();
  private readonly _light: PointLight3D;
  private readonly _environment: SpatialEnvironment;
  private readonly _intensity: number;
  private _open = true;
  private _enabled = true;

  public constructor(layer: LightEffectLayer3D, context: EffectLayerContext3D) {
    const environment = context.resources.get(layer.environment);

    // Structural check: importing the SpatialEnvironment class would add its lighting module to every VFX bundle.
    if (!Array.isArray((environment as Partial<SpatialEnvironment> | undefined)?.pointLights)) {
      throw new EffectFormatError(`resources.${layer.environment}`, 'expected a borrowed SpatialEnvironment');
    }

    this._environment = environment as SpatialEnvironment;
    this._intensity = layer.intensity ?? 1;
    this._light = new PointLight3D({
      color: linearRgb(Color.fromHex(layer.tint ?? '#ffffff')),
      radius: layer.radius ?? 5,
      intensity: this._intensity,
    });
  }

  public get complete(): boolean {
    return !this._open;
  }

  public advance(_delta: number, _elapsed: number, emitting: boolean): void {
    this._open = emitting;
    this._shine(emitting && this._enabled);
  }

  public set(property: EffectProperty, value: EffectParameterValue): void {
    if (property === 'tint' && value instanceof Color) {
      this._light.color = linearRgb(value);
    } else if (property === 'enabled' && typeof value === 'boolean') {
      this._enabled = value;

      if (!value) {
        this._shine(false);
      }
    } else if (property === 'opacity' && typeof value === 'number' && value >= 0 && value <= 1) {
      this._light.intensity = this._intensity * value;
    } else if (property === 'radius' && typeof value === 'number' && value > 0 && value <= 1e6) {
      this._light.radius = value;
    } else {
      throw new EffectFormatError(`binding.${property}`, 'unsupported or out-of-range light property');
    }
  }

  public destroy(): void {
    this._shine(false);
  }

  private _shine(on: boolean): void {
    const lights = this._environment.pointLights;
    const index = lights.indexOf(this._light);

    if (on) {
      this.node.getWorldMatrix().transformPoint(origin, this._light.position);

      if (index === -1 && lights.length + this._environment.punctualLights.length < this._environment.maxPointLights) {
        lights.push(this._light);
      }
    } else if (index !== -1) {
      lights.splice(index, 1);
    }
  }
}

/**
 * Runtime for the optional `light3d` layer: register it in VisualEffectOptions3D.layerTypes or a
 * VisualEffectAssetType3D. Each playing layer owns one PointLight3D and adds it to the borrowed
 * SpatialEnvironment only while its window is open and it is enabled, at the layer's world position
 * from the last update. A full environment defers admission until an update finds a free slot.
 * It never lights anything through particles. It is an explicit light that an effect carries.
 * Light layers are analytic and seek directly.
 */
export class LightEffectLayerType3D implements EffectLayerType3D<LightEffectLayer3D> {
  public readonly type = 'light3d' as const;
  public readonly analytic = true;

  public validate(data: Readonly<Record<string, unknown>>): void {
    normalizeLightLayer3D(data, 'light3d');
  }

  public instantiate(layer: LightEffectLayer3D, context: EffectLayerContext3D): EffectLayerRuntime3D {
    return new LightEffectRuntime3D(layer, context);
  }
}
