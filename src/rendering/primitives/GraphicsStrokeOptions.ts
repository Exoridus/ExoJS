/** Stroke layout and contour styling for Graphics. Omitted values use the documented defaults. */
export interface GraphicsStrokeOptions {
  /** Width units: local coordinates, or logical root-canvas pixels (texels on an explicit RenderTexture). Default: `local`. */
  readonly widthSpace?: 'local' | 'screen';
  /** Minimum projected width in logical root-canvas pixels (texels on an explicit RenderTexture). Default: `0`. */
  readonly minScreenWidth?: number;
  /** Shape at open endpoints and dash endpoints. Default: `butt`. */
  readonly cap?: 'butt' | 'round' | 'square';
  /** Shape at connected vertices. Default: `miter`. */
  readonly join?: 'miter' | 'bevel' | 'round';
  /** Maximum miter length divided by the half-width; finite and at least 1. Default: `14`. */
  readonly miterLimit?: number;
  /** Alternating nonnegative ON/OFF lengths in widthSpace units. Odd patterns repeat twice; all-zero patterns are solid. */
  readonly dash?: readonly number[];
  /** Signed distance into the repeating dash pattern. Default: `0`. */
  readonly dashOffset?: number;
  /** One-sided alignment requires a closed simple contour with a nonintersecting offset. Default: `center`. */
  readonly alignment?: 'center' | 'inside' | 'outside';
}
