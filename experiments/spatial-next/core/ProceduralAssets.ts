/**
 * Procedural art & pixel-art asset generator producing genuine ExoJS `Texture`
 * instances and `TextureArrayAsset` packs for visually compelling native scenes.
 */

import { ScaleModes, Texture, WrapModes } from '@codexo/exojs';

import { type TextureArrayAsset, createTextureArrayAsset } from './SpatialMaterials';

const makeCanvas = (w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } => {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;

  return { canvas, ctx };
};

const seededNoise = (x: number, y: number, seed: number): number => {
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) * 1274126177;

  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
};

const toTexture = (canvas: HTMLCanvasElement, nearest = false, repeat = true): Texture =>
  new Texture(canvas, {
    scaleMode: nearest ? ScaleModes.Nearest : ScaleModes.Linear,
    wrapMode: repeat ? WrapModes.Repeat : WrapModes.ClampToEdge,
    generateMipMap: false,
  });

/** Cobblestone & moss courtyard ground texture (HD-2D painterly pixel style). */
export const createCobblestoneTexture = (): Texture => {
  const { canvas, ctx } = makeCanvas(128, 128);
  ctx.fillStyle = '#334038';
  ctx.fillRect(0, 0, 128, 128);

  const rows = 8;
  const cols = 8;
  const cellW = 128 / cols;
  const cellH = 128 / rows;

  for (let r = 0; r < rows; r++) {
    const offset = (r % 2) * (cellW * 0.5);

    for (let c = -1; c <= cols; c++) {
      const n = seededNoise(c + 10, r + 10, 7);
      const x = c * cellW + offset + 1;
      const y = r * cellH + 1;
      const w = cellW - 2;
      const h = cellH - 2;

      const base = 92 + Math.floor(n * 38);
      const gShift = Math.floor(seededNoise(c, r, 19) * 16);
      ctx.fillStyle = `rgb(${base}, ${base + gShift * 0.5}, ${base - 4})`;
      ctx.fillRect(x, y, w, h);

      // Top-left bevel highlight
      ctx.fillStyle = 'rgba(225, 232, 220, 0.25)';
      ctx.fillRect(x, y, w, 2);
      ctx.fillRect(x, y, 2, h);

      // Bottom-right shadow
      ctx.fillStyle = 'rgba(20, 28, 26, 0.35)';
      ctx.fillRect(x, y + h - 2, w, 2);
      ctx.fillRect(x + w - 2, y, 2, h);

      // Occasional moss tufts in mortar
      if (n > 0.72) {
        ctx.fillStyle = '#4f7a44';
        ctx.fillRect(x - 1, y - 1, 5, 3);
        ctx.fillStyle = '#6da056';
        ctx.fillRect(x, y - 1, 3, 2);
      }
    }
  }

  return toTexture(canvas, true, true);
};

/** Carved weathered stone masonry for arches, bridge, and sanctuary walls. */
export const createStoneMasonryTexture = (): Texture => {
  const { canvas, ctx } = makeCanvas(128, 128);
  ctx.fillStyle = '#2d3138';
  ctx.fillRect(0, 0, 128, 128);

  const rows = 8;
  const rowH = 128 / rows;

  for (let r = 0; r < rows; r++) {
    const cols = 4;
    const colW = 128 / cols;
    const shift = (r % 2) * (colW * 0.5);

    for (let c = -1; c <= cols; c++) {
      const n = seededNoise(c + 3, r + 5, 41);
      const x = c * colW + shift + 1;
      const y = r * rowH + 1;
      const w = colW - 2;
      const h = rowH - 2;
      const v = 132 + Math.floor(n * 34);
      ctx.fillStyle = `rgb(${v + 4}, ${v}, ${v - 8})`;
      ctx.fillRect(x, y, w, h);

      ctx.fillStyle = 'rgba(255, 248, 232, 0.22)';
      ctx.fillRect(x, y, w, 2);
      ctx.fillStyle = 'rgba(22, 24, 30, 0.32)';
      ctx.fillRect(x, y + h - 2, w, 2);
    }
  }

  return toTexture(canvas, true, true);
};

/** Stylized luminous canal water with soft caustic bands. */
export const createWaterTexture = (): Texture => {
  const { canvas, ctx } = makeCanvas(128, 128);
  const grad = ctx.createLinearGradient(0, 0, 128, 128);
  grad.addColorStop(0, '#1e5f7c');
  grad.addColorStop(0.5, '#267896');
  grad.addColorStop(1, '#1b5570');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);

  for (let i = 0; i < 42; i++) {
    const rx = seededNoise(i, 1, 91) * 128;
    const ry = seededNoise(i, 2, 91) * 128;
    const rw = 10 + seededNoise(i, 3, 91) * 24;
    ctx.fillStyle = i % 3 === 0 ? 'rgba(180, 242, 255, 0.42)' : 'rgba(120, 214, 240, 0.25)';
    ctx.fillRect(rx, ry, rw, 2);
  }

  return toTexture(canvas, false, true);
};

/**
 * 4-frame pixel-art HD-2D adventurer sprite atlas (256x64, 4 frames of 64x64)
 * carrying a glowing amber lantern with a crisp alpha-cutout silhouette.
 */
export const createHeroSpritesheetTexture = (): Texture => {
  const { canvas, ctx } = makeCanvas(256, 64);
  ctx.clearRect(0, 0, 256, 64);

  for (let frame = 0; frame < 4; frame++) {
    const ox = frame * 64;
    const bob = frame === 1 || frame === 3 ? -2 : 0;
    const legSwing = frame === 1 ? 3 : frame === 3 ? -3 : 0;

    // Ground drop shadow (semi-transparent skipped by cutout, kept crisp)
    // Boots / legs
    ctx.fillStyle = '#2b201b';
    ctx.fillRect(ox + 24 + legSwing, 50, 6, 12);
    ctx.fillRect(ox + 34 - legSwing, 50, 6, 12);
    ctx.fillStyle = '#4a372c';
    ctx.fillRect(ox + 25 + legSwing, 51, 4, 8);
    ctx.fillRect(ox + 35 - legSwing, 51, 4, 8);

    // Emerald cloak & tunic
    ctx.fillStyle = '#1b3d3a';
    ctx.fillRect(ox + 18, 28 + bob, 28, 24);
    ctx.fillStyle = '#2d6e64';
    ctx.fillRect(ox + 20, 29 + bob, 24, 21);
    // Gold trim & belt
    ctx.fillStyle = '#d9a441';
    ctx.fillRect(ox + 20, 41 + bob, 24, 3);
    ctx.fillRect(ox + 30, 30 + bob, 4, 18);

    // Red scarf trailing slightly
    ctx.fillStyle = '#b93632';
    ctx.fillRect(ox + 20, 25 + bob, 24, 6);
    ctx.fillStyle = '#e05046';
    ctx.fillRect(ox + 14 - Math.abs(legSwing), 27 + bob, 8, 5);

    // Head & hood/hair
    ctx.fillStyle = '#f2c8a2';
    ctx.fillRect(ox + 24, 12 + bob, 16, 13);
    ctx.fillStyle = '#222026';
    ctx.fillRect(ox + 27, 17 + bob, 3, 3);
    ctx.fillRect(ox + 34, 17 + bob, 3, 3);
    // Adventurer cap / hair
    ctx.fillStyle = '#4c2c24';
    ctx.fillRect(ox + 22, 8 + bob, 20, 7);
    ctx.fillStyle = '#265c54';
    ctx.fillRect(ox + 20, 5 + bob, 24, 6);
    ctx.fillStyle = '#e8b954';
    ctx.fillRect(ox + 24, 4 + bob, 14, 2);

    // Right arm holding warm glowing lantern
    ctx.fillStyle = '#2d6e64';
    ctx.fillRect(ox + 42, 30 + bob, 7, 10);
    ctx.fillStyle = '#5c4b3c';
    ctx.fillRect(ox + 47, 29 + bob, 3, 14);
    // Lantern housing & bright core
    ctx.fillStyle = '#332924';
    ctx.fillRect(ox + 45, 36 + bob, 10, 12);
    ctx.fillStyle = frame % 2 === 0 ? '#ffd86b' : '#ffef9e';
    ctx.fillRect(ox + 47, 38 + bob, 6, 8);
    ctx.fillStyle = '#fff9d6';
    ctx.fillRect(ox + 49, 40 + bob, 2, 4);
  }

  return toTexture(canvas, true, false);
};

/** Pixel-art layered pine tree sprite with crisp alpha cutout. */
export const createPineTreeTexture = (): Texture => {
  const { canvas, ctx } = makeCanvas(64, 96);
  ctx.clearRect(0, 0, 64, 96);

  // Trunk
  ctx.fillStyle = '#4a3022';
  ctx.fillRect(27, 68, 10, 28);
  ctx.fillStyle = '#694530';
  ctx.fillRect(29, 68, 4, 26);

  // Three lush foliage tiers
  const tiers: readonly [number, number, number][] = [
    [54, 26, 22],
    [36, 22, 22],
    [16, 16, 22],
  ];

  for (const [yBase, halfW, h] of tiers) {
    for (let dy = 0; dy < h; dy++) {
      const t = dy / h;
      const w = Math.max(2, Math.round(halfW * (1 - t * 0.88)));
      const y = yBase + h - dy;
      ctx.fillStyle = dy < 5 ? '#1b4030' : dy < 13 ? '#296144' : '#3d8558';
      ctx.fillRect(32 - w, y, w * 2, 2);
      // Sunlit left highlights
      ctx.fillStyle = '#59a66b';
      ctx.fillRect(32 - w + 2, y, Math.max(2, Math.floor(w * 0.65)), 2);
    }
  }

  return toTexture(canvas, true, false);
};

/** Ornate sanctuary lantern post sprite with crisp alpha cutout. */
export const createLanternPostTexture = (): Texture => {
  const { canvas, ctx } = makeCanvas(64, 96);
  ctx.clearRect(0, 0, 64, 96);

  // Stone base & wrought-iron pole
  ctx.fillStyle = '#525760';
  ctx.fillRect(24, 82, 16, 14);
  ctx.fillStyle = '#2d3138';
  ctx.fillRect(29, 26, 6, 58);
  ctx.fillStyle = '#3f4550';
  ctx.fillRect(30, 26, 2, 56);

  // Crossbar & hanging cage
  ctx.fillStyle = '#24272d';
  ctx.fillRect(22, 22, 20, 4);
  ctx.fillRect(24, 16, 16, 26);
  ctx.fillStyle = '#ffb84d';
  ctx.fillRect(27, 20, 10, 18);
  ctx.fillStyle = '#fff3b8';
  ctx.fillRect(29, 23, 6, 12);

  return toTexture(canvas, true, false);
};

/** Polished observatory marble tile with golden celestial inlays (Experiment 2). */
export const createMarbleObservatoryTexture = (): Texture => {
  const { canvas, ctx } = makeCanvas(128, 128);
  ctx.fillStyle = '#d4d8e2';
  ctx.fillRect(0, 0, 128, 128);

  // Subtle marble veining
  for (let i = 0; i < 60; i++) {
    const x = seededNoise(i, 7, 13) * 128;
    const y = seededNoise(i, 8, 13) * 128;
    const len = 16 + seededNoise(i, 9, 13) * 32;
    ctx.fillStyle = 'rgba(130, 145, 175, 0.14)';
    ctx.fillRect(x, y, len, 2);
  }

  // Tile border & brass inlay
  ctx.strokeStyle = '#6c758c';
  ctx.lineWidth = 3;
  ctx.strokeRect(1.5, 1.5, 125, 125);
  ctx.strokeStyle = '#c89e4c';
  ctx.lineWidth = 2;
  ctx.strokeRect(10, 10, 108, 108);

  // Center celestial diamond
  ctx.beginPath();
  ctx.moveTo(64, 24);
  ctx.lineTo(104, 64);
  ctx.lineTo(64, 104);
  ctx.lineTo(24, 64);
  ctx.closePath();
  ctx.strokeStyle = '#d8b05a';
  ctx.lineWidth = 2;
  ctx.stroke();

  return toTexture(canvas, false, true);
};

/** Carved brass & obsidian fluted pillar / dome texture (Experiment 2). */
export const createBrassColumnTexture = (): Texture => {
  const { canvas, ctx } = makeCanvas(128, 128);
  const grad = ctx.createLinearGradient(0, 0, 128, 0);
  grad.addColorStop(0, '#5c6678');
  grad.addColorStop(0.5, '#8c96a8');
  grad.addColorStop(1, '#5c6678');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);

  for (let x = 0; x < 128; x += 16) {
    ctx.fillStyle = 'rgba(28, 34, 48, 0.28)';
    ctx.fillRect(x, 0, 4, 128);
    ctx.fillStyle = 'rgba(235, 240, 255, 0.18)';
    ctx.fillRect(x + 5, 0, 3, 128);
  }

  // Gold horizontal bands
  ctx.fillStyle = '#cfa042';
  ctx.fillRect(0, 10, 128, 8);
  ctx.fillRect(0, 110, 128, 8);
  ctx.fillStyle = '#f2cc6c';
  ctx.fillRect(0, 12, 128, 2);
  ctx.fillRect(0, 112, 128, 2);

  return toTexture(canvas, false, true);
};

/** Faceted luminous crystal texture (Experiment 2). */
export const createCrystalTexture = (): Texture => {
  const { canvas, ctx } = makeCanvas(128, 128);
  const grad = ctx.createLinearGradient(0, 0, 128, 128);
  grad.addColorStop(0, '#5ef0ff');
  grad.addColorStop(0.5, '#4c88ff');
  grad.addColorStop(1, '#a95eff');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
  ctx.lineWidth = 2;

  for (let i = 0; i < 6; i++) {
    ctx.beginPath();
    ctx.moveTo(i * 26, 0);
    ctx.lineTo(128, 128 - i * 20);
    ctx.stroke();
  }

  return toTexture(canvas, false, true);
};

/** Obsidian rune forge stone floor (Experiment 3). */
export const createForgeStoneTexture = (): Texture => {
  const { canvas, ctx } = makeCanvas(128, 128);
  ctx.fillStyle = '#1f222a';
  ctx.fillRect(0, 0, 128, 128);

  for (let y = 0; y < 128; y += 32) {
    for (let x = 0; x < 128; x += 32) {
      const n = seededNoise(x, y, 77);
      const v = 38 + Math.floor(n * 18);
      ctx.fillStyle = `rgb(${v}, ${v + 2}, ${v + 8})`;
      ctx.fillRect(x + 1, y + 1, 30, 30);
      ctx.strokeStyle = 'rgba(255, 126, 48, 0.16)';
      ctx.strokeRect(x + 4, y + 4, 24, 24);
    }
  }

  return toTexture(canvas, false, true);
};

/** Soft radial glow sprite for spherical embers / lantern halos / selection rings. */
export const createRadialGlowTexture = (): Texture => {
  const { canvas, ctx } = makeCanvas(64, 64);
  const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  grad.addColorStop(0, 'rgba(255, 255, 255, 1.0)');
  grad.addColorStop(0.35, 'rgba(255, 232, 175, 0.72)');
  grad.addColorStop(0.7, 'rgba(255, 165, 80, 0.25)');
  grad.addColorStop(1, 'rgba(255, 120, 40, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);

  return toTexture(canvas, false, false);
};

/**
 * Generate `count` (e.g. 16) distinct stained-glass / crystalline transparent textures
 * BOTH as individual ExoJS `Texture` objects AND as a single `TextureArrayAsset`
 * so we can benchmark 16-texture opaque/transparent batching head-to-head!
 */
export const createStainedGlassPack = (count = 16, size = 64): { textures: Texture[]; textureArray: TextureArrayAsset } => {
  const textures: Texture[] = [];
  const layers: Uint8Array[] = [];

  for (let i = 0; i < count; i++) {
    const { canvas, ctx } = makeCanvas(size, size);
    const hue = Math.round((i / count) * 360);
    ctx.clearRect(0, 0, size, size);

    // Translucent stained-glass interior
    const grad = ctx.createLinearGradient(0, 0, size, size);
    grad.addColorStop(0, `hsla(${hue}, 88%, 62%, 0.52)`);
    grad.addColorStop(0.5, `hsla(${(hue + 28) % 360}, 92%, 72%, 0.68)`);
    grad.addColorStop(1, `hsla(${(hue + 56) % 360}, 82%, 50%, 0.48)`);
    ctx.fillStyle = grad;
    ctx.fillRect(4, 4, size - 8, size - 8);

    // Distinct geometric rune motif per texture index
    ctx.strokeStyle = `hsla(${(hue + 180) % 360}, 90%, 88%, 0.85)`;
    ctx.lineWidth = 2;
    ctx.strokeRect(5, 5, size - 10, size - 10);

    const cx = size * 0.5;
    const cy = size * 0.5;
    const sides = 3 + (i % 6);
    const rad = size * 0.28;
    ctx.beginPath();

    for (let s = 0; s <= sides; s++) {
      const a = (s / sides) * Math.PI * 2 + (i * Math.PI) / 8;
      const px = cx + Math.cos(a) * rad;
      const py = cy + Math.sin(a) * rad;

      if (s === 0) {
        ctx.moveTo(px, py);
      } else {
        ctx.lineTo(px, py);
      }
    }

    ctx.stroke();

    // Lead border
    ctx.strokeStyle = 'rgba(20, 24, 34, 0.92)';
    ctx.lineWidth = 3;
    ctx.strokeRect(2, 2, size - 4, size - 4);

    textures.push(toTexture(canvas, false, false));
    const img = ctx.getImageData(0, 0, size, size);
    layers.push(new Uint8Array(img.data.buffer.slice(0)));
  }

  return {
    textures,
    textureArray: createTextureArrayAsset(size, size, layers, false),
  };
};
