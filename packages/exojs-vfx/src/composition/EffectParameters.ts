import { Color } from '@codexo/exojs';

import type { EffectParameterDeclarations, EffectParameterValue, EffectParameterValues } from './EffectDefinition';
import { EffectFormatError } from './EffectFormatError';

/** Internal value store behind typed property setters; changes are observed once per update. */
export class EffectParameters<D extends EffectParameterDeclarations> {
  public readonly values: EffectParameterValues<D>;
  private readonly _values = new Map<string, EffectParameterValue>();
  private readonly _colors = new Map<string, number>();
  private _revision = 0;

  public constructor(
    private readonly _declarations: D,
    overrides: Partial<EffectParameterValues<D>> = {},
  ) {
    const values: Record<string, EffectParameterValue> = {};

    for (const [name, declaration] of Object.entries(_declarations)) {
      this._values.set(name, declaration.type === 'color' ? Color.fromHex(declaration.default) : declaration.default);
      Object.defineProperty(values, name, {
        enumerable: true,
        get: () => this._values.get(name),
        set: (value: EffectParameterValue) => {
          const update: Record<string, EffectParameterValue> = { [name]: value };
          this.set(update as Partial<EffectParameterValues<D>>);
        },
      });
    }

    this.values = Object.seal(values) as EffectParameterValues<D>;
    this.set(overrides);
  }

  public get revision(): number {
    for (const [name, value] of this._values) {
      if (value instanceof Color) {
        const packed = value.toRgba8();

        if (this._colors.get(name) !== packed) {
          this._colors.set(name, packed);
          this._revision++;
        }
      }
    }

    return this._revision;
  }

  public get(name: string): EffectParameterValue {
    const value = this._values.get(name);

    if (value === undefined) {
      throw new EffectFormatError(`parameters.${name}`, 'unknown parameter');
    }

    return value;
  }

  /** Validate all writes before applying any, so an invalid batch leaves the instance unchanged. */
  public set(values: Partial<EffectParameterValues<D>>): void {
    const pending: Array<readonly [string, EffectParameterValue]> = [];

    for (const [name, raw] of Object.entries(values)) {
      const declaration = Object.hasOwn(this._declarations, name) ? this._declarations[name] : undefined;

      if (declaration === undefined) {
        throw new EffectFormatError(`parameters.${name}`, 'unknown parameter');
      }

      let value: EffectParameterValue;

      if (declaration.type === 'number') {
        if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < (declaration.min ?? -1e9) || raw > (declaration.max ?? 1e9)) {
          throw new EffectFormatError(`parameters.${name}`, 'number is outside its declared range');
        }

        value = raw;
      } else if (declaration.type === 'boolean') {
        if (typeof raw !== 'boolean') {
          throw new EffectFormatError(`parameters.${name}`, 'expected a boolean');
        }

        value = raw;
      } else {
        if (!(raw instanceof Color)) {
          throw new EffectFormatError(`parameters.${name}`, 'expected a native Color');
        }

        value = raw.clone();
      }

      pending.push([name, value]);
    }

    for (const [name, value] of pending) {
      const previous = this._values.get(name);

      if (previous instanceof Color && value instanceof Color ? previous.toRgba8() === value.toRgba8() : previous === value) {
        continue;
      }

      this._values.set(name, value);
      this._revision++;
    }
  }
}
