import { DestroyScope } from '#core/DestroyScope';
import type { RenderBackend } from '#rendering/RenderBackend';
import { Filter } from '#rendering/filters/Filter';
import type { RenderTexture } from '#rendering/texture/RenderTexture';
import { ShaderFilter } from '#rendering/filters/ShaderFilter';
import { View } from '#rendering/View';

import fragment from '#vfx/shaders/vfx-refraction.frag';
import wgsl from '#vfx/shaders/vfx-refraction.wgsl';

import { isVfxBackendAvailable } from './backendAvailability';
import type { GpuField } from './GpuField';

/** Options for applying a domain-space displacement field to a camera capture. */
export interface RefractionFilterOptions {
  /** The camera used to produce the complete input texture. Borrowed and read live. */
  readonly view?: View;
  /** Multiplier on the signed field vectors. Default 1. */
  readonly strength?: number;
  /** Additional relative RGB separation, in [0, 0.5]. Default 0. */
  readonly chromatic?: number;
  /** What a displaced ray outside the captured viewport samples. Default 'transparent'. */
  readonly edge?: 'transparent' | 'clamp';
}

/**
 * Refracts one camera capture with a shared signed RG field. Camera movement,
 * rotation, zoom and viewport are applied explicitly; field units never depend
 * on DPR or the capture's resolution. Input and output remain linear PMA color,
 * including HDR values. Chromatic samples are unpremultiplied and repremultiplied
 * with the central sample's coverage to avoid colored transparent fringes.
 *
 * This advanced filter expects a full camera capture matching {@link view}.
 * Use {@link DistortionPass} for ordinary scene-subtree composition; an arbitrary
 * node filter capture does not provide the required camera-domain metadata.
 */
export class RefractionFilter extends Filter {
  public readonly field: GpuField;
  public view: View;
  public strength: number;
  public chromatic: number;
  public edge: 'transparent' | 'clamp';

  private readonly _resources = new DestroyScope();
  private readonly _world0 = new Float32Array(4);
  private readonly _world1 = new Float32Array(4);
  private readonly _clip0 = new Float32Array(4);
  private readonly _clip1 = new Float32Array(4);
  private readonly _domain = new Float32Array(4);
  private readonly _viewport = new Float32Array(4);
  private readonly _options = new Float32Array(4);
  private readonly _filter: ShaderFilter;
  private _destroyed = false;

  public constructor(field: GpuField, options: RefractionFilterOptions = {}) {
    super();

    if (field.layout !== 'center' || field.units !== 'domain') {
      throw new Error('RefractionFilter requires a cell-centered displacement field measured in domain units.');
    }

    const bounds = field.bounds;
    this.field = field;
    this.view = options.view ?? new View(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, bounds.width, bounds.height);

    if (options.view === undefined) {
      this._resources.track(this.view);
    }

    this.strength = options.strength ?? 1;
    this.chromatic = options.chromatic ?? 0;
    this.edge = options.edge ?? 'transparent';
    this._filter = this._resources.track(
      new ShaderFilter({
        glsl: { fragment },
        wgsl,
        uniforms: {
          uWorld0: this._world0,
          uWorld1: this._world1,
          uClip0: this._clip0,
          uClip1: this._clip1,
          uDomain: this._domain,
          uViewport: this._viewport,
          uOptions: this._options,
          uField: field.texture,
        },
      }),
    );
  }

  public override apply(backend: RenderBackend, input: RenderTexture, output: RenderTexture, resolution = 1): void {
    if (this._destroyed) {
      throw new Error('RefractionFilter has been destroyed.');
    }

    if (!isVfxBackendAvailable(backend)) {
      return;
    }

    if (input === output || output === this.field.texture || output === this.field.writeTexture) {
      throw new Error('RefractionFilter input, output and borrowed field must not form a texture feedback loop.');
    }

    this._validate();

    this.field.prepare(backend);
    const inverse = this.view.getInverseTransform();
    const projection = this.view.getTransform();
    const bounds = this.field.bounds;
    const viewport = input.getViewport(this.view);

    if (viewport.width <= 0 || viewport.height <= 0 || !finiteTransform(inverse) || !finiteTransform(projection)) {
      throw new Error('RefractionFilter requires a finite camera transform and a nonempty captured viewport.');
    }

    // Keep shader coordinates near the field origin even in far-translated worlds.
    set4(this._world0, inverse.a, inverse.b, inverse.x - bounds.x, 0);
    set4(this._world1, inverse.c, inverse.d, inverse.y - bounds.y, 0);
    set4(this._clip0, projection.a, projection.b, 0, 0);
    set4(this._clip1, projection.c, projection.d, 0, 0);
    set4(this._domain, 0, 0, bounds.width, bounds.height);
    set4(this._viewport, viewport.x / input.width, viewport.y / input.height, viewport.width / input.width, viewport.height / input.height);
    set4(this._options, this.strength, this.chromatic, edgeModes[this.edge], 0);
    this._filter.setUniform('uField', this.field.texture);
    this._filter.apply(backend, input, output, resolution);
  }

  public override destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    super.destroy();
    this._resources.destroy();
  }

  private _validate(): void {
    if (
      !Number.isFinite(this.strength) ||
      Math.abs(this.strength) > 16 ||
      !Number.isFinite(this.chromatic) ||
      this.chromatic < 0 ||
      this.chromatic > 0.5 ||
      !Object.hasOwn(edgeModes, this.edge)
    ) {
      throw new RangeError('Refraction strength must be within +/-16, chromatic within [0, 0.5], and edge transparent or clamp.');
    }

    const view = this.view;
    const viewport = view.viewport;

    if (
      view.destroyed ||
      !positiveFinite(view.width) ||
      !positiveFinite(view.height) ||
      !positiveFinite(viewport.width) ||
      !positiveFinite(viewport.height) ||
      !Number.isFinite(viewport.x) ||
      !Number.isFinite(viewport.y)
    ) {
      throw new Error('RefractionFilter requires a live, nonempty camera and viewport.');
    }
  }
}

const edgeModes = { transparent: 0, clamp: 1 } as const;
const positiveFinite = (value: number): boolean => Number.isFinite(value) && value > 0;
const finiteTransform = (value: { a: number; b: number; c: number; d: number; x: number; y: number }): boolean =>
  Number.isFinite(value.a) &&
  Number.isFinite(value.b) &&
  Number.isFinite(value.c) &&
  Number.isFinite(value.d) &&
  Number.isFinite(value.x) &&
  Number.isFinite(value.y);

const set4 = (data: Float32Array, x: number, y: number, z: number, w: number): void => {
  if (!finiteFloat(x) || !finiteFloat(y) || !finiteFloat(z) || !finiteFloat(w)) {
    throw new RangeError('RefractionFilter camera and domain uniforms must fit finite float32 values.');
  }

  data[0] = x;
  data[1] = y;
  data[2] = z;
  data[3] = w;
};

const finiteFloat = (value: number): boolean => Number.isFinite(Math.fround(value));
