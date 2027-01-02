import type { AssetFactoryContext } from '#assets/AssetFactory';
import { binaryType } from '#assets/types/data';
import { TextureAssetType } from '#assets/types/image';
import { PbrMaterial3D } from '#rendering/3d/pbr/PbrMaterial3D';
import type { PbrTextureBinding } from '#rendering/3d/pbr/PbrTextureBinding';
import type { Texture } from '#rendering/texture/Texture';
import { ScaleModes, WrapModes } from '#rendering/types';

import type { GltfBufferView } from './GltfAccessor';
import { readGltfDataUri, readUri } from './gltfContainer';
import {
  boolean,
  checkAbort,
  type DecodeBudget,
  fail,
  GLTF_LIMITS,
  type GltfRecord,
  integer,
  name,
  number,
  optionalIndex,
  record,
  reference,
  requireGltfValue,
  tuple,
} from './gltfData';
import type { GltfMeshDefinition, GltfTables } from './gltfDocument';
import { type GltfImageMime, type GltfImagePayload, readGltfImage } from './gltfImages';
import { resolveGltfResource } from './gltfUri';

export const basisExtension = 'KHR_texture_basisu';
export const webpExtension = 'EXT_texture_webp';
export const avifExtension = 'EXT_texture_avif';
const textureExtensions = [
  [basisExtension, 'image/ktx2'],
  [webpExtension, 'image/webp'],
  [avifExtension, 'image/avif'],
] as const;

/** Sets the minification and magnification filters and wrapping behavior for each texture axis. */
export interface GltfSamplerDefinition {
  readonly minFilter: ScaleModes;
  readonly magFilter: ScaleModes.Nearest | ScaleModes.Linear;
  readonly wrapS: WrapModes;
  readonly wrapT: WrapModes;
}

/** Associates an image source with a sampler for use by a glTF material. */
export interface GltfTextureDefinition {
  readonly name: string;
  readonly source: number;
  /** MIME selected by an image extension, or undefined for a core image. */
  readonly sourceMimeType?: GltfImageMime;
  readonly sampler: GltfSamplerDefinition;
}

/** Locates image bytes in a URI or buffer view and records their media type when supplied. */
export interface GltfImageDefinition {
  readonly name: string;
  readonly uri: string | undefined;
  readonly bufferView: number | undefined;
  readonly mimeType: string | undefined;
}

/** Selects a texture and coordinate set for a material slot, including UV offset, rotation and scale. */
export interface GltfTextureInfo {
  readonly index: number;
  readonly texCoord: 0 | 1;
  readonly offset: readonly [number, number];
  readonly rotation: number;
  readonly scale: readonly [number, number];
}

interface MaterialLayers {
  readonly transmissionFactor: number | undefined;
  readonly thicknessFactor: number;
  readonly attenuationDistance: number;
  readonly attenuationColor: readonly [number, number, number];
  readonly transmissionTexture: GltfTextureInfo | undefined;
  readonly thicknessTexture: GltfTextureInfo | undefined;
  readonly emissiveStrength: number;
  readonly ior: number;
  readonly specularFactor: number;
  readonly specularColorFactor: readonly [number, number, number];
  readonly clearcoatFactor: number;
  readonly clearcoatRoughnessFactor: number;
  readonly clearcoatNormalScale: number;
  readonly specularTexture: GltfTextureInfo | undefined;
  readonly specularColorTexture: GltfTextureInfo | undefined;
  readonly clearcoatTexture: GltfTextureInfo | undefined;
  readonly clearcoatRoughnessTexture: GltfTextureInfo | undefined;
  readonly clearcoatNormalTexture: GltfTextureInfo | undefined;
}

/** Describes the imported surface before material creation, including base color, metallic and roughness factors and texture inputs. */
export interface GltfMaterialDefinition extends MaterialLayers {
  readonly name: string;
  readonly baseColorFactor: readonly [number, number, number, number];
  readonly metallicFactor: number;
  readonly roughnessFactor: number;
  readonly emissiveFactor: readonly [number, number, number];
  readonly normalScale: number;
  readonly occlusionStrength: number;
  readonly alphaMode: 'OPAQUE' | 'MASK' | 'BLEND';
  readonly alphaCutoff: number;
  readonly doubleSided: boolean;
  readonly unlit: boolean;
  readonly baseColorTexture: GltfTextureInfo | undefined;
  readonly metallicRoughnessTexture: GltfTextureInfo | undefined;
  readonly normalTexture: GltfTextureInfo | undefined;
  readonly occlusionTexture: GltfTextureInfo | undefined;
  readonly emissiveTexture: GltfTextureInfo | undefined;
}

export interface GltfMaterialData {
  readonly definitions: readonly GltfMaterialDefinition[];
  readonly textures: readonly GltfTextureDefinition[];
  readonly images: readonly GltfImageDefinition[];
}

const slots = [
  'baseColorTexture',
  'metallicRoughnessTexture',
  'normalTexture',
  'occlusionTexture',
  'emissiveTexture',
  'specularTexture',
  'specularColorTexture',
  'clearcoatTexture',
  'clearcoatRoughnessTexture',
  'clearcoatNormalTexture',
  'transmissionTexture',
  'thicknessTexture',
] as const;
type TextureSlot = (typeof slots)[number];

export const usesBasisTexture = (data: GltfMaterialData): boolean =>
  data.definitions.some(material =>
    slots.some(slot => {
      const info = material[slot];

      return info !== undefined && data.textures[info.index]?.sourceMimeType === 'image/ktx2';
    }),
  );

const unitTuple = (value: unknown, path: string, count: number, fallback: readonly number[]): readonly number[] => {
  const values = tuple(value, path, count, fallback);

  if (values.some(component => component < 0 || component > 1)) {
    fail(path, 'material factors must be in [0, 1].');
  }

  return values;
};

const textureInfo = (value: unknown, path: string, tables: GltfTables): GltfTextureInfo | undefined => {
  if (value === undefined) {
    return undefined;
  }

  const source = record(value, path);
  const extensions = source.extensions === undefined ? undefined : record(source.extensions, `${path}.extensions`);
  const transform =
    extensions?.KHR_texture_transform === undefined
      ? undefined
      : record(extensions.KHR_texture_transform, `${path}.extensions.KHR_texture_transform`);

  if (transform !== undefined && !tables.extensions.has('KHR_texture_transform')) {
    fail(`${path}.extensions`, 'KHR_texture_transform must be listed in extensionsUsed.');
  }

  const texCoord = integer(transform?.texCoord ?? source.texCoord ?? 0, `${path}.texCoord`);

  if (texCoord > 1) {
    fail(`${path}.texCoord`, 'native PBR supports TEXCOORD_0 and TEXCOORD_1.', 'unsupported');
  }

  return Object.freeze({
    index: integer(source.index, `${path}.index`, 0, tables.textures.length - 1),
    texCoord: texCoord as 0 | 1,
    offset: tuple(transform?.offset, `${path}.offset`, 2, [0, 0]) as readonly [number, number],
    rotation: transform?.rotation === undefined ? 0 : number(transform.rotation, `${path}.rotation`),
    scale: tuple(transform?.scale, `${path}.scale`, 2, [1, 1]) as readonly [number, number],
  });
};

const samplerDefinition = (source: GltfRecord, path: string): GltfSamplerDefinition => {
  const minFilter = source.minFilter === undefined ? ScaleModes.LinearMipmapLinear : integer(source.minFilter, `${path}.minFilter`);
  const magFilter = source.magFilter === undefined ? ScaleModes.Linear : integer(source.magFilter, `${path}.magFilter`);
  const wrapS = source.wrapS === undefined ? WrapModes.Repeat : integer(source.wrapS, `${path}.wrapS`);
  const wrapT = source.wrapT === undefined ? WrapModes.Repeat : integer(source.wrapT, `${path}.wrapT`);

  if (
    ![9728, 9729, 9984, 9985, 9986, 9987].includes(minFilter) ||
    ![9728, 9729].includes(magFilter) ||
    ![33071, 33648, 10497].includes(wrapS) ||
    ![33071, 33648, 10497].includes(wrapT)
  ) {
    fail(path, 'invalid glTF sampler enum.');
  }

  return Object.freeze({ minFilter, magFilter, wrapS, wrapT });
};

export const readGltfMaterials = (
  tables: GltfTables,
  views: readonly GltfBufferView[],
  meshes: readonly GltfMeshDefinition[],
  supportedImages: ReadonlySet<string> = new Set(),
): GltfMaterialData => {
  const samplers = tables.samplers.map((source, index) => samplerDefinition(source, `samplers[${index}]`));
  const defaultSampler = samplerDefinition({}, 'samplers.default');
  const images = tables.images.map((source, index): GltfImageDefinition => {
    const path = `images[${index}]`;
    const uri = source.uri === undefined ? undefined : readUri(source.uri, `${path}.uri`);
    const bufferView = optionalIndex(source.bufferView, views.length, `${path}.bufferView`);
    const mimeType = source.mimeType === undefined ? undefined : source.mimeType;

    if ((uri === undefined) === (bufferView === undefined)) {
      fail(path, 'an image must have exactly one URI or bufferView.');
    }

    if ((mimeType !== undefined && typeof mimeType !== 'string') || (bufferView !== undefined && mimeType === undefined)) {
      fail(`${path}.mimeType`, 'buffer-view images require an explicit MIME type.');
    }

    if (bufferView !== undefined) {
      const view = requireGltfValue(views[bufferView]);

      if (view.target !== undefined || view.byteStride !== undefined || (view.usage !== undefined && view.usage !== 'image')) {
        fail(`${path}.bufferView`, 'image buffer views cannot have target, stride or another data usage.');
      }

      view.usage = 'image';
    }

    return Object.freeze({ name: name(source.name, `${path}.name`), uri, bufferView, mimeType: mimeType as string | undefined });
  });
  const textures = tables.textures.map((source, index): GltfTextureDefinition => {
    const path = `textures[${index}]`;
    const extensions = source.extensions === undefined ? {} : record(source.extensions, `${path}.extensions`);
    const alternatives = textureExtensions.flatMap(([extension, mime]) => {
      if (extensions[extension] === undefined) {
        return [];
      }

      const extensionPath = `${path}.extensions.${extension}`;

      if (!tables.extensions.has(extension)) {
        fail(extensionPath, `${extension} must be listed in extensionsUsed.`);
      }

      const data = record(extensions[extension], extensionPath);

      return [{ extension, mime, source: integer(data.source, `${extensionPath}.source`, 0, images.length - 1) }];
    });
    const core = optionalIndex(source.source, images.length, `${path}.source`);
    const alternative =
      alternatives.find(entry => tables.requiredExtensions.has(entry.extension)) ??
      alternatives.find(entry => supportedImages.has(entry.extension));
    const image = alternative?.source ?? core;

    if (image === undefined || (core === undefined && !alternatives.some(entry => tables.requiredExtensions.has(entry.extension)))) {
      fail(`${path}.source`, 'a texture requires a core image or a supported required image extension.', 'unsupported');
    }

    return Object.freeze({
      name: name(source.name, `${path}.name`),
      source: requireGltfValue(image),
      ...(alternative !== undefined && { sourceMimeType: alternative.mime }),
      sampler: source.sampler === undefined ? defaultSampler : reference(source.sampler, samplers, `${path}.sampler`),
    });
  });
  const definitions = tables.materials.map((source, index): GltfMaterialDefinition => {
    const path = `materials[${index}]`;
    const pbr = source.pbrMetallicRoughness === undefined ? {} : record(source.pbrMetallicRoughness, `${path}.pbrMetallicRoughness`);
    const extensions = source.extensions === undefined ? undefined : record(source.extensions, `${path}.extensions`);
    const unlit = extensions?.KHR_materials_unlit !== undefined;

    if (unlit) {
      record(extensions.KHR_materials_unlit, `${path}.extensions.KHR_materials_unlit`);

      if (!tables.extensions.has('KHR_materials_unlit')) {
        fail(`${path}.extensions`, 'KHR_materials_unlit must be listed in extensionsUsed.');
      }
    }

    const normal = source.normalTexture === undefined ? undefined : record(source.normalTexture, `${path}.normalTexture`);
    const occlusion = source.occlusionTexture === undefined ? undefined : record(source.occlusionTexture, `${path}.occlusionTexture`);
    const alphaMode = source.alphaMode ?? 'OPAQUE';

    if (alphaMode !== 'OPAQUE' && alphaMode !== 'MASK' && alphaMode !== 'BLEND') {
      fail(`${path}.alphaMode`, 'expected OPAQUE, MASK or BLEND.');
    }

    return Object.freeze({
      name: name(source.name, `${path}.name`),
      baseColorFactor: unitTuple(pbr.baseColorFactor, `${path}.baseColorFactor`, 4, [1, 1, 1, 1]) as readonly [
        number,
        number,
        number,
        number,
      ],
      metallicFactor: pbr.metallicFactor === undefined ? 1 : number(pbr.metallicFactor, `${path}.metallicFactor`, 0, 1),
      roughnessFactor: pbr.roughnessFactor === undefined ? 1 : number(pbr.roughnessFactor, `${path}.roughnessFactor`, 0, 1),
      emissiveFactor: unitTuple(source.emissiveFactor, `${path}.emissiveFactor`, 3, [0, 0, 0]) as readonly [number, number, number],
      normalScale: normal?.scale === undefined ? 1 : number(normal.scale, `${path}.normalTexture.scale`),
      occlusionStrength: occlusion?.strength === undefined ? 1 : number(occlusion.strength, `${path}.occlusionTexture.strength`, 0, 1),
      alphaMode: alphaMode as GltfMaterialDefinition['alphaMode'],
      alphaCutoff: source.alphaCutoff === undefined ? 0.5 : number(source.alphaCutoff, `${path}.alphaCutoff`, 0),
      doubleSided: boolean(source.doubleSided, `${path}.doubleSided`, false),
      unlit,
      ...readMaterialLayers(extensions, tables, `${path}.extensions`, unlit),
      baseColorTexture: textureInfo(pbr.baseColorTexture, `${path}.baseColorTexture`, tables),
      metallicRoughnessTexture: textureInfo(pbr.metallicRoughnessTexture, `${path}.metallicRoughnessTexture`, tables),
      normalTexture: textureInfo(source.normalTexture, `${path}.normalTexture`, tables),
      occlusionTexture: textureInfo(source.occlusionTexture, `${path}.occlusionTexture`, tables),
      emissiveTexture: textureInfo(source.emissiveTexture, `${path}.emissiveTexture`, tables),
    });
  });

  for (const [meshIndex, mesh] of meshes.entries()) {
    for (const [primitiveIndex, primitive] of mesh.primitives.entries()) {
      for (const index of new Set([primitive.material, ...Object.values(primitive.variantMaterials)])) {
        const material = index === undefined ? undefined : definitions[index];

        if (material === undefined) {
          continue;
        }

        for (const slot of slots) {
          const info = material[slot];

          if (info !== undefined && primitive.attributes[`TEXCOORD_${info.texCoord}`] === undefined) {
            fail(`meshes[${meshIndex}].primitives[${primitiveIndex}]`, `material ${slot} requires TEXCOORD_${info.texCoord}.`);
          }
        }
      }
    }
  }

  return Object.freeze({ definitions: Object.freeze(definitions), textures: Object.freeze(textures), images: Object.freeze(images) });
};

const readMaterialLayers = (extensions: GltfRecord | undefined, tables: GltfTables, path: string, unlit: boolean): MaterialLayers => {
  const extension = (key: string): GltfRecord => {
    const value = extensions?.[key];

    if (value === undefined) {
      return {};
    }

    if (!tables.extensions.has(key)) {
      fail(`${path}.${key}`, `${key} must be listed in extensionsUsed.`);
    }

    if (unlit) {
      fail(`${path}.${key}`, 'PBR material extensions cannot be combined with KHR_materials_unlit.');
    }

    return record(value, `${path}.${key}`);
  };

  const strength = extension('KHR_materials_emissive_strength').emissiveStrength;
  const index = extension('KHR_materials_ior').ior;
  const iorPath = `${path}.KHR_materials_ior.ior`;
  const ior = index === undefined ? 1.5 : number(index, iorPath, 0);

  if (ior !== 0 && ior < 1) {
    fail(iorPath, 'expected zero or at least one.');
  }

  const surface = extension('KHR_materials_transmission');
  const volume = extension('KHR_materials_volume');
  const tp = `${path}.KHR_materials_transmission`;
  const transmission = surface.transmissionFactor === undefined ? 0 : number(surface.transmissionFactor, `${tp}.transmissionFactor`, 0, 1);
  const vp = `${path}.KHR_materials_volume`;
  const distance = volume.attenuationDistance === undefined ? Infinity : number(volume.attenuationDistance, `${vp}.attenuationDistance`, 0);

  if (Math.fround(distance) <= 0) {
    fail(`${vp}.attenuationDistance`, 'expected a positive distance.');
  }

  const spec = extension('KHR_materials_specular');
  const specPath = `${path}.KHR_materials_specular`;
  const coat = extension('KHR_materials_clearcoat');
  const coatPath = `${path}.KHR_materials_clearcoat`;
  const normalPath = `${coatPath}.clearcoatNormalTexture`;
  const scale = coat.clearcoatNormalTexture === undefined ? undefined : record(coat.clearcoatNormalTexture, normalPath).scale;
  const color = tuple(spec.specularColorFactor, `${specPath}.specularColorFactor`, 3, [1, 1, 1]);

  if (color.some(component => component < 0)) {
    fail(`${specPath}.specularColorFactor`, 'expected nonnegative linear RGB.');
  }

  return {
    ior,
    transmissionFactor: extensions?.KHR_materials_transmission === undefined ? undefined : transmission,
    transmissionTexture: textureInfo(surface.transmissionTexture, `${tp}.transmissionTexture`, tables),
    thicknessFactor: volume.thicknessFactor === undefined ? 0 : number(volume.thicknessFactor, `${vp}.thicknessFactor`, 0),
    thicknessTexture: textureInfo(volume.thicknessTexture, `${vp}.thicknessTexture`, tables),
    attenuationDistance: distance,
    attenuationColor: unitTuple(volume.attenuationColor, `${vp}.attenuationColor`, 3, [1, 1, 1]) as readonly [number, number, number],
    emissiveStrength: strength === undefined ? 1 : number(strength, `${path}.KHR_materials_emissive_strength.emissiveStrength`, 0),
    specularFactor: spec.specularFactor === undefined ? 1 : number(spec.specularFactor, `${specPath}.specularFactor`, 0, 1),
    specularColorFactor: color as readonly [number, number, number],
    specularTexture: textureInfo(spec.specularTexture, `${specPath}.specularTexture`, tables),
    specularColorTexture: textureInfo(spec.specularColorTexture, `${specPath}.specularColorTexture`, tables),
    clearcoatFactor: coat.clearcoatFactor === undefined ? 0 : number(coat.clearcoatFactor, `${coatPath}.clearcoatFactor`, 0, 1),
    clearcoatRoughnessFactor:
      coat.clearcoatRoughnessFactor === undefined ? 0 : number(coat.clearcoatRoughnessFactor, `${coatPath}.clearcoatRoughnessFactor`, 0, 1),
    clearcoatNormalScale: scale === undefined ? 1 : number(scale, `${normalPath}.scale`),
    clearcoatTexture: textureInfo(coat.clearcoatTexture, `${coatPath}.clearcoatTexture`, tables),
    clearcoatRoughnessTexture: textureInfo(coat.clearcoatRoughnessTexture, `${coatPath}.clearcoatRoughnessTexture`, tables),
    clearcoatNormalTexture: textureInfo(coat.clearcoatNormalTexture, normalPath, tables),
  };
};

const colorSlot = (slot: TextureSlot): boolean =>
  slot === 'baseColorTexture' || slot === 'emissiveTexture' || slot === 'specularColorTexture';
const textureKey = (index: number, color: boolean): string => index + (color ? '/color' : '/data');

const validateBasisRole = (
  dfd: NonNullable<GltfImagePayload['ktx2']>['dfd'],
  image: number,
  color: boolean,
  needsBlue: boolean,
  needsGreen: boolean,
): void => {
  if (dfd.colorPrimaries !== (color ? 1 : 0) || dfd.transferFunction !== (color ? 2 : 1)) {
    fail(`images[${image}]`, 'Basis color primaries and transfer must match the material texture role.');
  }

  if (needsGreen && dfd.basisChannels === 'r') {
    fail(`images[${image}]`, 'clearcoat roughness or thickness requires a Basis green channel.');
  }

  if (needsBlue && (dfd.basisChannels === 'r' || dfd.basisChannels === 'rg')) {
    fail(`images[${image}]`, 'this glTF material texture requires a Basis blue channel.');
  }
};

interface TextureRequest {
  readonly texture: GltfTextureDefinition;
  readonly color: boolean;
  readonly alphaOnly: boolean;
  readonly needsBlue: boolean;
  readonly needsGreen: boolean;
}

const textureRequests = (data: GltfMaterialData): Map<string, TextureRequest> => {
  const required = new Map<string, TextureRequest>();

  for (const material of data.definitions) {
    for (const slot of slots) {
      const info = material[slot];

      if (info !== undefined) {
        const key = textureKey(info.index, colorSlot(slot));
        const prior = required.get(key);
        required.set(key, {
          texture: requireGltfValue(data.textures[info.index]),
          color: colorSlot(slot),
          alphaOnly: slot === 'specularTexture' && prior?.alphaOnly !== false,
          needsBlue:
            ![
              'occlusionTexture',
              'clearcoatTexture',
              'clearcoatRoughnessTexture',
              'specularTexture',
              'transmissionTexture',
              'thicknessTexture',
            ].includes(slot) || prior?.needsBlue === true,
          needsGreen: slot === 'clearcoatRoughnessTexture' || slot === 'thicknessTexture' || prior?.needsGreen === true,
        });
      }
    }
  }

  return required;
};

/** Acquire ordinary Texture dependencies. The parent Loader scope owns cancellation, deduplication and final disposal. */
export const loadGltfTextures = async (
  data: GltfMaterialData,
  views: readonly GltfBufferView[],
  context: AssetFactoryContext,
  budget: DecodeBudget,
): Promise<ReadonlyMap<string, Texture>> => {
  const required = textureRequests(data);
  const preflights = new WeakMap<ArrayBuffer, GltfImagePayload>();

  const sourceFor = async (index: number): Promise<GltfImagePayload> => {
    const image = requireGltfValue(data.images[index]);
    let source: ArrayBuffer;
    let declaredMime = image.mimeType;

    if (image.bufferView !== undefined) {
      const view = requireGltfValue(views[image.bufferView]);

      if (view.byteLength > GLTF_LIMITS.encodedImageBytes) {
        fail(`images[${index}]`, `encoded image exceeds ${GLTF_LIMITS.encodedImageBytes} bytes.`, 'limit');
      }

      budget.add(view.byteLength, `images[${index}]`);
      const bytes = new Uint8Array(view.byteLength);
      bytes.set(new Uint8Array(view.bytes.buffer, view.bytes.byteOffset, view.byteLength));
      source = bytes.buffer;
    } else if (requireGltfValue(image.uri).startsWith('data:')) {
      const decoded = readGltfDataUri(
        requireGltfValue(image.uri),
        `images[${index}].uri`,
        Math.min(GLTF_LIMITS.encodedImageBytes, budget.remaining),
      );

      if (
        !['image/png', 'image/jpeg', 'image/webp', 'image/avif', 'image/ktx2'].includes(decoded.mimeType) ||
        (image.mimeType !== undefined && image.mimeType !== decoded.mimeType)
      ) {
        fail(`images[${index}].uri`, 'data URI MIME type must match a supported image format.');
      }

      budget.add(decoded.bytes.byteLength, `images[${index}]`);
      source = decoded.bytes;
      declaredMime = decoded.mimeType;
    } else {
      source = await context.dependencies.load({
        type: binaryType,
        source: resolveGltfResource(requireGltfValue(image.uri), context.source),
        maxBytes: Math.min(GLTF_LIMITS.encodedImageBytes, budget.remaining),
      });

      if (!preflights.has(source)) {
        budget.add(source.byteLength, `images[${index}]`);
      }
    }

    checkAbort(context.signal);
    const known = preflights.get(source);
    const payload = known ?? readGltfImage(source, `images[${index}]`, declaredMime);

    if (declaredMime !== undefined && declaredMime !== payload.mimeType) {
      fail(`images[${index}]`, 'declared image MIME type does not match the encoded bytes.');
    }

    preflights.set(source, payload);

    return payload;
  };

  const imageIndices = [...new Set([...required.values()].map(request => request.texture.source))];
  const sources = new Map<number, GltfImagePayload>();

  // Charge each acquired body before admitting the next one. Parallel reads
  // could each spend the same remaining aggregate byte budget.
  for (const index of imageIndices) {
    sources.set(index, await sourceFor(index));
  }

  const decodeKeys = new Map<GltfImagePayload, Map<boolean, string>>();
  const requests = new Map<string, { readonly payload: GltfImagePayload; readonly color: boolean }>();
  const aliases = new Map<string, string>();

  // Validate every image and charge every distinct decoder/mip payload before
  // invoking any browser decode. Multiple samplers still share one image role.
  for (const [key, request] of required) {
    const image = request.texture.source;
    const payload = requireGltfValue(sources.get(image));
    const mime = request.texture.sourceMimeType;

    if (mime === undefined ? payload.mimeType !== 'image/png' && payload.mimeType !== 'image/jpeg' : payload.mimeType !== mime) {
      fail(`images[${image}]`, `image format does not match ${mime ?? 'the core PNG/JPEG source'}.`);
    }

    // The transfer function applies to RGB only. A packed specular alpha shares the color decode.
    const color = request.color || (request.alphaOnly && payload.ktx2?.dfd.transferFunction === 2);

    if (payload.ktx2 !== undefined) {
      validateBasisRole(payload.ktx2.dfd, image, color, request.needsBlue, request.needsGreen);
    }

    const roles = decodeKeys.get(payload) ?? new Map<boolean, string>();
    let canonical = roles.get(color);

    if (canonical === undefined) {
      canonical = key;
      budget.add(payload.decodedBytes, 'decoded images');
      roles.set(color, canonical);
      decodeKeys.set(payload, roles);
      requests.set(canonical, { payload, color });
    }

    aliases.set(key, canonical);
  }

  checkAbort(context.signal);
  const dependencies = new Map(
    await Promise.all(
      [...requests].map(
        async ([key, { payload, color }]) =>
          [
            key,
            await context.dependencies.load({
              type: TextureAssetType,
              source: payload.bytes,
              mimeType: payload.mimeType,
              colorSpaceConversion: 'none' as const,
              textureOptions: {
                colorSpace: color ? ('srgb' as const) : ('none' as const),
                alphaMode: 'straight' as const,
                premultiplyAlpha: false,
                flipY: false,
                generateMipMap: payload.ktx2 === undefined,
              },
            }),
          ] as const,
      ),
    ),
  );
  checkAbort(context.signal);

  return new Map([...aliases].map(([key, canonical]) => [key, requireGltfValue(dependencies.get(canonical))]));
};

/** Native materials borrow texture dependencies and own only their own shader/material resources. */
export const createGltfMaterials = (data: GltfMaterialData, textures: ReadonlyMap<string, Texture>): PbrMaterial3D[] => {
  const materials: PbrMaterial3D[] = [];

  try {
    for (const definition of data.definitions) {
      const bindings: Partial<Record<TextureSlot, PbrTextureBinding>> = {};

      for (const slot of slots) {
        const info = definition[slot];

        if (info === undefined) {
          continue;
        }

        const texture = textures.get(textureKey(info.index, colorSlot(slot))) ?? fail('materials', 'missing resolved texture dependency.');

        bindings[slot] = {
          texture,
          texCoord: info.texCoord,
          offset: info.offset,
          rotation: info.rotation,
          scale: info.scale,
          sampler: requireGltfValue(data.textures[info.index]).sampler,
        };
      }

      materials.push(
        new PbrMaterial3D({
          baseColorFactor: definition.baseColorFactor,
          metallicFactor: definition.metallicFactor,
          roughnessFactor: definition.roughnessFactor,
          emissiveFactor: definition.emissiveFactor,
          normalScale: definition.normalScale,
          occlusionStrength: definition.occlusionStrength,
          alphaMode: definition.alphaMode,
          alphaCutoff: definition.alphaCutoff,
          doubleSided: definition.doubleSided,
          unlit: definition.unlit,
          emissiveStrength: definition.emissiveStrength,
          ior: definition.ior,
          ...(definition.transmissionFactor === undefined ? {} : { transmissionFactor: definition.transmissionFactor }),
          thicknessFactor: definition.thicknessFactor,
          attenuationColor: definition.attenuationColor,
          attenuationDistance: definition.attenuationDistance,
          specularFactor: definition.specularFactor,
          specularColorFactor: definition.specularColorFactor,
          clearcoatFactor: definition.clearcoatFactor,
          clearcoatRoughnessFactor: definition.clearcoatRoughnessFactor,
          clearcoatNormalScale: definition.clearcoatNormalScale,

          ...bindings,
        }),
      );
    }

    // The omitted-material glTF default remains distinct from any authored material.
    materials.push(new PbrMaterial3D());

    return materials;
  } catch (error) {
    for (const material of materials) {
      try {
        material.destroy();
      } catch {
        // Continue cleanup while preserving the original construction failure.
      }
    }

    throw error;
  }
};
