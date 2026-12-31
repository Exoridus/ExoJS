import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Loader } from '@codexo/exojs/assets';

import type { GltfDocumentSource } from '#importers/gltf/gltfData';

export type JsonRecord = Record<string, unknown>;

export const fixtureBytes = (path: string): ArrayBuffer => {
  const [group, filename] = path.split('/');
  const shared = group === 'Triangle' || group === 'SimpleSkin' || group === 'SimpleMorph';
  const directory = shared ? '../../../../examples/assets/models' : 'fixtures';
  const file = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), directory, shared ? filename! : path));

  return Uint8Array.from(file).buffer;
};

export const fixtureSource = (name: string): GltfDocumentSource => {
  const json = JSON.parse(new TextDecoder().decode(fixtureBytes(`${name}/${name}.gltf`))) as JsonRecord;
  const buffers = (json.buffers as Array<{ uri: string }>).map(buffer => fixtureBytes(`${name}/${buffer.uri}`));

  return { json, buffers };
};

export const createGltfLoader = (): Loader => new Loader({ basePath: 'https://assets.test/game/' });

/** A minimal independently specified triangle; offsets are deliberately explicit. */
export const triangleSource = (): { json: JsonRecord; buffers: ArrayBuffer[] } => {
  const bytes = new ArrayBuffer(108);
  new Float32Array(bytes, 0, 9).set([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  new Float32Array(bytes, 36, 9).set([0, 0, 1, 0, 0, 1, 0, 0, 1]);
  new Float32Array(bytes, 72, 6).set([0, 0, 1, 0, 0, 1]);
  new Uint16Array(bytes, 96, 3).set([0, 1, 2]);

  return {
    json: {
      asset: { version: '2.0' },
      buffers: [{ byteLength: bytes.byteLength }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 36, target: 34962 },
        { buffer: 0, byteOffset: 36, byteLength: 36, target: 34962 },
        { buffer: 0, byteOffset: 72, byteLength: 24, target: 34962 },
        { buffer: 0, byteOffset: 96, byteLength: 6, target: 34963 },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
        { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
        { bufferView: 2, componentType: 5126, count: 3, type: 'VEC2' },
        { bufferView: 3, componentType: 5123, count: 3, type: 'SCALAR' },
      ],
      meshes: [{ name: 'Triangle', primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3 }] }],
      nodes: [{ name: 'Triangle', mesh: 0 }],
      scenes: [{ name: 'Main', nodes: [0] }],
      scene: 0,
    },
    buffers: [bytes],
  };
};

export const glbBytes = (
  json: unknown,
  binary?: ArrayBuffer,
  extraChunks: ReadonlyArray<{ type: number; bytes: Uint8Array }> = [],
): ArrayBuffer => {
  const encoded = new TextEncoder().encode(JSON.stringify(json));
  const paddedJson = new Uint8Array(Math.ceil(encoded.byteLength / 4) * 4).fill(0x20);
  paddedJson.set(encoded);
  const chunks: Array<{ type: number; bytes: Uint8Array }> = [{ type: 0x4e4f534a, bytes: paddedJson }];

  if (binary !== undefined) {
    const padded = new Uint8Array(Math.ceil(binary.byteLength / 4) * 4);
    padded.set(new Uint8Array(binary));
    chunks.push({ type: 0x004e4942, bytes: padded });
  }

  chunks.push(...extraChunks);
  const bytes = new ArrayBuffer(12 + chunks.reduce((length, chunk) => length + 8 + chunk.bytes.byteLength, 0));
  const view = new DataView(bytes);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, bytes.byteLength, true);
  let offset = 12;

  for (const chunk of chunks) {
    view.setUint32(offset, chunk.bytes.byteLength, true);
    view.setUint32(offset + 4, chunk.type, true);
    new Uint8Array(bytes, offset + 8, chunk.bytes.byteLength).set(chunk.bytes);
    offset += 8 + chunk.bytes.byteLength;
  }

  return bytes;
};
