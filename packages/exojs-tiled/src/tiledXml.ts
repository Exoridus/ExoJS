import { SaxesParser } from 'saxes';

import { exceedsTileBudget, TiledFormatError } from './validate';

interface Element {
  readonly name: string;
  readonly attributes: Record<string, string>;
  readonly children: Element[];
  text: string;
}

type Fields = Record<string, unknown>;
export type XmlReader = (text: string, source: string, expected: 'map' | 'tileset' | 'template') => Fields;

const parse = (text: string): Element => {
  if (text.length > 32 * 1024 * 1024) {
    throw new Error('XML document exceeds 32 Mi characters');
  }

  const parser = new SaxesParser({ xmlns: false });
  const stack: Element[] = [];
  let root: Element | undefined;
  let elements = 0;
  let attributes = 0;
  let tiles = 0;
  let blocks = 0;

  parser.on('doctype', () => {
    throw new Error('XML document types and entity declarations are not supported');
  });
  parser.on('attribute', () => {
    if (++attributes > 1_000_000) {
      throw new Error('too many XML attributes');
    }
  });
  parser.on('opentag', tag => {
    if (++elements > 500_000 || stack.length >= 128) {
      throw new Error('XML element count or nesting limit exceeded');
    }

    const node: Element = { name: tag.name, attributes: tag.attributes, children: [], text: '' };

    // An infinite layer's bounding box can be sparse. Only its chunks allocate cell storage.
    if (node.name === 'chunk' || (node.name === 'layer' && !boolean(root?.attributes.infinite ?? '0'))) {
      tiles += cellCount(node);

      if (exceedsTileBudget(tiles, ++blocks)) {
        throw new Error('tile data exceeds the cell or block limit');
      }
    }

    stack.at(-1)?.children.push(node);
    root ??= node;
    stack.push(node);
  });
  parser.on('closetag', () => {
    stack.pop();
  });

  const append = (value: string): void => {
    const node = stack.at(-1);

    if (node) {
      node.text += value;
    }
  };

  parser.on('text', append);
  parser.on('cdata', append);
  parser.write(text).close();

  if (!root) {
    throw new Error('missing XML root');
  }

  return root;
};

const children = (node: Element, name: string): Element[] => node.children.filter(child => child.name === name);

const child = (node: Element, name: string): Element | undefined => {
  const values = children(node, name);

  if (values.length > 1) {
    throw new Error(`multiple <${name}> elements inside <${node.name}>`);
  }

  return values[0];
};

const number = (value: string): number => {
  if (!/^[\d.+eE-]+$/.test(value) || !Number.isFinite(Number(value))) {
    throw new Error(`invalid number "${value.slice(0, 64)}"`);
  }

  return Number(value);
};

const boolean = (value: string): boolean => {
  if (value !== '1' && value !== '0' && value !== 'true' && value !== 'false') {
    throw new Error(`invalid boolean "${value.slice(0, 64)}"`);
  }

  return value === '1' || value === 'true';
};

const cellCount = (node: Element): number => {
  const { width, height } = node.attributes;

  if (width === undefined || height === undefined || !/^\d+$/.test(width) || !/^\d+$/.test(height)) {
    throw new Error(`expected width and height on <${node.name}>`);
  }

  return Number(width) * Number(height);
};

const attributes = (node: Element, strings: string, numbers: string, flags = ''): Fields => {
  const fields: Fields = {};

  for (const key of strings.split(' ')) {
    const value = node.attributes[key];

    if (value !== undefined) {
      fields[key] = value;
    }
  }

  for (const key of numbers.split(' ')) {
    const value = node.attributes[key];

    if (value !== undefined) {
      fields[key] = number(value);
    }
  }

  for (const key of flags.split(' ')) {
    const value = node.attributes[key];

    if (value !== undefined) {
      fields[key] = boolean(value);
    }
  }

  return fields;
};

const properties = (node: Element): Fields[] | undefined => {
  const list = child(node, 'properties');

  if (!list) {
    return undefined;
  }

  return children(list, 'property').map(item => {
    const { name, type = 'string', propertytype } = item.attributes;

    if (name === undefined) {
      throw new Error('property requires a name');
    }

    const raw = item.attributes.value ?? item.text;
    let value: unknown = raw;

    switch (type) {
      case 'bool':
        value = boolean(raw);
        break;
      case 'int':
      case 'object':
      case 'float':
        value = number(raw);
        break;
      case 'class':
        value = Object.fromEntries((properties(item) ?? []).map(member => [member.name, member.value]));
        break;
      case 'string':
      case 'color':
      case 'file':
        break;
      default:
        throw new Error(`unknown property type "${type}"`);
    }

    return { name, type, propertytype, value };
  });
};

const object = (node: Element): Fields => {
  if (Number(node.attributes.gid) > 0xffffffff) {
    throw new Error('invalid object gid');
  }

  // Template instances must leave absent fields unset so inherited values survive.
  const fields: Fields = {
    ...(node.attributes.template === undefined && { name: '', width: 0, height: 0, rotation: 0, visible: true }),
    ...attributes(node, 'name type class template', 'id x y width height rotation gid', 'visible'),
    properties: properties(node),
  };

  for (const shape of ['ellipse', 'point', 'polygon', 'polyline', 'text']) {
    const element = child(node, shape);

    if (!element) {
      continue;
    }

    if (shape === 'text') {
      fields.text = {
        ...attributes(element, 'color fontfamily halign valign', 'pixelsize', 'bold italic kerning strikeout underline wrap'),
        text: element.text,
      };
    } else if (shape === 'polygon' || shape === 'polyline') {
      fields[shape] = (element.attributes.points ?? '')
        .trim()
        .split(/\s+/)
        .map(pair => {
          const [x, y, ...rest] = pair.split(',', 3);

          if (x === undefined || y === undefined || rest.length > 0) {
            throw new Error(`invalid ${shape} point`);
          }

          return { x: number(x), y: number(y) };
        });
    } else {
      fields[shape] = true;
    }
  }

  return fields;
};

const image = (node: Element): Fields => {
  const entry = child(node, 'image');

  if (!entry) {
    return {};
  }

  if (entry.attributes.source === undefined || entry.attributes.source === '' || child(entry, 'data')) {
    throw new Error('expected an external image source; embedded images are unsupported');
  }

  const { width, height } = attributes(entry, '', 'width height');

  return { image: entry.attributes.source, imagewidth: width, imageheight: height };
};

const gids = (node: Element, encoding: string | undefined, expected: number): string | number[] => {
  const data = node.text.trim();

  if (encoding !== undefined && child(node, 'tile')) {
    throw new Error('encoded tile data contains <tile>');
  }

  if (encoding === 'base64') {
    return data;
  }

  const values: number[] = [];

  const append = (value: string): void => {
    if (values.length >= expected) {
      throw new Error(`expected ${expected} cells, got extra data`);
    }

    if (!/^\d+$/.test(value) || Number(value) > 0xffffffff) {
      throw new Error(`invalid gid "${value.slice(0, 64)}"`);
    }

    values.push(Number(value));
  };

  if (encoding === 'csv') {
    let start = 0;

    while (start < data.length) {
      const end = data.indexOf(',', start);
      append(data.slice(start, end === -1 ? data.length : end).trim());

      if (end === -1) {
        break;
      }

      start = end + 1;
    }
  } else if (encoding === undefined && !data) {
    for (const tile of children(node, 'tile')) {
      append(tile.attributes.gid ?? '0');
    }
  } else {
    throw new Error(`unsupported tile layer encoding "${encoding ?? ''}"`);
  }

  if (values.length !== expected) {
    throw new Error(`expected ${expected} cells, got ${values.length}`);
  }

  return values;
};

const tileData = (node: Element, infinite: boolean): Fields => {
  const data = child(node, 'data');

  if (!data) {
    throw new Error('tile layer requires <data>');
  }

  const { encoding } = data.attributes;
  const compression = data.attributes.compression === '' ? undefined : data.attributes.compression;

  if (encoding !== undefined && encoding !== 'base64' && encoding !== 'csv') {
    throw new Error(`unsupported tile layer encoding "${encoding}"`);
  }

  if (compression !== undefined && (encoding !== 'base64' || !['gzip', 'zlib'].includes(compression))) {
    throw new Error(`unsupported tile layer compression "${compression}"`);
  }

  const chunks = children(data, 'chunk');

  if (infinite) {
    if (data.text.trim() || children(data, 'tile').length > 0) {
      throw new Error('tile layer mixes chunks with flat data');
    }

    return {
      encoding,
      compression,
      chunks: chunks.map(chunk => ({ ...attributes(chunk, '', 'x y width height'), data: gids(chunk, encoding, cellCount(chunk)) })),
    };
  }

  if (chunks.length > 0) {
    throw new Error('unexpected chunks in a finite map');
  }

  return { encoding, compression, data: gids(data, encoding, cellCount(node)) };
};

const layer = (node: Element, infinite: boolean): Fields => {
  const fields = {
    name: '',
    x: 0,
    y: 0,
    visible: true,
    opacity: 1,
    ...attributes(node, 'name class tintcolor', 'id x y offsetx offsety opacity parallaxx parallaxy', 'visible'),
    type: node.name,
    properties: properties(node),
  };

  switch (node.name) {
    case 'layer':
      return { ...fields, type: 'tilelayer', ...attributes(node, '', 'width height'), ...tileData(node, infinite) };
    case 'group':
      return { ...fields, layers: layers(node, infinite) };
    case 'imagelayer':
      return { ...fields, ...attributes(node, '', '', 'repeatx repeaty'), ...image(node) };
    case 'objectgroup':
      return { ...fields, draworder: node.attributes.draworder, objects: children(node, 'object').map(object) };
    default:
      throw new Error(`unsupported layer "${node.name}"`);
  }
};

const layers = (node: Element, infinite: boolean): Fields[] =>
  node.children.filter(item => ['group', 'imagelayer', 'layer', 'objectgroup'].includes(item.name)).map(item => layer(item, infinite));

const tile = (node: Element): Fields => {
  const animation = child(node, 'animation');
  const collisions = child(node, 'objectgroup');

  return {
    ...attributes(node, '', 'id x y width height'),
    type: node.attributes.type ?? node.attributes.class,
    ...image(node),
    properties: properties(node),
    animation: animation && children(animation, 'frame').map(frame => attributes(frame, '', 'tileid duration')),
    objectgroup: collisions && { id: 0, ...layer(collisions, false) },
  };
};

const wangSet = (node: Element): Fields => ({
  name: '',
  type: 'mixed',
  tile: -1,
  ...attributes(node, 'name type', 'tile'),
  properties: properties(node),
  colors: children(node, 'wangcolor').map(color => ({
    name: '',
    tile: -1,
    probability: 1,
    ...attributes(color, 'name color', 'tile probability'),
  })),
  wangtiles: children(node, 'wangtile').map(entry => {
    const wangid = entry.attributes.wangid?.split(',', 9).map(number);

    if (wangid?.length !== 8) {
      throw new Error('expected eight Wang color indices');
    }

    return { ...attributes(entry, '', 'tileid'), wangid };
  }),
});

const tileset = (node: Element): Fields => {
  if (node.attributes.source !== undefined) {
    return attributes(node, 'source', 'firstgid');
  }

  const offset = child(node, 'tileoffset');
  const tiles = children(node, 'tile');
  const wangsets = child(node, 'wangsets');

  return {
    ...attributes(
      node,
      'name class objectalignment version tiledversion',
      'firstgid tilewidth tileheight tilecount columns spacing margin',
    ),
    ...image(node),
    tileoffset: offset && { x: 0, y: 0, ...attributes(offset, '', 'x y') },
    tiles: tiles.length > 0 ? tiles.map(tile) : undefined,
    properties: properties(node),
    wangsets: wangsets && children(wangsets, 'wangset').map(wangSet),
  };
};

/** Normalize XML to the raw JSON shape before the common decode, validation and dependency phases. */
export const readTiledXml: XmlReader = (text, source, expected) => {
  try {
    const root = parse(text);

    if (root.name !== expected) {
      throw new Error(`expected <${expected}>, got <${root.name}>`);
    }

    if (expected === 'tileset') {
      return tileset(root);
    }

    if (expected === 'template') {
      const ref = child(root, 'tileset');
      const base = child(root, 'object');

      return { type: 'template', tileset: ref && tileset(ref), object: base && object(base) };
    }

    const infinite = boolean(root.attributes.infinite ?? '0');

    return {
      ...attributes(
        root,
        'version tiledversion class orientation renderorder staggeraxis staggerindex backgroundcolor',
        'width height tilewidth tileheight hexsidelength compressionlevel nextlayerid nextobjectid',
      ),
      type: 'map',
      infinite,
      properties: properties(root),
      layers: layers(root, infinite),
      tilesets: children(root, 'tileset').map(tileset),
    };
  } catch (error) {
    throw new TiledFormatError(source, expected, error instanceof Error ? error.message : String(error));
  }
};
