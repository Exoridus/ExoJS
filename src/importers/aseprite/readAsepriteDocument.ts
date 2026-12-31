import type { AsepriteFrameTag, AsepriteLayer, AsepriteRect, AsepriteSlice, AsepriteSliceKey } from './AsepriteData';
import { AsepriteFormatError } from './AsepriteFormatError';

const directions = ['forward', 'reverse', 'pingpong', 'pingpong_reverse'] as const;
const modes = [
  'normal',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color_dodge',
  'color_burn',
  'hard_light',
  'soft_light',
  'difference',
  'exclusion',
  'hsl_hue',
  'hsl_saturation',
  'hsl_color',
  'hsl_luminosity',
  'addition',
  'subtract',
  'divide',
];
const decoder = new TextDecoder('utf-8', { fatal: true });
const maxBytes = 64 * 1024 * 1024;

// A child view ends at its declared boundary even if the parent contains more data.
class Reader {
  private offset = 0;
  private readonly view: DataView;

  public constructor(
    private readonly bytes: Uint8Array,
    private readonly source: string,
  ) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  public get remaining(): number {
    return this.bytes.length - this.offset;
  }

  public fail(reason: string): never {
    throw new AsepriteFormatError(this.source, reason);
  }

  public skip(size: number): number {
    if (size < 0 || size > this.remaining) {
      this.fail('invalid size or truncated header, frame or chunk');
    }

    this.offset += size;

    return this.offset - size;
  }

  public take(size: number): Uint8Array {
    return this.bytes.subarray(this.skip(size), this.offset);
  }

  public section(): Reader {
    return new Reader(this.take(this.u32() - 4), this.source);
  }

  public u8(): number {
    return this.view.getUint8(this.skip(1));
  }

  public u16(): number {
    return this.view.getUint16(this.skip(2), true);
  }

  public i16(): number {
    return this.view.getInt16(this.skip(2), true);
  }

  public u32(): number {
    return this.view.getUint32(this.skip(4), true);
  }

  public i32(): number {
    return this.view.getInt32(this.skip(4), true);
  }

  public text(): string {
    const bytes = this.take(this.u16());

    try {
      return decoder.decode(bytes);
    } catch {
      return this.fail('invalid UTF-8 string');
    }
  }
}

interface Layer {
  index: number;
  meta: AsepriteLayer;
  visible: boolean;
  background: boolean;
  mode: number;
  opacity: number;
  children?: Layer[];
}

interface Cel {
  background: boolean;
  x: number;
  y: number;
  z: number;
  opacity: number;
  image: { w: number; h: number; compressed: boolean; bytes: Uint8Array };
}

interface Palette {
  rgba: Uint8Array;
  defined: Uint8Array;
}

interface Frame {
  duration: number;
  palette: Palette;
  cels: Map<number, Cel>;
}

const readLayer = (chunk: Reader, flags: number, layers: Layer[], parents: Layer[], roots: Layer[]): Layer => {
  const attributes = chunk.u16();
  const kind = chunk.u16();
  const depth = chunk.u16();
  chunk.skip(4);
  const mode = chunk.u16();
  const opacity = chunk.u8();
  chunk.skip(3);
  const name = chunk.text();

  if (flags & 4) {
    chunk.skip(16);
  }

  if (kind > 1 || attributes & 64) {
    chunk.fail(`unsupported tilemap, reference or unknown layer "${name}"`);
  }

  if (depth > 64 || depth > parents.length) {
    chunk.fail(`invalid layer depth for "${name}"`);
  }

  parents.length = depth;
  const parent = parents.at(-1);
  const isolated = kind === 0 || (flags & 2) !== 0;
  const blendMode = modes[isolated ? mode : 0];

  if (blendMode === undefined) {
    return chunk.fail(`unsupported blend mode ${mode} in layer "${name}"`);
  }

  const alpha = flags & 1 ? opacity : 255;
  const layer: Layer = {
    index: layers.length,
    meta: { name, ...(parent && { group: parent.meta.name }), ...(kind === 0 && { opacity: alpha, blendMode }) },
    visible: Boolean(attributes & 1) && parent?.visible !== false,
    background: Boolean(attributes & 8),
    mode,
    opacity: alpha,
  };

  layers.push(layer);

  if (kind === 1) {
    layer.children = [];
    parents.push(layer);
  }

  // Old groups affect visibility only. Flatten them so children blend with lower siblings.
  if (isolated) {
    const group = flags & 2 ? parent : undefined;
    (group?.children ?? roots).push(layer);
  }

  return layer;
};

const readCel = (chunk: Reader, layers: Layer[], frames: Frame[], frame: Frame, stride: number): number => {
  const index = chunk.u16();
  const layer = layers[index];

  if (!layer || layer.children || frame.cels.has(index)) {
    return chunk.fail(`invalid or duplicate cel for layer ${index}`);
  }

  const x = chunk.i16();
  const y = chunk.i16();
  const opacity = chunk.u8();
  const kind = chunk.u16();
  const z = chunk.i16();
  chunk.skip(5);

  let image: Cel['image'];

  if (kind === 1) {
    const linked = frames[chunk.u16()]?.cels.get(index);

    if (!linked) {
      return chunk.fail(`missing linked cel for layer ${index}`);
    }

    image = linked.image;
  } else if (kind === 0 || kind === 2) {
    const w = chunk.u16();
    const h = chunk.u16();

    if (!w || !h || w * h * stride > maxBytes || !chunk.remaining || (kind === 0 && chunk.remaining !== w * h * stride)) {
      chunk.fail('invalid cel dimensions or pixel count');
    }

    image = { w, h, compressed: kind === 2, bytes: chunk.take(chunk.remaining) };
  } else {
    return chunk.fail(`unsupported cel type ${kind} (tilemaps are not supported)`);
  }

  frame.cels.set(index, { x, y, z, opacity, image, background: layer.background });

  return image.w * image.h;
};

const readPalette = (chunk: Reader, kind: number, previous: Palette): Palette => {
  const size = kind === 0x2019 ? chunk.u32() : previous.defined.length;

  if (size > 256) {
    chunk.fail('invalid indexed palette size');
  }

  const rgba = new Uint8Array(size * 4);
  const defined = new Uint8Array(size);
  rgba.set(previous.rgba.subarray(0, rgba.length));
  defined.set(previous.defined.subarray(0, size));

  if (kind === 0x2019) {
    const first = chunk.u32();
    const last = chunk.u32();
    chunk.skip(8);

    if (first > last || last >= size) {
      chunk.fail('invalid indexed palette range');
    }

    for (let i = first; i <= last; i++) {
      const flags = chunk.u16();
      rgba.set(chunk.take(4), i * 4);
      defined[i] = 1;

      if (flags & 1) {
        chunk.skip(chunk.u16());
      }
    }

    return { rgba, defined };
  }

  const packets = chunk.u16();
  let index = 0;

  for (let i = 0; i < packets; i++) {
    index += chunk.u8();
    const count = chunk.u8() || 256;

    if (index + count > size) {
      chunk.fail('invalid legacy palette range');
    }

    for (let j = 0; j < count; j++, index++) {
      for (let c = 0; c < 3; c++) {
        const channel = chunk.u8();

        if (kind === 0x11 && channel > 63) {
          chunk.fail('invalid 6-bit palette channel');
        }

        rgba[index * 4 + c] = kind === 0x11 ? Math.round((channel * 255) / 63) : channel;
      }

      rgba[index * 4 + 3] = 255;
      defined[index] = 1;
    }
  }

  return { rgba, defined };
};

const hexColor = (bytes: Uint8Array): string => `#${Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('')}`;

const readTags = (chunk: Reader, frames: number, tags: AsepriteFrameTag[]): number => {
  const count = chunk.u16();
  chunk.skip(8);
  let length = 0;

  for (let i = 0; i < count; i++) {
    const from = chunk.u16();
    const to = chunk.u16();
    const direction = directions[chunk.u8()];
    const repeat = chunk.u16();
    chunk.skip(6);
    const color = `${hexColor(chunk.take(3))}ff`;
    chunk.skip(1);
    const name = chunk.text();

    if (from > to || to >= frames || !direction) {
      return chunk.fail(`invalid playback range or direction for "${name}"`);
    }

    tags.push({ name, from, to, direction, color, ...(repeat && { repeat: String(repeat) }) });
    length += (to - from + 1) * (direction.startsWith('pingpong') ? 2 : 1);
  }

  return length;
};

const rect = (chunk: Reader): AsepriteRect => ({ x: chunk.i32(), y: chunk.i32(), w: chunk.u32(), h: chunk.u32() });

const readSlice = (chunk: Reader, frames: number): AsepriteSlice => {
  const count = chunk.u32();
  const flags = chunk.u32();
  chunk.skip(4);
  const name = chunk.text();
  const keys: AsepriteSliceKey[] = [];
  let previous = -1;

  for (let i = 0; i < count; i++) {
    const frame = chunk.u32();

    if (frame >= frames || frame <= previous) {
      chunk.fail(`invalid key frame for slice "${name}"`);
    }

    previous = frame;
    keys.push({
      frame,
      bounds: rect(chunk),
      ...(flags & 1 && { center: rect(chunk) }),
      ...(flags & 2 && { pivot: { x: chunk.i32(), y: chunk.i32() } }),
    });
  }

  return { name, keys };
};

const readUserData = (chunk: Reader, target: object): void => {
  const flags = chunk.u32();

  if (flags & 1) {
    Object.assign(target, { data: chunk.text() });
  }

  if (flags & 2) {
    Object.assign(target, { color: hexColor(chunk.take(4)) });
  }
};

interface Header {
  w: number;
  h: number;
  width: number;
  height: number;
  columns: number;
  stride: number;
  transparent: number;
  colors: number;
  count: number;
  flags: number;
  speed: number;
}

export interface AsepriteDocument extends Header {
  roots: Layer[];
  frames: Frame[];
  meta: { layers: AsepriteLayer[]; frameTags: AsepriteFrameTag[]; slices: AsepriteSlice[] };
}

const readHeader = (file: Reader): Header => {
  const size = file.remaining;

  if (size > maxBytes || size !== file.u32() || file.u16() !== 0xa5e0) {
    file.fail('invalid Aseprite file size or magic');
  }

  const count = file.u16();
  const w = file.u16();
  const h = file.u16();
  const stride = file.u16() / 8;
  const flags = file.u32();
  const speed = file.u16();
  file.skip(8);
  const transparent = file.u8();
  file.skip(3);
  const colors = file.u16() || 256;
  file.skip(94);

  if (stride === 1 && colors > 256) {
    file.fail('invalid header palette size');
  }

  if (!count || count > 4096 || !w || !h || w > 8192 || h > 8192 || ![1, 2, 4].includes(stride)) {
    file.fail('invalid or unsupported frame count, dimensions or color depth');
  }

  // A narrower grid may fit the same number of rows with fewer unused slots.
  for (let columns = Math.min(count, Math.floor(8192 / w)); columns > 0; columns--) {
    const width = columns * w;
    const height = Math.ceil(count / columns) * h;

    if (height <= 8192 && width * height * 4 <= maxBytes) {
      return { w, h, width, height, columns, stride, transparent, colors, count, flags, speed };
    }
  }

  return file.fail('atlas exceeds 8192 pixels per side or 64 MiB');
};

/** Parse bounded metadata and retain only views of embedded images. No renderer or inflation is needed for tooling. */
export const readAsepriteDocument = (bytes: Uint8Array, source: string): AsepriteDocument => {
  const file = new Reader(bytes, source);

  const header = readHeader(file);
  const { count, w, h, stride, flags, speed } = header;
  const roots: Layer[] = [];
  const layers: Layer[] = [];
  const parents: Layer[] = [];
  const frameTags: AsepriteFrameTag[] = [];
  const slices: AsepriteSlice[] = [];
  const frames: Frame[] = [];
  let palette: Palette = { rgba: new Uint8Array(0), defined: new Uint8Array(stride === 1 ? header.colors : 0) };
  let chunks = 0;
  let pixels = 0;
  let entries = 0;

  for (let i = 0; i < count; i++) {
    const frame = file.section();

    if (frame.u16() !== 0xf1fa) {
      file.fail(`invalid frame magic at frame ${i}`);
    }

    const legacy = frame.u16();
    const duration = frame.u16() || speed;
    frame.skip(2);
    const total = frame.u32() || legacy;
    chunks += total;

    if (chunks > 100000 || total * 6 > frame.remaining) {
      file.fail('invalid or excessive chunk count');
    }

    const current: Frame = { duration, palette, cels: new Map() };
    let targets: object[] = [];
    let next = 0;
    let modernPalette = false;

    const updatePalette = (type: number, chunk: Reader): void => {
      if (stride === 1 && (!modernPalette || type === 0x2019)) {
        // A modern chunk supersedes any legacy copy in the same frame.
        const previous = type === 0x2019 && !modernPalette ? palette : current.palette;
        modernPalette = type === 0x2019;
        current.palette = readPalette(chunk, type, previous);
      }
    };

    const readChunk = (type: number, chunk: Reader): void => {
      switch (type) {
        case 0x2004: {
          if (frames.length > 0 || layers.length >= 4096 || (layers.length + 1) * count > 1000000) {
            file.fail('late or excessive layers');
          }

          const layer = readLayer(chunk, flags, layers, parents, roots);
          targets.push(layer.meta);

          if (flags & 2 && layer.children) {
            pixels += w * h * count;
          }

          break;
        }
        case 0x2005:
          pixels += readCel(chunk, layers, frames, current, stride);
          break;
        case 0x0004:
        case 0x0011:
        case 0x2019:
          updatePalette(type, chunk);
          break;
        case 0x2018:
          targets = frameTags;
          next = frameTags.length;
          entries += readTags(chunk, count, frameTags);
          break;
        case 0x2022: {
          const slice = readSlice(chunk, count);
          slices.push(slice);
          entries += slice.keys.length;
          targets.push(slice);
          break;
        }
        case 0x2006:
          if (chunk.u32() & 1) {
            file.fail('unsupported precise cel bounds');
          }

          chunk.skip(32);
          break;
        case 0x2007:
          if (chunk.u16() > 1 || chunk.u16() & 1) {
            file.fail('unsupported ICC profile or fixed gamma');
          }

          chunk.skip(12);
          break;
        case 0x2008:
        case 0x2023:
          file.fail('unsupported external files or tilesets');
      }
    };

    for (let j = 0; j < total; j++) {
      const chunk = frame.section();
      const type = chunk.u16();

      if (type === 0x2020) {
        const target = targets[next++];

        if (target) {
          readUserData(chunk, target);
        }

        continue;
      }

      targets = [];
      next = 0;

      readChunk(type, chunk);

      if (entries > 131072 || pixels * 4 > maxBytes * 2) {
        file.fail('excessive metadata or decoded cel and group sizes');
      }
    }

    if (frame.remaining) {
      file.fail(`unexpected bytes after chunks of frame ${i}`);
    }

    palette = current.palette;
    frames.push(current);
  }

  if (file.remaining || layers.length === 0) {
    file.fail('unexpected trailing bytes or missing layers');
  }

  return { ...header, roots, frames, meta: { layers: layers.map(layer => layer.meta), frameTags, slices } };
};
