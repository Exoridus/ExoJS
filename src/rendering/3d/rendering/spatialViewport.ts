import type { SpatialRenderView } from '#rendering/3d/spatialTypes';

interface PixelViewport {
  x: number;
  y: number;
  width: number;
  height: number;
}

const validateNormalizedViewport = (viewport: SpatialRenderView['viewport']): void => {
  if (
    !Number.isFinite(viewport.x) ||
    !Number.isFinite(viewport.y) ||
    !Number.isFinite(viewport.width) ||
    !Number.isFinite(viewport.height) ||
    viewport.x < 0 ||
    viewport.y < 0 ||
    viewport.x >= 1 ||
    viewport.y >= 1 ||
    viewport.width <= 0 ||
    viewport.height <= 0 ||
    viewport.x + viewport.width > 1 ||
    viewport.y + viewport.height > 1
  ) {
    throw new RangeError('Spatial viewports must have positive normalized bounds inside the destination.');
  }
};

/** Shared by rendering, projection, picking and on-demand snapshots. Never allocates. */
export const writeSpatialPixelViewport = (
  out: PixelViewport,
  viewport: SpatialRenderView['viewport'],
  width: number,
  height: number,
): void => {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
    throw new RangeError('Spatial target dimensions must be positive safe integers.');
  }

  validateNormalizedViewport(viewport);
  // A positive rectangle near the right/bottom edge can round both endpoints to
  // the target extent. Keep its required one-pixel minimum inside that extent.
  const left = Math.min(width - 1, Math.round(viewport.x * width));
  const top = Math.min(height - 1, Math.round(viewport.y * height));
  const right = Math.min(width, Math.max(left + 1, Math.round((viewport.x + viewport.width) * width)));
  const bottom = Math.min(height, Math.max(top + 1, Math.round((viewport.y + viewport.height) * height)));
  out.x = left;
  out.y = top;
  out.width = right - left;
  out.height = bottom - top;
};
