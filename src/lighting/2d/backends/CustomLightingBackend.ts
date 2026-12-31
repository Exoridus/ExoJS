import type { Color } from '#core/Color';
import type { LightingDebugView } from '#lighting/2d/Lighting';
import type { LightingRenderer, OccluderView } from '#lighting/2d/LightingRenderer';
import type { Light } from '#lighting/2d/lights/Light';
import type { NormalSurface } from '#lighting/2d/normals/NormalSurface';
import type { Rectangle } from '#math/Rectangle';

import type { LightingBackend } from './LightingBackend';

/** Keep native quality, raster and material contracts private to the stock renderers. */
export class CustomLightingBackend implements LightingBackend {
  public readonly quality = 'custom';
  public readonly rasterisesOccluders = false;
  public readonly readsSurfaces = true;
  public readonly hdr = false;
  public debug: LightingDebugView = null;
  public debugExposure = 1;
  public activeLightCount = 0;
  public activeSurfaceCount = 0;

  readonly #renderer: LightingRenderer;
  #attached = false;

  public constructor(renderer: LightingRenderer) {
    this.#renderer = renderer;
  }

  public get castsShadows(): boolean {
    return this.#renderer.castsShadows ?? false;
  }

  public collectRegion(out: Rectangle, directional?: boolean): boolean {
    return this.#renderer.collectRegion?.(out, directional) ?? false;
  }

  public publish(lights: readonly Light[], ambient: Color, occluders: OccluderView, surfaces: readonly NormalSurface[]): void {
    this.#renderer.publish(lights, ambient, occluders, surfaces);
    this.activeLightCount = lights.length;
    this.activeSurfaceCount = surfaces.length;
  }

  public attach(): void {
    if (this.#attached) {
      return;
    }

    this.#attached = true;

    try {
      this.#renderer.attach();
    } catch (error) {
      this.detach();

      throw error;
    }
  }

  public detach(): void {
    if (this.#attached) {
      this.#attached = false;
      this.#renderer.detach();
    }
  }

  public destroy(): void {
    try {
      this.detach();
    } finally {
      this.#renderer.destroy();
    }
  }
}
