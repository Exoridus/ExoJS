import { Color, Scene, type Seconds } from '@codexo/exojs';
import {
  ForwardLighting,
  type Lighting,
  LightmapLighting,
  LitMaterial,
  PointLight,
  PolygonOccluder,
  RadianceLighting,
} from '@codexo/exojs/lighting/2d';
import { Container, type RenderingContext, Sprite, Texture } from '@codexo/exojs/rendering';

import {
  LIT_FIELD_SIZE,
  LIT_LIGHT_RADIUS,
  LIT_OCCLUDER_BOXES,
  LIT_SPRITE_COUNT,
  LIT_SPRITE_SIZE,
  litLightAt,
  litOccluderBox,
  litSpriteAt,
} from '../../../packages/exojs-bench/src/rendering/lighting.ts';
import { createDistinctTextureCanvas } from '../../../packages/exojs-bench/src/rendering/sceneAssets.ts';

export interface RadianceFixtureOptions {
  readonly lights: number;
  readonly occluders: number;
  readonly sprites: number;
  readonly resolution: number;
  readonly probeSpacing: number;
  readonly motion?: 'static' | 'lights' | 'geometry' | 'camera' | 'combined';
  /** Renderer under test. Defaults to Radiance; Forward lights sprites through one shared LitMaterial and casts no shadows. */
  readonly renderer?: 'radiance' | 'lightmap' | 'forward';
  /** Lightmap only: every occluder becomes a colored transmission sheet across its box diagonal instead of an opaque box. */
  readonly transmission?: boolean;
}

const sheetColors: ReadonlyArray<readonly [number, number, number]> = [
  [1, 0.5, 0.25],
  [0.5, 1, 0.5],
  [0.25, 0.5, 1],
];

/**
 * Source-derived benchmark geometry. The original source fixes 24 boxes; any
 * other count is a documented lattice extension, not a recovered raw fixture.
 */
const boxAt = (index: number, count: number): ReadonlyArray<{ x: number; y: number }> => {
  if (count === LIT_OCCLUDER_BOXES) {
    return litOccluderBox(index);
  }

  const columns = Math.max(1, Math.round(Math.sqrt(count)));
  const spacing = LIT_FIELD_SIZE / columns;
  const left = (index % columns) * spacing + spacing / 4;
  const top = Math.floor(index / columns) * spacing + spacing / 4;
  const size = spacing / 2;

  return [
    { x: left, y: top },
    { x: left + size, y: top },
    { x: left + size, y: top + size },
    { x: left, y: top + size },
  ];
};

/** Uses the surviving native bench's sprite pixels, placements, light lattice and radius verbatim. */
export class RadianceTransportFixture extends Scene {
  public lighting!: Lighting;
  public readonly lights: PointLight[] = [];
  public updateMs = 0;
  public drawSubmissionMs = 0;
  private readonly _options: RadianceFixtureOptions;
  private readonly _boxes: Container[] = [];

  public constructor(options: RadianceFixtureOptions) {
    super();
    this._options = options;
  }

  public get provenance(): Record<string, unknown> {
    return {
      source: 'packages/exojs-bench/src/rendering/lighting.ts',
      spriteSource: 'packages/exojs-bench/src/rendering/sceneAssets.ts:createDistinctTextureCanvas(0, 1)',
      originalRenderer: 'LightmapLighting',
      renderer: this._options.renderer ?? 'radiance',
      fieldSizeWorldUnits: LIT_FIELD_SIZE,
      spriteSizeWorldUnits: LIT_SPRITE_SIZE,
      lightRadiusWorldUnits: LIT_LIGHT_RADIUS,
      spriteCount: this._options.sprites,
      sourceSpriteCount: LIT_SPRITE_COUNT,
      lightCount: this._options.lights,
      occluderBoxes: this._options.occluders,
      geometry:
        this._options.occluders === LIT_OCCLUDER_BOXES
          ? 'Exact source-defined 24-box geometry'
          : 'Extended square lattice; not a recovered historical 144-box fixture',
      motion: this._options.motion ?? 'static',
      motionProvenance: 'New deterministic sine motion; original private moving-Radiance harness was not recovered',
      historicalRawFixtureRecovered: false,
      viewport: 'World coordinates are not rescaled to fit output; output clips the fixed 1200x1200 field normally',
      bounce: 0.5,
      probeSpacing: this._options.probeSpacing,
      lightResolution: this._options.resolution,
      normals: false,
      rasterOccluders: false,
      emissionFields: false,
      densityMedia: false,
    };
  }

  public override init(): void {
    const texture = this.track(new Texture(createDistinctTextureCanvas(0, 1)));
    const field = new Container();
    const renderer = this._options.renderer ?? 'radiance';
    const ambient = new Color(18, 18, 26);
    this.root.addChild(field);
    this.lighting = this.systems.add(
      renderer === 'forward'
        ? new ForwardLighting({ ambient, maxLights: this._options.lights })
        : renderer === 'lightmap'
          ? new LightmapLighting({ ambient, lightResolution: this._options.resolution })
          : new RadianceLighting({
              ambient,
              lightResolution: this._options.resolution,
              probeSpacing: this._options.probeSpacing,
              bounce: 0.5,
            }),
    );
    const material = this.lighting instanceof ForwardLighting ? this.track(new LitMaterial({ lighting: this.lighting })) : null;

    for (let index = 0; index < this._options.sprites; index++) {
      const placement = litSpriteAt(index, this._options.sprites);
      const sprite = new Sprite(texture);
      sprite.width = LIT_SPRITE_SIZE;
      sprite.height = LIT_SPRITE_SIZE;
      sprite.setPosition(placement.x, placement.y);

      if (material !== null) {
        sprite.material = material;
      }

      field.addChild(sprite);
    }

    for (let index = 0; index < this._options.lights; index++) {
      const placement = litLightAt(index);
      const lamp = new PointLight({ radius: LIT_LIGHT_RADIUS, intensity: placement.intensity });
      lamp.setPosition(placement.x, placement.y);
      this.root.addChild(lamp);
      this.lights.push(lamp);
      this.lighting.add(lamp);
    }

    for (let index = 0; renderer !== 'forward' && index < this._options.occluders; index++) {
      // The surviving native benchmark's polygon boxes cast but do not draw.
      const node = new Container();
      this.root.addChild(node);
      this._boxes.push(node);
      const points = boxAt(index, this._options.occluders);
      this.lighting.occludeFrom(
        this._options.transmission
          ? new PolygonOccluder([points[0]!, points[2]!], { node, closed: false, transmission: sheetColors[index % 3] })
          : new PolygonOccluder(points, { node }),
      );
    }

    this.setFrame(0);
  }

  public setFrame(frame: number): void {
    const time = frame / 60;
    const motion = this._options.motion ?? 'static';

    if (motion === 'lights' || motion === 'combined') {
      for (let index = 0; index < this.lights.length; index++) {
        const placement = litLightAt(index);
        this.lights[index].setPosition(
          placement.x + Math.sin(time * 0.7 + index) * 30,
          placement.y + Math.sin(time * 0.5 + index * 1.7) * 30,
        );
      }
    }

    if ((motion === 'geometry' || motion === 'combined') && this._boxes[0] !== undefined) {
      this._boxes[0].setPosition(Math.sin(time * 0.8) * 36, Math.sin(time * 0.6) * 24);
    }

    if (motion === 'camera') {
      const view = this.app.rendering.view;
      view.center.set(this.app.width / 2 + Math.sin(time * 0.65) * 90, this.app.height / 2 + Math.sin(time * 0.45) * 45);
      view.rotation = Math.sin(time * 0.35) * 7;
      view.setZoom(1 + Math.sin(time * 0.4) * 0.08);
    }
  }

  public override update(_delta: Seconds): void {
    // The common qualification harness advances a deterministic frame exactly once.
  }

  public override draw(context: RenderingContext): void {
    const started = performance.now();
    context.render(this.root);
    this.drawSubmissionMs = performance.now() - started;
  }
}
