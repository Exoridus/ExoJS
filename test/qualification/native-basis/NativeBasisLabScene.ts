import { Color, Scene } from '@codexo/exojs';
import { Rectangle } from '@codexo/exojs/math';
import {
  Graphics,
  type RenderingContext,
  RenderTexture,
  ScaleModes,
  Sprite,
  Text,
  type Texture,
  TextureFormat,
} from '@codexo/exojs/rendering';

/** Matched native draws, including actual GPU mip sampling before inspection. */
export class NativeBasisLabScene extends Scene {
  private readonly _owned: Array<{ destroy(): void }> = [];
  private readonly _sources: Sprite[] = [];
  private readonly _targets: RenderTexture[] = [];
  private readonly _detail: Sprite[] = [];
  private _dirty = false;
  private _rendered: (() => void) | undefined;
  private _zoom = 4;

  public setComparison(
    textures: Texture[],
    mip: number,
    sampling: string,
    zoom: number,
    footprint: number,
    nativeOwner: { destroy(): void },
  ): Promise<void> {
    this._clear();
    this._zoom = zoom;
    this._owned.push(nativeOwner);
    const width = Math.max(1, Math.floor((textures[0].width / 2 ** mip) * footprint));
    const height = Math.max(1, Math.floor((textures[0].height / 2 ** mip) * footprint));
    const checker = new Graphics();
    checker.lineWidth = 0;
    this.root.addChild(checker);
    this._owned.push(checker);
    const names = ['Original pixels', 'Decoded reference', 'WASM target', 'TypeScript target'];

    for (let column = 0; column < textures.length; column++) {
      const x = 20 + column * 280;

      for (const top of [52, 342]) {
        for (let cy = 0; cy < 224; cy += 16) {
          for (let cx = 0; cx < 224; cx += 16) {
            checker.fillColor = new Color((cx + cy) % 32 === 0 ? 0xf9faf7 : 0xd5ddd4);
            checker.drawRectangle(x + cx, top + cy, 16, 16);
          }
        }
      }

      const texture = textures[column];
      texture.setScaleMode(
        sampling === 'nearest'
          ? ScaleModes.NearestMipmapNearest
          : sampling === 'linear'
            ? ScaleModes.LinearMipmapNearest
            : ScaleModes.LinearMipmapLinear,
      );
      const source = new Sprite(texture);
      source.width = width;
      source.height = height;
      const target = new RenderTexture(width, height, {
        format: TextureFormat.Rgba8Srgb,
        scaleMode: sampling === 'nearest' ? ScaleModes.Nearest : ScaleModes.Linear,
      });
      const full = new Sprite(target).setPosition(x, 52);
      full.width = 224;
      full.height = (224 * height) / width;
      const detail = new Sprite(target).setPosition(x, 342);
      const label = new Text(names[column], { fontSize: 17, fillColor: new Color(0x23322d) }).setPosition(x, 20);
      const caption = new Text(`${width} × ${height} · LOD ${Math.log2(textures[0].width / width).toFixed(2)}`, {
        fontSize: 13,
        fillColor: new Color(0x64746b),
      }).setPosition(x, 286);
      const detailLabel = new Text(`${zoom}× detail`, { fontSize: 13, fillColor: new Color(0x64746b) }).setPosition(x, 318);
      this._sources.push(source);
      this._targets.push(target);
      this._detail.push(detail);
      this.root.addChild(full, detail, label, caption, detailLabel);
      this._owned.push(source, target, full, detail, label, caption, detailLabel);

      if (column < 3) {
        this._owned.push(texture);
      }
    }

    this.inspect(0.5, 0.5);
    this._dirty = true;

    return new Promise(resolve => {
      this._rendered = resolve;
    });
  }

  public inspect(u: number, v: number): void {
    for (const [index, detail] of this._detail.entries()) {
      const target = this._targets[index];
      const span = Math.max(1, Math.floor(Math.min(target.width, target.height) / this._zoom));
      const x = Math.min(target.width - span, Math.max(0, Math.floor(u * target.width - span / 2)));
      const y = Math.min(target.height - span, Math.max(0, Math.floor(v * target.height - span / 2)));
      detail.setTextureFrame(new Rectangle(x, y, span, span));
      detail.width = 224;
      detail.height = 224;
    }
  }

  public async comparePixels(): Promise<{ exact: boolean; maximum: number; rmse: number; psnr: number; visiblePixels: number }> {
    const pixels = await Promise.all(this._targets.slice(1).map(target => this.app.rendering.readPixels(target)));
    const [rgba, reference, native] = pixels.map(pixel => pixel.data);
    let exact = reference.length === native.length;
    let maximum = 0;
    let squared = 0;
    let visiblePixels = 0;

    for (let index = 0; index < native.length; index++) {
      exact &&= native[index] === reference[index];

      if (index % 4 === 3 && native[index] > 0) {
        visiblePixels++;
      }

      const difference = Math.abs(native[index] - rgba[index]);
      maximum = Math.max(maximum, difference);
      squared += difference * difference;
    }

    const rmse = Math.sqrt(squared / native.length);

    return { exact, maximum, rmse, visiblePixels, psnr: rmse === 0 ? Infinity : 20 * Math.log10(255 / rmse) };
  }

  public override draw(context: RenderingContext): void {
    if (this._dirty) {
      for (const [index, source] of this._sources.entries()) {
        context.renderTo(source, { target: this._targets[index], clear: Color.transparentBlack });
      }

      this._dirty = false;
      this._rendered?.();
      this._rendered = undefined;
    }

    context.render(this.root);
  }

  public override destroy(): void {
    this._clear();
    super.destroy();
  }

  private _clear(): void {
    this._rendered?.();
    this._rendered = undefined;
    this.root.removeChildren();

    for (const resource of this._owned.splice(0)) {
      resource.destroy();
    }

    this._sources.length = 0;
    this._targets.length = 0;
    this._detail.length = 0;
  }
}
