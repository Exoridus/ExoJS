"""Cleans the light maps `build-plaza.py` bakes and writes them as WebP.

python site/scripts/home/pack-maps.py <work dir> <site/public/home/plaza>
"""
import sys, numpy as np, cv2
from PIL import Image
src, dst = sys.argv[1:3]
for n in ('letters-day', 'letters-night', 'ground-day', 'ground-night'):
    a = np.load(f'{src}/{n}.npy').astype(np.float32)
    if n.startswith('ground'):
        # The light on open ground is smooth. Hidden texels under the letters must not leak into it.
        soft = cv2.GaussianBlur(a, (0, 0), 7); near = cv2.GaussianBlur(a, (0, 0), 1.4)
        edge = cv2.GaussianBlur((np.abs(near - soft).max(2) > 0.02).astype(np.float32), (0, 0), 5)[..., None]
        a = soft * (1 - np.clip(edge * 2, 0, 1)) + near * np.clip(edge * 2, 0, 1)
    else:
        a = cv2.bilateralFilter(a, 7, 0.05 if 'day' in n else 0.12, 3)
    a = np.clip(a, 0, 1)
    s = np.where(a <= 0.0031308, a * 12.92, 1.055 * a ** (1 / 2.4) - 0.055) * 255
    s += np.random.default_rng(1).random(s.shape) - 0.5
    Image.fromarray(np.clip(s + 0.5, 0, 255).astype(np.uint8)).save(f'{dst}/{n}.webp', quality=92, method=6)
