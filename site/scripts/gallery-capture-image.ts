interface CaptureImage {
  width: number;
  height: number;
  data: ArrayLike<number>;
}

// This function is also evaluated inside the capture browser; keep it self-contained.
export const hasVisibleCanvasContent = ({ width, height, data }: CaptureImage): boolean => {
  // Inspect original pixels so sparse sprites survive; omit clipped iframe edges.
  const inset = Math.min(8, Math.floor(Math.min(width, height) / 4));
  const first = (inset * width + inset) * 4;
  const alpha = data[first + 3]!;
  const red = (data[first]! * alpha) / 255;
  const green = (data[first + 1]! * alpha) / 255;
  const blue = (data[first + 2]! * alpha) / 255;
  let different = 0;

  for (let y = inset; y < height - inset; y++) {
    for (let x = inset; x < width - inset; x++) {
      const index = (y * width + x) * 4;
      const pixelAlpha = data[index + 3]!;
      const contrast =
        Math.abs((data[index]! * pixelAlpha) / 255 - red) +
        Math.abs((data[index + 1]! * pixelAlpha) / 255 - green) +
        Math.abs((data[index + 2]! * pixelAlpha) / 255 - blue) +
        Math.abs(pixelAlpha - alpha);

      if (contrast > 24 && ++different > 16) {
        return true;
      }
    }
  }

  return false;
};
