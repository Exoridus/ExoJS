import { baseX, baseY, cameraX, expected, gridId, layout, viewCount, viewShift, type Workload } from './workload';

export interface ScreenshotPixels {
  readonly width: number;
  readonly height: number;
  readonly rgb: Uint8Array;
}

/** Axis-aligned orthographic boxes have a closed-form rectangle silhouette at every depth. */
export const validateImage = (image: ScreenshotPixels, workload: Workload, frame: number) => {
  const { width, height, count, scenario } = workload;

  if (image.width !== width || image.height !== height) {
    throw new Error('Unexpected image dimensions.');
  }

  const grid = layout(workload);
  const pixelsPerUnit = height / grid.viewHeight;
  const mask = new Uint8Array(width * height);
  let missingObjects = 0;
  let expectedVisible = 0;
  let unexpectedPixels = 0;
  let missingPixels = 0;
  const edgeTolerance = 0.2;
  const views = viewCount(scenario);
  const viewWidth = width / views;

  const pixelMatches = (offset: number, rgb: number): boolean => {
    const i = offset * 3;

    return (
      Math.abs(image.rgb[i]! - (rgb >> 16)) <= 2 &&
      Math.abs(image.rgb[i + 1]! - ((rgb >> 8) & 255)) <= 2 &&
      Math.abs(image.rgb[i + 2]! - (rgb & 255)) <= 2
    );
  };

  for (let view = 0; view < views; view++) {
    for (let id = 0; id < count; id++) {
      const { dx, visible, rgb, edge, contributors } = expected(scenario, count, id, frame);

      if (!visible) {
        continue;
      }

      expectedVisible += contributors;
      const radius = (edge * pixelsPerUnit) / 2;
      const cx =
        (view + 0.5) * viewWidth + (baseX(gridId(scenario, id), grid) + dx - cameraX(scenario, frame) - view * viewShift) * pixelsPerUnit;
      const cy = height / 2 - baseY(gridId(scenario, id), grid) * pixelsPerUnit;
      let seen = false;

      for (let y = Math.floor(cy - radius); y <= Math.floor(cy + radius); y++) {
        for (let x = Math.floor(cx - radius); x <= Math.floor(cx + radius); x++) {
          const distance = Math.max(Math.abs(x + 0.5 - cx), Math.abs(y + 0.5 - cy));
          const index = y * width + x;

          if (distance <= radius + edgeTolerance) {
            mask[index] = 1;
          }

          if (distance < radius - edgeTolerance) {
            if (pixelMatches(index, rgb)) {
              seen = true;
            } else {
              missingPixels++;
            }
          }
        }
      }

      if (!seen) {
        missingObjects++;
      }
    }
  }

  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 0 && (image.rgb[i * 3]! > 2 || image.rgb[i * 3 + 1]! > 2 || image.rgb[i * 3 + 2]! > 2)) {
      unexpectedPixels++;
    }
  }

  return {
    frame,
    expectedVisible,
    missingObjects,
    missingPixels,
    unexpectedPixels,
    passed: missingObjects === 0 && missingPixels === 0 && unexpectedPixels === 0,
  };
};
