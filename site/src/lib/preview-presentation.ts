export interface PreviewViewport {
  left: number;
  top: number;
  width: number;
  height: number;
  bottomInset: number;
  safeTop?: number;
  safeRight?: number;
  safeBottom?: number;
  safeLeft?: number;
}

export interface PreviewPosition {
  x: number;
  y: number;
}

export interface FloatingPreviewRect extends PreviewPosition {
  width: number;
  height: number;
}

const GAP = 8;
const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(min, max), Math.max(min, value));

export const fitFloatingPreview = (position: PreviewPosition, viewport: PreviewViewport): FloatingPreviewRect => {
  const left = viewport.left + (viewport.safeLeft ?? 0);
  const top = viewport.top + (viewport.safeTop ?? 0);
  const availableWidth = viewport.width - (viewport.safeLeft ?? 0) - (viewport.safeRight ?? 0);
  const bottom = viewport.top + viewport.height - (viewport.safeBottom ?? 0) - viewport.bottomInset;
  const availableHeight = Math.max(64, bottom - top - GAP * 2);
  const width = Math.min(300, Math.max(128, availableWidth * 0.62), availableWidth - GAP * 2, availableHeight * (16 / 9));
  const height = width * (9 / 16);

  return {
    width,
    height,
    x: clamp(position.x, left + GAP, left + availableWidth - width - GAP),
    y: clamp(position.y, top + GAP, bottom - height - GAP),
  };
};

export const snapFloatingPreview = (position: PreviewPosition, viewport: PreviewViewport): FloatingPreviewRect => {
  const rect = fitFloatingPreview(position, viewport);

  return fitFloatingPreview(
    {
      x: rect.x + rect.width / 2 < viewport.left + viewport.width / 2 ? viewport.left : viewport.left + viewport.width,
      y:
        rect.y + rect.height / 2 < viewport.top + (viewport.height - viewport.bottomInset) / 2
          ? viewport.top
          : viewport.top + viewport.height,
    },
    viewport,
  );
};
