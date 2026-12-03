"""Measure the four mathematical fills in unresampled native fixture PNGs.

Requires Python 3, Pillow, and NumPy. This measures coverage, not GPU speed or
human visual acceptance. No image is modified by this program.
"""

import argparse
import hashlib
import json
import math
from pathlib import Path
import platform

import numpy as np
import PIL
from PIL import Image


def linear_srgb(value):
    value = np.asarray(value, dtype=np.float64) / 255
    return np.where(value <= 0.04045, value / 12.92, ((value + 0.055) / 1.055) ** 2.4)


def integrated_coverage(column, options, samples):
    """Integrate exact vertical intersections; midpoint quadrature only in x."""
    density = options["dpr"]
    zoom = options["zoom"]
    cx = ((96 + 192 * column) + options["offset"]) * density
    cy = (100 + options["offset"] * 0.5) * density
    local_x = (
        np.arange(column * 192 * density, (column + 1) * 192 * density)[:, None]
        + (np.arange(samples) + 0.5) / samples
        - cx
    )
    if column == 2:
        half_width = 56 * zoom * density
        half_height = 36 * zoom * density
        radius = 9.6 * zoom * density
        corner_x = np.maximum(0, np.abs(local_x) - (half_width - radius))
        span = np.where(
            np.abs(local_x) < half_width,
            half_height - radius + np.sqrt(np.maximum(0, radius**2 - corner_x**2)),
            0,
        )
        area = 4 * half_width * half_height - (4 - math.pi) * radius**2
    else:
        rx, ry = [(48, 48), (64, 28), (0, 0), (50, 50)][column]
        rx *= zoom * density
        ry *= zoom * density
        span = ry * np.sqrt(np.maximum(0, 1 - (local_x / rx) ** 2))
        area = math.pi * rx * ry

    # Work row by row to bound temporary memory independently of density.
    result = np.empty((216 * density, 192 * density), dtype=np.float64)
    for y in range(result.shape[0]):
        length = np.clip(cy + span - y, 0, 1) - np.clip(cy - span - y, 0, 1)
        result[y] = length.mean(axis=1)
    return result, area


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("captures", nargs="+", help="label=/path/to/capture-directory")
parser.add_argument("--out", required=True, type=Path)
arguments = parser.parse_args()
directory = Path(__file__).resolve().parent
fixture_hash = hashlib.sha256()
for filename in ["capture.ts", "scene.ts"]:
    fixture_hash.update(filename.encode())
    fixture_hash.update((directory / filename).read_bytes())

background = linear_srgb([245, 246, 239])
foreground = linear_srgb([46, 113, 97])
contrast = foreground - background
records = []
names = ["circle", "ellipse", "rounded-rectangle", "magnified-tiny-circle"]

for entry in arguments.captures:
    label, separator, path = entry.partition("=")
    if not separator or not label:
        raise ValueError("Capture arguments must be label=/path/to/directory")
    folder = Path(path)
    manifest_bytes = (folder / "capture.json").read_bytes()
    manifest = json.loads(manifest_bytes)
    if manifest["harnessSha256"] != fixture_hash.hexdigest() or manifest["errors"]:
        raise ValueError(f"{label}: fixture digest mismatch or recorded capture errors")
    for capture in manifest["captures"]:
        if "frame" in capture:
            continue
        options = capture["options"]
        density = options["dpr"]
        image_path = folder / capture["filename"]
        with Image.open(image_path) as image:
            if image.size != (768 * density, 432 * density):
                raise ValueError(f"{image_path}: unexpected image dimensions")
            pixels = np.asarray(image.convert("RGBA"))
        if not np.all(pixels[..., 3] == 255):
            raise ValueError(f"{image_path}: expected the fixture's opaque background")

        for column, name in enumerate(names):
            reference, ideal_area = integrated_coverage(column, options, 256)
            coarser, _ = integrated_coverage(column, options, 128)
            crop = pixels[: 216 * density, column * 192 * density : (column + 1) * 192 * density, :3]
            coverage = np.clip(((linear_srgb(crop) - background) @ contrast) / (contrast @ contrast), 0, 1)
            error = np.abs(coverage - reference)
            edge = ((reference > 1e-6) & (reference < 1 - 1e-6)) | ((coverage > 0.005) & (coverage < 0.995)) | (error > 0.01)
            normalization = density**2
            records.append({
                "variant": label,
                "backend": capture["backend"],
                "filename": capture["filename"],
                "imageSha256": hashlib.sha256(image_path.read_bytes()).hexdigest(),
                "captureManifestSha256": hashlib.sha256(manifest_bytes).hexdigest(),
                "sourceHead": manifest["sourceHead"],
                "sourceTreeSha256": manifest["sourceTreeSha256"],
                "fixtureSha256": manifest["harnessSha256"],
                "shape": name,
                "options": options,
                "effectiveSampleCount": capture["effectiveSampleCount"],
                "idealAreaLogicalPixelsSquared": ideal_area / normalization,
                "absoluteCoverageErrorLogicalPixelsSquared": float(error.sum() / normalization),
                "relativeCoverageErrorPercent": float(error.sum() / ideal_area * 100),
                "areaBiasLogicalPixelsSquared": float((coverage.sum() - ideal_area) / normalization),
                "maximumPixelCoverageError": float(error.max()),
                "meanEdgePixelCoverageError": float(error[edge].mean()),
                "edgePixelCount": int(edge.sum()),
                "reference128To256MaximumCoverageDelta": float(np.abs(reference - coarser).max()),
                "referenceAreaErrorLogicalPixelsSquared": float((reference.sum() - ideal_area) / normalization),
            })

output = {
    "measurementScriptSha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
    "method": "Exact vertical intersections with 256 midpoint samples along each pixel's x interval; independent mathematical circle, ellipse, and rounded-rectangle equations.",
    "coverageRecovery": "Least-squares projection of decoded linear-sRGB RGB onto the known opaque foreground/background blend; clamped to [0,1]. Eight-bit color quantization remains in the measurement. RGB error orthogonal to that color line is not measured by this scalar.",
    "scope": "The four filled shapes in the fixture's top row, stills only. Not stroke quality, arbitrary affine coverage, motion pacing, physical GPU performance, or human visual acceptance.",
    "errorMeaning": "Integrated absolute coverage error includes both boundary placement and raster coverage. The 128-to-256 delta reports observed quadrature convergence, not a rigorous universal bound. Logical area divides device-pixel area by density squared.",
    "tools": {"python": platform.python_version(), "numpy": np.__version__, "pillow": PIL.__version__},
    "records": records,
}
arguments.out.parent.mkdir(parents=True, exist_ok=True)
arguments.out.write_text(json.dumps(output, indent=2) + "\n")
print(f"Measured {len(records)} shape/still records into {arguments.out}")
