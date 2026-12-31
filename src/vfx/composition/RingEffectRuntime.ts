import { Color } from '#core/Color';
import { BlendModes } from '#rendering/types';
import { Drawable } from '#rendering/Drawable';
import { Graphics } from '#rendering/primitives/Graphics';

import type { EffectParameterValue, EffectProperty, RingEffectLayer } from './EffectDefinition';
import { EffectFormatError } from './EffectFormatError';
import type { EffectLayerRuntime } from './EffectLayerType';

/** Direct analytic native Graphics presentation. */
export class RingEffectRuntime implements EffectLayerRuntime {
  public readonly node = new Graphics();
  public complete = false;
  private readonly _color: Color;
  private _radius: number;
  private _thickness: number;
  private _opacity: number;
  private _enabled = true;
  private _dirty = true;
  private readonly _additive: boolean;

  public constructor(layer: RingEffectLayer) {
    this._radius = layer.radius ?? 50;
    this._thickness = layer.thickness ?? 3;
    this._opacity = layer.opacity ?? 1;
    this._color = Color.fromHex(layer.tint ?? '#ffffff');
    this._additive = layer.additive === true;
  }

  public advance(_delta: number, _elapsed: number, emitting: boolean): void {
    this.complete = !emitting;
    this.node.visible = emitting && this._enabled;

    if (this._dirty) {
      this._dirty = false;
      this.node.clear();
      this.node.fillColor = Color.transparent;
      const color = this._color.clone();
      color.a *= this._opacity;
      this.node.lineColor = color;
      this.node.lineWidth = this._thickness;
      this.node.drawCircle(0, 0, this._radius);

      for (const child of this.node.children) {
        if (child instanceof Drawable) {
          child.setBlendMode(this._additive ? BlendModes.Additive : BlendModes.Normal);
        }
      }
    }
  }

  public set(property: EffectProperty, value: EffectParameterValue): void {
    if (property === 'tint' && value instanceof Color) {
      if (!this._color.equals(value)) {
        this._color.copy(value);
        this._dirty = true;
      }

      return;
    }

    if (property === 'enabled' && typeof value === 'boolean') {
      this._enabled = value;

      return;
    }

    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > (property === 'opacity' ? 1 : 1e6)) {
      throw new EffectFormatError(`binding.${property}`, 'invalid ring property value');
    }

    if (property === 'radius') {
      this._dirty ||= this._radius !== value;
      this._radius = value;
    } else if (property === 'thickness') {
      this._dirty ||= this._thickness !== value;
      this._thickness = value;
    } else if (property === 'opacity') {
      this._dirty ||= this._opacity !== value;
      this._opacity = value;
    } else {
      throw new EffectFormatError(`binding.${property}`, 'unsupported ring property');
    }
  }

  public destroy(): void {
    this.node.destroy();
  }
}
